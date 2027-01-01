import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { localeFiles, name, patch, policy, prompt, protocol, root, suppress } from '../scripts/runtime.mjs'

const read = path => readFileSync(path, 'utf8')
const save = (file, data) => writeFileSync(file, JSON.stringify(data))

function fixture(t, withTags = false) {
  const parent = realpathSync(tmpdir())
  const dir = mkdtempSync(join(parent, 'team-runtime-'))
  t.after(() => {
    assert.equal(realpathSync(dir), dir)
    assert.equal(dirname(dir), parent)
    rmSync(dir, { recursive: true })
  })
  const cwd = join(dir, '隔离 工作区')
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(DSH_|GIT_)/.test(key)))
  if (withTags) {
    const clone = spawnSync('git', ['clone', '--quiet', '--local', '--no-hardlinks', '--no-checkout', root, cwd],
      { env, encoding: 'utf8' })
    assert.equal(clone.status, 0, clone.stderr)
  }
  const file = path => join(cwd, path)
  for (const path of ['package.json', 'README.md', 'CHANGELOG.md', ...localeFiles, patch, policy, suppress, prompt, protocol,
    'scripts/runtime.mjs', 'scripts/artifacts.mjs', 'scripts/pack.mjs', 'scripts/doctor.mjs', 'scripts/diff-runtime.mjs']) {
    cpSync(join(root, path), file(path))
  }
  function run(script, args = [], status = 0) {
    const result = spawnSync(process.execPath, [`scripts/${script}.mjs`, ...args], { cwd, env, encoding: 'utf8' })
    assert.equal(result.status, status, result.stderr + result.stdout)
    return result.stdout + result.stderr
  }
  function pack() {
    const output = run('pack', ['dev'])
    const archive = output.match(/^安装路径：(.+)$/m)[1]
    const record = output.match(/^构建记录：(.+)$/m)[1]
    const info = JSON.parse(read(record))
    return { archive, record, info }
  }
  const diff = (args, status) => run('diff-runtime', args, status)
  return { cwd, env, file, run, pack, diff }
}

