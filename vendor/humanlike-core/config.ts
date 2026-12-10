/**
 * 人味 World 的配置段：worlds.humanlike。
 *
 * v0.3.0：支持 7 个子模块独立开关（未启用的模块不启动定时器、不注册工具、不占前缀），
 * 并提供面向弱 RP / 轻快模型（如 DeepSeek 4.1 Flash）的人设中立表达强化开关 `rpBoost`。
 */
import type { ConfigGroup, ConfigProperty } from 'cortico/core/types.ts'
import { AFFINITY_CONFIG_GROUP, AFFINITY_DEFAULTS, type AffinityConfigSection } from './modules/affinity/config.ts'
import { LEARN_CONFIG_GROUP, LEARN_DEFAULTS, type LearnConfigSection } from './modules/learn/config.ts'
import { LIFE_CONFIG_GROUP, LIFE_DEFAULTS, type LifeConfigSection } from './modules/life/config.ts'
import { CLOCK_CONFIG_GROUP, CLOCK_DEFAULTS, type ClockConfigSection } from './modules/clock/config.ts'
import { TOGETHER_CONFIG_GROUP, TOGETHER_DEFAULTS, type TogetherConfigSection } from './modules/together/config.ts'
import { MIND_CONFIG_GROUP, MIND_DEFAULTS, type MindConfigSection } from './modules/mind/config.ts'
import { REAL_CONFIG_GROUP, REAL_DEFAULTS, type RealConfigSection } from './modules/real/config.ts'
import { FEELING_MODULE_CONFIG_GROUP, FEELING_MODULE_DEFAULTS, type FeelingModuleConfig } from './modules/feeling/config.ts'
import { VOICE_CONFIG_GROUP, VOICE_DEFAULTS, type VoiceConfigSection } from './modules/voice/config.ts'

export const MODULE_NAMES = ['affinity', 'learn', 'life', 'clock', 'together', 'mind', 'real', 'pulse', 'voice', 'feeling'] as const
export type HumanlikeModuleName = (typeof MODULE_NAMES)[number]

/** 开箱场景预设：custom=按下方独立开关；companion=私聊养崽/对象；group=水群乐子人；strong_model=强模型精简版。 */
export type HumanlikePreset = 'custom' | 'companion' | 'group' | 'strong_model' | 'ds_rp'

export interface HumanlikeModulesConfig {
  affinity: boolean
  learn: boolean
  life: boolean
  clock: boolean
  together: boolean
  mind: boolean
  real: boolean
  pulse: boolean
  voice: boolean
  feeling: boolean
}

export const HUMANLIKE_MODULES_DEFAULTS: HumanlikeModulesConfig = {
  affinity: true,
  learn: false,
  life: true,
  clock: false,
  together: true,
  mind: true,
  real: false,
  pulse: true,
  voice: false,
  feeling: false,
}

export interface HumanlikeConfigSection {
  enabled: boolean
  /** 开箱场景预设；选 custom 时完全按下方独立开关生效。 */
  preset?: HumanlikePreset
  /** 仅从旧版人味升级时，由操作者显式选择复制根目录旧文件。 */
  migrateLegacyData: boolean
  /** 面向弱 RP / 轻快模型（如 ds4.1flash）的人设中立人味强化段，去除客服腔与日志体。 */
  rpBoost: boolean
  /** 精简工具模式：把同类脉冲工具合并为 action 家族工具，减少工具表体积。 */
  compactTools: boolean
  /** 老用户可选补充提示词（也可以在「人味养成台」WebUI 里可视化编辑并切换追加/替代模式）。 */
  customPrompt?: string
  /** 七个子模块的独立开关；关闭的模块不启定时器、不暴露工具、不占前缀。 */
  modules: HumanlikeModulesConfig

  /** 情绪与交情（好感账、情绪块）。 */
  affinity: AffinityConfigSection
  /** 学过的东西（知识条目 + 上网查的源）。 */
  learn: LearnConfigSection
  /** 作息与存在节律。 */
  life: LifeConfigSection
  /** 时间感。 */
  clock: ClockConfigSection
  /** 一起过的时间（共同经历、悬着的话头）。 */
  together: TogetherConfigSection
  /** 它自己惦记的事（排期、自己的时间、每日回顾）。 */
  mind: MindConfigSection
  /** 看得见的事（桌面、花销、前缀来路、配置；全部只读）。 */
  real: RealConfigSection
  /** 她自己的八轴情绪（复用 cortico-world-feeling 的引擎）。 */
  feeling: FeelingModuleConfig
  /** 口风参照与自动学话（与 modules.voice 开关是两层：这个开关只决定 voice 子模块是否加载）。 */
  voice: VoiceConfigSection
}

