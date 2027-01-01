import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)))
export const name = '@lijcoder/dsh-team-agent-preset'
export const patch = 'presets/team.patch.yml'
export const policy = 'plugins/ptc-tool-allowlist.mjs'
// Older archives include this exact path in both their self-reference and content hash.
export const legacyPolicy = 'plugins/team-ptc.mjs'
export const suppress = 'plugins/prompt-section-suppress.mjs'
const knownPlugins = [policy, legacyPolicy, suppress]
export const prompt = 'prompts/team.prompt.md'
export const protocol = 'prompts/worker.protocol.md'
export const legacy = 'prompts/coordinator.md'
export const json = value => JSON.stringify(value, null, 2) + '\n'
export const integrity = bytes => 'sha512-' + createHash('sha512').update(bytes).digest('base64')
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

const suffixes = { 'locale/en.json': ' (Dev)', 'locale/zh.json': '（开发版）' }
export const localeFiles = Object.keys(suffixes)

// DSH discovers the bundle through English. Only the card title differs by channel.
function readCards(read, paths, dev) {
  const originals = {}
  const snapshots = {}
  for (const file of paths) {
    originals[file] = read(file)
    const data = JSON.parse(originals[file])
    for (const field of ['title', 'description']) {
      assert.ok(typeof data.meta?.[field] === 'string' && data.meta[field].trim(), `${file}: meta.${field} 不能为空`)
    }
    const suffix = suffixes[file]
    assert.equal(data.meta.title.endsWith(suffix), dev, `${file}: 标题与构建通道不符`)
    if (!dev) data.meta.title += suffix
    snapshots[file] = json(data)
  }
  return { originals, snapshots }
}

// Preserve the spelling in historical manifests and build keys. Tags and display use one v.
export const versionTag = version => version.startsWith('v') ? version : `v${version}`

// npm versions used here have a numeric core and an optional prerelease, never a build suffix.
export function validVersion(value) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/.exec(value)
  return match && (!match[4] || match[4].split('.').every(id => id && !/^0\d+$/.test(id)))
}

// A reserved first line in the installed persona, not an instruction or a new runtime module.
export const marker = '[Team Preset] '
export const unbuilt = marker + 'channel=source'
export const snapshotPattern = /^(.*)[.-]dev\.\d{14}\.h([a-f0-9]{12})$/

export function fingerprintLine(manifest, contentHash, runtimeHash, workerVersion) {
  const dev = manifest.name === `${name}-dev`
  return `${marker}preset=${dev ? 'team-dev' : 'team'} version=${versionTag(manifest.version)}` +
    ` channel=${dev ? 'dev' : 'release'} build=${contentHash.slice(0, 12)} runtime=${runtimeHash.slice(0, 12)}` +
    ` workerProtocol=${workerVersion}`
}

// Only reverse the fixed slot. An unrelated prompt edit must always affect both hashes.
function splitFingerprint(text) {
  if (!text?.includes('[Team Preset]')) return {}
  const slot = /^([^\r\n]+)\r?\n\r?\n/.exec(text)
  assert.ok(slot?.[1].startsWith(marker) && text.split('[Team Preset]').length === 2,
    '版本指纹必须唯一，位于协调者首行并与正文空一行')
  return { fingerprint: slot[1], body: text.slice(slot[0].length) }
}

