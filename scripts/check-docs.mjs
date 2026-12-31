import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { localLinks } from './doc-links.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const top = ['AGENTS.md', 'README.md', 'CHANGELOG.md']
const entryPoints = ['README.md', 'docs/VISION.md', 'docs/STATUS.md', 'docs/decisions/README.md', 'evals/README.md']
const limits = {
  'AGENTS.md': 1200, 'README.md': 2500, 'docs/VISION.md': 2500,
  'docs/STATUS.md': 1500, 'docs/ARCHITECTURE.md': 2500,
}

function worktree() {
  function markdown(dir) {
    return readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry => {
      const path = `${dir}/${entry.name}`
      if (entry.isDirectory()) return markdown(path)
      return entry.isFile() && path.endsWith('.md') ? [path] : []
    })
  }
  return {
    paths: [...top, ...markdown('docs'), ...markdown('evals')],
    read: path => readFileSync(join(root, path), 'utf8'),
    has: path => lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile(),
  }
}

// Honor Git’s selected index, including an alternate GIT_INDEX_FILE for partial commits.
// Read blobs by ID: edits, unstaged deletions and untracked link targets must not leak in.
function staged() {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  const files = new Map()
  for (const entry of git('ls-files', '--stage', '-z').split('\0')) {
    if (!entry) continue
    const tab = entry.indexOf('\t')
    const [mode, oid, stage] = entry.slice(0, tab).split(' ')
    const path = entry.slice(tab + 1)
    if (stage !== '0') throw new Error(`文件冲突尚未解决：${path}`)
    if (mode.startsWith('100')) files.set(path, oid)
  }
  return {
    paths: [...files.keys()].filter(path => top.includes(path) || /^(docs|evals)\/.*\.md$/.test(path)),
    read: path => git('cat-file', 'blob', files.get(path)),
    has: path => files.has(path),
  }
}

function checkDecisions(docs, links, fail) {
  const decisions = new Set([...docs.keys()].filter(p => /^docs\/decisions\/(?:.*\/)?D\d+-.+\.md$/.test(p)))
  if (!decisions.size) fail('docs/decisions/ 未找到设计决策')
  const indexed = new Set()
  for (const [path, targets] of links) {
    if (!/^docs\/decisions\/(?:.*\/)?README\.md$/.test(path)) continue
    const entries = [...targets].filter(target => decisions.has(target))
    if (entries.length > 30) fail(`${path} 索引包含 ${entries.length} 条决策，上限 30 条，请拆分子索引`)
    for (const entry of entries) indexed.add(entry)
  }
  const ids = new Map()
  const successors = new Map()
  for (const path of decisions) {
    const id = posix.basename(path).split('-')[0]
    const body = docs.get(path)
    if (!/^D\d{3,}$/.test(id) || !body.startsWith(`# ${id}｜`)) fail(`${path}:1 决策编号或标题不正确：${id}`)
    if (ids.has(id)) fail(`${path} 编号 ${id} 与 ${ids.get(id)} 重复`)
    ids.set(id, path)
    const state = body.match(/^状态：(已采用|已替代)$/m)?.[1]
    if (!state) fail(`${path} 缺少有效的决策状态`)
    if (indexed.has(path) !== (state === '已采用')) fail(`${path} 状态与有效决策索引不符`)
    if (state !== '已替代') continue
    const ref = body.match(/^替代者：\[[^\]]+\]\(([^)]+)\)/m)?.[1]
    const next = ref && posix.join(posix.dirname(path), ref)
    if (!decisions.has(next) || !links.get(next).has(path)) fail(`${path} 缺少有效的替代者或回链`)
    else successors.set(path, next)
  }
  for (const start of successors.keys()) {
    const seen = new Set()
    let current = start
    while (successors.has(current) && !seen.has(current)) {
      seen.add(current)
      current = successors.get(current)
    }
    if (seen.has(current)) fail(`${start} 替代关系成环：${current}`)
    else if (!indexed.has(current)) fail(`${start} 替代链没有指向有效决策`)
  }
}

function check(source) {
  const errors = []
  const fail = message => errors.push(message)
  const docs = new Map()
  const links = new Map()
  for (const path of source.paths) {
    const body = source.read(path)
    docs.set(path, body)
    const targets = new Set()
    for (const { target, line } of localLinks(path, body)) {
      targets.add(target)
      if (!source.has(target)) fail(`${path}:${line} 链接目标不存在：${target}`)
    }
    links.set(path, targets)
    const limit = limits[path] ?? (path.startsWith('docs/decisions/') ? 1000 : undefined)
    const count = (body.match(/\p{Script=Han}/gu) ?? []).length
    if (limit !== undefined && count > limit) fail(`${path} 共 ${count} 汉字，上限 ${limit}，请精简或拆分`)
  }
  for (const path of top) if (!docs.has(path)) fail(`缺少必需文档：${path}`)
  const entries = links.get('AGENTS.md')
  const required = docs.has('docs/ARCHITECTURE.md') ? [...entryPoints, 'docs/ARCHITECTURE.md'] : entryPoints
  for (const path of required) {
    if (!entries?.has(path)) fail(`AGENTS.md 缺少维护入口：${path}`)
  }
  const versions = docs.get('CHANGELOG.md')?.match(/^## v/gm)?.length ?? 0
  if (versions > 10) fail(`CHANGELOG.md 包含 ${versions} 个版本，上限 10 个，请归档早期记录`)
  checkDecisions(docs, links, fail)
  if (errors.length) throw new Error(errors.join('\n'))
  return docs.size
}

const args = process.argv.slice(2)
try {
  if (args.length && (args.length !== 1 || args[0] !== '--staged')) {
    throw new Error('用法：npm run check:docs [-- --staged]')
  }
  const count = check(args.length ? staged() : worktree())
  console.log(`文档检查通过（${args.length ? '暂存区' : '工作区'}，${count} 份）`)
} catch (error) {
  console.error(`文档检查失败：\n${error.message}`)
  process.exitCode = 1
}
