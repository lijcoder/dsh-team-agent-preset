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

  await t.test('the coordinator links assignments to optional Timeline leaves, not board IDs', () => {
    assert.doesNotMatch(prompt, /standard/i)
    assert.match(prompt, /派工和改派.*Timeline: tree=<id>; tasks=<ids>.*另列任务板 ID/)
    assert.match(prompt, /不可用时省略 Timeline/)
    assert.match(worker, /里程碑、阻塞和最终交接.*不自行改树/)
    assert.match(prompt, /交付.*timeline_pull/)
  })

  await t.test('the handoff checks ownership and input freshness before completing', () => {
    assert.match(prompt, /agent_preset: ptc.*不可用.*不回退/)
    assert.match(prompt, /nextCursor.*cursor/)
    assert.match(prompt, /TEAM_TASK_PERSISTENCE_UNCONFIRMED.*先查.*不盲目重试/)
    assert.match(prompt, /中断不释放归属.*reassign.*send_message/)
    assert.match(worker, /in_progress.*不重复认领/)
    assert.match(worker, /run_code.*独立读取/)
    assert.match(worker, /提交前.*仍归本人.*blockedBy.*completed.*修订仍有效.*不提交.*`complete`/)
    assert.match(intake, /上游重开.*暂停受影响.*reopen/)
  })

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
    assert.match(routing, /另一名 PTC Worker.*blocked_by.*前置任务完成且对应成果有效/)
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

  const registry = plugins.get('tool-registry-native')
  await t.test('native lead and PTC members share the live board rules', t => checkBoard(t, registry))

  await t.test('the native registry exposes images, delivery and delegation without wait, fork or shell', async t => {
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
    for (const name of ['run_code', 'wait_agent', ...blocked]) {
      assert.equal(tools.get(name), undefined)
      assert.ok(!registry.config.allow.includes(name), name)
    }
    assert.deepEqual(tools.get('subagent').parameters.properties.agent_preset.enum, ['ptc'])
    assert.equal(plugins.get('tool-subagent').config.agentPreset, 'ptc')
    assert.equal(plugins.get('tool-subagent').config.maxDepth, undefined)
    assert.equal(plugins.get('tool-fs').config.applyPatch, false)
    for (const name of ['read', 'write', 'edit', 'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update',
      'timeline_tree', 'timeline_tasks', 'timeline_read', 'timeline_pull', 'timeline_reply']) {
      assert.ok(registry.config.allow.includes(name), name)
    }

    await t.test('delegation returns a receipt before completion and rejects other presets', async () => {
      const delegate = tools.get('subagent')
      const args = { name: 'compare', description: '对比资料', prompt: 'task-1：只读对比两份资料' }
      const exec = { agent: { model: { current: () => ({}) } }, signal: new AbortController().signal }
      assert.deepEqual(await delegate.execute(args, exec), { kind: 'activation', name: args.name })
      const [request] = activations
      assert.equal(request.provider, 'spawn')
      assert.equal(request.agentPreset, 'ptc')
      assert.equal(request.agentOptions, undefined)
      assert.equal(request.delivery, 'parent')
      assert.equal(request.maxDepth, hostMaxDepth)
      await delegate.execute({ ...args, name: 'second', agent_preset: 'ptc' }, exec)
      assert.equal(activations.at(-1).agentPreset, 'ptc')
      for (const agent_preset of ['standard', 'team', 'architect']) {
        await assert.rejects(delegate.execute({ ...args, agent_preset }, exec), /agent_preset.*ptc/)
      }
      assert.equal(activations.length, 2)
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
      assert.equal(activations.at(-1).agentPreset, 'ptc')
      assert.deepEqual(activations.at(-1).agentOptions, { provider: 'local', model: 'allowed', reasoningEffort: 'high' })
      const count = activations.length
      await assert.rejects(delegate.execute({ ...args, model: 'other' }, exec), /not allowed/)
      assert.equal(activations.length, count)
    })
  })
})

