import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { mount, profileLoader } from './profile.mjs'

// Exercise the same package lookup, !!js evaluator and schemas as the DSH CLI.
assert.ok(process.env.DSH_INSTALL_DIR, 'Set DSH_INSTALL_DIR to the installed DSH CLI package directory')
const cli = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
const load = name => import(pathToFileURL(cli.resolve(name)).href)
const { Context } = await load('@deepseek-ai/cordis')
const { NativeToolRegistry } = await load('@deepseek-ai/dsh-tools/pipeline')
const stockRegistry = await load('@deepseek-ai/dsh-tool-registry-ptc')
const { loadOverlayPatches } = await load('@deepseek-ai/dsh-app-boot')
const { interpolate } = await load('@deepseek-ai/cordis-plugin-loader')

const ptcPath = cli.resolve('@deepseek-ai/dsh-web-app/presets/ptc.patch.yml')
const [ptcLayer] = loadOverlayPatches('dsh', ptcPath)
const ptcPreset = ptcLayer.insert.find(row => row.config.id === 'ptc')
const ptcRoot = ptcPreset.config.plugins.find(row => row.name === '@deepseek-ai/dsh-tool-registry-ptc')

const coordinationTools = [
  'ask_user_question', 'edit', 'interrupt_agent', 'list_agents', 'list_subagent_models', 'present',
  'read', 'read_image', 'send_message', 'subagent', 'write',
]
const boardTools = ['team_task_create', 'team_task_get', 'team_task_list', 'team_task_update']
const timelineTools = ['timeline_tree', 'timeline_tasks', 'timeline_read', 'timeline_pull', 'timeline_reply']

