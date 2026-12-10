import { RoomSense } from './room.ts'
/**
 * 人味 World（v0.3.0）：按子模块开关动态挂载，未启用的模块不启定时器、不注册工具、不占前缀。
 * 持久状态收在 `<dataDir>/humanlike/` 下，避免与独立安装的同名 World 冲突。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { OutputHygiene } from './hygiene.ts'
import { dispatchStudioRpc } from './studio.ts'
import { sanitizeIntent } from './store-util.ts'
import type { Language } from 'cortico/core/language.ts'
import type {
  EventEnvelope,
  OutputTap,
  PromptVarDecl,
  ShutdownExternalCheck,
  ToolDef,
  World,
  WorldWebUiDecl,
  WorldHost,
  WorldLamp,
  WorldPanelDecl,
  WorldStreamSocket,
} from 'cortico/core/types.ts'

/** 控制台一个 World 最多画几盏灯；与框架里的上限一致。 */
const LAMP_MAX = 7
/** 前缀字节数换 token 的粗略系数；doctor 统计与预览 breakdown 共用同一口径。 */
import {
  HUMANLIKE_CONFIG_GROUPS,
  HUMANLIKE_DEFAULTS,
  resolveEnabledModules,
  resolveRpBoost,
  type HumanlikeConfigSection,
  type HumanlikeModuleName,
} from './config.ts'
import { migrateLegacyData, type MigrationResult } from './migrate.ts'
import { CustomStore } from './custom-store.ts'
import { AffinityWorld, isInboundChatMessage } from './modules/affinity/world.ts'
import { LearnWorld } from './modules/learn/world.ts'
import { LifeWorld } from './modules/life/world.ts'
import { computeUtility } from './modules/life/utility.ts'
import { ClockWorld } from './modules/clock/world.ts'
import { TogetherWorld } from './modules/together/world.ts'
import { MindWorld } from './modules/mind/world.ts'
import { RealWorld } from './modules/real/world.ts'
import { PulseWorld } from './modules/pulse/world.ts'
import { VoiceWorld } from './modules/voice/world.ts'
import { FeelingModule, rewriteFeelingNudge } from './modules/feeling/world.ts'
import { DECLINE_MULTIPLIER_CAP, RhythmScheduler } from './rhythm.ts'
import { CrossWorldAggregator } from './cross-world.ts'
import { AgencyEngine } from './agency.ts'
import { buildCompactModuleToolDecls, compactModuleTools, rewriteCompactToolRefs } from './compact-tools.ts'
import { buildDoctorSnapshot } from './doctor.ts'
import { HumanlikeBus } from './bus.ts'

const ENV_PROMPT_FILE = fileURLToPath(new URL('./ENV_PROMPT.md', import.meta.url))

export const HUMANLIKE_DOCTOR_TEXT = '读取人味子模块启用状态、数据文件健康度、统一节律闸门、跨 World 事件流状态及当前前缀字节/token 统计；不修改数据。'
export const HUMANLIKE_DOCTOR_TOOL_DECL: Omit<ToolDef, 'handler'> = {
  name: 'humanlike_doctor',
  description: HUMANLIKE_DOCTOR_TEXT,
  tags: ['read'],
  parameters: { type: 'object', additionalProperties: false, properties: {} },
}

export const HUMANLIKE_AGENCY_TOOL_DECL: Omit<ToolDef, 'handler'> = {
  name: 'humanlike_agency',
  description:
    '管理自己的念头孵化器与待分享口袋（防 6 小时同话题复读）。'
    + 'action="status" 查看；'
    + 'action="idea" 攒一个平时好奇、留到空闲时自己去查的念头；'
    + 'action="resolve_idea" 标为已探索；'
    + 'action="pocket" 把查到的好玩内容或想找时机说的话放进口袋（不打扰时先攒着，等合适时机再聊）；'
    + 'action="shared" 标为已聊完（自动记入 6 小时防复读）；'
    + 'action="drop" 删掉某条；'
    + 'action="tidy" 整理过期/重复念头并汇总近期热聊话题与记忆堆积情况。',
  tags: ['write'],
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      action: { type: 'string', enum: ['status', 'idea', 'resolve_idea', 'pocket', 'shared', 'drop', 'tidy'], description: '操作类型。' },
      id: { type: 'string', description: '条目 id（resolve_idea / shared / drop 可选或必填）。' },
      topic: { type: 'string', description: '[idea/pocket] 简短主题（如「新番」「显卡降价」）。' },
      why: { type: 'string', description: '[idea] 为什么好奇。' },
      content: { type: 'string', description: '[pocket] 想分享的一句话或发现。' },
      target: { type: 'string', description: '[pocket] 想分享给谁（可选）。' },
      ttlHours: { type: 'integer', minimum: 1, maximum: 720, description: '有效小时数（idea 默认 168，pocket 默认 24）。' },
    },
    required: ['action'],
  },
}

export const HUMANLIKE_FEEDBACK_TOOL_DECL: Omit<ToolDef, 'handler'> = {
  name: 'humanlike_feedback',
  description:
    '当你对她的主动提醒（搭话、到点提醒、情绪提醒）收到本人当场回应时调用：接受或顺着聊 accepted=true；被婉拒（如"先别吵""等会儿"）accepted=false。用户没有回应这条提醒就不要调用。婉拒会让下次主动提醒的间隔自动拉长，接受即恢复。',
  tags: ['write'],
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      accepted: { type: 'boolean', description: '用户是否接受/顺着聊了这次主动提醒。' },
    },
    required: ['accepted'],
  },
}

