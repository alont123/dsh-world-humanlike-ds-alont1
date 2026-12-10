/**
 * 「口风参照 · 自动学话」配置段：worlds.humanlike.voice.*
 *
 * 本包 cfg 是 spread 快照，热改到不了运行中的 VoiceWorld，
 * 所以这组旋钮一律标 x-hot:false，描述明确写「重启 World 生效」。
 */
import type { ConfigGroup } from 'cortico/core/types.ts'

export interface VoiceLearnConfigSection {
  /** 学话总开关；默认关。 */
  enabled: boolean
  /** 来源白名单，竖线分隔；留空=不限来源。 */
  sources: string
  /** 半衰期（天）。 */
  halfLifeDays: number
  /** 日桶保留天数。 */
  keepDays: number
  /** 加权条数门槛。 */
  minMessages: number
  /** 同步节流（秒）。 */
  syncGapSec: number
  /** 单次最多追的游标条数。 */
  maxCatchUp: number
  /** 每人每日封顶（只作用多人场合）。 */
  speakerCap: number
  /** 候选原话缓冲上限。 */
  bufferCap: number
  /** 例句硬门屏蔽词，竖线分隔；force 可豁免。 */
  blockWords: string
}

export interface VoiceConfigSection {
  /** 进前缀的场合，竖线分隔。 */
  promptScenes: string
  /** 是否把口风卡里人审过的参考句（最多 3 句）接在统计后面进前缀；默认关。 */
  showExamples: boolean
  learn: VoiceLearnConfigSection
}

export const VOICE_DEFAULTS: VoiceConfigSection = {
  promptScenes: 'default',
  showExamples: false,
  learn: {
    enabled: false,
    sources: '',
    halfLifeDays: 14,
    keepDays: 60,
    minMessages: 30,
    syncGapSec: 60,
    maxCatchUp: 300,
    speakerCap: 50,
    bufferCap: 100,
    blockWords: '',
  },
}

const REBOOT = '重启 World 生效。'

export const VOICE_CONFIG_GROUP: ConfigGroup = {
  id: 'world:voice',
  owner: 'world:voice',
  schema: {
    type: 'object',
    title: '口风参照 · 自动学话',
    description: '从真人入站消息里只学节奏与闭集词频，不存原文进前缀；默认关闭，零模型调用。',
    properties: {
      'worlds.voice.promptScenes': {
        type: 'string',
        title: '进前缀的场合（竖线分隔）',
        'x-hot': false,
        description: `例如 default|group；只渲染这里列出的场合。重启 World 生效。`,
      },
      'worlds.voice.showExamples': {
        type: 'boolean',
        title: '口风卡参考句进前缀',
        'x-hot': false,
        description: '默认关闭。开启后把该场合口风卡里人审过的参考句（最多 3 句：最短 / 中位 / 最长）接在口风统计后面，给弱 RP 模型做语气 few-shot。参考句只来自 humanlike_voice(action="feed"/"learn") 的人工收录，不会自动采集进前缀。重启 World 生效。',
      },
      'worlds.voice.learn.enabled': {
        type: 'boolean',
        title: '启用自动学话',
        'x-hot': false,
        description: `默认关闭；开启后从事件库按游标增量采集真人入站消息，只抽数字统计。${REBOOT}`,
      },
      'worlds.voice.learn.sources': {
        type: 'string',
        title: '采集来源（留空不限，竖线分隔白名单）',
        'x-hot': false,
        description: `留空=不限来源，收所有真人入站聊天消息；填入则用竖线分隔的白名单收窄来源。${REBOOT}`,
      },
      'worlds.voice.learn.halfLifeDays': {
        type: 'integer',
        minimum: 1,
        maximum: 365,
        title: '学话半衰期（天）',
        'x-hot': false,
        description: `默认 14 天；越近的消息权重越高。${REBOOT}`,
      },
      'worlds.voice.learn.keepDays': {
        type: 'integer',
        minimum: 7,
        maximum: 365,
        title: '日桶保留天数',
        'x-hot': false,
        description: `默认 60 天；只存按日聚合的数字，不存原文。${REBOOT}`,
      },
      'worlds.voice.learn.minMessages': {
        type: 'integer',
        minimum: 5,
        maximum: 5000,
        title: '学话卡起步门槛（加权条数）',
        'x-hot': false,
        description: `默认 30 条；不够就继续用旧版口风卡。${REBOOT}`,
      },
      'worlds.voice.learn.syncGapSec': {
        type: 'integer',
        minimum: 5,
        maximum: 3600,
        title: '采集节流（秒）',
        'x-hot': false,
        description: `默认 60 秒；同步推迟到回合钩子返回后。${REBOOT}`,
      },
      'worlds.voice.learn.maxCatchUp': {
        type: 'integer',
        minimum: 100,
        maximum: 5000,
        title: '单次最多追条数',
        'x-hot': false,
        description: `默认 300 条；余下留给下次，水位只推进到已处理处。${REBOOT}`,
      },
      'worlds.voice.learn.speakerCap': {
        type: 'integer',
        minimum: 1,
        maximum: 500,
        title: '每人每日封顶（仅群聊）',
        'x-hot': false,
        description: `默认 50 条；防止一个话痨定义群口风，私聊不封顶。${REBOOT}`,
      },
      'worlds.voice.learn.bufferCap': {
        type: 'integer',
        minimum: 10,
        maximum: 500,
        title: '待审阅候选缓冲上限',
        'x-hot': false,
        description: `默认 100 条；候选只在工具回执里出现，不进系统前缀。${REBOOT}`,
      },
      'worlds.voice.learn.blockWords': {
        type: 'string',
        title: '例句屏蔽词（竖线分隔）',
        'x-hot': false,
        description: `默认空；命中则不收录进例句卡，带 force 可豁免软门。${REBOOT}`,
      },
    },
  },
}
