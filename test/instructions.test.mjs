import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)))

test('DSH discovers only the appropriate project instructions', {
  skip: !process.env.DSH_INSTALL_DIR && 'set DSH_INSTALL_DIR to check actual DSH loading',
}, async t => {
  const parent = realpathSync(tmpdir())
  const dir = mkdtempSync(join(parent, 'team-instructions-'))
  t.after(() => {
    assert.equal(dirname(realpathSync(dir)), parent)
    assert.match(basename(dir), /^team-instructions-[a-zA-Z0-9]+$/)
    rmSync(dir, { recursive: true })
  })
  const cli = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const { loadBaselineInstructions } = await import(pathToFileURL(cli.resolve('@deepseek-ai/dsh-agent-instructions')).href)
  const load = cwd => loadBaselineInstructions({ cwd, maxBytes: 65536,
    dshHome: join(dir, 'empty-home'), agentsHome: join(dir, 'empty-agents') })
  const instructions = readFileSync(join(root, 'AGENTS.md'), 'utf8').trim()
  for (const cwd of [root, join(root, 'prompts')]) {
    const result = await load(cwd)
    assert.ok(result.text.includes(instructions))
    assert.deepEqual(result.truncated, [])
  }
  assert.equal(await load(dir), undefined, 'an unrelated empty directory must not load project instructions')
})
