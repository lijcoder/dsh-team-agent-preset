import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { localLinks } from '../scripts/doc-links.mjs'
import { mount, profileLoader } from './profile.mjs'
import { localeFiles, readRuntime, unbuilt, versionTag } from '../scripts/runtime.mjs'
import { readArchive } from '../scripts/artifacts.mjs'

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)))
const stable = '@lijcoder/dsh-team-agent-preset'
const tag = 'v0.0.1-alpha.6'
const patch = 'presets/team.patch.yml'
const prompt = 'prompts/team.prompt.md'
const protocol = 'prompts/worker.protocol.md'
const read = path => readFileSync(path, 'utf8')
const policy = 'plugins/ptc-tool-allowlist.mjs'
const suppress = 'plugins/prompt-section-suppress.mjs'
const historicalInputs = ['package.json', 'README.md', 'CHANGELOG.md', patch, prompt, protocol]
const inputs = [...historicalInputs, policy, suppress, ...localeFiles]
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
const hasTag = spawnSync('git', ['show-ref', '--quiet', '--verify', `refs/tags/${tag}`], { cwd: root }).status === 0

function fixture(t, withTags = false) {
  const parent = realpathSync(tmpdir())
  const dir = mkdtempSync(join(parent, 'team-pack-test-'))
  t.after(() => {
    assert.equal(dirname(realpathSync(dir)), parent)
    assert.match(basename(dir), /^team-pack-test-[a-zA-Z0-9]+$/)
    rmSync(dir, { recursive: true })
  })
  const cwd = join(dir, 'profiles', '预设 开发')
  if (withTags) git('clone', '--quiet', '--local', '--no-hardlinks', '--no-checkout', root, cwd)
  for (const file of ['scripts/pack.mjs', 'scripts/runtime.mjs', 'scripts/artifacts.mjs', 'scripts/session-version.mjs', ...inputs]) {
    cpSync(join(root, file), join(cwd, file))
  }
  return cwd
}

function run(cwd, args, error) {
  const p = spawnSync(process.execPath, ['scripts/pack.mjs', ...args], { cwd, encoding: 'utf8' })
  if (error) {
    assert.equal(p.status, 1, p.stdout)
    assert.match(p.stderr, error)
    return
  }
  assert.equal(p.status, 0, p.stderr)
  const archive = p.stdout.match(/^安装路径：(.+\.tgz)$/m)[1]
  const record = p.stdout.match(/^构建记录：(.+\.json)$/m)[1]
  assert.equal(dirname(archive), join(cwd, 'dist', args[0]))
  assert.equal(record, archive.slice(0, -4) + '.json')
  const info = JSON.parse(read(record))
  const bytes = readFileSync(archive)
  assert.equal(info.channel, args[0])
  assert.equal(info.integrity, 'sha512-' + createHash('sha512').update(bytes).digest('base64'))
  assert.match(info.contentHash, /^[a-f0-9]{64}$/)
  assert.match(info.runtimeHash, /^[a-f0-9]{64}$/)
  return { archive, record, info, output: p.stdout }
}

function unpack(cwd, { archive, info }) {
  const dir = join(cwd, 'node_modules', info.name)
  mkdirSync(dir, { recursive: true })
  execFileSync('tar', ['-xzf', archive, '--strip-components=1', '-C', dir])
  const manifest = JSON.parse(read(join(dir, 'package.json')))
  assert.equal(manifest.name, info.name)
  assert.equal(manifest.version, info.version)
  return dir
}

test('the installed README is self-contained and the package excludes maintenance files', () => {
  const [pkg] = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--offline', '--dry-run', '--json'],
    { cwd: root, encoding: 'utf8' }))
  const files = new Set(pkg.files.map(file => file.path))
  assert.ok(files.has('README.md'))
  for (const { target } of localLinks('README.md', read(join(root, 'README.md')))) {
    assert.ok(files.has(target), `unpackaged README target: ${target}`)
  }
  assert.deepEqual([...files].filter(p => /^(?:AGENTS\.md$|(?:docs|test|evals|scripts|\.githooks)\/)/.test(p)), [])
})

