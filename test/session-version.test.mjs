import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { root, unbuilt } from '../scripts/runtime.mjs'

const header = { type: 'session', version: 4, isSeeded: false, agentPreset: 'team' }
const mark = '[Team Preset] preset=team version=v90.0.1 channel=release build=aaaaaaaaaaaa runtime=bbbbbbbbbbbb workerProtocol=v1'
const other = mark.replace('90.0.1', '90.0.2').replace('aaaaaaaaaaaa', 'cccccccccccc')
const persona = { name: 'deployment:persona-prefix', state: 'active', contentIndex: 1, noticeIndex: [0], order: 0 }
const inherited = { type: 'session/end-seed', data: { inherited: true } }

function system(text, sections = [persona], reset = false) {
  const content = [other, text].map(text => ({ type: 'text', text }))
  const message = { role: 'system', content, source: { kind: 'system-prompt', sections, reset } }
  return { type: 'system/message', data: { message } }
}

function log(events, meta = {}) {
  return [{ ...header, ...meta }, ...events.map((e, seq) => ({ seq, ...e }))]
    .map(e => JSON.stringify(e)).join('\n') + '\n'
}

function check(input, path = '-', status = 0) {
  const result = spawnSync(process.execPath, [join(root, 'scripts/session-version.mjs'), path], { input, encoding: 'utf8' })
  assert.equal(result.status, status, result.stderr)
  assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE/)
  return (result.stdout + result.stderr).trim()
}

test('only attributed system persona blocks count; unrelated deltas, notices and compaction do not switch versions', () => {
  const rows = check(log([system('旧版'), system(mark + '\n\nPRIVATE'),
    { type: 'user/message', data: { content: other } }, { type: 'tool/result', data: { text: other } },
    system(other, [{ ...persona, name: 'some:other' }]), { type: 'compaction/summary' }, system('', []),
    system(mark, [persona], true), { type: 'session/end-seed', data: {} }, system(other),
    system('撤销', [{ name: persona.name, state: 'retired' }]), system(other), system('', [], true),
  ])).split('\n')
  assert.deepEqual(rows.map(row => row.split(' ')[0]), ['#0', '#1', '#9', '#10', '#11', '#12'])
  assert.match(rows[0], /未知/)
  assert.ok(rows[1].includes(mark))
  assert.match(rows[1], /未核对/)
  assert.ok(rows[2].includes(other))
  assert.match(rows[3], /未知/)
  assert.match(rows[5], /未知/)
})

test('a fork does not claim its ancestors’ fingerprints and unbuilt or mismatched records remain unknown', () => {
  const fork = [system(mark), inherited, system(other), inherited]
  assert.match(check(log(fork, { isSeeded: true })), /^未知/)
  assert.match(check(log([...fork, system(unbuilt)], { isSeeded: true })), /^#4 未知（源码/)
  assert.match(check(log([{ type: 'agent-preset/selected', data: { agentPreset: 'ptc' } }, system(mark)])), /未知（预设与指纹冲突/)
  for (const text of ['PRIVATE ' + mark, mark + ' PRIVATE', mark.replace('release', 'dev'), mark.replace('team ', 'team-dev ')]) {
    assert.match(check(log([system(text)])), /^#0 未知/)
  }
})

test('incomplete, unordered and mixed logs fail without printing conversation contents', () => {
  for (const input of ['PRIVATE', log([],{ version: 3 }), log([system(mark)], { isSeeded: true }),
    log([{ seq: 9, type: 'system/message' }]), log([system(mark)]) + log([])]) {
    assert.match(check(input, '-', 1), /^会话版本检查失败/)
  }
})

test('plain JSONL and the root of a DSH export ZIP yield the same evidence, excluding child and file entries', {
  skip: ['zip', 'unzip'].some(bin => spawnSync(bin, ['-v']).error) && 'zip and unzip required for the export test',
}, t => {
  const parent = realpathSync(tmpdir())
  const cwd = mkdtempSync(join(parent, 'team-session-log-'))
  t.after(() => {
    assert.equal(dirname(realpathSync(cwd)), parent)
    rmSync(cwd, { recursive: true })
  })
  const file = 'session.v4.jsonl'
  const zip = join(cwd, '测试 会话.zip')
  const nested = 'subagents/worker/' + file
  mkdirSync(join(cwd, 'subagents/worker'), { recursive: true })
  writeFileSync(join(cwd, file), log([system(mark)]))
  writeFileSync(join(cwd, nested), log([system(other)]))
  writeFileSync(join(cwd, 'attachment.txt'), 'PRIVATE')
  execFileSync('zip', ['-q', zip, file, nested, 'attachment.txt'], { cwd })
  const evidence = check(undefined, zip)
  assert.ok(evidence.includes(mark))
  assert.equal(evidence, check(undefined, join(cwd, file)))
})
