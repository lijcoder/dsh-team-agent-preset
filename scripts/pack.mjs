import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readArchive } from './artifacts.mjs'
import { devPatch, fingerprintLine, integrity, json, name, patch, prompt, readRuntime, root, source,
  suppress, unbuilt, validVersion, versionTag } from './runtime.mjs'

function snapshotVersion(base, time, shortHash) {
  const stamp = time.slice(0, 19).replace(/\D/g, '')
  return `${base}${base.includes('-') ? '.' : '-'}dev.${stamp}.h${shortHash}`
}

// Parse the generated overlay when a local CLI is available. Do not evaluate !!js from a tag.
async function checkOverlay(file, dev, pluginPaths) {
  if (!process.env.DSH_INSTALL_DIR) return
  const cli = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const url = pathToFileURL(cli.resolve('@deepseek-ai/dsh-app-boot'))
  const { loadOverlayPatches } = await import(url.href)
  const layers = loadOverlayPatches('dsh', file)
  assert.equal(layers.length, 1)
  assert.equal(layers[0].insert?.length, 1)
  const [row] = layers[0].insert
  const id = dev ? 'team-dev' : 'team'
  assert.equal(row.name, '@deepseek-ai/dsh-agent-preset')
  assert.equal(row.id, `preset-${id}`)
  assert.equal(row.config.id, id)
  assert.equal(row.config.name, dev ? '团队模式（开发版）' : '团队模式')
  const policyPath = pluginPaths.find(path => path !== suppress)
  if (policyPath) {
    const roots = row.config.plugins.filter(p => p.id === 'tool-registry-ptc')
    assert.equal(roots.length, 1, '应恰有一个协调者 PTC 入口')
    assert.equal(roots[0].name, `${name}${dev ? '-dev' : ''}/${policyPath}`, 'PTC 白名单插件入口不匹配')
    const allow = roots[0].config?.allow
    assert.ok(Array.isArray(allow) && allow.length > 0 && new Set(allow).size === allow.length &&
      allow.every(n => typeof n === 'string' && n !== 'run_code' && /^[a-z][a-z0-9_]*$/.test(n)), '协调者白名单无效')
  }
  if (pluginPaths.includes(suppress)) {
    const rows = row.config.plugins.filter(p => p.id === 'prompt-section-suppress')
    assert.equal(rows.length, 1, '应恰有一个工具提示段屏蔽插件')
    assert.equal(rows[0].name, `${name}${dev ? '-dev' : ''}/${suppress}`, '工具提示段插件入口不匹配')
    const sections = rows[0].config?.sections
    assert.ok(Array.isArray(sections) && sections.length > 0 && new Set(sections).size === sections.length &&
      sections.every(id => typeof id === 'string' && /^tool:[a-z][a-z0-9_-]*$/.test(id)), '工具提示段名单无效')
  }
}

async function npmPack(files, manifest, pluginPaths) {
  const parent = realpathSync(tmpdir())
  const dir = mkdtempSync(join(parent, 'team-pack-'))
  try {
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true })
      writeFileSync(join(dir, file), content)
    }
    for (const plugin of pluginPaths) execFileSync(process.execPath, ['--check', join(dir, plugin)], { stdio: 'pipe' })
    await checkOverlay(join(dir, patch), manifest.name === `${name}-dev`, pluginPaths)
    const [pack] = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--offline'],
      { cwd: dir, encoding: 'utf8' }))
    assert.equal(pack.name, manifest.name)
    assert.equal(pack.version, manifest.version)
    assert.deepEqual(pack.files.map(f => f.path).sort(), Object.keys(files).sort(), '安装包文件清单不符')
    const bytes = readFileSync(join(dir, basename(pack.filename)))
    assert.equal(integrity(bytes), pack.integrity)
    return bytes
  } finally {
    assert.equal(dirname(realpathSync(dir)), parent)
    assert.match(basename(dir), /^team-pack-[a-zA-Z0-9]+$/)
    rmSync(dir, { recursive: true })
  }
}

