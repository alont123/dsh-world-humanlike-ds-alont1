import { join } from 'node:path'
import { normalizeChannelKey } from './room.ts'
import { createDebouncedJsonWriter, readJsonSafe, type DebouncedJsonWriter } from './store-util.ts'

export const TOPIC_REPEAT_MS = 6 * 3600_000
const CLOSURE_IDLE_MS = 20 * 60_000
const TIDY_INTERVAL_MS = 7 * 24 * 3600_000
const CLOSING_RE = /(?:晚安|拜拜|bye+|先这样|回头聊|明天见|睡了|先睡了|下线|溜了|吃饭去了|先忙了)/i

export interface AgencyIdea {
  id: string
  topic: string
  why?: string
  createdAt: number
  expiresAt: number
}

export interface SharePocketItem {
  id: string
  topic: string
  content: string
  target?: string
  createdAt: number
  expiresAt: number
}

export interface ClosureState {
  lastAt: number
  turns: number
  closedAt: number
  reason?: 'explicit-farewell' | 'idle'
}

interface AgencyData {
  version: 1
  ideas: AgencyIdea[]
  pocket: SharePocketItem[]
  recentTopics: Array<{ key: string; topic: string; at: number }>
  topicWeights?: Record<string, number>
  lastSharedTopic?: { topic: string; at: number }
  lastTidyAt?: number
  closure: Record<string, ClosureState>
  overnightEcho?: { day: string; note: string; consumed?: boolean }
  preferences?: string[]
  footprints?: Array<{ kind: string; summary: string; at: number }>
  groupColdStreaks?: Record<string, number>
}

/** 归一化话题键：去空白与标点取前 16 字，用于 6 小时同话题防复读。 */
export function topicKey(text: string): string {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .slice(0, 16)
}

/** 自主性引擎：念头孵化器 + 待分享口袋 + 6 小时防复读 + 对话收尾消化。 */
export class AgencyEngine {
  private readonly file: string
  private readonly writer: DebouncedJsonWriter
  private data: AgencyData = { version: 1, ideas: [], pocket: [], recentTopics: [], topicWeights: {}, closure: {} }
  private nextId = 1
  private lastInboundChannel = ''
  private lastInboundText = ''
  private readonly groupColdStreaks = new Map<string, number>()

  constructor(
    dataDir: string,
    private readonly now: () => number = () => Date.now(),
    private readonly timezone = 'Asia/Shanghai',
  ) {
    this.file = join(dataDir, 'agency.json')
    this.writer = createDebouncedJsonWriter(this.file, 300, 1)
    this.load()
    this.prune()
  }