test('a plain npm tarball is comparable without a sidecar, not a recorded release', t => {
  const { cwd, file, diff, env } = fixture(t)
  const result = spawnSync('npm', ['pack', '--ignore-scripts', '--offline', '--json'], { cwd, env, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const [raw] = JSON.parse(result.stdout)
  const output = diff([file(raw.filename), 'worktree', '--exit-code'])
  assert.match(output, /源码包，未生成版本指纹/)
  assert.match(output, /运行内容一致/)
})

test('changing just the card refreshes its snapshot, not the runtime or its comparison', t => {
  const { file, pack, diff, run } = fixture(t)
  const first = pack()
  const zh = file('locale/zh.json')
  const data = JSON.parse(read(zh))
  data.meta.description += ' 描述更新。'
  save(zh, data)
  const next = pack()
  assert.notEqual(first.info.contentHash, next.info.contentHash)
  assert.equal(first.info.runtimeHash, next.info.runtimeHash)
  assert.match(diff([first.archive, next.archive, '--exit-code']), /运行内容一致/)
  assert.equal(pack().archive, next.archive)
  data.meta.title = ' '
  save(zh, data)
  assert.match(run('pack', ['dev'], 1), /zh[.]json: meta[.]title/)
})

test('build versions stay distinct but promotion and documentation do not change the runtime comparison', t => {
  const { file, diff, pack } = fixture(t)
  const a = pack()
  const old = { ...a.info }
  delete old.runtimeHash // legacy sidecars carry only contentHash and integrity
  save(a.record, old)
  const saved = read(a.record)
  const manifest = JSON.parse(read(file('package.json')))
  manifest.version = '1.2.3'
  manifest.scripts.test = 'node --version'
  save(file('package.json'), manifest)
  appendFileSync(file('README.md'), '仅维护说明')
  const b = pack()
  assert.notEqual(a.info.contentHash, b.info.contentHash)
  assert.equal(a.info.runtimeHash, b.info.runtimeHash)
  assert.match(diff([a.archive, b.archive, '--exit-code']), /运行内容一致/)
  assert.match(diff(['h' + a.info.contentHash.slice(0, 12), '.']), /运行内容一致/)
  assert.equal(read(a.record), saved)
})

test('the comparison includes manifest runtime changes and skips only non-runtime metadata', t => {
  const { file, diff, pack } = fixture(t)
  pack()
  const path = file('package.json')
  const manifest = JSON.parse(read(path))
  save(path, { author: 'maintainer', ...Object.fromEntries(Object.entries(manifest).reverse()) })
  assert.match(diff(['--exit-code']), /运行内容一致/)
  save(path, { ...manifest, engines: { dsh: '>=1.0.0' } })
  const result = diff(['--exit-code'], 1)
  assert.match(result, /包运行配置：修改/)
  assert.match(result, /\+.*"dsh": ">=1.0.0"/)
})

test('doctor and diff find a stable local release, including its exact Git tag', {
  skip: spawnSync('git', ['show-ref', '--verify', '--quiet', 'refs/tags/v0.0.1-alpha.6'], { cwd: root }).status !== 0,
}, t => {
  const { run, diff } = fixture(t, true)
  const tag = 'v0.0.1-alpha.6'
  run('pack', ['release', tag])
  assert.match(diff([tag, 'release', '--exit-code']), /运行内容一致/)
  assert.match(run('doctor'), /固定包：1\/1 份校验通过.*v0[.]0[.]1-alpha[.]6/)
})

test('raw diff shows each uncommitted runtime edit but never synthetic dev-only identities', t => {
  const { file, diff, run, pack } = fixture(t)
  const a = pack()
  appendFileSync(file(prompt), '\n改动协调者\n')
  appendFileSync(file(protocol), '\n改动成员\n')
  writeFileSync(file(patch), read(file(patch)).replace('readImage: true', 'readImage: false'))
  appendFileSync(file(policy), '\n// 独立的插件变更\n')
  appendFileSync(file(suppress), '\n// 独立的提示段变更\n')
  const changed = diff(['--exit-code'], 1)
  for (const text of ['协调者提示词：修改', 'Worker 协议：修改', '预设与工具配置：修改', '+改动协调者', '+改动成员', 'readImage: false']) {
    assert.ok(changed.includes(text), changed)
  }
  assert.match(changed, /PTC 工具白名单插件：修改/)
  assert.match(changed, /工具提示段屏蔽插件：修改/)
  assert.ok(changed.includes('+// 独立的提示段变更'))
  assert.ok(changed.includes('+// 独立的插件变更'))
  assert.doesNotMatch(changed, /preset-team-dev|团队模式（开发版）|dsh-team-agent-preset-dev\/(prompts|plugins)/)
  assert.match(run('doctor'), /尚无匹配快照/)
  const b = pack()
  assert.doesNotMatch(diff([a.archive, b.archive, '--stat']), /diff --git/)
  assert.match(diff([a.archive, b.archive]), /\+改动成员/)
  assert.match(diff([]), /运行内容一致/)
})

test('runtime comparisons keep each snapshot’s original allowlist path and checksum', t => {
  const { file, pack, diff, run } = fixture(t)
  const current = pack()
  const original = read(current.record)
  const oldPath = 'plugins/team-ptc.mjs'
  cpSync(file(policy), file(oldPath))
  for (const path of ['package.json', patch]) {
    writeFileSync(file(path), read(file(path)).replace(policy, oldPath))
  }
  const previous = pack()
  assert.notEqual(previous.info.contentHash, current.info.contentHash)
  assert.match(diff([previous.archive, '.', '--exit-code']), /运行内容一致/)
  const report = diff([previous.archive, current.archive, '--stat'])
  assert.match(report, /PTC 工具白名单插件：新增/)
  assert.match(report, /PTC 工具白名单插件（旧路径）：移除/)
  assert.match(run('doctor'), /开发快照：2\/2 份校验通过/)
  assert.equal(read(current.record), original)
})

test('damaged and mismatched archives fail without rewriting the original files', t => {
  const { file, diff, run, pack } = fixture(t)
  assert.match(diff(['main'], 2), /无效的版本标签/)
  assert.match(diff(['dev'], 2), /未找到/)
  const a = pack()
  const copy = file('单独复制的 快照.tgz')
  cpSync(a.archive, copy)
  assert.match(diff([copy]), /无构建记录/)
  save(a.record, { ...a.info, runtimeHash: 'wrong' })
  assert.match(diff([a.archive], 2), /运行摘要不符/)
  writeFileSync(a.archive, 'broken')
  assert.match(diff([a.archive], 2), /完整性检查失败/)
  assert.match(run('doctor', [], 1), /完整性检查失败/)
  assert.equal(read(a.archive), 'broken')
})

test('doctor distinguishes an unknown Host, a profile link and a missing selected bundle', t => {
  const { cwd, env, file, run } = fixture(t)
  const offline = run('doctor')
  assert.match(offline, /安装状态未知/)
  assert.match(offline, /开发快照：尚未生成/)
  const profile = env.DSH_PROFILE_DIR = file('test-profile')
  const modules = join(profile, 'node_modules')
  mkdirSync(dirname(join(modules, name)), { recursive: true })
  const manifest = join(profile, 'package.json')
  const data = { dsh: { profile: { bundles: [name] } }, dependencies: { [name]: 'link:..' }, testSecret: 'PRIVATE' }
  save(manifest, data)
  assert.match(run('doctor', [], 1), /清单有声明，但未找到/)
  symlinkSync(cwd, join(modules, name), 'junction')
  const linked = run('doctor')
  assert.match(linked, /team：清单已选用/)
  assert.match(linked, /目录链接指向当前工作区/)
  assert.match(linked, /会话实际生效版本.*未知/)
  assert.doesNotMatch(linked, /PRIVATE/)
  assert.deepEqual(JSON.parse(read(manifest)), data)
})