export const HUMANLIKE_DEFAULTS: HumanlikeConfigSection = {
  enabled: false,
  preset: 'custom',
  migrateLegacyData: false,
  rpBoost: true,
  compactTools: true,
  customPrompt: '',
  modules: { ...HUMANLIKE_MODULES_DEFAULTS },
  affinity: { ...AFFINITY_DEFAULTS },
  learn: { ...LEARN_DEFAULTS },
  life: { ...LIFE_DEFAULTS },
  clock: { ...CLOCK_DEFAULTS },
  together: { ...TOGETHER_DEFAULTS },
  mind: { ...MIND_DEFAULTS },
  real: { ...REAL_DEFAULTS },
  feeling: { ...FEELING_MODULE_DEFAULTS },
  voice: { ...VOICE_DEFAULTS, learn: { ...VOICE_DEFAULTS.learn } },
}

/** 规范化子模块开关：优先套用非 custom 的场景预设，否则按 modules.* 或默认值。 */
export function resolveEnabledModules(cfg: Partial<HumanlikeConfigSection> | undefined): HumanlikeModulesConfig {
  // companion 与 strong_model 的模块开关逐字相同（差别只在 rpBoost，由 resolveRpBoost 单独处理）。
  if (cfg?.preset === 'companion' || cfg?.preset === 'strong_model') {
    return { affinity: true, learn: false, life: true, clock: false, together: true, mind: true, real: false, pulse: true, voice: false, feeling: false }
  }
  if (cfg?.preset === 'group') {
    return { affinity: true, learn: true, life: true, clock: false, together: false, mind: false, real: false, pulse: true, voice: false, feeling: false }
  }
  if (cfg?.preset === 'ds_rp') {
    // 弱 RP 模型（DeepSeek 系）全开：交情/学梗/作息/共同经历/惦记/心境 + 口风参照 + 内在情绪。
    return { affinity: true, learn: true, life: true, clock: false, together: true, mind: true, real: false, pulse: true, voice: true, feeling: true }
  }
  const raw = cfg?.modules
  return {
    affinity: typeof raw?.affinity === 'boolean' ? raw.affinity : HUMANLIKE_MODULES_DEFAULTS.affinity,
    learn: typeof raw?.learn === 'boolean' ? raw.learn : HUMANLIKE_MODULES_DEFAULTS.learn,
    life: typeof raw?.life === 'boolean' ? raw.life : HUMANLIKE_MODULES_DEFAULTS.life,
    clock: typeof raw?.clock === 'boolean' ? raw.clock : HUMANLIKE_MODULES_DEFAULTS.clock,
    together: typeof raw?.together === 'boolean' ? raw.together : HUMANLIKE_MODULES_DEFAULTS.together,
    mind: typeof raw?.mind === 'boolean' ? raw.mind : HUMANLIKE_MODULES_DEFAULTS.mind,
    real: typeof raw?.real === 'boolean' ? raw.real : HUMANLIKE_MODULES_DEFAULTS.real,
    pulse: typeof raw?.pulse === 'boolean' ? raw.pulse : HUMANLIKE_MODULES_DEFAULTS.pulse,
    voice: typeof raw?.voice === 'boolean' ? raw.voice : HUMANLIKE_MODULES_DEFAULTS.voice,
    feeling: typeof raw?.feeling === 'boolean' ? raw.feeling : HUMANLIKE_MODULES_DEFAULTS.feeling,
  }
}

/** 根据 preset 解析是否启用 rpBoost（strong_model 预设默认关闭，避免与强模型详细人设重复）。 */
export function resolveRpBoost(cfg: Partial<HumanlikeConfigSection> | undefined): boolean {
  if (cfg?.preset === 'strong_model') return false
  if (cfg?.preset === 'companion' || cfg?.preset === 'group' || cfg?.preset === 'ds_rp') return true
  return cfg?.rpBoost !== false
}