test('the packed bundle exposes 团队模式 as team with an installed Coordinator persona', async t => {
  const root = realpathSync('.')
  const fixture = mkdtempSync(join(root, '.team-test-协议 {{team}} $&-'))
  t.after(() => {
    assert.equal(dirname(realpathSync(fixture)), root)
    rmSync(fixture, { recursive: true })
  })
  const [pack] = JSON.parse(execFileSync(process.execPath, [process.env.npm_execpath,
    'pack', '--ignore-scripts', '--json', '--pack-destination', fixture], { encoding: 'utf8' }))
  assert.equal(pack.name, '@lijcoder/dsh-team-agent-preset')
  assert.deepEqual(pack.files.map(f => f.path).filter(p => /^(presets|prompts)\//.test(p)).sort(),
    ['presets/team.patch.yml', 'prompts/team.prompt.md', 'prompts/worker.protocol.md'])
  const profile = join(fixture, 'profiles', 'isolated')
  const bundle = join(profile, 'node_modules', pack.name)
  mkdirSync(bundle, { recursive: true })
  // Give the synthetic profile its own package scope, just like a real DSH installation.
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ name: 'test-profile', private: true }))
  execFileSync('tar', ['-xzf', join(fixture, pack.filename), '--strip-components=1', '-C', bundle])
  const manifest = JSON.parse(readFileSync(join(bundle, 'package.json'), 'utf8'))
  const layers = loadOverlayPatches('dsh', join(bundle, manifest.dsh.bundle.patch))
  assert.equal(layers.length, 1)
  assert.equal(layers[0].insert.length, 1)
  const [preset] = layers[0].insert
  assert.equal(preset.id, 'preset-team')
  assert.equal(preset.name, '@deepseek-ai/dsh-agent-preset')
  const baseUrl = pathToFileURL(join(profile, 'cordis.yml')).href
  const loadPlugin = await profileLoader(t, profile)
  const plugins = new Map()
  async function check(row) {
    if (row.group) {
      for (const child of row.config) await check(child)
      return
    }
    const mod = await loadPlugin(row.name)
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
  const template = readFileSync('prompts/team.prompt.md', 'utf8')
  assert.ok(prompt.startsWith('[Team Preset] channel=source\n\n'), 'npm pack alone has no verified build identity')
  const [before, after, ...extra] = template.split('__WORKER_PROTOCOL_PATH__')
  assert.ok(before && after && !extra.length, 'one protocol reference in the coordinator template')
  const reference = prompt.slice(before.length, -after.length)
  assert.equal(prompt, before + reference + after)
  const protocolPath = JSON.parse(reference)
  assert.equal(protocolPath, join(bundle, 'prompts', 'worker.protocol.md'))
  const protocol = readFileSync(protocolPath, 'utf8')
  assert.equal(protocol, readFileSync('prompts/worker.protocol.md', 'utf8'))

  await t.test('the persona references the installed worker protocol without embedding or interpolating it', async () => {
    const { renderPrompt } = await load('@deepseek-ai/dsh-system-prompt')
    const rendered = renderPrompt({ sections: [{ name: 'deployment:persona-prefix', text: prompt }], variables: {} })
    assert.equal(rendered, prompt.trim())
    const version = protocol.match(/^# Team Worker 协议 (v\d+)$/m)?.[1]
    assert.ok(version && rendered.includes(`成员协议 ${version}（`))
    assert.ok(!rendered.includes(protocol.split('\n')[0]))
    assert.doesNotMatch(rendered, /__WORKER_PROTOCOL_PATH__|\{\{/)
  })

  await t.test('the stock PTC reader can load the protocol from another workspace without a local copy', async t => {
    const workspace = join(fixture, 'unrelated workspace')
    mkdirSync(workspace)
    const { default: Files } = await load('@deepseek-ai/dsh-fs-local')
    const ctx = new Context()
    t.after(() => ctx.fiber.dispose())
    await mount(ctx, Files, { cwd: workspace })
    const host = new NativeToolRegistry()
    ctx.provide('tools', host)
    ctx.provide('workingDirectory', { ensure: () => workspace })
    ctx.provide('systemPrompt', { section() {}, getSectionOrder: () => 0 })
    const files = ptcPreset.config.plugins.find(row => row.id === 'tool-fs')
    await mount(ctx, await load(files.name), files.config ?? {})
    const { PtcToolRegistry } = await load(ptcRoot.name)
    const worker = new PtcToolRegistry(ctx, { name: 'run_code', config: ptcRoot.config })
    worker.include(host)
    const reader = worker.bindings().find(tool => tool.name === 'read')
    const result = await reader.execute({ file_path: protocolPath }, { signal: new AbortController().signal })
    assert.equal(result.path, protocolPath)
    assert.equal(result.lines.map(line => line.text).join('\n').trimEnd(), protocol.trimEnd())
  })

  // These checks protect the packaged instructions, not model compliance or runtime permissions.
  await t.test('the allowlist comes from preset config; the prompt retains the Node and permission boundary', () => {
    const { mod, config } = plugins.get('tool-registry-ptc')
    assert.equal(mod.name, 'ptc-tool-allowlist')
    assert.deepEqual([...config.allow].sort(), [...coordinationTools, ...boardTools, ...timelineTools].sort())
    assert.throws(() => mod.Config({}))
    for (const allow of [[], ['run_code'], ['read', 'read'], ['*']]) {
      assert.throws(() => mod.apply({}, { allow }), /ptc-tool-allowlist/)
    }
    assert.match(prompt, /仅适用于协调者.*`run_code`.*SDK/)
    assert.doesNotMatch(prompt, /`wait_agent`|`terminal_\*`|`session_\*`/)
    assert.match(prompt, /Node API.*管理工作.*不得.*绕过/)
  })

  await t.test('formal dispatch requires the board; discussion and stopping remain possible without it', () => {
    assert.match(prompt, /正式派工.*必须.*共享任务板/)
    assert.match(prompt, /续派.*改派.*工具不全.*停止派工/)
    assert.match(prompt, /不得用.*MEMORY.*Timeline.*替代任务板/)
    assert.match(prompt, /仍可讨论.*传达停止要求/)
    assert.match(prompt, /缺少 Timeline 不阻止派工/)
    assert.match(prompt, /`inspect`.*不展开整张任务板/)
    assert.match(prompt, /批量派工.*先核实.*只重试.*未生效/)
    assert.match(prompt, /只剩等待.*结束本轮.*不轮询/)
  })

  await t.test('recovery locates the right memory even without the original conversation', () => {
    assert.match(prompt, /共用一个需求工作区.*AGENTS\.md/)
    assert.match(prompt, /禁止任何写入.*不创建目录或文件/)
    assert.match(prompt, /不是硬上限.*授权边界.*暂停条件/)
    assert.match(prompt, /主单描述.*需求标识.*工作区.*MEMORY.*协议/)
    assert.match(prompt, /当前根会话任务板.*归属.*MEMORY.*不扫描其他需求/)
    assert.match(prompt, /用户暂停.*明确恢复.*依赖阻塞.*原授权继续/)
  })

  await t.test('both dispatch levels pass the protocol and keep child results with the main worker', () => {
    assert.match(prompt, /实际任务 ID.*协议版本.*绝对路径/)
    assert.match(prompt, /先用 `read`.*不可读.*版本不符.*报告/)
    assert.match(prompt, /主 Worker.*自行决定.*子 Worker/)
    assert.match(protocol, /子 Worker 不得继续派生/)
    assert.match(protocol, /派生前.*任务板.*归自己/)
    assert.match(protocol, /局部标识.*同版协议.*禁止再派生/)
    assert.match(protocol, /未单独建单.*不认领.*不完成主单/)
    assert.match(protocol, /收齐必要结果.*子单完成.*才能提交主单/)
    assert.match(protocol, /`send_message`.*直属主 Worker.*失败.*`lead`/)
    assert.match(prompt, /交接异常.*`send_message`.*补收/)
  })

  await t.test('ownership, input versions and complete coverage must be rechecked before delivery', () => {
    assert.match(protocol, /`pending`.*`ready`.*`claim`.*`in_progress`.*不重复认领/)
    assert.match(protocol, /提交前重读.*负责人.*授权.*上游.*输入版本/)
    assert.match(protocol, /基线变化.*停止提交/)
    assert.match(protocol, /`complete`.*确认成功再报完成/)
    assert.match(prompt, /缺项.*基线不符.*`completed`.*`ready`.*不放行/)
    assert.match(prompt, /误报完成.*`reopen`.*再派补查/)
    assert.match(prompt, /直接和间接依赖.*重开.*`reopen`/)
    assert.match(prompt, /`write_scopes`.*不是锁/)
    assert.match(prompt, /相关后代.*分别调用 `interrupt_agent`.*不会级联/)
    assert.match(prompt, /`reassign`.*通知续办.*不重复认领/)
  })

  await t.test('release requires current evidence, not just completed tasks or partial acceptance', () => {
    assert.match(prompt, /未参与原实施.*独立复核/)
    assert.match(prompt, /跨任务交付.*联合验证/)
    assert.match(prompt, /当前版本.*证据.*未验证不算通过/)
    assert.match(prompt, /普通任务.*交付.*待验收.*不自动授权/)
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

  const registry = plugins.get('tool-registry-ptc')
  await t.test('the coordinator uses the stock PTC registry and host runtime with a reduced tool set', () => {
    const row = config.plugins.find(row => row.id === 'tool-registry-ptc')
    assert.equal(row.name, `${pack.name}/plugins/ptc-tool-allowlist.mjs`)
    assert.deepEqual(registry.mod.inject, stockRegistry.inject)
    assert.ok(!plugins.has('ptc-runtime'))
    assert.ok(!config.plugins.some(row => row.isolate?.ptcRuntime))
    assert.ok(!plugins.has('tool-registry-native'))
    assert.deepEqual(config.plugins.filter(row => row.id.startsWith('tool-')).map(row => row.id).sort(),
      ['tool-ask-user', 'tool-fs', 'tool-registry-ptc', 'tool-subagent', 'tool-subagent-control'])
  })

  await t.test('the PTC lead and stock PTC members share the live board rules', t => checkBoard(t, registry))

  await t.test('the lead exposes only run_code and filters live tools, including late host additions', async t => {
    const tools = new NativeToolRegistry()
    const coordinator = mountCoordinator(t, registry, tools)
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
    for (const id of ['tool-fs', 'present', 'tool-ask-user', 'tool-subagent-control', 'tool-subagent']) {
      const { mod, config } = plugins.get(id)
      mod.apply(ctx, config)
    }
    assert.deepEqual(coordinator.getAll().map(tool => tool.name), ['run_code'])
    const bindings = () => coordinator.bindings().map(tool => tool.name).sort()
    assert.ok(coordinator instanceof stockRegistry.PtcToolRegistry)
    assert.ok(tools.get('wait_agent'))
    assert.deepEqual(bindings(), [...coordinationTools].sort())
    for (const name of ['terminal_open', 'user_terminal_read', 'session_search', 'future_host_tool']) {
      const remove = tools.register({ ...tools.get('list_agents'), name })
      assert.ok(!bindings().includes(name))
      assert.equal(coordinator.get(name), undefined)
      remove()
      assert.ok(!bindings().includes(name))
    }
    assert.deepEqual(tools.get('subagent').parameters.properties.agent_preset.enum, ['ptc'])
    assert.equal(plugins.get('tool-subagent').config.agentPreset, 'ptc')
    assert.equal(plugins.get('tool-subagent').config.maxDepth, undefined)
    assert.equal(plugins.get('tool-fs').config.applyPatch, false)

    await t.test('delegation returns a receipt before completion and rejects other presets', async () => {
      const delegate = tools.get('subagent')
      const args = { name: 'compare', description: '对比资料', prompt: `主 Worker；先读 ${protocolPath}；task-1：只读对比两份资料` }
      const exec = { agent: { model: { current: () => ({}) } }, signal: new AbortController().signal }
      assert.deepEqual(await delegate.execute(args, exec), { kind: 'activation', name: args.name })
      const [request] = activations
      assert.equal(request.provider, 'spawn')
      assert.equal(request.agentPreset, 'ptc')
      assert.equal(request.prompt[0].text, args.prompt)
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

    await t.test('a stock worker can dispatch one more level and explicitly route a receipt to its parent', async () => {
      const { resolveChildDepth } = await load('@deepseek-ai/dsh-subagent')
      const agent = (id, depth) => ({ id, session: { header: { delegationDepth: depth } },
        options: { subagentDepth: depth }, model: { current: () => ({}) } })
      const main = agent('survey', 1)
      const child = agent('survey/repo-a', 2)
      const workerTools = new NativeToolRegistry()
      const messages = []
      const workerCtx = { ...ctx, tools: workerTools, subagents: { ...ctx.subagents,
        resolveMaxDepth: limit => limit ?? 2,
        startActivation: async request => {
          resolveChildDepth(request.parent, request.maxDepth)
          return ctx.subagents.startActivation(request)
        },
        resolveName: async (_, name) => name,
        async sendMessage(sender, recipient, content) {
          messages.push([sender.id, recipient, content[0].text])
          return 'received'
        },
      } }
      for (const id of ['tool-subagent', 'tool-subagent-control']) {
        const row = ptcPreset.config.plugins.find(plugin => plugin.id === id)
        const mod = await load(row.name)
        mod.apply(workerCtx, mod.Config(row.config))
      }
      const signal = new AbortController().signal
      const args = { name: 'repo-a', description: '只读核实仓库 A',
        prompt: `子 Worker；上级 ${main.id}；先读 ${protocolPath}；主单 task-1，局部 A，只读，不再派生。` }
      const delegate = workerTools.get('subagent')
      await delegate.execute(args, { agent: main, signal })
      const activation = activations.at(-1)
      assert.equal(activation.parent, main)
      assert.equal(activation.agentPreset, undefined) // inherit ptc, not team
      assert.equal(activation.prompt[0].text, args.prompt)
      assert.equal(activation.delivery, 'parent')
      await assert.rejects(delegate.execute(args, { agent: child, signal }), { code: 'DEPTH_EXCEEDED' })
      assert.equal(workerTools.get('interrupt_agent'), undefined)
      const message = 'task-1 / A / R1：已核对，详见约定入口'
      const receipt = await workerTools.get('send_message').execute({ agent: main.id, message }, { agent: child, signal })
      assert.deepEqual(receipt, { messageId: 'received' })
      assert.deepEqual(messages, [[child.id, main.id, message]])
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

// Mount the actual registry plugin. The host only supplies the scoped registrations and prompt hooks.
function mountCoordinator(t, registry, host) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  let root
  ctx.provide('tools', { setRoot(registry) {
    root = registry
    return root.include(host)
  } })
  ctx.provide('systemPrompt', { section: () => () => {}, getSectionOrder: () => 0 })
  registry.mod.apply(ctx, registry.config)
  return root
}

// Use DSH’s shipped board, projection and tool bindings; keep the session log in memory.
async function checkBoard(t, registry) {
  const { TeamService } = await load('@deepseek-ai/dsh-agent-team')
  const teamTools = await load('@deepseek-ai/dsh-tool-agent-team')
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
  await mount(ctx, TeamService)
  const host = new NativeToolRegistry()
  ctx.provide('tools', host)
  ctx.provide('systemPrompt', { section() {}, getSectionOrder: () => 0 })
  await mount(ctx, teamTools)
  const coordinator = mountCoordinator(t, registry, host)
  const ptc = new PtcToolRegistry(ctx, { name: 'run_code', config: ptcRoot.config })
  ptc.include(host)
  const visible = agent => (agent === lead ? coordinator : ptc).bindings(agent)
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
    assert.deepEqual(visible(agent).map(tool => tool.name).sort(), boardTools)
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

  await t.test('a local assignment can run before its parent finishes without unlocking downstream work', async () => {
    const main = await update(first, await create('汇总各仓库的调查结果'), 'claim')
    const downstream = await create('评估整体改造方案', [main.id])
    // Referencing the main task is not a dependency on its completion.
    const local = await call(first, 'create', { subject: '核实仓库 A', description: `所属主任务：${main.id}` })
    assert.equal(local.ready, true)
    const claimedLocal = await update(second, local, 'claim')
    await update(second, claimedLocal, 'complete')
    const current = await get(first, main.id)
    assert.equal(current.owner, first.id)
    assert.equal(current.status, 'in_progress')
    assert.equal((await get(lead, downstream.id)).ready, false)
    await update(first, current, 'complete')
    assert.equal((await get(lead, downstream.id)).ready, true)
  })

  await t.test('a four-repo survey missing one result must reopen before the downstream plan is dispatched', async () => {
    const main = await update(first, await create('核实 A、B、C、D 四仓'), 'claim')
    const next = await create('四仓方案', [main.id])
    const inputs = []
    for (const repo of ['A', 'B', 'C', 'D']) {
      const row = await call(first, 'create', { subject: `核实 ${repo}`, description: `主单 ${main.id}` })
      const owned = await update(second, row, 'claim')
      inputs.push(repo === 'D' ? owned : await update(second, owned, 'complete'))
    }
    // The parent reference is descriptive. The board itself accepts this premature completion.
    const premature = await update(first, main, 'complete')
    assert.equal((await get(lead, next.id)).ready, true)
    assert.deepEqual(inputs.filter(item => item.status !== 'completed').map(item => item.subject), ['核实 D'])
    const reopened = await update(lead, premature, 'reopen')
    assert.equal(reopened.owner, undefined)
    assert.equal((await get(lead, next.id)).ready, false)
    const assigned = await update(lead, reopened, 'reassign', { owner: first.id })
    await update(second, inputs[3], 'complete')
    for (const row of inputs) assert.equal((await get(first, row.id)).status, 'completed')
    await update(first, assigned, 'complete')
    assert.equal((await get(lead, next.id)).ready, true)
  })

  await t.test('a reopened input can finish at a new version without changing a running consumer revision', async () => {
    const base = await update(first, await create('分片规则 R1'), 'claim')
    const r1 = await update(first, base, 'complete')
    const table = await update(second, await create('表 A 适配 R1', [r1.id]), 'claim')
    const next = await create('基于表 A 的读写验证', [table.id])
    const reopened = await update(lead, r1, 'reopen')
    const changed = await update(lead, reopened, 'edit', { description: 'R2：改用商户 ID' })
    const r2 = await update(first, await update(first, changed, 'claim'), 'complete')
    assert.equal(r2.status, r1.status)
    assert.notEqual(r2.description, r1.description)
    const current = await get(second, table.id)
    assert.equal(current.revision, table.revision) // checking only this number misses R1 → R2
    const paused = await update(lead, current, 'edit', { description: '暂停：R1 已失效，等待 R2 复验' })
    await assert.rejects(update(second, table, 'complete'), { code: 'TEAM_TASK_STALE_REVISION' })
    assert.equal(paused.status, 'in_progress') // a note is not a runtime lock
    assert.equal((await get(lead, next.id)).ready, false)
  })

  await t.test('reopening only the first input does not block indirect consumers', async () => {
    const a = await update(first, await update(first, await create('前置 A'), 'claim'), 'complete')
    const b = await update(second, await update(second, await create('中间 B', [a.id]), 'claim'), 'complete')
    const c = await create('下游 C', [b.id])
    await update(lead, a, 'reopen')
    assert.equal((await get(lead, c.id)).ready, true)
    await update(lead, b, 'reopen')
    assert.equal((await get(lead, c.id)).ready, false)
  })

  await t.test('overlapping write scopes warn but do not serialize two owners', async () => {
    const request = { subject: '共享数据源', description: '更新配置', write_scopes: ['shared/config'] }
    const a = await update(first, await call(lead, 'create', request), 'claim')
    const b = await update(second, await call(lead, 'create', request), 'claim')
    assert.equal(b.status, 'in_progress')
    assert.ok(b.writeScopeWarnings.some(warning => warning.includes(a.id)))
    await assert.rejects(update(first, b, 'reassign', { owner: first.id }), { code: 'TEAM_LEAD_REQUIRED' })
  })

  await ctx.agentTeams.setEnabled(lead, false)
  for (const agent of [lead, ...members]) assert.deepEqual(visible(agent), [])
}