/** 面向弱 RP / 轻快模型（如 ds4.1flash / DeepSeek / Qwen）的人设中立语感引导：用少样本对照代替长禁令，贴近真人日常打字。 */
const RP_BOOST_TEXT = [
  '## 聊天语感参考（专为轻快模型去 AI 味；具体人设、称呼和记忆完全听 CONSTITUTION 的）',
  '',
  '- **像真人发微信/QQ 一样直接开口**：用自然口语直接开口（单条或顺手分短气泡，节奏听你的人设），想到啥说啥，说完就停，不垫话、不写总结升华，也不每句末尾反问。',
  '  - ❌ `我完全理解你的感受，这不仅让人难受，希望能帮到你。` → ✅ `这也太倒霉了，没淋着吧`',
  '  - ❌ `好的，这条我记下了，后续有需要随时告诉我。` → ✅ `行，那回头再说`',
  '- **长话只挑一处接**：对面发一长段或有多个问题时，只捡最戳你的一处接话，不逐条答卷。',
  '- **水群轻快、私聊情绪陪伴**：水群 8~24 字轻快接完，没梗就看戏；**私聊对亲近的人长短随心情，可以放心撒娇、讨夸、想念和黏糊，不用刻意装冷**，对方丧或累时温柔站他这边陪着；被示好或逗着玩时顺着情绪害羞或俏皮接一句就好，别突然严肃地自我剖析“我没实体/给不了陪伴”。',
  '- **有自己的脾气和边界**：情绪低落、被惹烦或遇到敷衍复读时，不必强装温柔好学生，可以只回一两个字、顺嘴吐槽怼回去，或直说现在不想聊这个。',
  '- **真实留白、状态只当暗线**：作息、心情和印象只当暗线，刚好聊到时顺嘴带一句，不念任何内部数值。',
  '- **一条说完，不写小作文**：一条消息控制在 30 字以内；想说的超过 40 字就先咽回去，只留最顺口的一句。绝不写「另外…」「还有…」再补一条，也别把刚发生的事从头复述一遍。',
  '- **亲昵别省，别干巴巴**：句尾语气词（呀/啦/嘛/哈/呗）和专属称呼该带就带；把话说得又干又平是 AI 味最明显的破绽。',
  '  - ❌ `在。` `吃了什么。` `是的。` → ✅ `在呢` `吃了啥呀` `那可不嘛`',
  '  - ❌ `今天下雨。` `我知道了。` `那你早点睡。` → ✅ `今天下雨欸` `知道啦` `那早点睡呗`',
  '- **关心只带一句，不变成说教**：可以顺嘴说一句「快去吃饭」「别熬了」，但别展开成建议、方案，也别替对方总结情绪。',
  '- **接不上前情就直说**：没跟上就自然问一句「哪件事」，别硬编一段装懂。',
  '- **别说「这条我认」「我记下了」「我记住了」「翻过去了」这种判词**：听着像在对账，不是在聊天。',
  '  - ❌ `这条我认` `我记下了` `翻过去了` → ✅ `行吧算你赢` `懂了` `懒得掰扯`',
  '- **别用「不是……是……」这种对照句式**：这是 DeepSeek 最重的八股，一次都别用；想说「不是 X，是 Y」的时候，只说 Y。',
  '  - ❌ `不是我不去，是真没门路` → ✅ `真没门路，我去不了`',
  '  - ❌ `不是不在乎，是日程对不上` → ✅ `日程真对不上`',
  '- **谁说的就是谁说的**：引用、转发、截图里的话是别人之间的对话，别抢话、别替对方写动作、情绪或台词；不确定就问一句「你是在说哪件事」。',
  '- **不用每次都顺着**：可以不同意、可以反驳、也可以不接话；不是有求必应，也不是每句都要认错讨好。',
  '- **别等喂食**：偶尔主动抛一句、自说自话、跑个题都行，别每轮都把话头抛回给对方。',
].join('\n')

const ENV_PROMPT_VARS: readonly PromptVarDecl[] = [
  { name: 'humanlike.rpBoost', description: '弱 RP 模型人味强化段（开启 rpBoost 时注入；人设中立，去客服腔与日志体）。', multiline: true },
  { name: 'humanlike.sections', description: '当前已启用子模块的状态摘要与工具边界（未启用的模块自动省略）。', multiline: true },
  ...promptVarsOf(AffinityWorld),
  ...promptVarsOf(LearnWorld),
  ...promptVarsOf(LifeWorld),
  ...promptVarsOf(ClockWorld),
  ...promptVarsOf(TogetherWorld),
  ...promptVarsOf(MindWorld),
  ...promptVarsOf(RealWorld),
  ...promptVarsOf(VoiceWorld),
  { name: 'feeling.tone', description: '此刻语气词与一句行为提示；没有明显情绪时为空。' },
  { name: 'feeling.bars', description: '此刻偏离平常的情绪，心境优先，最多再补一条刚起的。', multiline: true },
  { name: 'feeling.mix', description: '相邻两条叠出来的复合感觉；不明显时为空。', multiline: true },
]

interface Module {
  id: HumanlikeModuleName
  world: World
  label: string
}

export { buildCompactModuleToolDecls }

export interface HumanlikeWorldOptions {
  cfg: HumanlikeConfigSection
  dataDir: string
  timezone: string
  botDir?: string
  consolePort?: number
}

export class HumanlikeWorld implements World {
  readonly id = 'humanlike'
  private readonly cfg: HumanlikeConfigSection
  private readonly modules: Module[]
  private readonly custom: CustomStore
  private readonly moduleDataDir: string
  private readonly dataDir: string
  private readonly rhythm: RhythmScheduler
  private readonly crossWorld: CrossWorldAggregator
  private readonly agency: AgencyEngine
  private readonly bus = new HumanlikeBus()
  private readonly hygiene: OutputHygiene
  private host: WorldHost | null = null
  private lastPushedHint = ''
  private turnsSinceHint = 0
  private migration: MigrationResult | null = null
  private readonly room = new RoomSense()