/**
 * 仅供显式迁移旧配置使用；运行中的 World 不调用它，不改写宿主持有的配置。
 * 已有总开关时以总开关为准，不能用遗留子开关覆盖操作者明确保存的 false。
 * @deprecated 新配置请使用 worlds.humanlike.enabled 与 worlds.humanlike.modules.*。
 */
export function hoistEnabled(section: Record<string, unknown>): void {
  const hasRoot = typeof section.enabled === 'boolean'
  let on = hasRoot ? section.enabled : false
  for (const name of MODULE_NAMES) {
    const sub = section[name]
    if (!sub || typeof sub !== 'object') continue
    const cfg = sub as Record<string, unknown>
    if (!hasRoot && cfg.enabled === true) on = true
    delete cfg.enabled
  }
  section.enabled = on
}

/** 总开关由宿主扩展卡片管理；这里声明人味总控与子模块按需开关。 */
const HUMANLIKE_ROOT_GROUP: ConfigGroup = {
  id: 'world:humanlike',
  owner: 'world:humanlike',
  schema: {
    type: 'object',
    title: '人味',
    description: '模块化陪伴与生活感扩展：按需开启子模块，未启用的模块不占系统前缀、不注册工具、不跑后台定时。',
    properties: {
      'worlds.humanlike.preset': {
        type: 'string',
        enum: ['custom', 'companion', 'group', 'strong_model', 'ds_rp'],
        title: '开箱场景预设',
        'x-hot': false,
        description: '新手一键选择：custom=按下方独立开关；companion=私聊养崽/对象（开启情绪陪伴与 rpBoost）；group=水群乐子人（开交情/学梗/作息/心境）；strong_model=强模型精简版（Gemini/Claude 等，自动关 rpBoost）；ds_rp=弱 RP 模型（DeepSeek 系）全开版：交情/学梗/作息/共同经历/惦记/心境 + 口风参照 + 内在情绪，并默认打开自动学话（voice.learn.enabled，可显式关掉）。修改后需重启人味 World。',
      },
      'worlds.humanlike.rpBoost': {
        type: 'boolean',
        title: '弱 RP 模型人味强化（去客服腔 / 情绪价值双轨）',
        'x-hot': true,
        description: '默认开启。用人设中立的简短正反对照帮轻快/弱 RP 模型（如 DeepSeek 4.1 Flash）戒掉客服腔和日志体，并区分群聊短句与私聊情绪陪伴，绝不塞入特定角色口癖或动作。重载前缀后生效。',
      },
      'worlds.humanlike.compactTools': {
        type: 'boolean',
        title: '精简工具模式（合并子模块家族工具）',
        'x-hot': false,
        description: '默认开启。将交情/作息/一起/惦记/学梗/心境各自的多工具合并为单一多动作入口，显著减少工具表体积与模型工具幻觉；关闭则展开为独立工具名。修改后需重启人味 World。',
      },
      'worlds.humanlike.customPrompt': {
        type: 'string',
        title: '老用户自定义补充提示词（可选）',
        'x-hot': true,
        description: '如果你已经养了一段时间、有自己的记忆与聊天规则，可以在这里填补充约束，或直接打开「人味养成台」可视化面板管理自定义提示词与自定义模块。',
      },
      'worlds.humanlike.modules.affinity': {
        type: 'boolean',
        title: '启用：情绪与交情（affinity）',
        'x-hot': false,
        description: '按账号记录交情分数与档位。默认开启；修改后需重启人味 World 并重载前缀。',
      },
      'worlds.humanlike.modules.life': {
        type: 'boolean',
        title: '启用：作息与生活状态（life）',
        'x-hot': false,
        description: '角色自己的状态线与小事记录。默认开启；修改后需重启人味 World 并重载前缀。',
      },
      'worlds.humanlike.modules.together': {
        type: 'boolean',
        title: '启用：一起过的时间（together）',
        'x-hot': false,
        description: '共同经历与悬着的话头。默认开启；修改后需重启人味 World 并重载前缀。',
      },
      'worlds.humanlike.modules.mind': {
        type: 'boolean',
        title: '启用：自己惦记的事（mind）',
        'x-hot': false,
        description: '角色自己记下的定时惦记与回顾。默认开启；修改后需重启人味 World 并重载前缀。',
      },
      'worlds.humanlike.modules.pulse': {
        type: 'boolean',
        title: '启用：心境余韵与内心碎碎念（pulse）',
        'x-hot': false,
        description: '情绪按时间自然衰减（避免秒切失忆）+ 仅自己可见的短期内心小纸条（24h 自动淡忘）。默认开启，零定时器，对弱 RP 模型友好。',
      },
      'worlds.humanlike.modules.learn': {
        type: 'boolean',
        title: '启用：联网学梗（learn）',
        'x-hot': false,
        description: '查网络词/游戏梗并记用法。默认关闭（避免与人册/MemoryStudio/联网工具重叠），需要时开启。',
      },
      'worlds.humanlike.modules.clock': {
        type: 'boolean',
        title: '启用：时间感（clock）',
        'x-hot': false,
        description: '报时与时段提醒。默认关闭（Cortico 0.2.x 事件帧与渠道已自带精确时间），需要时开启。',
      },
      'worlds.humanlike.modules.real': {
        type: 'boolean',
        title: '启用：看得见的事（real）',
        'x-hot': false,
        description: '只读桌面窗口、费用、前缀与配置观察。默认关闭（避免与 selfkit/WebUI 重叠），需要时开启。',
      },
      'worlds.humanlike.modules.voice': {
        type: 'boolean',
        title: '启用：口风参照（voice）',
        'x-hot': false,
        description: '从真实聊天片段里提炼句长、短句占比、标点习惯与口语虚词，生成「口风卡」并在回复贴近参考原句时提醒用自己的话改写。默认关闭，需要时开启。',
      },
      'worlds.humanlike.modules.feeling': {
        type: 'boolean',
        title: '启用：内在情绪（feeling）',
        'x-hot': false,
        description: '她自己的八轴情绪，按半衰期自己涨落，带反刍与心情好加速；只影响说话调子，不给任何人打分。默认关闭；开启后与 pulse、affinity 的提示词按「心情提示词怎么排」自动仲裁。',
      },
      'worlds.humanlike.migrateLegacyData': {
        type: 'boolean',
        title: '迁移旧版人味数据',
        'x-hot': false,
        description: '默认关闭。仅在确认根目录文件属于旧版人味并已备份时开启；重启后只复制 humanlike/ 内缺少的文件，不覆盖现有状态。迁移完成后关闭，避免以后误读独立扩展数据。',
      },
    },
  },
}

