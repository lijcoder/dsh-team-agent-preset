import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

// Exercise the same package lookup, !!js evaluator and schemas as the DSH CLI.
assert.ok(process.env.DSH_INSTALL_DIR, 'Set DSH_INSTALL_DIR to the installed DSH CLI package directory')
const cli = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
const load = name => import(pathToFileURL(cli.resolve(name)).href)
const { loadOverlayPatches } = await load('@deepseek-ai/dsh-app-boot')
const { interpolate } = await load('@deepseek-ai/cordis-plugin-loader')

test('the packed bundle exposes 团队模式 as team with an installed Coordinator persona', async t => {
  const root = realpathSync('.')
  const fixture = mkdtempSync(join(root, '.team-test-'))
  t.after(() => {
    assert.equal(dirname(realpathSync(fixture)), root)
    rmSync(fixture, { recursive: true })
  })
  const [pack] = JSON.parse(execFileSync(process.execPath, [process.env.npm_execpath,
    'pack', '--ignore-scripts', '--json', '--pack-destination', fixture], { encoding: 'utf8' }))
  assert.equal(pack.name, '@lijcoder/dsh-team-agent-preset')
  assert.deepEqual(pack.files.map(f => f.path).filter(p => /^(presets|prompts)\//.test(p)).sort(),
    ['presets/team.patch.yml', 'prompts/coordinator.md'])
  const bundle = join(fixture, 'node_modules', pack.name)
  mkdirSync(bundle, { recursive: true })
  execFileSync('tar', ['-xzf', join(fixture, pack.filename), '--strip-components=1', '-C', bundle])
  const manifest = JSON.parse(readFileSync(join(bundle, 'package.json'), 'utf8'))
  const layers = loadOverlayPatches('dsh', join(bundle, manifest.dsh.bundle.patch))
  assert.equal(layers.length, 1)
  assert.equal(layers[0].insert.length, 1)
  const [preset] = layers[0].insert
  assert.equal(preset.id, 'preset-team')
  assert.equal(preset.name, '@deepseek-ai/dsh-agent-preset')
  const baseUrl = pathToFileURL(join(fixture, 'cordis.yml')).href
  const plugins = new Map()
  async function check(row) {
    if (row.group) {
      for (const child of row.config) await check(child)
      return
    }
    const mod = await load(row.name)
    const schema = mod.Config ?? mod.default?.Config
    // Progress guidance and the manual compact command have no configuration schema.
    if (!schema) assert.equal(row.config, undefined, row.id)
    const config = schema?.(interpolate({ baseUrl }, row.config ?? {}))
    assert.ok(!plugins.has(row.id), `duplicate entry: ${row.id}`)
    plugins.set(row.id, { mod, config })
  }
  await check(preset)
  const { config } = plugins.get('preset-team')
  assert.equal(config.id, 'team')
  assert.equal(config.name, '团队模式')
  for (const row of config.plugins) await check(row)
  const prompt = plugins.get('persona').config.prefix
  assert.equal(prompt, readFileSync('prompts/coordinator.md', 'utf8'))

  await t.test('the installed prompt requires board and index before dispatch', () => {
    const setup = prompt.split('## 协调者只管理协作')[0]
    for (const action of ['create', 'get', 'list', 'update']) {
      assert.ok(setup.includes(`team_task_${action}`))
    }
    assert.match(setup, /缺少任一项.*停止派工/)
    assert.match(setup, /新根会话.*独立团队目录/)
    assert.match(setup, /缺少索引不能证明目录不存在/)
    assert.match(setup, /首次派工前.*INDEX\.md.*回读/)
    assert.match(setup, /子会话.*共用/)
    assert.doesNotMatch(prompt, /无需文件时|无索引时直接|跨会话续办/)
  })

  const worker = prompt.split('## Worker 协议')[1].split('## Coordinator 收件')[0]
  const intake = prompt.split('## Coordinator 收件')[1].split('## 中途介入')[0]
  const readme = readFileSync(join(bundle, 'README.md'), 'utf8')

  await t.test('the index defines a small common layout and a worker handoff protocol', () => {
    assert.match(prompt, /Coordinator/)
    assert.match(prompt, /Worker/)
    assert.match(prompt, /AGENTS\.md/)
    assert.ok(prompt.includes('.dsh-team/<简短主题>/'))
    assert.match(prompt, /直接将其作为 D，不另套一层/)
    assert.match(prompt, /已存在就改用更具体的主题名/)
    assert.doesNotMatch(prompt, /唯一短后缀|换后缀|本次独有后缀/)
    for (const entry of ['INDEX.md', 'context/', 'artifacts/', 'scratch/']) assert.ok(prompt.includes(entry))
    assert.match(worker, /先读指定 INDEX\.md.*team_task_get.*claim/)
    assert.match(worker, /立即停止.*send_message.*lead/)
    assert.match(worker, /临时文件.*scratch\/.*不用系统共享临时路径/)
    assert.match(prompt, /write_scopes.*D\/scratch\//)
    assert.doesNotMatch(prompt, /tmps\/|worktrees?\b|pipeline\b|WORKSPACE\.md|REQUIREMENTS\.md|流水线|联调|仓库清单/i)
  })

  await t.test('the packed prompt separates direct relay from delegated synthesis', () => {
    const routing = prompt.split('## 协调者只管理协作')[1].split('## Worker 协议')[0]
    assert.match(routing, /不得自行总结报告.*不为转发而增加总结任务/)
    assert.match(routing, /另一名 Standard Worker.*blocked_by.*前置任务完成且对应成果有效/)
    assert.match(routing, /短结果原样转发.*文件只传已登记入口/)
    for (const field of ['depth', 'delivery', 'audience']) assert.ok(routing.includes('`' + field + '`'))
    for (const token of ['quick', 'normal', 'deep', 'audit', 'inline', 'file', 'worker', 'user', 'coordinator']) {
      assert.ok(routing.includes('`' + token + '`'), token)
    }
    assert.match(intake, /offset.*limit.*20 行.*不默认读全文/)
  })

  await t.test('handoff instructions distinguish completion from immediate notifications', () => {
    assert.match(worker, /单份成果直接链接.*MANIFEST\.md.*不复制任务板状态/)
    assert.match(worker, /`complete`.*确认成功后只在最终答复交接一次.*不要用 `send_message` 报完成/)
    for (const event of ['TASK_COMPLETED', 'ARTIFACT_READY', 'ARTIFACT_UPDATED', 'ARTIFACT_SUPERSEDED', 'ARTIFACT_INVALIDATED']) {
      assert.ok(worker.includes(event) && readme.includes(event), event)
    }
    const examples = readme.split('\n').filter(line => line.startsWith('[TASK_COMPLETED] '))
    assert.equal(examples.length, 2)
    assert.match(examples[0], /^\[TASK_COMPLETED\] task-1 \| inline \| [^|]+$/)
    assert.match(examples[1], /^\[TASK_COMPLETED\] task-2 \| file \| artifacts\/sample-method\.md \| r1 \| ready \| [^|]+$/)
    for (const example of examples) assert.ok(example.length <= 500)
  })

  await t.test('the packed coordinator protocol covers stale, invalid and missing deliveries', () => {
    assert.match(intake, /发送者.*任务归属.*获准路径/)
    assert.match(intake, /task_id \+ path.*不重复登记.*旧版忽略.*同版冲突/)
    assert.match(intake, /失效立即停用.*防止迟到消息/)
    assert.match(intake, /漏报.*预期入口.*不扫描目录.*不轮询/)
    assert.match(intake, /未确认前不得派发依赖该成果的工作/)
  })

  await t.test('progress guidance and the manual compact command are mounted', () => {
    const sections = []
    plugins.get('progress-updates').mod.apply({ systemPrompt: {
      getSectionOrder: () => 0, section: section => sections.push(section),
    } })
    assert.ok(sections.some(s => s.name === 'behavior:progress-updates'))
    const group = config.plugins.find(p => p.id === 'compaction')
    assert.ok(group.config.some(p => p.id === 'command-compact'))
    const commands = []
    plugins.get('command-compact').mod.apply({
      effect: factory => Array.from(factory()),
      commands: { register: command => commands.push(command.name) },
    })
    assert.deepEqual(commands, ['compact'])
  })

  await t.test('the native registry exposes images, delivery and delegation without wait, fork or shell', async t => {
    const registry = plugins.get('tool-registry-native')
    let tools
    registry.mod.apply({ tools: { setRoot: root => { tools = root } } }, registry.config)
    // Only the provider and host services are stubs; the controls and filter are DSH's.
    const provider = { name: 'spawn', continuable: true, capabilities: { agentPreset: true, depthLimit: true, agentOptions: true } }
    const activations = []
    let hostMaxDepth = 1
    const services = {
      agentPresets: {},
      subagentModelSelection: {
        defaultRoute: () => undefined,
        allowedRoutes: () => [{ provider: 'local', model: 'allowed' }],
      },
      llm: {
        listProviders: () => [{ id: 'local', name: 'Local' }],
        listModels: () => [{ id: 'allowed', name: 'Allowed' }, { id: 'other', name: 'Other' }],
      },
    }
    const ctx = {
      tools, effect: fn => { const dispose = fn(); t.after(dispose); return dispose },
      on() {}, get: name => services[name], fs: {},
      inject: ([name], apply) => { if (name === 'attachments') apply(ctx) },
      systemPrompt: { context() {}, getContextOrder: () => 0 },
      subagents: {
        resolveMaxDepth: n => n ?? hostMaxDepth, getProvider: name => name === 'spawn' ? provider : undefined,
        async startActivation(request) {
          activations.push(request)
          return { name: request.name, result: new Promise(() => {}) }
        },
      },
    }
    for (const id of ['tool-fs', 'present', 'tool-subagent-control', 'tool-subagent']) {
      const { mod, config } = plugins.get(id)
      mod.apply(ctx, config)
    }
    // Register otherwise valid definitions under forbidden names to test host injection.
    const blocked = ['bash', 'subagent_fork', 'apply_patch', 'glob', 'grep']
    for (const name of blocked) {
      tools.register({ ...tools.get('list_agents'), name })
    }
    assert.deepEqual(tools.getAll().map(t => t.name).sort(),
      ['edit', 'interrupt_agent', 'list_agents', 'list_subagent_models', 'present', 'read', 'read_image', 'send_message', 'subagent', 'write'])
    for (const name of ['wait_agent', ...blocked]) assert.equal(tools.get(name), undefined)
    assert.deepEqual(tools.get('subagent').parameters.properties.agent_preset.enum, ['standard'])
    assert.equal(plugins.get('tool-subagent').config.agentPreset, 'standard')
    assert.equal(plugins.get('tool-subagent').config.maxDepth, undefined)
    assert.equal(plugins.get('tool-fs').config.applyPatch, false)
    for (const name of ['read', 'write', 'edit', 'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update', 'timeline_tasks']) {
      assert.ok(registry.config.allow.includes(name), name)
    }

    await t.test('delegation returns a receipt before completion and rejects other presets', async () => {
      const delegate = tools.get('subagent')
      const args = { name: 'compare', description: '对比资料', prompt: 'task-1：只读对比两份资料' }
      const exec = { agent: { model: { current: () => ({}) } }, signal: new AbortController().signal }
      assert.deepEqual(await delegate.execute(args, exec), { kind: 'activation', name: args.name })
      const [request] = activations
      assert.equal(request.agentPreset, 'standard')
      assert.equal(request.agentOptions, undefined)
      assert.equal(request.delivery, 'parent')
      assert.equal(request.maxDepth, hostMaxDepth)
      await assert.rejects(delegate.execute({ ...args, agent_preset: 'architect' }, exec), /agent_preset.*standard/)
      assert.equal(activations.length, 1)
    })

    await t.test('delegation reads the current host depth on every call', async () => {
      const exec = { agent: { model: { current: () => ({}) } }, signal: new AbortController().signal }
      const delegate = tools.get('subagent')
      for (const depth of [2, 1]) {
        hostMaxDepth = depth
        await delegate.execute({ name: `worker-${depth}`, description: '核对资料', prompt: '只读核实' }, exec)
        assert.equal(activations.at(-1).maxDepth, depth)
      }
    })

    await t.test('only authorized worker models are advertised and accepted', async () => {
      const exec = { agent: { model: { current: () => ({}) } }, signal: new AbortController().signal }
      const models = await tools.get('list_subagent_models').execute({ provider: 'local' }, exec)
      assert.match(models, /local\/allowed/)
      assert.doesNotMatch(models, /local\/other/)
      const args = { name: 'verify', description: '独立核实', prompt: 'task-2：核查结论',
        provider: 'local', model: 'allowed', reasoning_effort: 'high' }
      const delegate = tools.get('subagent')
      await delegate.execute(args, exec)
      assert.deepEqual(activations.at(-1).agentOptions, { provider: 'local', model: 'allowed', reasoningEffort: 'high' })
      const count = activations.length
      await assert.rejects(delegate.execute({ ...args, model: 'other' }, exec), /not allowed/)
      assert.equal(activations.length, count)
    })
  })
})
