import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import z from '@deepseek-ai/schemastery'

export const name = 'ptc-tool-allowlist'
export const inject = ['tools', 'systemPrompt', 'ptcRuntime']
export const Config = z.object({
  allow: z.array(z.string().min(1).required()).required(),
})

// The host includes a live, scope-aware source when it selects this root. Filter
// both paths, including agent-local tools that inherited-only masks would miss.
class AllowlistedPtcRegistry extends PtcToolRegistry {
  #allowed

  constructor(ctx, allow) {
    super(ctx, { name: 'run_code', host: 'bound' })
    this.#allowed = new Set(allow)
  }

  include(source) {
    return super.include({
      get: (name, scope) => this.#allowed.has(name) ? source.get(name, scope) : undefined,
      getAll: scope => source.getAll(scope).filter(tool => this.#allowed.has(tool.name)),
    })
  }
}

export function apply(ctx, { allow }) {
  if (!Array.isArray(allow) || !allow.length
    || allow.some(n => typeof n !== 'string' || n === 'run_code' || !/^[a-z][a-z0-9_]*$/.test(n))
    || new Set(allow).size !== allow.length) {
    throw new Error(`${name}: allow 必须是非空、无重复的工具名称列表，不能包含 run_code 或通配符`)
  }
  new AllowlistedPtcRegistry(ctx, allow).mountRoot()
}