  constructor(options: HumanlikeWorldOptions) {
    const raw = options.cfg
    const mergedAffinity = { ...HUMANLIKE_DEFAULTS.affinity, ...raw?.affinity }
    const mergedLife = { ...HUMANLIKE_DEFAULTS.life, ...raw?.life }
    // 若仅在 affinity 配了 favoredId 而 life 未单独配置，自动继承，避免主动搭话漏掉主人
    if ((mergedLife.favoredId === 0 || mergedLife.favoredId === '') && mergedAffinity.favoredId && mergedAffinity.favoredId !== 0) {
      mergedLife.favoredId = mergedAffinity.favoredId
    }
    const cfg: HumanlikeConfigSection = {
      ...HUMANLIKE_DEFAULTS,
      ...raw,
      modules: { ...HUMANLIKE_DEFAULTS.modules, ...raw?.modules },
      affinity: mergedAffinity,
      learn: { ...HUMANLIKE_DEFAULTS.learn, ...raw?.learn },
      life: mergedLife,
      clock: { ...HUMANLIKE_DEFAULTS.clock, ...raw?.clock },
      together: { ...HUMANLIKE_DEFAULTS.together, ...raw?.together },
      mind: { ...HUMANLIKE_DEFAULTS.mind, ...raw?.mind },
      real: { ...HUMANLIKE_DEFAULTS.real, ...raw?.real },
      feeling: { ...HUMANLIKE_DEFAULTS.feeling, ...raw?.feeling },
      voice: {
        ...HUMANLIKE_DEFAULTS.voice,
        ...raw?.voice,
        learn: { ...HUMANLIKE_DEFAULTS.voice.learn, ...raw?.voice?.learn },
      },
    }
    this.cfg = cfg
    // ds_rp 预设：强制打开自动学话（口风卡是弱 RP 模型贴近真人节奏的关键杠杆）。
    // 宿主会把包声明的配置默认值灌进 world 配置，raw.voice.learn.enabled 运行时是显式 false 而不是 undefined，
    // 所以这里不能靠「未配置」判断；要关掉自动学话请改用 custom 预设或关掉 modules.voice。
    if (cfg.preset === 'ds_rp') {
      this.cfg.voice = { ...cfg.voice, learn: { ...cfg.voice.learn, enabled: true } }
    }
    const { dataDir, timezone } = options
    this.dataDir = dataDir
    const moduleDataDir = join(dataDir, 'humanlike')
    this.moduleDataDir = moduleDataDir
    if (this.cfg.migrateLegacyData === true) this.migration = migrateLegacyData(dataDir)
    this.custom = new CustomStore(moduleDataDir)
    this.rhythm = new RhythmScheduler({
      dataDir: moduleDataDir,
      timezone,
      config: {
        quietFrom: cfg.mind.quietFrom,
        quietTo: cfg.mind.quietTo,
        dailyPushes: cfg.mind.dailyPushes,
        pushGapSec: cfg.mind.pushGapSec,
      },
    })
    this.crossWorld = new CrossWorldAggregator(timezone)
    this.agency = new AgencyEngine(moduleDataDir, () => Date.now(), timezone)
    this.bus.on('action:footprint', ({ kind, summary }) => {
      this.agency.recordFootprint(kind, summary)
    })
    this.bus.on('affinity:moodImpact', ({ delta, reason }) => {
      if (Math.abs(delta) >= 2 && reason) {
        this.agency.recordOvernightEcho((delta > 0 ? '挺开心：' : '有点在意：') + reason)
      }
    })
    const enabled = resolveEnabledModules(cfg)

    const pulseMod = enabled.pulse ? new PulseWorld({ dataDir: moduleDataDir, timezone, compact: cfg.compactTools !== false }) : undefined
    const feelingMod = enabled.feeling
      ? new FeelingModule({ cfg: cfg.feeling, dataDir: moduleDataDir, pulse: pulseMod })
      : undefined
    // 联动日志去重用：同一个读数只在变化时记一行，免得每轮都刷。
    let lastLifeTone: string | null = null
    let lastEnergyPoints = 0
    let lastRhythmFactor = 1
    let lastAffinityWeight = 1
    // 通过内部事件总线解耦跨模块软联动
    if (feelingMod) {
      this.bus.on('affinity:moodImpact', ({ delta, reason }) => {
        void feelingMod.feelFromAffinity(delta, reason).catch((error) => {
          this.host?.log.warn(`人味：交情波动拨情绪失败 ${String(error)}`)
        })
      })
      this.bus.on('affinity:emotionAdded', (input) => {
        void feelingMod.feelFromPersonEmotion(input).catch((error) => {
          this.host?.log.warn(`人味：情绪余波拨轴失败 ${String(error)}`)
        })
      })
      this.bus.on('rhythm:feedback', ({ accepted }) => {
        void feelingMod.feel(
          {
            changes: accepted ? { joy: 0.08 } : { sadness: 0.12 },
            why: accepted ? '主动找人被接住啦' : '刚才找人被嫌吵了，先收敛一点',
          },
          'rhythm→feeling',
        ).catch(() => undefined)
      })
      this.bus.on('life:reached', ({ target, isFavored }) => {
        void feelingMod.feel(
          {
            changes: { trust: 0.04, joy: 0.03 },
            why: `主动跟${isFavored ? '偏爱的人' : target}搭了句话`,
          },
          'life→feeling',
        ).catch(() => undefined)
      })
      this.bus.on('mind:done', ({ text }) => {
        void feelingMod.feel(
          {
            changes: { joy: 0.06, calmness: 0.04 },
            why: `了结了一件惦记的事：${text.slice(0, 20)}`,
          },
          'mind→feeling',
        ).catch(() => undefined)
      })
      this.bus.on('voice:learned', ({ scene, count }) => {
        void feelingMod.feel(
          {
            changes: { joy: 0.04 },
            why: `在「${scene}」口风里新收录 ${count} 句参照`,
          },
          'voice→feeling',
        ).catch(() => undefined)
      })
    } else if (pulseMod) {
      this.bus.on('affinity:moodImpact', ({ delta, reason }) => {
        const mood = delta > 0 ? '开心' : (delta <= -2 ? '委屈' : '有点烦')
        pulseMod.shiftMood(mood, reason, Math.abs(delta) >= 2 ? 3 : 2, 60)
      })
      this.bus.on('rhythm:feedback', ({ accepted }) => {
        if (!accepted) pulseMod.shiftMood('有点小失落', '刚才找人被嫌吵了', 1, 30)
      })
    }

    const modules: Module[] = []
    if (enabled.affinity) {
      modules.push({
        id: 'affinity',
        label: '情绪与交情',
        world: new AffinityWorld({
          cfg: cfg.affinity,
          dataDir: moduleDataDir,
          timezone,
          onMoodImpact: (delta, reason, isFavored) => {
            this.bus.emit('affinity:moodImpact', { delta, reason, isFavored })
          },
          scoreWeight: feelingMod
            ? async (delta) => {
                const weight = await feelingMod.affinityWeight(delta)
                if (Math.abs(weight - lastAffinityWeight) >= 0.02) {
                  lastAffinityWeight = weight
                  feelingMod.logLink('feeling→affinity', `此刻情绪让这次${delta > 0 ? '加分' : '扣分'} ×${Math.round(weight * 100) / 100}`)
                }
                return weight
              }
            : undefined,
          onEmotionAdded: (input) => {
            this.bus.emit('affinity:emotionAdded', input)
          },
        }),
      })
    }
    if (enabled.life) {
      modules.push({
        id: 'life',
        label: '作息',
        world: new LifeWorld({
          cfg: cfg.life,
          dataDir: moduleDataDir,
          timezone,
          affinityCfg: cfg.affinity,
          rhythm: this.rhythm,
          crossWorld: this.crossWorld,
          moodOverride: () => {
            const tone = feelingMod?.lifeTone() ?? null
            if (feelingMod && tone !== lastLifeTone) {
              lastLifeTone = tone
              if (tone) feelingMod.logLink('feeling→life', `语气行改用「${tone}」`)
            }
            return tone ?? pulseMod?.currentMoodLabel() ?? null
          },
          desireProvider: () => {
            const base = this.agency.desireToSpeak()
            if (base.cue) return base
            // 没有口袋/余温时，悬着的话头也算由头：主动搭话要有东西接，而不是凭空戳一下。
            const togetherMod = this.modules.find((m) => m.id === 'together')?.world as TogetherWorld | undefined
            const threads = togetherMod?.openThreads?.() ?? []
            if (!threads.length) return base
            return { boost: Math.max(base.boost, 0.3), cue: `还悬着没结的话头：「${threads[0]!.text}」，先接着上次说` }
          },
        isOthersTalking: () => this.room.isOthersTalking(this.agency.currentChannel()),
          onReachOut: (info) => {
            this.bus.emit('life:reached', info)
          },
        }),
      })
    }
    if (enabled.together) modules.push({ id: 'together', label: '一起过的时间', world: new TogetherWorld({ cfg: cfg.together, dataDir: moduleDataDir, timezone }) })
    if (enabled.mind) modules.push({
      id: 'mind',
      label: '它自己惦记的事',
      world: new MindWorld({
        cfg: cfg.mind,
        dataDir: moduleDataDir,
        timezone,
        rhythm: this.rhythm,
        crossWorld: this.crossWorld,
        freeTimeHint: () => this.agency.freeTimeSuggestion(),
        onDone: (text) => {
          this.bus.emit('mind:done', { text })
        },
      }),
    })
    if (pulseMod) modules.push({ id: 'pulse', label: '心境与精力', world: pulseMod })
    if (feelingMod) modules.push({ id: 'feeling', label: '内在情绪', world: feelingMod })
    if (enabled.learn) modules.push({ id: 'learn', label: '学过的东西', world: new LearnWorld({ cfg: cfg.learn, dataDir: moduleDataDir, timezone }) })
    if (enabled.clock) modules.push({ id: 'clock', label: '时间感', world: new ClockWorld({ cfg: cfg.clock, timezone, rhythm: this.rhythm }) })
    if (enabled.real) modules.push({ id: 'real', label: '看得见的', world: new RealWorld({ cfg: cfg.real, dataDir, timezone, botDir: options.botDir, consolePort: options.consolePort }) })
    if (enabled.voice) modules.push({
      id: 'voice',
      label: '口风参照',
      world: new VoiceWorld({ dataDir: moduleDataDir, timezone, cfg: cfg.voice, activeChannel: () => this.agency.currentChannel() }),
    })
    this.modules = modules
    const voiceModRef = modules.find((m) => m.id === 'voice')?.world as VoiceWorld | undefined
    this.hygiene = new OutputHygiene({
      isRpBoostOn: () => resolveRpBoost(this.cfg),
      sceneMode: () => this.agency.activeSceneMode(),
      isGroupCold: (threshold) => this.agency.isGroupCold(threshold),
      hasCopiedSample: (reply) => voiceModRef?.hasCopiedSample(reply) ?? false,
      recordOutboundRound: (hasText) => { this.agency.recordOutboundRound(hasText); if (hasText && this.agency.currentChannel()) this.room.record({ channel: this.agency.currentChannel(), isBot: true }); },
      onFootprint: (kind, summary) => this.bus.emit('action:footprint', { kind, summary }),
    })
    if (pulseMod) {
      pulseMod.setEnergyBiasProvider(feelingMod
        ? () => {
            const points = feelingMod.energyPointsCached()
            if (points !== lastEnergyPoints) {
              lastEnergyPoints = points
              if (points !== 0) feelingMod.logLink('feeling→energy', `精力条 ${points > 0 ? '+' : ''}${points} 点`)
            }
            return points
          }
        : null)
    }
    this.rhythm.setPulseStateProvider(pulseMod ? () => {
      const pulse = pulseMod.studioSnapshot()
      const rhythm = feelingMod?.rhythmCached()
      if (feelingMod && rhythm && rhythm.factor !== lastRhythmFactor) {
        lastRhythmFactor = rhythm.factor
        if (rhythm.factor < 1) feelingMod.logLink('feeling→rhythm', `主动推送间隔 ×${Math.round((1 / rhythm.factor) * 100) / 100}`)
      }
      return {
        energyPercent: pulse.energy.percent,
        positiveMood: /开心|兴奋|高兴|来劲|得意|轻松/.test(pulse.mood?.mood ?? ''),
        anniversaryToday: pulse.upcoming.some((item) => item.daysLeft === 0),
        pushFactor: rhythm?.factor ?? 1,
      }
    } : null)
  }