test('DSH reads localized bundle cards for both channels without icons or internal plugin metadata', {
  skip: !process.env.DSH_INSTALL_DIR && 'set DSH_INSTALL_DIR to read real bundle metadata',
}, async t => {
  const cwd = fixture(t)
  const [pkg] = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--offline', '--json'], { cwd, encoding: 'utf8' }))
  const dev = run(cwd, ['dev'])
  const stableDir = unpack(cwd, { archive: join(cwd, pkg.filename), info: pkg })
  const devDir = unpack(cwd, dev)
  const cli = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const { readPluginMeta } = await import(pathToFileURL(cli.resolve('@deepseek-ai/dsh-app-boot')).href)
  const cases = [
    [stableDir, stable, { en: 'Team mode', zh: '团队模式' }],
    [devDir, `${stable}-dev`, { en: 'Team mode (Dev)', zh: '团队模式（开发版）' }],
  ]
  for (const [dir, name, title] of cases) {
    const url = pathToFileURL(join(dir, 'package.json')).href
    const meta = readPluginMeta(name, url)
    assert.equal(meta.error, undefined)
    assert.deepEqual(meta.title, title)
    assert.equal(meta.icon, undefined)
    for (const lang of ['en', 'zh']) {
      const source = JSON.parse(read(join(root, `locale/${lang}.json`)))
      assert.equal(meta.description[lang], source.meta.description)
    }
    for (const file of [policy, suppress]) assert.equal(readPluginMeta(`${name}/${file}`, url), undefined)
  }
})

test('a version and its Git tag share exactly one v; legacy package contents remain readable', () => {
  const raw = JSON.parse(read(join(root, 'package.json')))
  assert.match(raw.version, /^v\d/)
  const tagged = versionTag(raw.version)
  assert.equal(tagged, raw.version)
  const inspectVersion = (version, tag) => readRuntime(path => path === 'package.json'
    ? JSON.stringify({ ...raw, version }) : read(join(root, path)), { tag })
  const current = inspectVersion(raw.version, tagged)
  const legacy = inspectVersion(raw.version.slice(1), tagged)
  assert.equal(current.runtimeHash, legacy.runtimeHash)
  assert.equal(legacy.baseVersion, raw.version.slice(1))
  assert.throws(() => inspectVersion('v' + raw.version, tagged), /基础版本号无效/)
  assert.throws(() => inspectVersion(raw.version, 'v' + tagged), /标签/)
})

test('uncommitted runtime edits produce immutable snapshots; documentation and scripts reuse them', t => {
  const cwd = fixture(t)
  const original = inputs.map(f => read(join(cwd, f)))
  const first = run(cwd, ['dev'])
  const { info } = first
  assert.deepEqual(inputs.map(f => read(join(cwd, f))), original)
  assert.equal(info.name, `${stable}-dev`)
  assert.equal(info.baseVersion, JSON.parse(original[0]).version)
  assert.equal(info.snapshotVersion, info.version)
  assert.match(info.version, /^v\d+\.\d+\.\d+.*[.-]dev\.\d{14}\.h[a-f0-9]{12}$/)
  assert.ok(basename(first.archive).startsWith(`team-dev-${info.baseVersion}-h`))
  assert.ok(first.output.includes(`${info.name}@${info.version}`))
  assert.ok(info.version.endsWith(info.contentHash.slice(0, 12)))
  assert.equal(info.gitCommit, null)
  const saved = readFileSync(first.archive)
  appendFileSync(join(cwd, 'README.md'), '说明变化')
  const manifest = JSON.parse(original[0])
  manifest.scripts.test = 'node --version'
  writeFileSync(join(cwd, 'package.json'), JSON.stringify(manifest))
  const same = run(cwd, ['dev'])
  assert.match(same.output, /复用/)
  assert.deepEqual(same.info, info)
  assert.equal(same.archive, first.archive)
  const versions = new Set([info.version])
  for (const file of [prompt, protocol, patch, policy, suppress]) {
    appendFileSync(join(cwd, file), file.endsWith('.mjs') ? '\n// 未提交的插件变更\n' : '\n# 这次修改没有提交\n')
    versions.add(run(cwd, ['dev']).info.version)
  }
  assert.equal(versions.size, 6)
  assert.deepEqual(readFileSync(first.archive), saved)
  const dir = unpack(cwd, first)
  const checked = readArchive(first.archive, 'dev')
  assert.equal(read(join(dir, prompt)), read(join(root, prompt)).replace(unbuilt, checked.fingerprint))
  assert.equal(checked.comparable[prompt], read(join(root, prompt)).slice(unbuilt.length + 2))
  assert.equal(read(join(dir, protocol)), read(join(root, protocol)))
  assert.equal(read(join(dir, patch)).replaceAll(`${stable}-dev/`, `${stable}/`)
    .replace('preset-team-dev', 'preset-team').replace('id: team-dev', 'id: team')
    .replace('团队模式（开发版）', '团队模式'), read(join(root, patch)))
})