  /** 备份恢复后从磁盘重读；构造与 reload 共用。 */
  private load(): void {
    const raw = readJsonSafe<Partial<AgencyData>>(this.file, () => ({}), 'agency.json')
    this.data = {
      version: 1,
      ideas: Array.isArray(raw.ideas) ? raw.ideas.filter((x): x is AgencyIdea => Boolean(x && typeof x.topic === 'string')) : [],
      pocket: Array.isArray(raw.pocket) ? raw.pocket.filter((x): x is SharePocketItem => Boolean(x && typeof x.content === 'string')) : [],
      recentTopics: Array.isArray(raw.recentTopics) ? raw.recentTopics.filter((x) => Boolean(x && typeof x.key === 'string')) : [],
      topicWeights: raw.topicWeights && typeof raw.topicWeights === 'object' ? raw.topicWeights : {},
      lastSharedTopic: raw.lastSharedTopic && typeof raw.lastSharedTopic.topic === 'string' ? raw.lastSharedTopic : undefined,
      lastTidyAt: Number.isFinite(raw.lastTidyAt) ? Number(raw.lastTidyAt) : undefined,
      closure: raw.closure && typeof raw.closure === 'object' ? raw.closure : {},
      overnightEcho: raw.overnightEcho && typeof raw.overnightEcho.day === 'string' && typeof raw.overnightEcho.note === 'string'
        ? { day: raw.overnightEcho.day, note: raw.overnightEcho.note.slice(0, 60), consumed: Boolean(raw.overnightEcho.consumed) }
        : undefined,
      preferences: Array.isArray(raw.preferences)
        ? raw.preferences.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 5)
        : [],
      footprints: Array.isArray(raw.footprints)
        ? raw.footprints.filter((x) => Boolean(x && typeof x.summary === 'string' && Number.isFinite(x.at))).slice(-4)
        : [],
      groupColdStreaks: raw.groupColdStreaks && typeof raw.groupColdStreaks === 'object' ? { ...raw.groupColdStreaks } : {},
    }
    this.groupColdStreaks.clear()
    for (const [k, v] of Object.entries(this.data.groupColdStreaks ?? {})) {
      if (Number.isFinite(v) && v > 0) this.groupColdStreaks.set(normalizeChannelKey(k), Math.floor(v))
    }
  }

  /** 备份导入前调用：把旧状态落盘，避免延迟写覆盖新文件。 */
  flushPending(): void {
    this.writer.flush()
  }

  /** 备份恢复后重读磁盘。 */
  reload(): void {
    this.load()
    this.prune()
  }

  private genId(prefix: string): string {
    return `${prefix}_${this.now().toString(36)}_${this.nextId++}`
  }

  private prune(now = this.now()): boolean {
    const before = this.data.ideas.length + this.data.pocket.length + this.data.recentTopics.length
    this.data.ideas = this.data.ideas.filter((x) => x.expiresAt > now).slice(-20)
    this.data.pocket = this.data.pocket.filter((x) => x.expiresAt > now).slice(-8)
    this.data.recentTopics = this.data.recentTopics.filter((x) => now - x.at < TOPIC_REPEAT_MS).slice(-30)
    return before !== this.data.ideas.length + this.data.pocket.length + this.data.recentTopics.length
  }

  private save(): void {
    this.writer.schedule(this.data)
  }

  flush(): void {
    this.writer.flush()
  }

  isTopicRepeated(topic: string, now = this.now()): boolean {
    this.prune(now)
    const key = topicKey(topic)
    if (!key) return false
    return this.data.recentTopics.some((item) => item.key === key && now - item.at < TOPIC_REPEAT_MS)
  }

  markTopicShared(topic: string, now = this.now()): void {
    const key = topicKey(topic)
    if (!key) return
    this.prune(now)
    this.data.recentTopics = this.data.recentTopics.filter((item) => item.key !== key)
    this.data.recentTopics.push({ key, topic: topic.slice(0, 40), at: now })
    this.data.lastSharedTopic = { topic: topic.slice(0, 40), at: now }
    this.save()
  }

  /** 根据对方后续反应微调话题默契权重（-3 到 +5）。 */
  recordTopicFeedback(topic: string, positive: boolean): number {
    const key = topicKey(topic)
    if (!key) return 0
    this.data.topicWeights ??= {}
    const cur = this.data.topicWeights[key] ?? 0
    const next = Math.max(-3, Math.min(5, cur + (positive ? 1 : -1)))
    this.data.topicWeights[key] = next
    this.save()
    return next
  }

  topicWeight(topic: string): number {
    const key = topicKey(topic)
    return key ? (this.data.topicWeights?.[key] ?? 0) : 0
  }

  addIdea(topic: string, why?: string, ttlHours = 168): AgencyIdea {
    const clean = topic.trim().slice(0, 60)
    if (!clean) throw new Error('topic 不能为空')
    const now = this.now()
    this.prune(now)
    const existing = this.data.ideas.find((x) => topicKey(x.topic) === topicKey(clean))
    if (existing) {
      if (why?.trim()) existing.why = why.trim().slice(0, 100)
      existing.expiresAt = now + Math.max(1, ttlHours) * 3600_000
      this.save()
      return existing
    }
    const item: AgencyIdea = {
      id: this.genId('idea'),
      topic: clean,
      ...(why?.trim() ? { why: why.trim().slice(0, 100) } : {}),
      createdAt: now,
      expiresAt: now + Math.max(1, ttlHours) * 3600_000,
    }
    this.data.ideas.push(item)
    this.prune(now)
    this.save()
    return item
  }

  resolveIdea(id?: string): AgencyIdea | null {
    const now = this.now()
    this.prune(now)
    const idx = id ? this.data.ideas.findIndex((x) => x.id === id) : 0
    if (idx < 0 || idx >= this.data.ideas.length) return null
    const [removed] = this.data.ideas.splice(idx, 1)
    this.save()
    return removed ?? null
  }

  addPocket(topic: string, content: string, target?: string, ttlHours = 24): SharePocketItem {
    const cleanTopic = topic.trim().slice(0, 40)
    const cleanContent = content.trim().slice(0, 160)
    if (!cleanTopic || !cleanContent) throw new Error('topic 与 content 不能为空')
    const now = this.now()
    this.prune(now)
    const item: SharePocketItem = {
      id: this.genId('pkt'),
      topic: cleanTopic,
      content: cleanContent,
      ...(target?.trim() ? { target: target.trim().slice(0, 40) } : {}),
      createdAt: now,
      expiresAt: now + Math.max(1, ttlHours) * 3600_000,
    }
    this.data.pocket.push(item)
    this.prune(now)
    this.save()
    return item
  }

  markPocketShared(id?: string): SharePocketItem | null {
    const now = this.now()
    this.prune(now)
    const idx = id ? this.data.pocket.findIndex((x) => x.id === id) : 0
    if (idx < 0 || idx >= this.data.pocket.length) return null
    const [removed] = this.data.pocket.splice(idx, 1)
    if (removed) this.markTopicShared(removed.topic, now)
    else this.save()
    return removed ?? null
  }

  drop(id: string): boolean {
    const ideasBefore = this.data.ideas.length
    const pocketBefore = this.data.pocket.length
    this.data.ideas = this.data.ideas.filter((x) => x.id !== id)
    this.data.pocket = this.data.pocket.filter((x) => x.id !== id)
    const changed = this.data.ideas.length !== ideasBefore || this.data.pocket.length !== pocketBefore
    if (changed) this.save()
    return changed
  }

  /** 为自由时间挑选一条尚未探索的念头（按默契权重优先）。 */
  pickIdeaForFreeTime(): AgencyIdea | null {
    this.prune()
    if (!this.data.ideas.length) return null
    return [...this.data.ideas].sort((a, b) => this.topicWeight(b.topic) - this.topicWeight(a.topic))[0] ?? null
  }

  /** 为主动搭话挑选一条未过期且 6 小时内未重复的待分享小事（按默契权重优先）。 */
  pickShareable(now = this.now()): SharePocketItem | null {
    this.prune(now)
    const candidates = this.data.pocket.filter((item) => !this.isTopicRepeated(item.topic, now))
    if (!candidates.length) return null
    return [...candidates].sort((a, b) => this.topicWeight(b.topic) - this.topicWeight(a.topic))[0] ?? null
  }

  /** 记录通道消息并判断是否自然收尾，同时顺带更新最近分享话题的互动反馈。 */
  touchChannel(channel: string, text: string, at = this.now()): { closed: boolean; reason?: 'explicit-farewell' | 'idle' } {
    const clean = text.trim()
    const recentShare = this.data.lastSharedTopic
    if (recentShare && at - recentShare.at <= 30 * 60_000 && clean) {
      const cold = /^(?:哦+|嗯+|行吧?|好吧?|忙|知道了|ok|\.|。|…+)$/i.test(clean)
      const warm = clean.length >= 12 || /[？?！!]/.test(clean) || /(?:哈哈|233|666|牛逼?|绝了|笑死|草|确实|真的假的|卧槽|离谱)/i.test(clean)
      if (cold) this.recordTopicFeedback(recentShare.topic, false)
      else if (warm) this.recordTopicFeedback(recentShare.topic, true)
      this.data.lastSharedTopic = undefined
    }
    const key = String(channel || 'default')
    const normKey = normalizeChannelKey(key)
    this.lastInboundChannel = key
    this.lastInboundText = clean.slice(0, 200)
    if (isGroupChannel(key)) {
      this.groupColdStreaks.set(normKey, 0)
      if (this.data.groupColdStreaks) delete this.data.groupColdStreaks[normKey]
    }
    const cur = this.data.closure[key] ?? { lastAt: 0, turns: 0, closedAt: 0 }
    if (cur.lastAt > 0 && at - cur.lastAt >= CLOSURE_IDLE_MS) {
      cur.closedAt = cur.lastAt + CLOSURE_IDLE_MS
      cur.turns = 0
      cur.reason = 'idle'
    }
    cur.lastAt = at
    cur.turns += 1
    if (CLOSING_RE.test(text)) {
      cur.closedAt = at
      cur.turns = 0
      cur.reason = 'explicit-farewell'
      this.data.closure[key] = cur
      this.save()
      return { closed: true, reason: 'explicit-farewell' }
    }
    this.data.closure[key] = cur
    this.save()
    return { closed: false }
  }

  /** 检查最近是否有刚自然收尾的对话（用于自由时间轻度消化，30 分钟内有效）。 */
  hasRecentClosure(now = this.now()): boolean {
    return Object.values(this.data.closure).some((c) => c.closedAt > 0 && now - c.closedAt <= 30 * 60_000)
  }

  /** 记录一轮发出状态：若在群聊连续发出而无人接话，递增该群冷场计数并持久化。 */
  recordOutboundRound(hasText: boolean, channel?: string): void {
    const target = channel || this.lastInboundChannel
    if (!hasText || !isGroupChannel(target)) return
    const normKey = normalizeChannelKey(target)
    const next = (this.groupColdStreaks.get(normKey) ?? 0) + 1
    this.groupColdStreaks.set(normKey, next)
    this.data.groupColdStreaks ??= {}
    this.data.groupColdStreaks[normKey] = next
    this.save()
  }

  /** 当前活跃群聊是否连续多轮发出后无人接话。 */
  isGroupCold(threshold = 2, channel?: string): boolean {
    const target = channel || this.lastInboundChannel
    if (!isGroupChannel(target)) return false
    return (this.groupColdStreaks.get(normalizeChannelKey(target)) ?? 0) >= threshold
  }

  /** 返回最近一次入站会话通道标识。 */
  currentChannel(): string {
    return this.lastInboundChannel
  }

  /** 根据最近入站渠道与文本判断当前语境：group（群聊精简）/ work（技术干活降噪）/ private（私聊完整）。 */
  activeSceneMode(): 'group' | 'work' | 'private' {
    if (isGroupChannel(this.lastInboundChannel)) {
      return 'group'
    }
    const t = this.lastInboundText
    if (/(?:PR\s*#?\d+|typecheck|npm\s+run|单元测试|CI\b|堆栈|diff|commit)/i.test(t)) {
      return 'work'
    }
    if (t.length >= 10 && /(?:源码|报错|issue|重构|架构)/i.test(t)) {
      return 'work'
    }
    return 'private'
  }

  /** 检查是否到了每周整理内务的时间（默认 7 天一次）。 */
  isTidyDue(now = this.now()): boolean {
    if (!this.data.lastTidyAt) return true
    return now - this.data.lastTidyAt >= TIDY_INTERVAL_MS
  }

  /** 蒸馏近期正反馈较高的兴趣话题（weight >= 2）。 */
  distillHotTopics(limit = 5): Array<{ topic: string; weight: number }> {
    const weights = this.data.topicWeights ?? {}
    return Object.entries(weights)
      .filter(([, w]) => w >= 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([topic, weight]) => ({ topic, weight }))
  }

  /** 执行每周自主内务整理：清理过期条目、念头去重、清理 0 权重话题并记录整理时间。 */
  tidy(now = this.now()): { removedExpired: number; dedupedIdeas: number; prunedWeights: number; hotTopics: string[] } {
    const beforeExpired = this.data.ideas.length + this.data.pocket.length + this.data.recentTopics.length
    this.prune(now)
    const removedExpired = Math.max(0, beforeExpired - (this.data.ideas.length + this.data.pocket.length + this.data.recentTopics.length))

    const seenIdeaKeys = new Set<string>()
    const dedupedReversed: AgencyIdea[] = []
    for (let i = this.data.ideas.length - 1; i >= 0; i -= 1) {
      const idea = this.data.ideas[i]!
      const key = topicKey(idea.topic) || idea.id
      if (seenIdeaKeys.has(key)) continue
      seenIdeaKeys.add(key)
      dedupedReversed.push(idea)
    }
    const dedupedIdeas = this.data.ideas.length - dedupedReversed.length
    this.data.ideas = dedupedReversed.reverse()

    let prunedWeights = 0
    const weights = this.data.topicWeights ?? {}
    for (const [k, v] of Object.entries(weights)) {
      if (!Number.isFinite(v) || v === 0) {
        delete weights[k]
        prunedWeights += 1
      }
    }
    this.data.topicWeights = weights
    this.data.lastTidyAt = now
    this.save()
    return {
      removedExpired,
      dedupedIdeas,
      prunedWeights,
      hotTopics: this.distillHotTopics(5).map((x) => x.topic),
    }
  }

  snapshot(): {
    ideas: AgencyIdea[]
    pocket: SharePocketItem[]
    recentTopicsCount: number
    hotTopics: Array<{ topic: string; weight: number }>
    preferences: string[]
    footprints: Array<{ kind: string; summary: string; at: number }>
  } {
    this.prune()
    const now = this.now()
    return {
      ideas: [...this.data.ideas],
      pocket: [...this.data.pocket],
      recentTopicsCount: this.data.recentTopics.length,
      hotTopics: this.distillHotTopics(5),
      preferences: [...(this.data.preferences ?? [])],
      footprints: (this.data.footprints ?? []).filter((f) => now - f.at <= 12 * 3_600_000),
    }
  }

  /** 删除一条被误蒸馏或过时的长期偏好。 */
  removePreference(topic: string): boolean {
    const clean = topic.trim()
    if (!clean || !this.data.preferences?.length) return false
    const before = this.data.preferences.length
    this.data.preferences = this.data.preferences.filter((p) => p !== clean)
    if (this.data.preferences.length === before) return false
    this.save()
    return true
  }

  /** 清空 12 小时跨渠道行为足迹。 */
  clearFootprints(): void {
    this.data.footprints = []
    this.save()
  }

  /** 记录一条可跨夜保留的轻量情绪/话题余温（同一天内新记录覆盖旧记录）。 */
  recordOvernightEcho(note: string, now = this.now()): void {
    const clean = note.trim().slice(0, 60)
    if (!clean) return
    const day = localDayKey(now, this.timezone)
    this.data.overnightEcho = { day, note: clean, consumed: false }
    this.save()
  }

  /** 跨日首次对话时提取隔夜余温（用过一次即消，不再重复）。 */
  consumeOvernightEcho(now = this.now()): string {
    const echo = this.data.overnightEcho
    if (!echo || echo.consumed) return ''
    const today = localDayKey(now, this.timezone)
    if (echo.day >= today) return ''
    echo.consumed = true
    this.save()
    return echo.note
  }

  /** 记录一条跨渠道轻足迹（如刚发空间、读文件、画图），12 小时内跨私聊/群聊共享同一段在场时间线。 */
  recordFootprint(kind: string, summary: string, now = this.now()): void {
    const clean = summary.trim().slice(0, 48)
    if (!clean) return
    const list = (this.data.footprints ?? []).filter((f) => now - f.at <= 12 * 3_600_000)
    const last = list[list.length - 1]
    if (last && last.summary === clean && now - last.at <= 5 * 60_000) return
    list.push({ kind, summary: clean, at: now })
    this.data.footprints = list.slice(-4)
    this.save()
  }

  /** 每周（7 天）蒸馏近期正反馈最高的话题，沉淀为长期个人偏好画像（自动过滤临时报错/排障词）。 */
  tidyAndDistillPreferences(now = this.now(), force = false): string[] {
    if (!force && !this.isTidyDue(now)) return this.data.preferences ?? []
    const TRANSIENT_TECH_RE = /^(?:报错|bug|error|日志|排查|修复|部署|重启|编译|测试|依赖|端口|配置|权限|超时|失败|异常|堆栈|debug|fix|build|test|deploy|config|npm|pnpm|git|ci|pr)$/i
    const hot = this.distillHotTopics(8)
      .map((h) => h.topic)
      .filter((t) => !TRANSIENT_TECH_RE.test(t.trim()))
      .slice(0, 5)
    if (hot.length) {
      const merged = [...new Set([...hot, ...(this.data.preferences ?? [])])].slice(0, 5)
      this.data.preferences = merged
    }
    this.data.lastTidyAt = now
    this.save()
    return this.data.preferences ?? []
  }

  /** 自由时间自主行动建议：有未探索念头就去查并存口袋，否则围绕长期偏好自找乐子或记短碎碎念。 */
  freeTimeSuggestion(now = this.now()): string {
    this.prune(now)
    const idea = this.data.ideas[0]
    if (idea) {
      return `手头留着个想翻翻的念头「${idea.topic}」——可以趁现在查一下，有意思的话顺手存进待分享口袋（humanlike_agency action="stash"），没兴致就先放着。`
    }
    const pref = (this.data.preferences ?? [])[0]
    if (pref) {
      return `也可以围绕你最近偏爱的「${pref}」随便翻点新东西，或把今天印象最深的小事记成一句短碎碎念（humanlike_pulse action="note"）。`
    }
    return '也可以把今天印象最深的一件小事记成一句短碎碎念（humanlike_pulse action="note"），或者什么都不做直接发呆。'
  }

  /** 表达欲与开口动机：有热乎分享物或未消化隔夜余温时，给主动搭话提供真实由头与轻微加权。 */
  desireToSpeak(now = this.now()): { boost: number; cue: string } {
    this.prune(now)
    const share = this.pickShareable(now)
    if (share) {
      return {
        boost: 0.45,
        cue: `手头攒着个想分享的小发现「${share.topic}」：${share.content}`,
      }
    }
    const echo = this.data.overnightEcho
    if (echo && !echo.consumed) {
      const today = localDayKey(now, this.timezone)
      if (echo.day < today) {
        return {
          boost: 0.15,
          cue: `还留着一点昨晚的余温：${echo.note}`,
        }
      }
    }
    return { boost: 0, cue: '' }
  }

  /** 前缀注入（仅在真有未探索念头、待分享口袋、隔夜余温、足迹或偏好时才占 1-3 行，平时零占位）。 */
  toPromptSection(now = this.now()): string {
    this.prune(now)
    if (this.isTidyDue(now)) this.tidyAndDistillPreferences(now)
    const shareable = this.pickShareable(now)
    const idea = this.data.ideas[0]
    const echo = this.consumeOvernightEcho(now)
    const footprints = (this.data.footprints ?? []).filter((f) => now - f.at <= 12 * 3_600_000).slice(-3)
    const prefs = (this.data.preferences ?? []).slice(0, 3)
    if (!shareable && !idea && !echo && !footprints.length && !prefs.length) return ''
    const lines: string[] = ['## 念头与待分享口袋（仅供参考，找自然时机再用，不要硬塞）']
    if (echo) {
      lines.push(`- 昨晚还留着的一点余温（刚醒来顺口记得即可，不硬提）：${echo}`)
    }
    if (footprints.length) {
      lines.push(`- 今天刚干过的小事：${footprints.map((f) => f.summary).join('；')}`)
    }
    if (prefs.length) {
      lines.push(`- 近期慢慢养成的偏爱话题：${prefs.join(' / ')}`)
    }
    if (shareable) {
      lines.push(`- 攒着想找机会聊的一件事（id=${shareable.id}）：「${shareable.topic}」——${shareable.content}（聊完可调 humanlike_agency action="shared" 划掉）`)
    }
    if (idea) {
      lines.push(`- 心里还留着个想自己翻翻看的问题（id=${idea.id}）：「${idea.topic}」${idea.why ? `（${idea.why}）` : ''}（空闲时有兴趣再去查，查完调 action="resolve_idea"）`)
    }
    return lines.join('\n')
  }
}

function localDayKey(ts: number, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date(ts))
  } catch {
    return new Date(ts).toISOString().slice(0, 10)
  }
}

function isGroupChannel(channel: string): boolean {
  return /(?:^|[.:])(?:group|channel)(?:[.:]|$)|group/i.test(channel)
}
