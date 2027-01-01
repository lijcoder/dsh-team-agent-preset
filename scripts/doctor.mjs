import { execFileSync } from 'node:child_process'
import { accessSync, constants, existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, resolve } from 'node:path'
import { archives, newest, readArchive } from './artifacts.mjs'
import { directoryReader, git, name, readRuntime, root, source, unbuilt, versionTag } from './runtime.mjs'

const line = text => console.log(`  ${text}`)
const short = hash => hash.slice(0, 12)
function problem(text) {
  line(`[错误] ${text}`)
  process.exitCode = 1
}

function version(command) {
  try {
    const output = execFileSync(command, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return output.split('\n')[0].split(' - libarchive')[0].trim()
  } catch {
    problem(`${command} 不可用，请检查 PATH`)
    return '未知'
  }
}

function checkHost() {
  console.log('开发环境')
  line(`Node.js ${process.version} · npm ${version('npm')} · ${version('git')} · ${version('tar')}`)
  try {
    const hook = resolve(root, git('rev-parse', '--git-path', 'hooks/pre-commit').trim())
    accessSync(hook, constants.X_OK)
    line(realpathSync(hook) === join(root, '.githooks/pre-commit')
      ? '文档门禁：已启用' : '文档门禁：使用其他钩子，请核对是否已接入')
  } catch {
    line('文档门禁：未确认启用；在 Git 仓库中用 npm run hooks:install 配置')
  }
  if (!process.env.DSH_INSTALL_DIR) {
    line('DSH CLI：未知，未设置 DSH_INSTALL_DIR，无法执行完整宿主回归')
    return
  }
  const anchor = resolve(process.env.DSH_INSTALL_DIR, 'package.json')
  try {
    const pkg = JSON.parse(readFileSync(anchor, 'utf8'))
    if (pkg.name !== '@deepseek-ai/dsh' || !pkg.version) throw new Error()
    const cli = createRequire(anchor)
    const modules = ['@deepseek-ai/dsh-app-boot', '@deepseek-ai/cordis-plugin-loader', '@deepseek-ai/dsh-agent-preset',
      '@deepseek-ai/dsh-tool-registry-ptc', '@deepseek-ai/schemastery']
    const missing = modules.filter(mod => {
      try { cli.resolve(mod); return false } catch { return true }
    })
    line(`DSH CLI：${pkg.version}（本地清单）`)
    if (missing.length) problem(`宿主依赖无法解析：${missing.join('、')}`)
    else line('宿主关键模块可解析；离线兼容性回归请运行 npm run check')
    return anchor
  } catch {
    problem('DSH_INSTALL_DIR 无法确认是 DSH CLI 包目录')
  }
}

function workspace() {
  console.log('当前源码')
  const { read, gitCommit, dirty } = source()
  const status = dirty === null ? '状态未知' : dirty ? '有未提交改动' : '干净'
  line(`Git：${gitCommit?.slice(0, 10) ?? '提交未知'} · ${status}`)
  try {
    const local = readRuntime(read, { expectedName: name })
    line(`基础版本 ${versionTag(local.baseVersion)} · Worker 协议 ${local.workerVersion ?? '旧版无独立协议'}`)
    line(`构建摘要 ${short(local.contentHash)} · 运行摘要 ${short(local.runtimeHash)}`)
    return local
  } catch (error) {
    problem(`工作区：${error.message}`)
  }
}

function compare(item, local) {
  if (!local) return '未与源码比较'
  return item.runtimeHash === local.runtimeHash ? '与源码一致' : '与源码不同'
}

function builds(channel, local) {
  const dev = channel === 'dev'
  const label = dev ? '开发快照' : '固定包'
  const verified = []
  const paths = archives(channel)
  for (const path of paths) {
    try {
      const item = readArchive(path, channel)
      verified.push(item)
    } catch (error) {
      problem(`${basename(path)}：${error.message}`)
    }
  }
  if (!verified.length) {
    line(`${label}：${paths.length ? '无可核实的产物' : '尚未生成'}`)
    return
  }
  const latest = newest(verified)
  line(`${label}：${verified.length}/${paths.length} 份校验通过 · 最新有效版本 ${versionTag(latest.manifest.version)}`)
  line(`  运行摘要 ${short(latest.runtimeHash)} · ${compare(latest, local)}`)
  line(`  会话指纹：${latest.fingerprint ?? '该归档未提供'}`)
  if (dev && local && latest.contentHash !== local.contentHash) {
    const match = verified.find(item => item.contentHash === local.contentHash)
    line(match ? `  匹配已有快照 ${versionTag(match.manifest.version)}` : '  当前源码尚无匹配快照，可运行 npm run pack:dev')
  }
  if (!dev) {
    let tag
    try {
      tag = source(latest.info.tag)
    } catch {
      line(`  本地标签 ${latest.info.tag} 不可用，未核对提交`)
    }
    if (tag) {
      const expected = readRuntime(tag.read, { tag: latest.info.tag, expectedName: name })
      if (tag.gitCommit !== latest.info.gitCommit || expected.contentHash !== latest.contentHash) {
        problem(`${latest.info.tag} 指向的提交或运行文件与固定包不符`)
      }
    }
  }
  return latest
}

// Mirror DSH’s lookup order without importing the Host or executing a bundle.
function packageDirectory(anchors, packageName) {
  for (const anchor of anchors) {
    for (const dir of createRequire(anchor).resolve.paths(packageName) ?? []) {
      const candidate = join(dir, packageName)
      if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate)
    }
  }
}