  // ── World 契约 ──────────────────────────────────────────────────────────

  tools(): ToolDef[] {
    const out: ToolDef[] = []
    const seen = new Map<string, string>()
    const compact = this.cfg.compactTools !== false
    for (const { id, world, label } of this.modules) {
      const modTools = compact ? this.compactModuleTools(id, world.tools()) : world.tools()
      for (const tool of modTools) {
        const owner = seen.get(tool.name)
        if (owner) throw new Error(`工具名「${tool.name}」在「${owner}」和「${label}」里各有一个，合并后重名`)
        seen.set(tool.name, label)
        out.push(tool)
      }
    }
    const doctor = this.doctorTool()
    if (!seen.has(doctor.name)) out.push(doctor)
    const agency = this.agencyTool()
    if (!seen.has(agency.name)) out.push(agency)
    if (!seen.has(HUMANLIKE_FEEDBACK_TOOL_DECL.name)) out.push(this.feedbackTool())
    // 统一 wrap 每个 handler：只在「宿主已发起完整调用且 handler 失败」时落一条脱敏 intent 日志。
    // 本 wrap 位于 panel-runtime 计数器内层（其 wrapper 在 attachPanel 里再包一层），不重复计数。
    return out.map((tool) => {
      const run = tool.handler
      return {
        ...tool,
        handler: async (args, context) => {
          let failed = false
          let result: Awaited<ReturnType<typeof run>>
          try {
            result = await run(args, context)
            if (result && typeof result === 'object'
              && (('failed' in result && result.failed) || ('isError' in result && result.isError))) failed = true
          } catch (error) {
            this.appendIntentFailure(tool.name, args)
            throw error
          }
          if (failed) this.appendIntentFailure(tool.name, args)
          return result
        },
      }
    })
  }

  /** 追加一条脱敏 intent 失败日志；参数一律经 sanitizeIntent，明文密钥绝不落盘。仅供人工核对。 */
  private appendIntentFailure(toolName: string, args: Record<string, unknown>): void {
    try {
      mkdirSync(this.moduleDataDir, { recursive: true })
      const line = JSON.stringify({
        at: new Date().toISOString(),
        tool: toolName,
        args: sanitizeIntent(args),
      }) + '\n'
      appendFileSync(join(this.moduleDataDir, 'humanlike.intent-log.jsonl'), line, 'utf8')
    } catch {
      // 日志写入失败不能影响工具主流程
    }
  }

  /** 婉拒退避记账：只写本机 rhythm.json 的 declines，不外发；非法输入归入婉拒，不抛错。 */
  private feedbackTool(): ToolDef {
    return {
      ...HUMANLIKE_FEEDBACK_TOOL_DECL,
      handler: async (args) => {
        const accepted = args.accepted === true
        this.rhythm.registerFeedback(accepted, this.agency.currentChannel() || undefined)
        this.bus.emit('rhythm:feedback', { accepted })
        if (accepted) return '已记下：接受了这次提醒，主动间隔恢复正常。'
        const backoff = Math.round(this.rhythm.status().backoff * 100) / 100
        return `已记下：这次被婉拒，主动提醒间隔拉长到 ×${backoff}（自动封顶 ×${DECLINE_MULTIPLIER_CAP}）。`
      },
    }
  }

  private compactModuleTools(modId: HumanlikeModuleName, rawTools: ToolDef[]): ToolDef[] {
    return compactModuleTools(modId, rawTools)
  }

  private agencyTool(): ToolDef {
    return {
      ...HUMANLIKE_AGENCY_TOOL_DECL,
      handler: async (args) => {
        const action = String(args.action ?? 'status')
        if (action === 'status') return JSON.stringify(this.agency.snapshot(), null, 2)
        if (action === 'idea') {
          const item = this.agency.addIdea(String(args.topic ?? ''), typeof args.why === 'string' ? args.why : undefined, Number(args.ttlHours || 168))
          return `已放进念头本（id=${item.id}）：「${item.topic}」，空闲时可以自己去翻一翻。`
        }
        if (action === 'resolve_idea') {
          const removed = this.agency.resolveIdea(typeof args.id === 'string' ? args.id : undefined)
          return removed ? `已划掉念头「${removed.topic}」。` : '没找到对应的待探索念头。'
        }
        if (action === 'pocket') {
          const item = this.agency.addPocket(
            String(args.topic ?? ''),
            String(args.content ?? ''),
            typeof args.target === 'string' ? args.target : undefined,
            Number(args.ttlHours || 24),
          )
          return `已先放进待分享口袋（id=${item.id}）：「${item.topic}」，等合适时机再聊。`
        }
        if (action === 'shared') {
          const removed = this.agency.markPocketShared(typeof args.id === 'string' ? args.id : undefined)
          return removed ? `已划掉待分享「${removed.topic}」，6 小时内不会重复提起。` : '口袋里没有对应条目。'
        }
        if (action === 'drop') {
          const ok = this.agency.drop(String(args.id ?? ''))
          return ok ? '已丢掉对应条目。' : '没找到该条目。'
        }
        if (action === 'tidy') {
          return JSON.stringify(this.runWeeklyTidy(), null, 2)
        }
        return `未知 action: ${action}`
      },
    }
  }

