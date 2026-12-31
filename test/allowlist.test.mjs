import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { name, patch, root } from '../scripts/runtime.mjs'
import { mount, profileLoader } from './profile.mjs'

// Test the linked checkout too. The archive tests separately exercise physical package copies.
test('Team filters the SDK and the runtime functions without restricting the stock Worker or another preset', {
  skip: !process.env.DSH_INSTALL_DIR && 'set DSH_INSTALL_DIR for the scope integration test',
}, async t => {
  const parent = realpathSync(tmpdir())
  const home = mkdtempSync(join(parent, 'team-scope-'))
  t.after(() => {
    assert.equal(dirname(realpathSync(home)), parent)
    rmSync(home, { recursive: true })
  })
  const dir = join(home, 'profiles', 'test')
  const link = join(dir, 'node_modules', name)
  mkdirSync(dirname(link), { recursive: true })
  symlinkSync(root, link, 'junction')
  const load = await profileLoader(t, dir)
  const { Context } = await load('@deepseek-ai/cordis')
  const { default: Tools, defineTool } = await load('@deepseek-ai/dsh-tools')
  const { ToolStep } = await load('@deepseek-ai/dsh-tools/pipeline')
  const { createScope } = await load('@deepseek-ai/dsh-scope')
  const { loadOverlayPatches } = await load('@deepseek-ai/dsh-app-boot')
  const { default: Loader } = await load('@deepseek-ai/cordis-plugin-loader')
  const { default: Presets } = await load('@deepseek-ai/dsh-agent-preset-registry')
  const [{ insert: [row] }] = loadOverlayPatches('dsh', join(link, patch))
  const { plugins } = row.config
  const entry = plugins.find(p => p.id === 'tool-registry-ptc')
  const suppressor = plugins.find(p => p.id === 'prompt-section-suppress')
  const control = plugins.find(p => p.id === 'tool-subagent-control')
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  ctx.baseUrl = pathToFileURL(join(dir, 'cordis.yml')).href
  await mount(ctx, Loader)
  for (const service of ['session-data-persisted', 'session-projection', 'system-prompt']) {
    await mount(ctx, (await load(`@deepseek-ai/dsh-${service}`)).default)
  }
  await mount(ctx, Tools)
  ctx.provide('agents', {})
  ctx.provide('subagents', { namesOf: () => ({ self: 'lead' }) })
  await mount(ctx, Presets, { default: 'team' })
  ctx.provide('workingDirectory', { ensure: async () => home })
  // Capture the program boundary, not just the prompt. No language model, terminal or real file reads.
  let received
  ctx.provide('ptcRuntime', {
    language: 'typescript', programFormat: 'repl', retainsState: false,
    resolve: request => ({ ...request, timeoutMs: 60000 }),
    async run(spec) {
      const tools = spec.bindings[0].functions
      received = Object.keys(tools).sort()
      assert.equal(await tools.read({}), 'read')
      return { output: [] }
    },
  })
  async function scope(key) {
    let result
    await mount(ctx, Object.assign(inner => { result = createScope(inner, key) }, {
      inject: ['tools', 'systemPrompt', 'ptcRuntime', 'workingDirectory'],
    }))
    return result
  }
  // Mount the actual Team policies and controls without unrelated UI providers.
  const retire = await ctx.agentPresets.register({ id: 'team', plugins: [entry, suppressor, control] })
  const closePtc = await ctx.agentPresets.register({ id: 'ptc', plugins: [
    { id: 'tool-registry-ptc', name: '@deepseek-ai/dsh-tool-registry-ptc' },
    { ...control, config: { interrupt: false } },
  ] })
  const lead = { id: 'team', session: { id: 'team', append() {} } }
  const worker = { id: 'worker', session: { id: 'worker' } }
  const leadScope = await scope(lead)
  lead.ctx = leadScope.ctx
  worker.ctx = (await scope(worker)).ctx
  await ctx.agentPresets.mount(lead.ctx, 'team')
  await ctx.agentPresets.mount(worker.ctx, 'ptc')
  function marker(owner, name) {
    return owner.tools.register(defineTool({
      name, description: 'Offline marker', parameters: {},
      output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
      async execute() { return name },
    }))
  }
  const forbidden = ['terminal_open', 'terminal_list', 'terminal_signal', 'terminal_read', 'terminal_close',
    'terminal_send', 'user_terminal_list', 'user_terminal_read', 'session_search', 'session_trace',
    'session_event_search', 'session_event_trace', 'session_event_read', 'other_extension']
  marker(ctx, 'other_extension')
  const ids = ['tool:pty', 'tool:pty-panel', 'tool:session-query']
  const { renderPrompt } = await load('@deepseek-ai/dsh-system-prompt')
  const suppression = await load(suppressor.name)
  await t.test('a scoped override rejects invalid names and cannot be mounted globally', () => {
    assert.deepEqual(suppressor.config.sections, ids)
    assert.throws(() => suppression.apply(ctx, { sections: ids }), /全局/)
    for (const sections of [[], ['tool:pty', 'tool:pty'], ['tool:*'], ['tools:sdk'], ['tool:pty', 'safety:rules']]) {
      assert.throws(() => suppression.apply(worker.ctx, { sections }), /sections/)
    }
  })

  // Register the real Host providers after the preset. Never open a terminal or inspect user history.
  ctx.provide('terminals', { registerBackend() {} })
  ctx.provide('terminalController', {})
  ctx.provide('sandboxPolicy', {})
  ctx.provide('sessionQuery', {})
  for (const key of ['tool-terminal', 'terminal-panel', 'tool-session-query']) {
    await mount(ctx, await load(`@deepseek-ai/dsh-${key}`), {})
  }
  ctx.systemPrompt.section({ name: 'tool:pty-extra', text: 'Other tool guidance', order: 1711 })
  ctx.systemPrompt.section({ name: 'safety:rules', text: 'Permission checks still apply', order: 1712 })
  async function checkGuidance(agent, hidden) {
    const toolStep = ToolStep.capture(ctx.tools, agent)
    const assembly = await ctx.systemPrompt.assemble({ scope: agent, toolStep })
    const body = renderPrompt(assembly)
    for (const [i, text] of ['Use a terminal session only', 'Terminals you open with terminal_open', 'Use session_search to find'].entries()) {
      const section = assembly.sections.find(s => s.name === ids[i])
      assert.equal(Boolean(section?.text.trim()), !hidden, ids[i])
      assert.equal(body.includes(text), !hidden, text)
    }
    assert.ok(body.includes('Other tool guidance'))
    assert.ok(body.includes('Permission checks still apply'))
  }
  await t.test('only the configured Host text disappears from Team; stock PTC keeps the three sections', async () => {
    await checkGuidance(lead, true)
    await checkGuidance(worker, false)
  })
  for (const name of ['read', 'write', 'subagent']) marker(ctx, name)
  marker(lead.ctx, 'agent_local')
  const allowed = ['read', 'write', 'subagent', 'list_agents', 'interrupt_agent', 'send_message'].sort()
  async function step(agent, expected) {
    const toolStep = ToolStep.capture(ctx.tools, agent)
    assert.deepEqual(toolStep.declarations.map(tool => tool.name), ['run_code'])
    const assembly = await ctx.systemPrompt.assemble({ scope: agent, toolStep })
    const sdk = assembly.sections.find(section => section.name === 'tools:sdk').text
    const names = [...sdk.matchAll(/tools[.]([a-z_]+): \(args:/g)].map(m => m[1]).sort()
    assert.deepEqual(names, expected)
    return toolStep
  }
  async function execute(toolStep, expected) {
    received = undefined
    await toolStep.declarations[0].execute({ code: 'tools.read({})', description: 'Offline SDK check' }, {
      agent: toolStep.agent, toolStep, name: 'run_code', callId: 'probe', rootCallId: 'probe',
      token: Symbol('probe'), signal: new AbortController().signal, deferContext() {}, concludeTurn() {},
    })
    assert.deepEqual(received, expected)
  }
  const first = await step(lead, allowed)
  marker(ctx, 'late_host')
  marker(lead.ctx, 'late_local')
  const all = [...entry.config.allow].sort()
  const remove = all.filter(n => !allowed.includes(n)).map(n => marker(ctx, n))
  await execute(first, allowed) // New optional providers wait for the next step.
  assert.equal(all.length, 20)
  await execute(await step(lead, all), all)

  await t.test('another preset can reuse the same plugin with its own allowlist', async () => {
    const other = { id: 'reader', session: { id: 'reader', append() {} } }
    const otherScope = await scope(other)
    other.ctx = otherScope.ctx
    const close = await ctx.agentPresets.register({ id: 'reader', plugins: [
      { id: 'reader-ptc', name: entry.name, config: { allow: ['read', 'other_extension'] } },
    ] })
    try {
      await ctx.agentPresets.mount(other.ctx, 'reader')
      const readerTools = ['other_extension', 'read']
      await execute(await step(other, readerTools), readerTools)
      await execute(await step(lead, all), all)
    } finally {
      await otherScope.dispose()
      await close()
    }
  })

  for (const dispose of remove) dispose()
  await execute(await step(lead, allowed), allowed)
  const lift = lead.ctx.tools.restrict({ deny: ['write'] })
  await step(lead, allowed.filter(n => n !== 'write'))
  lift()
  await step(lead, allowed)
  const ordinary = [...forbidden, 'late_host', 'wait_agent', 'list_agents', 'send_message', 'read', 'write', 'subagent'].sort()
  await step(worker, ordinary)
  await ctx.agentPresets.mount(lead.ctx, 'ptc')
  await checkGuidance(lead, false)
  await step(lead, [...ordinary, 'late_local', 'agent_local'].sort())
  await ctx.agentPresets.mount(lead.ctx, 'team')
  await retire() // Already mounted Agents retain their original revision.
  await checkGuidance(lead, true)
  const next = await step(lead, allowed)
  await execute(next, allowed)
  await leadScope.dispose()
  await step(worker, ordinary)
  await checkGuidance(worker, false)
  await closePtc()
})
