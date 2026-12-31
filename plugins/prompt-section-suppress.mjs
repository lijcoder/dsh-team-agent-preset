import { scopeOf } from '@deepseek-ai/dsh-scope'
import z from '@deepseek-ai/schemastery'

export const name = 'prompt-section-suppress'
export const inject = ['systemPrompt']
export const Config = z.object({
  sections: z.array(z.string().min(1).required()).required(),
})

export function apply(ctx, { sections }) {
  if (scopeOf(ctx) === undefined) throw new Error(`${name}: 不允许在全局作用域挂载`)
  if (!Array.isArray(sections) || !sections.length || new Set(sections).size !== sections.length
    || sections.some(id => typeof id !== 'string' || !/^tool:[a-z][a-z0-9_-]*$/.test(id))) {
    throw new Error(`${name}: sections 必须是非空、无重复的 tool: 段名列表，不支持通配符`)
  }

  // A scoped empty section shadows the Host even when the provider registers later.
  // The system prompt service owns cleanup. No tool registration or prompt rewrite.
  for (const id of sections) {
    const key = id.replace(/[:-]/g, '_').toUpperCase()
    const order = ctx.systemPrompt.getSectionOrder(key) ?? 0
    ctx.systemPrompt.section({ name: id, order, text: '' })
  }
}