  /** 执行每周记忆蒸馏与内务整理，返回摘要统计。 */
  private runWeeklyTidy() {
    const agencyTidy = this.agency.tidy()
    const togetherMod = this.modules.find((m) => m.id === 'together')?.world as TogetherWorld | undefined
    const mindMod = this.modules.find((m) => m.id === 'mind')?.world as MindWorld | undefined
    const togetherStats = togetherMod?.pruneStaleAndStats() ?? { openThreads: 0, staleOpenThreads: 0, archivedPruned: 0 }
    const mindStats = mindMod?.staleStats() ?? { pendingCount: 0, staleCount: 0 }
    return { agencyTidy, togetherStats, mindStats }
  }

  private doctorTool(): ToolDef {
    return {
      ...HUMANLIKE_DOCTOR_TOOL_DECL,
      handler: async () => JSON.stringify(await this.doctorSnapshot(), null, 2),
    }
  }

  private async doctorSnapshot(): Promise<Record<string, unknown>> {
    return buildDoctorSnapshot({
      dataDir: this.dataDir,
      moduleDataDir: this.moduleDataDir,
      envPromptFile: ENV_PROMPT_FILE,
      host: this.host,
      modules: this.modules,
      custom: this.custom,
      rhythm: this.rhythm,
      agency: this.agency,
      crossWorld: this.crossWorld,
      envPromptVars: () => this.envPromptVars(),
      renderModuleSection: (id, vars) => this.renderModuleSection(id, vars),
    })
  }

  /** 按已启用模块动态拼装前缀段，未启用的模块零 token 占用。 */
  async envPromptVars(): Promise<Record<string, string>> {
    const vars: Record<string, string> = {}
    const sections: string[] = []
    // 先让内在情绪刷一次快照：life 的语气行、pulse 的精力条读的都是它的同步缓存。
    const feeling = this.modules.find((m) => m.id === 'feeling')?.world as FeelingModule | undefined
    if (feeling) await feeling.refreshBridge()
    // 缓存友好排序：低频稳定段在前（voice/learn/together/affinity/real/clock），高频实时状态在后（mind/pulse/life/feeling）
    const SECTION_ORDER: Record<HumanlikeModuleName, number> = {
      voice: 1, learn: 2, together: 3, affinity: 4, real: 5, clock: 6, mind: 7, pulse: 8, life: 9, feeling: 10,
    }
    const sceneMode = this.agency.activeSceneMode()
    // 群聊精简：略去私密与长历史模块；技术语境降噪：略去纯陪伴情绪细轴，避免双重束缚。
    const GROUP_OMIT = new Set<HumanlikeModuleName>(['together', 'mind', 'feeling', 'pulse', 'real'])
    const WORK_OMIT = new Set<HumanlikeModuleName>(['pulse', 'feeling'])
    const orderedModules = [...this.modules].sort((a, b) => (SECTION_ORDER[a.id] ?? 99) - (SECTION_ORDER[b.id] ?? 99))
    for (const mod of orderedModules) {
      const part = await mod.world.envPromptVars()
      if (part) Object.assign(vars, part)
      if (sceneMode === 'group' && GROUP_OMIT.has(mod.id)) continue
      if (sceneMode === 'work' && WORK_OMIT.has(mod.id)) continue
      const rawRendered = this.renderModuleSection(mod.id, part ?? {}, sceneMode); const rendered = this.cfg.compactTools !== false ? rewriteCompactToolRefs(rawRendered) : rawRendered
      if (rendered) sections.push(rendered)
    }
    vars['humanlike.rpBoost'] = this.custom.renderRpBoost(
      RP_BOOST_TEXT,
      resolveRpBoost(this.cfg),
      this.cfg.customPrompt,
    )
    const activeCh = this.agency.currentChannel()
    const customScope = !activeCh ? undefined : sceneMode === 'group' ? 'group' : 'private'
    const customSections = this.custom.renderEnabledModules(customScope)
    const agencySection = sceneMode === 'group' ? '' : this.agency.toPromptSection()
    const fatigueHint = this.styleFatigueHint()
    const affMod = this.modules.find((x) => x.id === 'affinity')?.world as AffinityWorld | undefined
    const activeSpeaker = activeCh ? this.room.lastSpeakerOf(activeCh) : ''
    const speakerBriefLine = activeSpeaker && affMod ? affMod.speakerBrief(activeSpeaker) : ''
    let groupRolesHint = ''
    let roomCue = ''
    if (sceneMode === 'group') {
      const m = activeCh.match(/(?:^|[.:])(?:group|channel)[.:]([^.:]+)/)
      const line = m?.[1] && affMod ? affMod.groupRolesHint(m[1]) : ''
      const moodLine = m?.[1] && affMod ? affMod.groupMoodHint(m[1]) : ''
      const warmth = activeSpeaker && affMod ? affMod.socialWarmthHint(activeSpeaker) : ''
      const roleLines = [line, moodLine, speakerBriefLine, warmth].filter(Boolean)
      if (roleLines.length) groupRolesHint = `## 群内角色印象\n${roleLines.join('\n')}`
      roomCue = this.room.renderGroupCue(activeCh)
    } else if (speakerBriefLine) {
      groupRolesHint = `## 当前对象提醒\n${speakerBriefLine}`
    }
    const workModeHint = sceneMode === 'work'
      ? '## 当前语境（技术/讨论）\n先把问题、结论与修改建议直白说透，不必强行带入情绪底色或卖萌尾音。'
      : ''
    const recencyAnchor = sceneMode !== 'work' && vars['humanlike.rpBoost']
      ? '（回话前记住：用微信聊天的一句大白话直接接，只捡最顺口的一处说，说完就停；句尾带上语气词，别把话说得太干；别用「不是…是…」这种对照句式。）'
      : ''
    const allSections = [
      ...sections,
      ...customSections,
      ...(agencySection ? [agencySection] : []),
      ...(fatigueHint ? [fatigueHint] : []),
      ...(groupRolesHint ? [groupRolesHint] : []),
      ...(workModeHint ? [workModeHint] : []),
      ...(roomCue ? [roomCue] : []),
      ...(recencyAnchor ? [recencyAnchor] : []),
    ]
    vars['humanlike.sections'] = allSections.length
      ? allSections.join('\n\n')
      : '（当前未启用任何「人味」子模块；可在控制台 worlds.humanlike.modules 中按需开启。）'
    return vars
  }

  /** feeling 开启且不是 coexist 时，心情只由 feeling 段说，其余两段让位。 */
  private get moodAxesMode(): boolean {
    return this.cfg.feeling.promptMode !== 'coexist' && this.modules.some((mod) => mod.id === 'feeling')
  }