function profile(installAnchor, local, latest) {
  console.log('DSH 安装证据（只读磁盘）')
  if (!process.env.DSH_PROFILE_DIR) {
    line('team / team-dev：安装状态未知，未设置 DSH_PROFILE_DIR')
    return
  }
  const profileAnchor = resolve(process.env.DSH_PROFILE_DIR, 'package.json')
  let manifest
  try {
    manifest = JSON.parse(readFileSync(profileAnchor, 'utf8'))
    if (!Array.isArray(manifest.dsh?.profile?.bundles)) throw new Error()
  } catch {
    problem('无法读取 DSH_PROFILE_DIR 的组合包清单；安装状态未知')
    return
  }
  if (!installAnchor) line('缺少有效的 CLI 目录，仅核对 profile 一侧的磁盘文件')
  for (const [id, pkg] of [['team', name], ['team-dev', `${name}-dev`]]) {
    const selected = manifest.dsh.profile.bundles.includes(pkg)
    const spec = manifest.dependencies?.[pkg]
    try {
      const dir = packageDirectory([installAnchor, profileAnchor].filter(Boolean), pkg)
      if (!dir) {
        if (selected || spec) problem(`${id}：清单有声明，但未找到对应的包文件`)
        else line(`${id}：清单未选用，未找到本地包`)
        continue
      }
      const item = readRuntime(directoryReader(dir), { expectedName: pkg })
      line(`${id}：${selected ? '清单已选用' : '清单未选用'} · ${versionTag(item.manifest.version)} · 运行摘要 ${short(item.runtimeHash)} · ${compare(item, local)}`)
      line(`  会话指纹：${item.fingerprint === unbuilt ? '未打包，不标发布版本' : item.fingerprint ?? '此包未提供'}`)
      if (dir === root) line('  目录链接指向当前工作区，不是固定安装；日常使用建议改装固定包')
      else if (spec?.startsWith('link:')) line('  依赖声明为目录链接，不是固定归档')
      else if (/\.(?:tgz|tar\.gz)$/.test(spec)) line('  依赖声明为压缩包')
      if (!item.snapshotMatches) problem(`${id}：磁盘内容与快照版本摘要不符`)
      const build = latest[id]
      if (build && item.runtimeHash !== build.runtimeHash) line(`  与最近构建的 ${id} 运行内容不同`)
    } catch (error) {
      problem(`${id}：无法验证本地包（${error.message.split('\n')[0]}）`)
    }
  }
}

function main() {
  if (process.argv[2] === '--help') return console.log('用法：npm run doctor（只读诊断，不安装或修复）')
  if (process.argv.length > 2) throw new Error('用法：npm run doctor')
  const anchor = checkHost()
  const local = workspace()
  console.log('本地归档（按首次构建时间）')
  const latest = { team: builds('release', local), 'team-dev': builds('dev', local) }
  profile(anchor, local, latest)
  line('会话实际生效版本、任务板与工具可用性：未知，需在目标新会话核实')
}

try {
  main()
} catch (error) {
  problem(error.message)
}
