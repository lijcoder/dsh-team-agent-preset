import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))

// Test the tool with synthetic documents, never stage or change the source repository.
function fixture(t) {
  const cwd = mkdtempSync(join(realpathSync(tmpdir()), 'team-docs-'))
  t.after(() => {
    assert.equal(realpathSync(cwd), cwd)
    rmSync(cwd, { recursive: true })
  })
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  env.GIT_CONFIG_GLOBAL = join(cwd, 'empty-config')
  env.GIT_CONFIG_NOSYSTEM = '1'
  function run(command, args, error) {
    const result = spawnSync(command, args, { cwd, env, encoding: 'utf8' })
    if (error) {
      assert.notEqual(result.status, 0)
      for (const pattern of [error].flat()) assert.match(result.stderr, pattern)
    } else assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  function write(file, body) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true })
    writeFileSync(join(cwd, file), body)
  }
  for (const path of ['scripts/check-docs.mjs', 'scripts/doc-links.mjs', 'scripts/install-hooks.mjs', '.githooks/pre-commit']) {
    cpSync(join(root, path), join(cwd, path))
  }
  const pages = ['README.md', 'docs/STATUS.md', 'docs/VISION.md', 'docs/ARCHITECTURE.md', 'evals/README.md']
  for (const page of pages) write(page, '说明')
  write('AGENTS.md', [...pages, 'docs/decisions/README.md'].map(path => `[page](${path})`).join('\n'))
  write('CHANGELOG.md', '## v1')
  write('docs/decisions/README.md', '[D001](D001-demo.md)')
  write('docs/decisions/D001-demo.md', '# D001｜示意\n状态：已采用')
  const git = (...args) => run('git', args)
  const node = (script, error) => run(process.execPath, [`scripts/${script}.mjs`], error)
  const hook = error => run('git', ['hook', 'run', 'pre-commit'], error)
  return { write, node, git, hook }
}

test('the actual hook gates the selected index, not a repaired or broken working copy', t => {
  const { write, node, git, hook } = fixture(t)
  git('init', '-q')
  node('install-hooks')
  node('install-hooks')
  const page = 'docs/STATUS.md'
  write(page, '字'.repeat(1500))
  git('add', '.')
  write(page, '字'.repeat(1501))
  node('check-docs', /STATUS[.]md.*1501.*1500/)
  hook()
  git('add', page)
  write(page, '已修复但未暂存')
  node('check-docs')
  hook(/STATUS[.]md.*1501.*1500/)
  write(page, '[链接](新文件.md)')
  git('add', page)
  write('docs/新文件.md', '未跟踪')
  node('check-docs')
  hook(/STATUS[.]md:1.*新文件/)
  git('add', 'docs/新文件.md')
  hook()
})

test('document and archive limits are errors, not diagnostics', t => {
  const { write, node } = fixture(t)
  write('docs/ARCHITECTURE.md', '文'.repeat(2501))
  write('CHANGELOG.md', '## v1\n'.repeat(11))
  const refs = []
  for (let n = 1; n <= 31; n++) {
    const id = `D${String(n).padStart(3, '0')}`
    write(`docs/decisions/${id}-demo.md`, `# ${id}｜示意\n状态：已采用`)
    refs.push(`[${id}](${id}-demo.md)`)
  }
  write('docs/decisions/README.md', refs.join('\n'))
  node('check-docs', [/ARCHITECTURE[.]md.*2501.*2500/, /CHANGELOG[.]md.*11.*10/, /31.*30/])
})

test('a replacement must point back and reach an active decision', t => {
  const { node, write } = fixture(t)
  write('docs/decisions/README.md', '[D002](D002-next.md)')
  write('docs/decisions/D001-demo.md', '# D001｜示意\n状态：已替代\n替代者：[D002](D002-next.md)')
  const next = 'docs/decisions/D002-next.md'
  write(next, '# D002｜新决策\n状态：已采用')
  node('check-docs', /D001-demo[.]md.*回链/)
  write(next, '# D002｜新决策\n状态：已采用\n替代：[D001](D001-demo.md)')
  node('check-docs')
  write('docs/decisions/README.md', '索引')
  write(next, '# D002｜新决策\n状态：已替代\n替代者：[D001](D001-demo.md)')
  node('check-docs', /替代关系成环/)
})

test('installation respects an existing hook configuration', t => {
  const { git, node } = fixture(t)
  git('init', '-q')
  git('config', '--local', 'core.hooksPath', 'already-configured')
  node('install-hooks', /未修改 Git 配置/)
  assert.equal(git('config', '--local', '--get', 'core.hooksPath'), 'already-configured')
})