test('invalid inputs, ambiguous identity and broken self-references fail closed', t => {
  const cwd = fixture(t)
  for (const args of [['dev', tag], ['release'], ['release', 'main'], ['release', 'v1.0.0^'], ['release', `v${tag}`], ['release', tag, tag]]) {
    run(cwd, args, /用法/)
  }
  run(cwd, ['release', 'v9.8.7'], /本地 Git 标签/)
  const path = join(cwd, patch)
  const text = read(path)
  appendFileSync(path, '\n        id: team\n')
  run(cwd, ['dev'], /预设身份/)
  writeFileSync(path, text.replace(protocol, 'prompts/missing.md'))
  run(cwd, ['dev'], /包自引用/)
  for (const file of [policy, suppress]) {
    writeFileSync(path, text.replace(file, 'plugins/other.mjs'))
    run(cwd, ['dev'], /插件自引用/)
  }
  writeFileSync(path, text)
  const template = read(join(cwd, prompt))
  writeFileSync(join(cwd, prompt), template.slice(unbuilt.length + 2))
  run(cwd, ['dev'], /版本指纹占位行/)
  writeFileSync(join(cwd, prompt), template + unbuilt)
  run(cwd, ['dev'], /版本指纹必须唯一/)
  writeFileSync(join(cwd, prompt), template)
  writeFileSync(join(cwd, policy), 'export const broken =')
  run(cwd, ['dev'], /SyntaxError/)
})

test('a damaged snapshot is never silently replaced', t => {
  const cwd = fixture(t)
  const { archive, record } = run(cwd, ['dev'])
  const original = read(record)
  writeFileSync(archive, 'damaged')
  run(cwd, ['dev'], /完整性检查失败/)
  assert.equal(read(archive), 'damaged')
  assert.equal(read(record), original)
})

test('snapshot reuse reads the embedded mark even when the sidecar integrity agrees', t => {
  const cwd = fixture(t)
  const built = run(cwd, ['dev'])
  const dir = unpack(cwd, built)
  // Simulate an older generator that forgot to fill the slot, but correctly hashed its tarball.
  writeFileSync(join(dir, prompt), read(join(cwd, prompt)))
  const [raw] = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--offline', '--json'], { cwd: dir, encoding: 'utf8' }))
  const bytes = readFileSync(join(dir, raw.filename))
  writeFileSync(built.archive, bytes)
  const record = JSON.stringify({ ...built.info, integrity: raw.integrity })
  writeFileSync(built.record, record)
  run(cwd, ['dev'], /未生成的版本指纹/)
  assert.deepEqual(readFileSync(built.archive), bytes)
  assert.equal(read(built.record), record)
})

test('a release contains the exact tagged files, ignoring the worktree and rejecting conflicting provenance', {
  skip: !hasTag && `requires local ${tag}`,
}, t => {
  const cwd = fixture(t, true)
  for (const file of inputs) writeFileSync(join(cwd, file), 'not a release')
  const release = run(cwd, ['release', tag])
  assert.equal(release.info.name, stable)
  assert.equal(release.info.tag, tag)
  assert.equal(release.info.dirty, false)
  assert.equal(release.info.gitCommit, git('rev-parse', `${tag}^{commit}`).trim())
  const dir = unpack(cwd, release)
  for (const file of historicalInputs) assert.equal(read(join(dir, file)), git('cat-file', 'blob', `${tag}:${file}`))
  assert.equal(readArchive(release.archive, 'release').fingerprint, undefined)
  assert.match(run(cwd, ['release', tag]).output, /复用/)
  writeFileSync(release.record, JSON.stringify({ ...release.info, gitCommit: 'wrong' }))
  run(cwd, ['release', tag], /gitCommit 不匹配/)
})

test('Git releases keep the older single-prompt layout when those tags are available', {
  skip: !hasTag && `requires local ${tag}`,
}, t => {
  const cwd = fixture(t, true)
  const older = git('tag', '--list', 'v0.0.1-alpha.[45]').trim().split('\n').filter(Boolean)
  if (!older.length) return t.skip('older tags not present')
  for (const ref of older) {
    const release = run(cwd, ['release', ref])
    const entries = execFileSync('tar', ['-tzf', release.archive], { encoding: 'utf8' })
    assert.ok(entries.includes('package/prompts/coordinator.md'))
    assert.ok(!entries.includes(prompt) && !entries.includes(protocol))
  }
})

