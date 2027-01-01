import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { archives, newest, readArchive } from './artifacts.mjs'
import { legacy, legacyPolicy, name, patch, policy, prompt, protocol, readRuntime, source, suppress, unbuilt, versionTag } from './runtime.mjs'

const help = [
  '用法：npm run diff:runtime -- [左侧] [右侧] [--stat] [--exit-code]',
  '默认 dev → worktree。可选：worktree（或 .）、本地版本标签 v…、.tgz 路径、',
  'dev / release（按构建时间取最近一次）、开发快照的 8 至 12 位构建摘要（可带 h）。',
  '--stat 只看摘要；--exit-code 有差异时返回 1。输入或校验失败返回 2。',
].join('\n')

function input(spec) {
  if (spec.endsWith('.tgz')) return readArchive(resolve(spec))
  if (spec === 'dev' || spec === 'release') {
    const paths = archives(spec)
    if (!paths.length) throw new Error(`未找到 ${spec} 产物，请指定标签或压缩包路径`)
    return newest(paths.map(file => readArchive(file, spec)))
  }
  if (/^h?[0-9a-f]{8,12}$/.test(spec)) {
    const prefix = spec.replace(/^h/, '')
    const paths = archives('dev').filter(p => basename(p).includes(`-h${prefix}`))
    if (paths.length !== 1) throw new Error(`${spec} 匹配到 ${paths.length} 个开发包，请指定唯一的 .tgz 路径`)
    const build = readArchive(paths[0], 'dev')
    if (!build.contentHash.startsWith(prefix)) throw new Error('文件名与快照摘要不符')
    return build
  }
  const tag = spec === 'worktree' || spec === '.' ? undefined : spec
  return { ...readRuntime(source(tag).read, { tag, expectedName: name }), tag }
}

function describe(item) {
  const label = item.path ? basename(item.path) : item.tag ? 'Git 标签' : '工作区'
  const origin = item.path && item.fingerprint === unbuilt ? '（源码包，未生成版本指纹）'
    : item.path && !item.info ? '（无构建记录，未核对完整性）' : ''
  return `${label}${origin}  ${versionTag(item.manifest.version)}  运行摘要 ${item.runtimeHash.slice(0, 12)}`
}

function unifiedDiff(left, right) {
  const parent = realpathSync(tmpdir())
  const dir = mkdtempSync(join(parent, 'team-diff-'))
  try {
    for (const [side, files] of [['a', left], ['b', right]]) {
      for (const [file, text] of Object.entries(files)) {
        const path = join(dir, side, file)
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, text)
      }
    }
    const result = spawnSync('git', ['diff', '--no-index', '--no-color', '--no-prefix', '--no-ext-diff',
      '--no-textconv', '--text', '--', 'a', 'b'], { cwd: dir, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    if (result.error) throw result.error
    if (result.status !== 1) throw new Error(result.stderr.trim() || '未能输出文本差异')
    process.stdout.write(result.stdout)
  } finally {
    if (realpathSync(dir) !== dir || dirname(dir) !== parent) throw new Error('临时目录异常')
    rmSync(dir, { recursive: true })
  }
}

function main(args) {
  if (args.includes('--help')) return console.log(help)
  const specs = args.filter(arg => !['--stat', '--exit-code'].includes(arg))
  if (specs.length > 2 || specs.some(s => !s || s.startsWith('-'))) throw new Error(help)
  const a = input(specs[0] ?? 'dev')
  const b = input(specs[1] ?? 'worktree')
  console.log(`左：${describe(a)}\n右：${describe(b)}`)
  const labels = {
    [prompt]: '协调者提示词', [legacy]: '旧版协调者提示词', [protocol]: 'Worker 协议',
    [patch]: '预设与工具配置', [policy]: 'PTC 工具白名单插件',
    [legacyPolicy]: 'PTC 工具白名单插件（旧路径）', [suppress]: '工具提示段屏蔽插件',
    'package.json': '包运行配置',
  }
  for (const [file, label] of Object.entries(labels)) {
    const x = a.comparable[file]
    const y = b.comparable[file]
    if (x === undefined && y === undefined) continue
    const result = x === y ? '相同' : x === undefined ? '新增' : y === undefined ? '移除' : '修改'
    console.log(`  ${label}：${result}`)
  }
  const same = a.runtimeHash === b.runtimeHash
  console.log(`运行内容${same ? '一致' : '有差异'}（已排除版本号、会话指纹、开发通道身份和维护资料）`)
  if (!same && !args.includes('--stat')) unifiedDiff(a.comparable, b.comparable)
  if (!same && args.includes('--exit-code')) process.exitCode = 1
}

try {
  main(process.argv.slice(2))
} catch (error) {
  console.error(`比较失败：${error.message}`)
  process.exitCode = 2
}
