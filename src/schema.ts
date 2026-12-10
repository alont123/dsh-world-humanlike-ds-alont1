/**
 * DSH 插件配置 Schema（@deepseek-ai/schemastery）与工具参数 JSON Schema 兼容层。
 */
import Schema from '@deepseek-ai/schemastery'
import {
  HUMANLIKE_DEFAULTS,
  HUMANLIKE_MODULES_DEFAULTS,
  type HumanlikeConfigSection,
} from '../vendor/humanlike-core/config.ts'

export interface HumanlikeBinding {
  /** 该养娃档案的唯一标识（用于数据目录 ~/.dsh/worlds/humanlike/<id>/）。 */
  id: string
  /** 绑定的 DSH 主会话 sessionId。 */
  sessionId: string
  /** 是否启用该绑定（默认 true）。 */
  enabled?: boolean
  /** 暂停主动推送（默认 false）。 */
  paused?: boolean
  /** 静默模式：所有主动事件改为 piggyback 注入，不主动打断会话（默认 false）。 */
  silentMode?: boolean
  /** 时区（默认 Asia/Shanghai）。 */
  timezone?: string
  /** 是否注册 DSH 专用的 humanlike_studio 管理工具（默认 true）。 */
  enableStudioTool?: boolean
  /** 完整透传 cortico-world-humanlike-alont1 的全部配置段（10 大子模块全支持）。 */
  humanlike?: Partial<HumanlikeConfigSection>
}

export interface DshHumanlikePluginConfig {
  /** 可选自定义根数据目录；默认 ~/.dsh/worlds/humanlike。 */
  dataDir?: string
  /** 主动唤醒事件防抖毫秒数（默认 1500ms）。 */
  wakeDebounceMs: number
  /** 多娃会话绑定列表（每只娃独立数据目录、独立状态、互不串味）。 */
  bindings: HumanlikeBinding[]
}

const BindingSchema = Schema.object({
  id: Schema.string().required().description('养娃档案 ID（用于独立数据目录）'),
  sessionId: Schema.string().required().description('绑定的 DSH 主会话 ID'),
  enabled: Schema.boolean().default(true).description('是否启用'),
  paused: Schema.boolean().default(false).description('暂停主动提醒/搭话'),
  silentMode: Schema.boolean().default(false).description('静默模式（仅随下次对话捎带，不主动唤醒）'),
  timezone: Schema.string().default('Asia/Shanghai').description('时区'),
  enableStudioTool: Schema.boolean().default(true).description('暴露 humanlike_studio 管理工具（备份/偏好/角色/自定义模块）'),
  humanlike: Schema.any().description('人味 World 完整配置（支持全部 10 大子模块与预设）'),
})

export const Config: Schema<DshHumanlikePluginConfig> = Schema.object({
  dataDir: Schema.string().description('自定义数据根目录（默认 ~/.dsh/worlds/humanlike）'),
  wakeDebounceMs: Schema.natural().default(1500).description('主动事件合并防抖时间（毫秒）'),
  bindings: Schema.array(BindingSchema).default([]).description('养娃会话绑定列表'),
})

/** 合并默认配置与用户绑定配置：默认启用 compactTools 与核心养娃模块，10 大模块均可自由开关。 */
export function resolveBindingHumanlikeConfig(binding: HumanlikeBinding): HumanlikeConfigSection {
  const user = (binding.humanlike ?? {}) as Partial<HumanlikeConfigSection>
  const baseModules = {
    ...HUMANLIKE_MODULES_DEFAULTS,
    feeling: true,
    ...(user.modules ?? {}),
  }
  return {
    ...HUMANLIKE_DEFAULTS,
    ...user,
    enabled: true,
    compactTools: user.compactTools !== false,
    modules: baseModules,
    affinity: { ...HUMANLIKE_DEFAULTS.affinity, ...(user.affinity ?? {}) },
    life: { ...HUMANLIKE_DEFAULTS.life, ...(user.life ?? {}) },
    together: { ...HUMANLIKE_DEFAULTS.together, ...(user.together ?? {}) },
    mind: { ...HUMANLIKE_DEFAULTS.mind, ...(user.mind ?? {}) },
    pulse: { ...HUMANLIKE_DEFAULTS.pulse, ...(user.pulse ?? {}) },
    learn: { ...HUMANLIKE_DEFAULTS.learn, ...(user.learn ?? {}) },
    clock: { ...HUMANLIKE_DEFAULTS.clock, ...(user.clock ?? {}) },
    real: { ...HUMANLIKE_DEFAULTS.real, ...(user.real ?? {}) },
    voice: {
      ...HUMANLIKE_DEFAULTS.voice,
      ...(user.voice ?? {}),
      learn: { ...HUMANLIKE_DEFAULTS.voice.learn, ...(user.voice?.learn ?? {}) },
    },
    feeling: { ...HUMANLIKE_DEFAULTS.feeling, ...(user.feeling ?? {}) },
  }
}