test('when DSH is available the builder rejects invalid overlay syntax before writing an archive', {
  skip: !process.env.DSH_INSTALL_DIR && 'set DSH_INSTALL_DIR for DSH loading',
}, t => {
  const cwd = fixture(t)
  appendFileSync(join(cwd, patch), '\n- insert: [\n')
  run(cwd, ['dev'], /overlay/)
  writeFileSync(join(cwd, patch), read(join(root, patch)).replace('- read_image', '- read'))
  run(cwd, ['dev'], /协调者白名单无效/)
  writeFileSync(join(cwd, patch), read(join(root, patch)).replace('tool:pty-panel', 'tools:sdk'))
  run(cwd, ['dev'], /工具提示段名单无效/)
})

// Build a tagged fixture in a disposable repository. No user refs or installed profile are involved.
function taggedFixture(t) {
  const cwd = fixture(t)
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
  env.GIT_CONFIG_NOSYSTEM = '1'
  env.GIT_CONFIG_GLOBAL = join(cwd, 'empty-git-config')
  const local = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
    { cwd, env, encoding: 'utf8' }).trim()
  const path = join(cwd, 'package.json')
  const version = 'v1.2.3-fixture.1'
  writeFileSync(path, JSON.stringify({ ...JSON.parse(read(path)), version }))
  local('init', '--quiet')
  local('add', '--', ...inputs)
  const commit = local('commit-tree', local('write-tree'), '-m', 'Test input')
  local('update-ref', `refs/tags/${version}`, commit)
  return { cwd, version }
}

test('both channels record the actual installed fingerprint in DSH; session history distinguishes same-runtime builds', {
  skip: !process.env.DSH_INSTALL_DIR && 'set DSH_INSTALL_DIR to exercise system/message',
}, async t => {
  const { cwd, version } = taggedFixture(t)
  const release = run(cwd, ['release', version])
  const dev = run(cwd, ['dev'])
  assert.equal(release.info.contentHash, dev.info.contentHash)
  const card = join(cwd, 'locale/zh.json')
  writeFileSync(card, read(card).replace('团队模式', '团队试用'))
  const next = run(cwd, ['dev'])
  assert.notEqual(dev.info.contentHash, next.info.contentHash)
  const cli = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const load = spec => import(pathToFileURL(cli.resolve(`@deepseek-ai/${spec}`)).href)
  const { Context } = await load('cordis')
  const { Session } = await load('dsh-session-store')
  const { loadOverlayPatches } = await load('dsh-app-boot')
  const { interpolate } = await load('cordis-plugin-loader')
  const persona = await load('dsh-persona')
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  for (const key of ['session-data-persisted', 'session-projection', 'system-prompt']) {
    await mount(ctx, (await load(`dsh-${key}`)).default)
  }
  const profile = join(dirname(cwd), 'isolated')
  const baseUrl = pathToFileURL(join(profile, 'cordis.yml')).href
  for (const [id, builds] of [['team', [release]], ['team-dev', [dev, next]]]) {
    const session = Session.fromData(await ctx.sessionData.create(id, { agentPreset: id }), { mode: 'create' })
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    const expected = []
    for (const build of builds) {
      const { info } = build
      const packed = readArchive(build.archive, info.channel)
      assert.equal(packed.runtimeHash, release.info.runtimeHash)
      const mark = `[Team Preset] preset=${id} version=${info.version} channel=${info.channel}` +
        ` build=${info.contentHash.slice(0, 12)} runtime=${info.runtimeHash.slice(0, 12)} workerProtocol=${packed.workerVersion}`
      assert.equal(packed.fingerprint, mark)
      const dir = unpack(profile, build)
      const [{ insert: [row] }] = loadOverlayPatches('dsh', join(dir, patch))
      const config = row.config.plugins.find(p => p.id === 'persona').config
      const { prefix } = interpolate({ baseUrl }, config)
      assert.ok(prefix.startsWith(mark + '\n\n'))
      assert.equal(read(join(dir, protocol)), read(join(root, protocol)))
      await mount(ctx, persona, { prefix })
      const assembly = await ctx.systemPrompt.assemble({ session })
      const updates = assembly.systemUpdates(false)
      assert.equal(updates.length, 1)
      const [{ message, intent }] = updates
      const { seq } = session.append('system/message', { turn: 1, step: 1, message }, intent)
      expected.push(`#${seq} ${mark} · 与本地归档一致`)
      assert.deepEqual((await ctx.systemPrompt.assemble({ session })).systemUpdates(false), [])
    }
    const input = [{ type: 'session', ...session.header }, ...session.snapshotEvents()].map(e => JSON.stringify(e)).join('\n')
    const output = execFileSync(process.execPath, ['scripts/session-version.mjs', '-'], { cwd, input, encoding: 'utf8' })
    assert.deepEqual(output.trim().split('\n'), expected)
  }
})