/** 把模块自己的键（`worlds.<模块>.x`）挪到 `worlds.humanlike.<模块>.x`；已经是新路径的原样留下。 */
function rebasedProperties(group: ConfigGroup, module: string): Record<string, ConfigProperty> {
  const from = `worlds.${module}.`
  const to = `worlds.humanlike.${module}.`
  const out: Record<string, ConfigProperty> = {}
  for (const [path, prop] of Object.entries(group.schema.properties)) {
    if (path.startsWith(to)) out[path] = prop
    else if (path.startsWith(from)) out[to + path.slice(from.length)] = prop
    else throw new Error(`配置组 world:${module} 的「${path}」既不在 ${from} 段也不在 ${to} 段里`)
  }
  return out
}

/** 模块自己的配置组：id、owner 与每条路径改到本 World 上，标题和内容原样。 */
function rebaseGroup(group: ConfigGroup, module: string): ConfigGroup {
  return {
    id: `world:humanlike.${module}`,
    owner: 'world:humanlike',
    schema: {
      type: 'object',
      title: group.schema.title,
      description: group.schema.description,
      properties: rebasedProperties(group, module),
    },
  }
}

/** 控制台按声明顺序渲染：总闸与子模块开关在前，随后是七个模块细项。 */
export const HUMANLIKE_CONFIG_GROUPS: readonly ConfigGroup[] = [
  HUMANLIKE_ROOT_GROUP,
  rebaseGroup(AFFINITY_CONFIG_GROUP, 'affinity'),
  rebaseGroup(LIFE_CONFIG_GROUP, 'life'),
  rebaseGroup(TOGETHER_CONFIG_GROUP, 'together'),
  rebaseGroup(MIND_CONFIG_GROUP, 'mind'),
  rebaseGroup(FEELING_MODULE_CONFIG_GROUP, 'feeling'),
  rebaseGroup(LEARN_CONFIG_GROUP, 'learn'),
  rebaseGroup(CLOCK_CONFIG_GROUP, 'clock'),
  rebaseGroup(REAL_CONFIG_GROUP, 'real'),
  rebaseGroup(VOICE_CONFIG_GROUP, 'voice'),
]