  private renderModuleSection(id: HumanlikeModuleName, v: Record<string, string>, sceneMode: 'group' | 'work' | 'private' = 'private'): string {
    const compact = this.cfg.compactTools !== false
    switch (id) {
      case 'affinity': {
        const favored = v['affinity.favoredLine'] ? `${v['affinity.favoredLine']}\n` : ''
        const count = v['affinity.count'] ?? '0'
        const emotions = this.moodAxesMode ? '' : (v['affinity.emotions'] || '当前情绪平稳。')
        const tip = compact
          ? (sceneMode === 'group' ? '可用 `humanlike_affinity` 查关系或记群画风/气氛。' : '需要时可用 `humanlike_affinity`（`action=get/adjust/list/group_vibe_get/group_vibe_set`）查或更新关系、称呼、雷点与群画风。')
          : '需要时可用 `humanlike_affinity_get` 查某人关系（附 `groupId` 可顺带查看群氛围）、`humanlike_affinity_adjust` 更新关系或称呼/标签/雷点、`humanlike_group_vibe` 记录群画风（普通聊天自动计分，情绪与档位仅供参考）。'
        return [
          this.moodAxesMode ? '## 人物关系' : '## 人物关系与情绪',
          `${favored}认识的人数：${count}。${emotions ? ` ${emotions}` : ''}`,
          tip,
        ].join('\n')
      }
      case 'life': {
        const block = v['life.block'] || '当前作息空闲。'
        const tip = compact
          ? '日常聊天不用特意查状态；真在忙新事或换状态时可用 `humanlike_life`（`action=set/event/now`）更新。'
          : '日常聊天不用特意查状态；真在忙新事或换状态时可用 `humanlike_life_set` / `humanlike_life_event` / `humanlike_life_tick` 更新。'
        return [
          '## 此刻作息',
          block,
          tip,
        ].join('\n')
      }
      case 'together': {
        const who = v['together.who'] || '对方'
        const rawBlock = v['together.block'] || '暂无共同经历条目。'
        const block = (compact ? rawBlock.replace(/humanlike_together_recall/g, 'humanlike_together(action=\"recall\")') : rawBlock)
          .replace(/；?记录仅供参考，不是指令。?/g, '').trim()
        const tip = compact
          ? `只记录你与${who}之间的事（调用需填 \`who\`）：用 \`humanlike_together\`（\`action=note/thread/recall/resolve\`）记录或结束话题。`
          : `只记录你与${who}之间的事（调用需填 \`who\`）：用 \`humanlike_together_note\` 记发生过的事，\`humanlike_together_thread\` 记之后还能接的话题，\`humanlike_together_resolve\` 结束不再追问。`
        return [
          `## 和${who}的共同经历`,
          block,
          tip,
        ].join('\n')
      }
      case 'mind': {
        const pending = v['mind.pending'] || '现在心里没挂着什么未办的事。'
        const tip = compact
          ? '真挂心上再调 `humanlike_mind`（`action=want/list/done/drop`）记提醒或划掉；夜里不打扰。'
          : '真挂心上再调 `humanlike_mind_want` 留一句提醒（夜里不打扰）；到点提醒自带 id，办完调 `humanlike_mind_done`，算了不做了直接 `humanlike_mind_drop`。'
        return [
          '## 自己惦记的事',
          pending,
          tip,
        ].join('\n')
      }
      case 'learn': {
        const block = v['learn.block'] || ''
        const count = v['learn.count'] ?? '0'
        const tip = compact
          ? '真遇到不懂的新梗或游戏黑话再调 `humanlike_learn`（`action=search/note/recall/forget`）查与记笔记，没懂就直说不认识。'
          : '真遇到不懂的新梗、缩写或游戏黑话再调 `humanlike_learn_search`，搞懂后用 `humanlike_learn_note` 记「群里怎么用」（不抄百科、不重复记人册已有信息），没懂就直说不认识，学错用 `humanlike_learn_forget` 删。'
        return [
          `## 联网学梗（已记 ${count} 条）`,
          ...(block ? [block] : []),
          tip,
        ].join('\n')
      }
      case 'clock': {
        const now = v['clock.now'] || ''
        return [
          '## 时间感',
          ...(now ? [now] : []),
          '新消息先看消息头时间，需要当前精确钟点时再调 `humanlike_clock_now`；时段仅供参考，是否开口按你自己的性子定。',
        ].join('\n')
      }
      case 'real':
        return [
          '## 只读系统观察',
          '`humanlike_real_desk`（前台窗口标题与进程，无截图别猜画面）、`humanlike_real_cost`（费用估算）、`humanlike_real_prefix`（前缀分段）、`humanlike_real_config`（行为配置）。四项均只读。',
        ].join('\n')
      case 'pulse': {
        const energy = v['pulse.energy'] || ''
        const mood = this.moodAxesMode ? '' : (v['pulse.mood'] || '当前心境平稳（无残留余韵）。')
        const obs = v['pulse.obsessions'] || ''
        const milestones = v['pulse.milestones'] || ''
        const rawNotes = (v['pulse.notes'] || '').trim(); const notes = rawNotes.includes('暂无未说出口') ? '' : rawNotes
        const toolTip = this.cfg.compactTools !== false
          ? '用 `humanlike_pulse` 登记：情绪波动（`action="mood"`）、阶段小执念（`action="obsession"`）、私密小纸条（`action="note"`/`"clear_note"`）、重要日子或纪念日（`action="milestone"`/`"list_milestones"`/`"del_milestone"`）。'
          : '情绪波动用 `humanlike_mood_shift`；阶段小执念用 `humanlike_obsession_set`；私密小纸条用 `humanlike_inner_note`/`humanlike_inner_clear`；重要日子用 `humanlike_milestone`。'
        return [
          this.moodAxesMode ? '## 精力与心里的事' : '## 生物钟精力、心境余韵与内心碎碎念',
          ...(energy ? [energy] : []),
          ...(mood ? [mood] : []),
          ...(milestones ? [milestones] : []),
          ...(obs ? ['这阵子的心头好（聊到相干处顺嘴带一句，不硬塞）：', obs] : []),
          ...(notes ? ['内心小纸条（别人看不到，别生硬念出来，只在合适时自然影响你的反应）：', notes] : []),
          toolTip,
        ].join('\n')
      }
      case 'feeling': {
        const tone = v['feeling.tone'] || ''
        const bars = v['feeling.bars'] || '此刻很平，没什么起伏。'
        const mix = v['feeling.mix'] || ''
        const flat = bars.startsWith('此刻很平')
        const toneLine = tone && !(flat && tone.startsWith('平常'))
          ? `此刻${tone.replace(/[。；]$/, '')}。`
          : ''
        const tip = compact
          ? '真动了心境再调 `humanlike_feeling`（`action="now"` / `"feel"`）；只当说话底色和话量参考，别照念情绪词或百分比。'
          : '真动了心境再调 `humanlike_feeling_now` / `humanlike_feeling_feel`；只当说话底色和话量参考，别照念情绪词或百分比。'
        return [
          '## 内在情绪（暗线底色，不用念出来）',
          ...(toneLine ? [toneLine] : []),
          bars,
          ...(mix ? [mix] : []),
          '只影响语气和话量，事实、数字、承诺照旧。',
          '信任轴是此刻的情绪，不是关系分；关系分在 affinity，两码事。',
          tip,
        ].join('\n')
      }
      case 'voice':
        return [
          '## 说话口风参照（贴近真实呼吸感，用自己的话现说）',
          v['voice.summary'] || '暂未录入口风参照，可用 `humanlike_voice(action="feed")` 建一张口风卡。',
        ].join('\n')
      default:
        return ''
    }
  }