test('a packaged mark cannot hide a changed prompt, build, channel or protocol', t => {
  const cwd = fixture(t)
  const dev = run(cwd, ['dev'])
  const dir = unpack(cwd, dev)
  const original = read(join(dir, prompt))
  for (const changed of [original + '修改正文', original.replace('build=', 'build=0'),
    original.replace('channel=dev', 'channel=release'), original.replace('workerProtocol=v', 'workerProtocol=v9')]) {
    assert.throws(() => readRuntime(file => file === prompt ? changed : read(join(dir, file))), /指纹与内容不符/)
  }
})

test('DSH loads both packages together with separate personas and installed Worker protocols', {
  skip: !hasTag && `requires local ${tag}` || !process.env.DSH_INSTALL_DIR && 'set DSH_INSTALL_DIR for DSH loading',
}, async t => {
  const cwd = fixture(t, true)
  appendFileSync(join(cwd, prompt), '\n开发版协调者标记\n')
  appendFileSync(join(cwd, protocol), '\n开发版成员标记\n')
  const release = run(cwd, ['release', tag])
  const dev = run(cwd, ['dev'])
  assert.equal(dev.info.dirty, true)
  assert.equal(dev.info.gitCommit, git('rev-parse', 'HEAD').trim())
  assert.notEqual(dev.info.contentHash, release.info.contentHash)
  // Keep installation outside the build package so Node cannot resolve the source via self-reference.
  const profile = join(dirname(cwd), 'installed')
  const dirs = [unpack(profile, release), unpack(profile, dev)]
  const cli = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const load = name => import(pathToFileURL(cli.resolve(name)).href)
  const { loadOverlayPatches } = await load('@deepseek-ai/dsh-app-boot')
  const { interpolate } = await load('@deepseek-ai/cordis-plugin-loader')
  const baseUrl = pathToFileURL(join(profile, 'cordis.yml')).href
  const loadPlugin = await profileLoader(t, profile)
  for (const [index, dir] of dirs.entries()) {
    const [{ insert }] = loadOverlayPatches('dsh', join(dir, patch))
    assert.equal(insert.length, 1)
    const [row] = insert
    const id = index ? 'team-dev' : 'team'
    assert.equal(row.id, `preset-${id}`)
    assert.equal(row.name, '@deepseek-ai/dsh-agent-preset')
    const preset = (await load(row.name)).default.Config(interpolate({ baseUrl }, row.config))
    assert.equal(preset.id, id)
    assert.equal(preset.name, index ? '团队模式（开发版）' : '团队模式')
    const entry = preset.plugins.find(p => p.id === 'tool-registry-ptc')
    if (index) {
      assert.equal(entry.name, `${stable}-dev/${policy}`)
      const adapter = await loadPlugin(entry.name)
      assert.equal(adapter.name, 'ptc-tool-allowlist')
      assert.equal(adapter.Config(entry.config).allow.length, 20)
      const sectionPlugin = preset.plugins.find(p => p.id === 'prompt-section-suppress')
      assert.equal(sectionPlugin.name, `${stable}-dev/${suppress}`)
      const mod = await loadPlugin(sectionPlugin.name)
      assert.equal(mod.name, 'prompt-section-suppress')
      assert.deepEqual(mod.Config(sectionPlugin.config).sections, ['tool:pty', 'tool:pty-panel', 'tool:session-query'])
    } else {
      assert.equal(entry.name, '@deepseek-ai/dsh-tool-registry-ptc')
      assert.ok(!preset.plugins.some(p => p.id === 'prompt-section-suppress'))
    }
    const persona = preset.plugins.find(p => p.id === 'persona')
    const { prefix } = interpolate({ baseUrl }, persona.config)
    const location = join(dir, protocol)
    assert.equal(prefix, read(join(dir, prompt)).replace('__WORKER_PROTOCOL_PATH__', () => JSON.stringify(location)))
    assert.equal(prefix.includes('开发版协调者标记'), Boolean(index))
    assert.equal(read(location).includes('开发版成员标记'), Boolean(index))
    const members = preset.plugins.find(p => p.id === 'tool-subagent').config
    assert.equal(members.agentPreset, 'ptc')
    assert.deepEqual(members.allowedAgentPresets, ['ptc'])
  }
})
