import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { integrity, readRuntime, root, unbuilt, versionTag } from './runtime.mjs'

// Read only the fixed Team files to stdout. Never unpack a supplied path or run package code.
export function readArchive(path, channel) {
  const stat = statSync(path)
  assert.ok(stat.isFile() && stat.size <= 16 * 1024 * 1024, '需要不超过 16 MiB 的本地预设包')
  const bytes = readFileSync(path)
  const record = path.slice(0, -4) + '.json'
  const info = existsSync(record) ? JSON.parse(readFileSync(record, 'utf8')) : undefined
  if (channel) assert.ok(info, `缺少构建记录：${basename(record)}`)
  if (info !== undefined) assert.equal(info?.integrity, integrity(bytes), '压缩包完整性检查失败')
  function tar(...args) {
    try {
      return execFileSync('tar', args, { input: bytes, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
        stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      throw new Error(`无法读取 ${basename(path)}，请检查 tar 命令与归档格式：${error.code ?? 'tar 读取失败'}`)
    }
  }
  const entries = tar('-tzf', '-').trimEnd().split('\n')
  const runtime = readRuntime(file => {
    const member = `package/${file}`
    assert.equal(entries.filter(entry => entry === member).length, 1, `运行文件缺失或重复：${file}`)
    return tar('-xOzf', '-', member)
  })
  const expected = ['package.json', 'README.md', ...runtime.manifest.files].map(f => `package/${f}`)
  assert.ok(entries.length === expected.length && expected.every(file => entries.includes(file)), '归档清单不符')
  // A plain npm pack of the checkout can still be compared, but is not a channel build.
  if (info || runtime.dev) assert.notEqual(runtime.fingerprint, unbuilt, '归档中仍有未生成的版本指纹')
  assert.ok(runtime.snapshotMatches, '开发快照版本与内容摘要不符')
  if (info) {
    assert.equal(info.channel, runtime.dev ? 'dev' : 'release', '构建通道不符')
    if (channel) assert.equal(info.channel, channel, '产物目录与通道不符')
    assert.equal(info.name, runtime.manifest.name, '包名与记录不符')
    assert.equal(info.version, runtime.manifest.version, '包版本与记录不符')
    assert.equal(info.baseVersion, runtime.baseVersion, '基础版本与记录不符')
    assert.equal(info.contentHash, runtime.contentHash, '构建摘要不符')
    if (info.runtimeHash !== undefined) assert.equal(info.runtimeHash, runtime.runtimeHash, '运行摘要不符')
    if (runtime.dev) assert.equal(info.snapshotVersion, info.version, '快照版本与记录不符')
    else assert.equal(info.tag, versionTag(runtime.baseVersion), '标签与记录不符')
    assert.ok(Number.isFinite(Date.parse(info.builtAt)), '构建时间无效')
  }
  return { ...runtime, info, path }
}

export function archives(channel) {
  const dir = join(root, 'dist', channel)
  if (!existsSync(dir)) return []
  const paths = new Set()
  for (const file of readdirSync(dir)) {
    if (/\.(tgz|json)$/.test(file)) paths.add(join(dir, file.replace(/\.json$/, '.tgz')))
  }
  return [...paths].sort()
}

export function newest(builds) {
  return builds.reduce((a, b) => Date.parse(a.info.builtAt) > Date.parse(b.info.builtAt) ? a : b)
}