/** 校验 bindings 无重复 id / sessionId 且不含非法路径片段。 */
export function validateBindings(bindings: readonly HumanlikeBinding[]): void {
  const ids = new Set<string>()
  const sessions = new Set<string>()
  for (const b of bindings) {
    const id = String(b.id ?? '').trim()
    const sid = String(b.sessionId ?? '').trim()
    if (!id || /[/\\]|\.\./.test(id)) throw new Error(`人味绑定 id 无效：${id}`)
    if (!sid) throw new Error(`人味绑定 ${id} 缺少 sessionId`)
    if (ids.has(id)) throw new Error(`人味绑定 id 重复：${id}`)
    if (b.enabled !== false && sessions.has(sid)) throw new Error(`同一 DSH 会话不能重复绑定多份人味：${sid}`)
    ids.add(id)
    if (b.enabled !== false) sessions.add(sid)
  }
}

const UNSUPPORTED_SCHEMA_KEYS = new Set([
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'uniqueItems',
])

/** 剥离部分模型/DSH 工具校验器不支持的 JSON Schema 关键字，保留结构与类型校验。 */
export function stripUnsupportedJsonSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(schema)) {
    if (UNSUPPORTED_SCHEMA_KEYS.has(k)) continue
    if (k === 'properties' && v && typeof v === 'object') {
      out[k] = Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([pk, pv]) => [
          pk,
          pv && typeof pv === 'object' ? stripUnsupportedJsonSchema(pv as Record<string, unknown>) : pv,
        ]),
      )
    } else if (k === 'items' && v && typeof v === 'object') {
      out[k] = stripUnsupportedJsonSchema(v as Record<string, unknown>)
    } else {
      out[k] = v
    }
  }
  return out
}

/** 自包含工具参数校验（兼容所有 DSH 版本，涵盖 required / type / enum / 数值与长度约束）。 */
export function validateToolParams(
  rawSchema: Record<string, unknown>,
  _strippedSchema: Record<string, unknown>,
  value: unknown,
): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('工具参数必须是对象')
  }
  const obj = value as Record<string, unknown>
  const required = Array.isArray(rawSchema.required) ? (rawSchema.required as string[]) : []
  for (const req of required) {
    if (obj[req] === undefined) throw new Error(`缺少必填参数：${req}`)
  }
  const props = (rawSchema.properties ?? {}) as Record<string, Record<string, unknown>>
  for (const [k, propSchema] of Object.entries(props)) {
    const val = obj[k]
    if (val === undefined || !propSchema) continue
    if (Array.isArray(propSchema.enum) && !propSchema.enum.includes(val)) {
      throw new Error(`参数 ${k} 取值无效，允许：${propSchema.enum.join('/')}`)
    }
    if (propSchema.type === 'string' && typeof val !== 'string') throw new Error(`参数 ${k} 须为字符串`)
    if (propSchema.type === 'boolean' && typeof val !== 'boolean') throw new Error(`参数 ${k} 须为布尔值`)
    if (propSchema.type === 'number' && (typeof val !== 'number' || !Number.isFinite(val))) throw new Error(`参数 ${k} 须为数字`)
    if (propSchema.type === 'integer' && (typeof val !== 'number' || !Number.isSafeInteger(val))) {
      throw new Error(`参数 ${k} 须为安全整数`)
    }
    if (typeof propSchema.minimum === 'number' && typeof val === 'number' && val < propSchema.minimum) {
      throw new Error(`参数 ${k} 不能小于 ${propSchema.minimum}`)
    }
    if (typeof propSchema.maximum === 'number' && typeof val === 'number' && val > propSchema.maximum) {
      throw new Error(`参数 ${k} 不能大于 ${propSchema.maximum}`)
    }
    if (typeof propSchema.minLength === 'number' && typeof val === 'string' && val.length < propSchema.minLength) {
      throw new Error(`参数 ${k} 长度不能少于 ${propSchema.minLength}`)
    }
    if (typeof propSchema.maxLength === 'number' && typeof val === 'string' && val.length > propSchema.maxLength) {
      throw new Error(`参数 ${k} 长度不能超过 ${propSchema.maxLength}`)
    }
  }
}