async function build(channel, tag) {
  const dev = channel === 'dev'
  const { read, gitCommit, dirty } = source(tag)
  const { raw, manifest, baseVersion, files, snapshots, pluginPaths, contentHash, runtimeHash, workerVersion, fingerprint } =
    readRuntime(read, { tag, expectedName: name })
  // Old release tags have no slot. Never backfill their prompts or freeze a copied package as new source.
  if (dev || fingerprint) assert.equal(fingerprint, unbuilt, '源码必须保留未打包的版本指纹占位行')
  const shortHash = contentHash.slice(0, 12)
  if (dev) files[patch] = devPatch(files[patch], pluginPaths)

  const out = join(root, 'dist', channel)
  mkdirSync(out, { recursive: true })
  assert.equal(realpathSync(out), out)
  const stem = dev ? `team-dev-${baseVersion}-h${shortHash}` : `team-preset-${baseVersion}`
  const archive = join(out, `${stem}.tgz`)
  const record = join(out, `${stem}.json`)
  const identity = { channel, name: dev ? `${name}-dev` : name, baseVersion, contentHash }
  if (!dev) Object.assign(identity, { tag, gitCommit })
  const versionAt = time => dev ? snapshotVersion(baseVersion, time, shortHash) : baseVersion
  if (existsSync(archive) || existsSync(record)) {
    assert.ok(existsSync(archive) && existsSync(record), '产物或构建记录缺失，拒绝覆盖')
    // The sidecar checksum alone cannot establish that the package contains the promised stamp.
    const { info: previous, fingerprint: recorded, runtimeHash: actual } = readArchive(archive, channel)
    for (const [key, value] of Object.entries(identity)) {
      assert.equal(previous[key], value, `${key} 不匹配，拒绝覆盖已有产物`)
    }
    assert.equal(previous.version, versionAt(previous.builtAt), '已有产物版本不符，拒绝覆盖')
    assert.equal(actual, runtimeHash, '运行摘要不符，拒绝覆盖')
    if (fingerprint) assert.ok(recorded, '归档中缺少版本指纹，拒绝复用')
    console.log(`复用 ${previous.name}@${versionTag(previous.version)}`)
  } else {
    const builtAt = new Date().toISOString()
    const version = versionAt(builtAt)
    files['README.md'] = read('README.md')
    files['CHANGELOG.md'] = read('CHANGELOG.md')
    if (dev) {
      manifest.name = identity.name
      manifest.version = version
      Object.assign(files, snapshots)
      files['README.md'] = `> 本包是团队模式（开发版） \`team-dev\`，快照 \`${version}\`。\n\n` + files['README.md']
    }
    if (fingerprint) {
      const line = fingerprintLine(manifest, contentHash, runtimeHash, workerVersion)
      files[prompt] = line + files[prompt].slice(unbuilt.length)
    }
    files['package.json'] = dev ? json(manifest) : raw
    const bytes = await npmPack(files, manifest, pluginPaths)
    const info = { ...identity, runtimeHash, version, gitCommit, dirty, builtAt, integrity: integrity(bytes) }
    if (dev) info.snapshotVersion = version
    writeFileSync(archive, bytes, { flag: 'wx' })
    writeFileSync(record, json(info), { flag: 'wx' })
    console.log(`已生成 ${identity.name}@${versionTag(version)}`)
  }
  console.log(`构建记录：${record}\n安装路径：${archive}`)
}

const args = process.argv.slice(2)
const [channel, tag] = args
try {
  if (!(channel === 'dev' && args.length === 1 || channel === 'release' && args.length === 2
    && tag.startsWith('v') && validVersion(tag.slice(1)))) {
    throw new Error('用法：npm run pack:dev 或 npm run pack:release -- v0.0.1-alpha.9')
  }
  await build(channel, tag)
} catch (error) {
  console.error(`打包失败：${error.message}`)
  process.exitCode = 1
}
