import { execFileSync } from 'node:child_process'
import { accessSync, constants, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('../', import.meta.url))
const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const hooks = '.githooks'

accessSync(join(cwd, hooks, 'pre-commit'), constants.X_OK)
const current = git('config', '--default', '', '--get', 'core.hooksPath')
const dir = git('rev-parse', '--path-format=absolute', '--git-path', 'hooks')
if (current === hooks) {
  console.log('本仓库已启用文档提交检查')
} else if (current || (existsSync(dir) && readdirSync(dir).some(file => !file.endsWith('.sample')))) {
  console.error(`已存在钩子或自定义路径，未修改 Git 配置。请手动将 ${hooks}/pre-commit 接入 ${dir}`)
  process.exitCode = 1
} else {
  git('config', '--local', 'core.hooksPath', hooks)
  console.log('已为当前仓库启用文档提交检查')
}