export function git(...args) {
  return execFileSync('git', ['--no-optional-locks', '--no-replace-objects', ...args],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

export function directoryReader(dir) {
  const base = realpathSync(dir)
  return file => {
    const path = join(base, file)
    assert.equal(realpathSync(path), path, `不读取符号链接：${file}`)
    return readFileSync(path, 'utf8')
  }
}

export function source(tag) {
  if (tag) {
    assert.ok(tag.startsWith('v') && validVersion(tag.slice(1)), `无效的版本标签：${tag}`)
    // Resolve once, then read only blobs of that commit. Never run the tag’s scripts or check it out.
    let gitCommit
    try {
      const ref = git('show-ref', '--verify', '--hash', `refs/tags/${tag}`).trim()
      gitCommit = git('rev-parse', '--verify', `${ref}^{commit}`).trim()
    } catch {
      throw new Error(`找不到指向提交的本地 Git 标签：${tag}`)
    }
    return { gitCommit, dirty: false, read: file => git('cat-file', 'blob', `${gitCommit}:${file}`) }
  }

  // A source copy without a Git history can still produce a dev snapshot.
  let gitCommit = null
  let dirty = null
  try {
    if (git('rev-parse', '--show-toplevel').trim() === root) {
      dirty = Boolean(git('status', '--porcelain', '--untracked-files=normal', '--', '.', ':(exclude)dist'))
      gitCommit = git('rev-parse', '--verify', 'HEAD').trim()
    }
  } catch { /* No Git metadata available. */ }
  return { gitCommit, dirty, read: directoryReader(root) }
}

// Invert only the exact substitutions made by the dev packer. Other changes must remain visible.
function patchIdentity(text, fromDev, toDev, refs, pluginPaths) {
  const fields = [
    ['    - id: preset-team', '    - id: preset-team-dev'],
    ['        id: team', '        id: team-dev'],
    ['        name: 团队模式', '        name: 团队模式（开发版）'],
  ]
  for (const [stable, dev] of fields) {
    const pattern = new RegExp(`^${fromDev ? dev : stable}$`, 'gm')
    assert.equal(text.match(pattern)?.length, 1, `预设身份缺失或重复：${stable.trim()}`)
    text = text.replace(pattern, toDev ? dev : stable)
  }
  const ref = (dev, file) => `req.resolve('${name}${dev ? '-dev' : ''}/${file}')`
  for (const file of refs) {
    const current = ref(fromDev, file)
    assert.equal(text.split(current).length, 2, `包自引用缺失或重复：${file}`)
    text = text.replace(current, ref(toDev, file))
  }
  for (const file of knownPlugins) {
    if (!pluginPaths.includes(file)) {
      assert.ok(!text.includes(`/${file}`), `插件不在打包清单中：${file}`)
      continue
    }
    const plugin = dev => `name: '${name}${dev ? '-dev' : ''}/${file}'`
    assert.equal(text.split(plugin(fromDev)).length, 2, `插件自引用缺失或重复：${file}`)
    text = text.replace(plugin(fromDev), plugin(toDev))
  }
  assert.ok(!text.includes(`${name}${toDev ? '' : '-dev'}/`), '预设仍指向另一通道')
  return text
}

export const devPatch = (text, pluginPaths) => patchIdentity(text, false, true, [prompt, protocol], pluginPaths)

export function readRuntime(read, { tag, expectedName } = {}) {
  const raw = read('package.json')
  const manifest = JSON.parse(raw)
  const dev = manifest.name === `${name}-dev`
  assert.ok(dev || manifest.name === name, '不是 Team Preset 包')
  if (expectedName) assert.equal(manifest.name, expectedName, '预设包名与来源不一致')
  const version = manifest.version
  const snapshot = dev && version.match(snapshotPattern)
  const baseVersion = dev ? snapshot?.[1] : version
  assert.ok(typeof baseVersion === 'string' && validVersion(baseVersion.replace(/^v/, '')), '基础版本号无效')
  if (tag) assert.equal(tag, versionTag(baseVersion), `标签 ${tag} 与包版本 ${baseVersion} 不一致`)
  assert.equal(manifest.dsh?.bundle?.patch, `./${patch}`)
  const old = !dev && manifest.files?.includes(legacy)
  const pluginPaths = old ? [] : knownPlugins.filter(file => manifest.files?.includes(file))
  assert.ok(!pluginPaths.includes(legacyPolicy) || !pluginPaths.includes(policy), '白名单插件新旧路径不能并存')
  const runtime = old ? [patch, legacy] : [patch, prompt, protocol, ...pluginPaths]
  const locales = localeFiles.some(file => manifest.files.includes(file)) ? localeFiles : []
  assert.deepEqual([...manifest.files].sort(), [...runtime, ...locales, 'CHANGELOG.md'].sort(), '请核对运行文件清单')
  if (locales.length) {
    for (const key of ['./package.json', './locale/*.json', './plugins/*.mjs', './presets/*.yml', './prompts/*.md']) {
      assert.equal(manifest.exports?.[key], key, `需要保留包内路径导出：${key}`)
    }
  }
  const { originals, snapshots } = readCards(read, locales, dev)
  const files = Object.fromEntries(runtime.map(file => [file, read(file)]))
  files[patch] = patchIdentity(files[patch], dev, false, old ? ['package.json'] : [prompt, protocol], pluginPaths)
  const workerVersion = old ? null : files[protocol].match(/^# Team Worker 协议 (v\d+)$/m)?.[1]
  if (!old) {
    assert.ok(workerVersion && files[prompt].includes(`成员协议 ${workerVersion}（`), 'Worker 协议版本不一致')
    assert.equal(files[prompt].split('__WORKER_PROTOCOL_PATH__').length, 2, '协议路径占位符应恰好出现一次')
  }

  // Keep the original build key (including baseVersion) so old records and filenames still work.
  const { scripts, description, files: list, ...settings } = manifest
  settings.name = name
  settings.version = baseVersion
  // Hash the same display variant on both channels. No locales means the original key is preserved.
  // A new slot invalidates the pre-fingerprint snapshot. Its generated values never hash themselves.
  const { fingerprint, body } = splitFingerprint(files[prompt])
  const buildFiles = { ...files, ...snapshots }
  if (fingerprint) buildFiles[prompt] = unbuilt + files[prompt].slice(fingerprint.length)
  const contentHash = digest([settings, buildFiles])
  // Compare only the instructions, including all whitespace outside the reserved first line.
  const metadata = new Set(['version', 'author', 'license', 'repository', 'homepage', 'keywords', 'bugs', 'private'])
  // These pass-through exports only surface files that were already directly addressable.
  if (locales.length && Object.entries(settings.exports).every(([key, target]) => key === target)) metadata.add('exports')
  const keys = Object.keys(settings).filter(key => !metadata.has(key)).sort()
  const config = Object.fromEntries(keys.map(key => [key, settings[key]]))
  const comparable = { 'package.json': json(config), ...files }
  if (fingerprint) comparable[prompt] = body
  const runtimeHash = digest(comparable)
  if (fingerprint && fingerprint !== unbuilt) {
    assert.equal(fingerprint, fingerprintLine(manifest, contentHash, runtimeHash, workerVersion), '包内版本指纹与内容不符')
  }
  return { raw, manifest, baseVersion, files: { ...files, ...originals }, snapshots, pluginPaths,
    contentHash, comparable, runtimeHash, workerVersion, dev, fingerprint,
    snapshotMatches: !dev || snapshot[2] === contentHash.slice(0, 12) }
}