// Use DSH’s shipped board, projection and tool bindings; keep the session log in memory.
async function checkBoard(t, registry) {
  const { Context } = await load('@deepseek-ai/cordis')
  const { TeamService } = await load('@deepseek-ai/dsh-agent-team')
  const teamTools = await load('@deepseek-ai/dsh-tool-agent-team')
  const ptcPath = cli.resolve('@deepseek-ai/dsh-web-app/presets/ptc.patch.yml')
  const [layer] = loadOverlayPatches('dsh', ptcPath)
  const preset = layer.insert.find(row => row.config.id === 'ptc')
  const ptcRoot = preset.config.plugins.find(row => row.name === '@deepseek-ai/dsh-tool-registry-ptc')
  const { PtcToolRegistry } = await load(ptcRoot.name)
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())

  let projection, state
  let seq = 0
  let durable = true
  const session = { append(type, data) {
    const event = { type, data, seq: seq++ }
    state = projection.apply(state, event)
    ctx.emit('session/event', session, event)
  } }
  const lead = { id: 'lead', session }
  const first = { id: 'first' }
  const second = { id: 'second' }
  const members = [first, second]
  ctx.provide('agents', { list: () => [lead, ...members] })
  ctx.provide('sessions', { flush: async () => durable })
  ctx.provide('sessionPersistence', {})
  ctx.provide('sessionProjections', { register(definition) {
    projection = definition
    state = definition.init({ id: lead.id }, 0)
    return { stateOf: () => state }
  } })
  ctx.provide('subagents', {
    rootOf: () => lead, namesOf: agent => ({ self: agent.id }), resolveName: async (_, name) => name,
    listDescendants: async () => members.map(({ id }) => ({ mode: 'continuable', id, path: id })),
  })
  await ctx.use(TeamService)
  const host = new registry.mod.NativeToolRegistry()
  ctx.provide('tools', host)
  ctx.provide('systemPrompt', { section() {}, getSectionOrder: () => 0 })
  await ctx.use(teamTools)
  let coordinator
  registry.mod.apply({ tools: { setRoot: root => { coordinator = root } } }, registry.config)
  coordinator.include(host)
  const ptc = new PtcToolRegistry(ctx, { name: 'run_code', config: ptcRoot.config })
  ptc.include(host)
  const visible = agent => agent === lead ? coordinator.getAll(agent) : ptc.bindings(agent)
  const call = (agent, suffix, args) => {
    const tool = visible(agent).find(def => def.name === `team_task_${suffix}`)
    return tool.execute(args, { agent, signal: new AbortController().signal })
  }
  const create = (subject, blocked_by = []) => call(lead, 'create', { subject, description: subject, blocked_by })
  const get = (agent, task_id) => call(agent, 'get', { task_id })
  const update = (agent, task, action, extra) => call(agent, 'update', {
    task_id: task.id, expected_revision: task.revision, action, ...extra,
  })

  assert.deepEqual(ptc.getAll().map(tool => tool.name), ['run_code'])
  for (const agent of [lead, ...members]) assert.deepEqual(visible(agent), [])
  await ctx.agentTeams.setEnabled(lead, true)
  for (const agent of [lead, ...members]) {
    assert.deepEqual(visible(agent).map(tool => tool.name).sort(),
      ['team_task_create', 'team_task_get', 'team_task_list', 'team_task_update'])
  }

  const input = await create('核实资料')
  const summary = await create('综合', [input.id])
  assert.equal(summary.ready, false)
  await assert.rejects(update(second, summary, 'claim'), { code: 'TEAM_TASK_BLOCKED' })
  const claimed = await update(first, input, 'claim')
  const assigned = await update(lead, claimed, 'reassign', { owner: second.id })
  assert.equal(assigned.owner, second.id)
  assert.equal(assigned.status, 'in_progress')
  await assert.rejects(update(second, assigned, 'claim'), { code: 'TEAM_TASK_BLOCKED' })
  await assert.rejects(update(first, claimed, 'complete'), { code: 'TEAM_TASK_STALE_REVISION' })
  const done = await update(second, await get(second, input.id), 'complete')
  const ready = await get(first, summary.id)
  assert.equal(ready.ready, true)
  await update(first, ready, 'claim')
  // Reopening an input does not stop active consumers. The worker must recheck before submitting.
  await update(lead, done, 'reopen')
  const active = await get(first, summary.id)
  assert.equal(active.status, 'in_progress')
  assert.equal((await get(first, active.blockedBy[0])).status, 'pending')

  // Even a failed flush can leave a visible creation on the next page.
  durable = false
  await assert.rejects(create('补查'), { code: 'TEAM_TASK_PERSISTENCE_UNCONFIRMED' })
  durable = true
  const page = await call(lead, 'list', { limit: 2 })
  assert.equal(page.nextCursor, 2)
  const last = await call(lead, 'list', { cursor: page.nextCursor, limit: 2 })
  assert.deepEqual(last.tasks.map(task => task.subject), ['补查'])
  assert.equal(last.nextCursor, undefined)
  await ctx.agentTeams.setEnabled(lead, false)
  for (const agent of [lead, ...members]) assert.deepEqual(visible(agent), [])
}