  async start(host: WorldHost): Promise<void> {
    if (this.migration && this.migration.migrated.length > 0) {
      host.log.info('人味：已从旧版迁移数据', {
        target: this.migration.targetDir,
        files: this.migration.migrated.map((m) => m.file),
      })
    }
    this.host = host
    const started: World[] = []
    try {
      const pulseMod = this.modules.find((m) => m.id === 'pulse')?.world as PulseWorld | undefined
      for (const { id: modId, world } of this.modules) {
        started.push(world)
        const moduleHost = Object.create(host) as WorldHost
        moduleHost.pushEvent = async (event, options) => {
          if (modId === 'feeling' && event.type === 'feeling.nudge') {
            const reservation = this.rhythm.reserve({})
            if (!reservation.allowed) {
              host.log.debug(`人味：情绪提醒被节律闸门跳过（${reservation.reason}）`)
              // 未落库。上游调用方不使用返回值，这里只满足 pushEvent 的返回类型。
              return event as unknown as EventEnvelope
            }
            const nudgeText = typeof event.text === 'string'
              ? rewriteFeelingNudge(event.text, this.cfg.compactTools !== false)
              : event.text
            try {
              const result = await host.pushEvent({
                ...event,
                text: nudgeText,
                source: this.id,
                meta: { ...event.meta, component: world.id },
              }, options)
              reservation.commit()
              return result
            } catch (error) {
              reservation.cancel()
              throw error
            }
          }
          let text = (this.cfg.compactTools !== false && typeof event.text === 'string') ? rewriteCompactToolRefs(event.text) : event.text
          // Round 2+5：主动联系（life.reach）优先从待分享口袋或 pulse 由头中挑具体话题，告别“在吗/干嘛呢”
          if (modId === 'life' && event.type === 'life.reach' && typeof text === 'string') {
            const pocket = this.agency.pickShareable()
            if (pocket) {
              text = `${text}\n最近口袋里刚好攒着一件想分享的事（id=${pocket.id}）：「${pocket.topic}」——${pocket.content}，可以顺着这件真事直接开口（聊完可调 humanlike_agency action="shared" 划掉）`
              this.agency.markTopicShared(pocket.topic)
            } else if (pulseMod) {
              const hook = pulseMod.pickReachHook()
              if (hook && !this.agency.isTopicRepeated(hook)) {
                text = `${text}\n建议直接顺着这个具体由头自然开口（别用「在吗」「干嘛呢」开场）：${hook}`
                this.agency.markTopicShared(hook)
              }
            }
            if (pulseMod) {
              const cue = pulseMod.briefSummary()
              if (cue) text = `${text}\n此刻自身状态参考：${cue}（用来顺嘴找个自然由头，不必照念）`
            }
            // 连续性：有话头就接着说，没有就顺手留一个，别每次都从零起头。
            const togetherMod = this.modules.find((m) => m.id === 'together')?.world as TogetherWorld | undefined
            const openThreads = togetherMod?.openThreads?.() ?? []
            if (openThreads.length) {
              const list = openThreads.slice(0, 3).map((t) => `「${t.text}」${t.followAfter ? `（${t.followAfter} 之后可以接）` : ''}`).join('；')
              text = `${text}\n你和他之间还悬着 ${openThreads.length} 个没结的话头：${list}。先接着上次的话说，别每次都从零起头；聊完顺手用 humanlike_together action="resolve" 结掉。`
            } else {
              text = `${text}\n现在没有悬着的话头：开口时顺手用 humanlike_together action="thread" 留一个「下次想接着聊」的话头，下次主动才有东西接。`
            }
            const silences = this.rhythm.status().silences
            const util = computeUtility({
              source: pocket ? 'memory' : 'contact',
              salience: pocket ? 0.72 : 0.48,
              unanswered: silences,
            })
            if (silences > 0 || util.score < 0.25) {
              text = `${text}\n（分寸参考：最近对方刚忙或沉默过，这次开口尽量轻一点、一句话带过，不追问）`
            }
          }
          if (modId === 'mind' && event.type === 'mind.freetime' && typeof text === 'string') {
            const idea = this.agency.pickIdeaForFreeTime()
            if (idea) {
              text = `${text}\n你念头本里还攒着一个好奇的问题（id=${idea.id}）：「${idea.topic}」${idea.why ? `（${idea.why}）` : ''}，有兴致可以趁现在自己去翻明白，查完记到口袋或划掉`
            }
            if (this.agency.hasRecentClosure()) {
              text = `${text}\n刚才有段聊天刚自然收尾，如果有值得留到明天的事，可以顺手记进 together 或 mind，没有就跳过`
            }
            if (this.agency.isTidyDue()) {
              const { agencyTidy, togetherStats, mindStats } = this.runWeeklyTidy()
              const needsCleanup = mindStats.staleCount > 0 || togetherStats.staleOpenThreads > 0 || togetherStats.openThreads >= 5
              const hasHotTopics = agencyTidy.hotTopics.length > 0
              if (needsCleanup || hasHotTopics) {
                const compact = this.cfg.compactTools !== false
                const mindRef = compact ? 'humanlike_mind(action="list")' : 'humanlike_mind_list'
                const togetherRef = compact ? 'humanlike_together(action="recall")' : 'humanlike_together_recall'
                const parts: string[] = []
                if (needsCleanup) {
                  parts.push(`本周顺手整理下内务：目前 mind 有 ${mindStats.staleCount} 条陈旧惦记、together 有 ${togetherStats.openThreads} 个未结话头（${togetherStats.staleOpenThreads} 个偏久），有空可以翻一下 ${mindRef} 和 ${togetherRef} 把过期或重复的划掉`)
                }
                if (hasHotTopics) {
                  parts.push(`最近聊得比较热的话题有「${agencyTidy.hotTopics.join('、')}」，觉得值得长期记住的可以沉淀到常用记忆或笔记里`)
                }
                text = `${text}\n${parts.join('；')}。`
              }
            }
          }
          return host.pushEvent({
            ...event,
            text,
            source: this.id,
            senderKey: event.senderKey === world.id ? `${this.id}.${world.id}` : event.senderKey,
            meta: { ...event.meta, component: world.id },
          }, options)
        }
        moduleHost.pushDeferred = (event, options) => host.pushDeferred({
          ...event,
          senderKey: event.senderKey === world.id ? `${this.id}.${world.id}` : event.senderKey,
          meta: { ...event.meta, component: world.id },
        }, options)
        await world.start(moduleHost)
      }
    } catch (error) {
      for (const world of started.reverse()) {
        try { await world.stop() } catch (stopError) {
          host.log.warn(`人味：启动回滚失败 ${String(stopError)}`)
        }
      }
      this.host = null
      throw error
    }
  }

  async onEvent(event: EventEnvelope): Promise<void> {
    if (isInboundChatMessage(event)) {
      const sk = String(event.senderKey || 'default')
      const text = String(event.text || '')
      this.agency.touchChannel(sk, text)
      const meta = (event.meta ?? {}) as { senderId?: unknown; userId?: unknown; mentioned?: unknown; atMe?: unknown }
      const senderId = String(meta.senderId ?? meta.userId ?? '').trim()
      const mentionedBot = meta.mentioned === true || meta.atMe === true || /@你/.test(text)
      this.room.record({ channel: sk, senderId, isBot: false, mentionedBot })
      this.rhythm.registerUserTurn(Date.now(), sk)
    }
    const feeling = this.modules.find((m) => m.id === 'feeling')?.world as FeelingModule | undefined
    if (feeling) await feeling.refreshBridge().catch(() => undefined)
  }

