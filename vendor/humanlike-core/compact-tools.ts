/**
 * 多合一工具紧凑封装（compactTools=true）：
 * 把同一子模块的多个读写工具合并为单个 action 调度工具，显著减少工具 Schema 占用与选错工具幻觉。
 */
import type { ToolDef } from 'cortico/core/types.ts'
import type { HumanlikeModuleName } from './config.ts'

export interface CompactModuleSpec {
  name: string
  description: string
  actions: Record<string, { tool: string; preset?: Record<string, unknown> }>
}

export const COMPACT_MODULE_SPECS: Partial<Record<HumanlikeModuleName, CompactModuleSpec>> = {
  affinity: {
    name: 'humanlike_affinity',
    description: '关系与群氛围管理工具（action=get/adjust/list/group_vibe_get/group_vibe_set/group_vibe_list）。',
    actions: {
      get: { tool: 'humanlike_affinity_get' },
      adjust: { tool: 'humanlike_affinity_adjust' },
      list: { tool: 'humanlike_affinity_list' },
      group_vibe_get: { tool: 'humanlike_group_vibe', preset: { action: 'get' } },
      group_vibe_set: { tool: 'humanlike_group_vibe', preset: { action: 'set' } },
      group_vibe_list: { tool: 'humanlike_group_vibe', preset: { action: 'list' } },
    },
  },
  life: {
    name: 'humanlike_life',
    description: '生活作息与状态管理工具（action=now/set/event/tick/reach）。',
    actions: {
      now: { tool: 'humanlike_life_now' },
      set: { tool: 'humanlike_life_set' },
      event: { tool: 'humanlike_life_event' },
      tick: { tool: 'humanlike_life_tick' },
      reach: { tool: 'humanlike_life_reach' },
    },
  },
  together: {
    name: 'humanlike_together',
    description: '共同经历与待续话题管理工具（action=recall/note/thread/resolve）。',
    actions: {
      recall: { tool: 'humanlike_together_recall' },
      note: { tool: 'humanlike_together_note' },
      thread: { tool: 'humanlike_together_thread' },
      resolve: { tool: 'humanlike_together_resolve' },
    },
  },
  mind: {
    name: 'humanlike_mind',
    description: '惦记事项与提醒管理工具（action=want/list/done/drop）。',
    actions: {
      want: { tool: 'humanlike_mind_want' },
      list: { tool: 'humanlike_mind_list' },
      done: { tool: 'humanlike_mind_done' },
      drop: { tool: 'humanlike_mind_drop' },
    },
  },
  learn: {
    name: 'humanlike_learn',
    description: '联网学梗与口语笔记管理工具（action=search/note/recall/forget）。',
    actions: {
      search: { tool: 'humanlike_learn_search' },
      note: { tool: 'humanlike_learn_note' },
      recall: { tool: 'humanlike_learn_recall' },
      forget: { tool: 'humanlike_learn_forget' },
    },
  },
  feeling: {
    name: 'humanlike_feeling',
    description: '她自己的情绪：action="now" 看此刻哪几条还没退，action="feel" 拨一下（changes 对象，可带 why）。',
    actions: {
      now: { tool: 'humanlike_feeling_now' },
      feel: { tool: 'humanlike_feeling_feel' },
    },
  },
}

/** 根据模块原始工具声明构造合并后的多合一工具声明（供运行时与 describe.json 共享）。 */
export function buildCompactModuleToolDecls(rawTools: Array<Omit<ToolDef, 'handler'>>): Array<Omit<ToolDef, 'handler'>> {
  const byName = new Map(rawTools.map((t) => [t.name, t]))
  const out: Array<Omit<ToolDef, 'handler'>> = []
  for (const spec of Object.values(COMPACT_MODULE_SPECS)) {
    if (!spec) continue
    const props: Record<string, unknown> = {
      action: { type: 'string', enum: Object.keys(spec.actions), description: '要执行的操作类型。' },
    }
    let hasWrite = false
    for (const entry of Object.values(spec.actions)) {
      const t = byName.get(entry.tool)
      if (!t) continue
      if (t.tags?.includes('write')) hasWrite = true
      const rawProps = (t.parameters as { properties?: Record<string, unknown> })?.properties ?? {}
      for (const [k, v] of Object.entries(rawProps)) {
        if (k !== 'action' && !(k in props)) props[k] = v
      }
    }
    out.push({
      name: spec.name,
      description: spec.description,
      tags: [hasWrite ? 'write' : 'read'],
      parameters: { type: 'object', additionalProperties: false, properties: props, required: ['action'] } as ToolDef['parameters'],
    })
  }
  return out
}

/** 从 COMPACT_MODULE_SPECS 单一数据源生成「旧独立工具名 → 合并工具调用写法」映射表。 */
const COMPACT_TOOL_REWRITE_MAP: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>()
  for (const spec of Object.values(COMPACT_MODULE_SPECS)) {
    if (!spec) continue
    for (const [action, entry] of Object.entries(spec.actions)) {
      if (!map.has(entry.tool)) {
        map.set(entry.tool, `${spec.name}(action="${action}")`)
      }
    }
  }
  return map
})()

const COMPACT_TOOL_RE = new RegExp(
  `\\b(${[...COMPACT_TOOL_REWRITE_MAP.keys()].sort((a, b) => b.length - a.length).join('|')})\\b`,
  'g',
)

/** 在 compactTools 模式下，把提示词或工具回执里的旧独立工具名自动改写为合并工具调用写法。 */
export function rewriteCompactToolRefs(text: string): string {
  if (!text) return text
  return text.replace(COMPACT_TOOL_RE, (m) => COMPACT_TOOL_REWRITE_MAP.get(m) ?? m)
}

/** 将某模块的一组运行时工具包装为一个多合一 action 调度工具，并自动改写回执里的旧工具名。 */
export function compactModuleTools(modId: HumanlikeModuleName, rawTools: ToolDef[]): ToolDef[] {
  const spec = COMPACT_MODULE_SPECS[modId]
  if (!spec) return rawTools
  const byName = new Map(rawTools.map((t) => [t.name, t]))
  const [decl] = buildCompactModuleToolDecls(rawTools).filter((d) => d.name === spec.name)
  if (!decl) return rawTools
  return [{
    ...decl,
    handler: async (args, context) => {
      const action = String(args.action ?? '')
      const entry = spec.actions[action]
      const target = entry ? byName.get(entry.tool) : undefined
      if (!target) return `不支持的操作 action="${action}"，可用：${Object.keys(spec.actions).join('/')}`
      const forwarded = entry?.preset ? { ...args, ...entry.preset } : args
      const res = await target.handler(forwarded, context)
      if (typeof res === 'string') return rewriteCompactToolRefs(res)
      if (res && typeof res === 'object' && typeof (res as { text?: unknown }).text === 'string') {
        return { ...res, text: rewriteCompactToolRefs((res as { text: string }).text) }
      }
      return res
    },
  }]
}