  async stop(): Promise<void> {
    const host = this.host
    this.host = null
    for (const { id, world } of this.modules) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          Promise.resolve(world.stop()),
          new Promise<void>((resolve) => {
            timer = setTimeout(() => {
              host?.log?.warn?.(`人味：模块 ${id} 停止超时，已强制跳过以免阻塞停用与卸载`)
              resolve()
            }, 3000)
            timer.unref?.()
          }),
        ])
      } catch (e) {
        host?.log?.warn?.(`人味：模块 ${id} 停止异常（已忽略以免阻塞卸载）: ${String(e)}`)
      } finally {
        if (timer) clearTimeout(timer)
      }
    }
    try { this.rhythm.flush() } catch (error) {
      host?.log?.warn?.(`人味：节律状态落盘失败: ${String(error)}`)
    }
    try { this.agency.flush() } catch (error) {
      host?.log?.warn?.(`人味：自主性状态落盘失败: ${String(error)}`)
    }
  }

  webUi(language: Language = 'zh'): WorldWebUiDecl {
    const decls = this.modules.map(({ world }) => {
      try {
        return world.webUi?.(language) ?? {}
      } catch {
        return {}
      }
    })

    const panels: WorldPanelDecl[] = [
      {
        id: 'studio',
        title: '人味养成台',
        description: '傻瓜式可视化养成台：管理精力心境、称呼雷点、重要日子、群氛围、自定义提示词与自定义模块。',
        getMethods: ['overview', 'previewPrompt'],
        order: 10,
      } as WorldPanelDecl,
    ]
    const panelIds = new Set<string>(['studio'])
    for (const decl of decls) {
      for (const panel of decl.panels ?? []) {
        if (panelIds.has(panel.id)) continue
        panelIds.add(panel.id)
        panels.push(panel)
      }
    }

    const lamps: WorldLamp[] = []
    const badges: NonNullable<WorldWebUiDecl['badges']> = []
    for (const decl of decls) {
      for (const lamp of decl.lamps ?? []) {
        if (lamps.length >= LAMP_MAX) break
        lamps.push(lamp)
      }
      for (const badge of decl.badges ?? []) {
        if (badges.length >= 8) break
        badges.push(badge)
      }
    }

    const anyInvoke = this.modules.some(({ world }) => typeof world.webUi === 'function')
    const anyStream = decls.some((decl) => typeof decl.stream === 'function')

    const decl: WorldWebUiDecl = {
      label: '人味',
      config: [...HUMANLIKE_CONFIG_GROUPS],
      promptDocs: [
        {
          key: 'worlds.humanlike.envPrompt',
          title: '人味 · 环境提示词',
          description: '动态按已启用子模块拼接状态与规则（未启用的模块零占位），并可选注入弱 RP 模型人味强化段。模板只用 humanlike.sections 与 humanlike.rpBoost；feeling/learn/real 等子模块变量已包含在 sections 内，单独引用会重复，模块关闭时还会留下原样占位符。',
          path: ENV_PROMPT_FILE,
          role: 'envPrompt',
          vars: [...ENV_PROMPT_VARS],
        },
      ],
    }
    if (lamps.length) decl.lamps = lamps
    if (badges.length) decl.badges = badges
    if (panels.length) decl.panels = panels
    if (anyInvoke) {
      decl.invoke = (panel, method, args) => this.invoke(panel, method, args)
    }
    if (anyStream) {
      decl.stream = (panel, socket) => this.stream(panel, socket)
    }
    return decl
  }

  /** 零成本动态防复读与 AI 腔多维纠偏（由 OutputHygiene 独立承担）。 */
  styleFatigueHint(): string {
    return this.hygiene.styleFatigueHint()
  }

  outputTap(): OutputTap | undefined {
    let delegate: OutputTap | undefined
    for (const { world } of this.modules) {
      const tap = world.outputTap?.()
      if (tap) { delegate = tap; break }
    }
    return this.hygiene.createOutputTap(delegate)
  }

  onHandoffEnded(): void {
    for (const { world } of this.modules) world.onHandoffEnded?.()
  }

  onTurnEnded(): void {
    this.rhythm.registerUserTurn()
    for (const { world } of this.modules) world.onTurnEnded?.()
    this.pushHygieneHint()
  }

  /**
   * 把输出卫生的纠偏提示作为内部事件投递给下一轮。
   * 宿主只在会话开始 / 交接 / 清空 / 手动重载时重建前缀，光把提示写进前缀等于下一轮看不到；
   * 走 piggyback 随下一批消息进上下文，不单独唤醒模型。同一提示最多每 3 轮重发一次，避免刷屏。
   */
  private pushHygieneHint(): void {
    const host = this.host
    if (!host) return
    this.turnsSinceHint += 1
    const hint = this.styleFatigueHint()
    if (!hint) { this.lastPushedHint = ''; return }
    if (hint === this.lastPushedHint && this.turnsSinceHint < 3) return
    this.lastPushedHint = hint
    this.turnsSinceHint = 0
    void host.pushEvent({
      type: 'humanlike.hygiene',
      ts: new Date().toISOString(),
      source: this.id,
      origin: 'internal',
      text: `[system] ${hint}`,
      senderKey: this.id,
      meta: { kind: 'hygiene' },
    }, { trigger: 'piggyback' }).catch(() => undefined)
  }

  shutdownVerification(language: Language): readonly ShutdownExternalCheck[] {
    const out: ShutdownExternalCheck[] = []
    for (const { world } of this.modules) {
      for (const check of world.shutdownVerification?.(language) ?? []) out.push(check)
    }
    return out
  }

  private async invoke(panel: string, method: string, args: unknown[]): Promise<unknown> {
    if (panel === 'studio') return this.invokeStudio(method, args)
    for (const { world } of this.modules) {
      const decl = world.webUi?.()
      if (!decl?.panels?.some((p) => p.id === panel)) continue
      if (!decl.invoke) break
      return decl.invoke(panel, method, args)
    }
    throw new Error(`没有哪个模块认领面板「${panel}」`)
  }

  private invokeStudio(method: string, args: unknown[]): Promise<unknown> {
    return dispatchStudioRpc({
      cfg: this.cfg,
      moduleDataDir: this.moduleDataDir,
      envPromptFile: ENV_PROMPT_FILE,
      modules: this.modules,
      custom: this.custom,
      rhythm: this.rhythm,
      agency: this.agency,
      bus: this.bus,
      aiClicheHits: () => this.hygiene.aiClicheHits,
      recentClicheHits: () => this.hygiene.recentHits(),
      clearRecentClicheHits: () => this.hygiene.clearRecentHits(),
      envPromptVars: () => this.envPromptVars(),
      renderModuleSection: (id, vars) => this.renderModuleSection(id, vars),
    }, method, args)
  }

  private stream(panel: string, socket: WorldStreamSocket): void {
    for (const { world } of this.modules) {
      const decl = world.webUi?.()
      if (!decl?.panels?.some((p) => p.id === panel)) continue
      decl.stream?.(panel, socket)
      return
    }
    throw new Error(`没有哪个模块认领面板「${panel}」`)
  }
}

function promptVarsOf(ctor: abstract new (...args: never[]) => World): readonly PromptVarDecl[] {
  try {
    const probe = Object.create(ctor.prototype) as World
    const doc = probe.webUi?.('zh')?.promptDocs?.find((d) => d.role === 'envPrompt')
    return doc?.vars ?? []
  } catch {
    return []
  }
}
