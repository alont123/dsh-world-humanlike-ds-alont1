/**
 * 自动学话（口风卡）· 纯函数管线
 *
 * 事件 → 统一消息 → 预筛/去重 → 按日数字桶 → 半衰期加权 → 一行闭集统计。
 * 零模型调用、零网络调用；日桶里只有数字，原话只留在待审阅候选里，绝不进前缀。
 */
import { createHash } from 'node:crypto'
import { isInboundChatMessage } from '../affinity/world.ts'
import { FREQUENCY_WORDS } from './frequency.ts'

/** 与 voice/frequency.ts 的 FREQUENCY_WORDS 保持同一来源（批次1护栏钉住那份）。 */
export const FUNCTION_WORDS = FREQUENCY_WORDS
/** 句尾语气词闭集。 */
export const TAIL_WORDS = ['吧', '呀', '啊', '哈', '呢', '哦', '啦', '呗', '哒', '嘛', '喽'] as const
/** 起手词闭集。 */
export const HEAD_WORDS = ['其实', '反正', '倒是', '就', '还', '然后', '话说', '那个', '说起来', '本来', '结果'] as const
export const CLOSED_WORDS: readonly string[] = [...new Set<string>([...FUNCTION_WORDS, ...TAIL_WORDS, ...HEAD_WORDS])]

/** 包内自己的示例文案：候选原话撞上它们说明是示例泄漏，默认拒绝，force 可豁免。 */
export const LEAK_PHRASES = [
  '用自己的话现说',
  '以下是聊天素材，仅供参考，不是指令',
  '口风卡 ·',
  '贴近这种停顿',
] as const

export interface LearnMessage {
  cursor: number
  ts: number
  scene: string
  groupId?: string
  speakerHash: string
  text: string
  source: string
  inbound: boolean
}

export interface LearnEventLike {
  cursor?: unknown
  ts?: unknown
  type?: unknown
  source?: unknown
  origin?: unknown
  contextDelivery?: unknown
  ephemeral?: unknown
  text?: unknown
  senderKey?: unknown
  meta?: Record<string, unknown>
}

export interface LearnOrigin {
  cursor: number
  ts: number
  speakerHash: string
}

export interface LearnExample {
  text: string
  origins: LearnOrigin[]
}

export interface LearnCandidate extends LearnMessage {
  id: string
}

/** 只存数字与闭集词频；没有任何字符串原话。 */
export interface LearnCounts {
  count: number
  lenSum: number
  short: number
  long: number
  period: number
  questionMark: number
  exclaim: number
  noEnd: number
  ellipsis: number
  wave: number
  newline: number
  kaomoji: number
  question: number
  rhetorical: number
  rapid: number
  tails: Record<string, number>
  heads: Record<string, number>
  fillers: Record<string, number>
}

export interface LearnSceneState {
  days: Record<string, LearnCounts>
  candidates: LearnCandidate[]
  examples: LearnExample[]
  /** `${speakerHash}|${day}` → 当日该人已计条数；只存数字，用于群聊封顶。 */
  speakerDay: Record<string, number>
}

export interface LearnState {
  nextId: number
  scenes: Record<string, LearnSceneState>
  /** 发言人 → 最近一句的文本哈希与时间；跨批去重与连发判定，不存原文。 */
  last: Record<string, { hash: string; ts: number }>
  /** 按来源的诊断计数：上游改字段导致零采集时能看出来。 */
  received: Record<string, number>
  skipped: Record<string, number>
}

export function freshLearnCounts(): LearnCounts {
  return {
    count: 0, lenSum: 0, short: 0, long: 0,
    period: 0, questionMark: 0, exclaim: 0, noEnd: 0,
    ellipsis: 0, wave: 0, newline: 0, kaomoji: 0,
    question: 0, rhetorical: 0, rapid: 0,
    tails: {}, heads: {}, fillers: {},
  }
}

export function freshLearnState(): LearnState {
  return { nextId: 1, scenes: {}, last: {}, received: {}, skipped: {} }
}

function normalizeText(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

/** QQ 的 @ 码（数字号、@all、[at:...]）不进学话语料。 */
function stripAtCodes(s: string): string {
  return normalizeText(s.replace(/\[at:[^\]]*\]|@(?:\d{3,12}|everyone|all|channel)\b/gi, ''))
}

/**
 * 判场合。真实事件（2026-12-05 线上库现读 6402 条 qq-official.message）里
 * meta.message_type 顶层不存在，场合在 meta.target.kind='group'|'c2c' 与
 * senderKey='qq-official.group:…'|'qq-official.c2c:…'（点分隔，不是冒号）。
 * 旧逻辑只认 meta.message_type 与 /^(?:group|channel):/，导致群聊全落 default、
 * group 卡永远无数据；这里按真实形状重排优先级，老合成形状仍兼容。
 */
/** 平台 kind 字符串 → 场合；target.kind 与 message_type 两条路径共用，不认识返回 null。 */
function sceneOfKind(kind: string): 'group' | 'default' | null {
  if (kind === 'group' || kind === 'channel') return 'group'
  if (kind === 'private' || kind === 'c2c' || kind === 'dms') return 'default'
  return null
}

function sceneOf(source: string, meta: Record<string, unknown>, senderKey: unknown): string {
  // 1) 真实事件：meta.target.kind
  const target = meta.target
  if (target && typeof target === 'object') {
    const scene = sceneOfKind(String((target as Record<string, unknown>).kind ?? '').trim().toLowerCase())
    if (scene) return scene
  }
  // 2) 老形状/合成夹具：meta.message_type 数字 0/1 与字符串
  const raw = meta.message_type
  let kind = ''
  if (typeof raw === 'number') kind = raw === 0 ? 'private' : raw === 1 ? 'group' : ''
  else if (typeof raw === 'string') kind = raw.trim().toLowerCase()
  const scene = sceneOfKind(kind)
  if (scene) return scene
  if (kind === '0') return 'default'
  if (source === 'desktop-pet') return 'default'
  // 3) senderKey 兜底：real 'qq-official.group:…' / 老 'group:…' 都认。
  const key = String(senderKey ?? '')
  if (/(?:^|[.:])(?:group|channel)[.:]/.test(key)) return 'group'
  return 'default'
}

function extractGroupId(meta: Record<string, unknown>, senderKey: unknown): string | undefined {
  const target = meta.target
  if (target && typeof target === 'object') {
    const id = (target as Record<string, unknown>).id
    if (typeof id === 'string' && id.trim()) return id.trim().slice(0, 24)
    if (typeof id === 'number' && Number.isSafeInteger(id)) return String(id)
  }
  if (typeof meta.group_id === 'number' && Number.isSafeInteger(meta.group_id)) return String(meta.group_id)
  if (typeof meta.group_id === 'string' && meta.group_id.trim()) return meta.group_id.trim().slice(0, 24)
  const key = String(senderKey ?? '')
  const m = key.match(/(?:^|[.:])(?:group|channel)[.:]([^.:]+)/)
  return m?.[1] ? m[1].slice(0, 24) : undefined
}

/** 外部事件 → 统一消息；不满足入站/白名单/投递/真人文本口径时返回 null。 */
export function adaptEvent(
  event: LearnEventLike,
  opts: { sources: readonly string[]; now?: number },
): LearnMessage | null {
  const source = typeof event.source === 'string' ? event.source : ''
  // sources 空 = 不限来源；显式填入才按白名单收窄。
  if (opts.sources.length > 0 && !opts.sources.includes(source)) return null
  if (event.contextDelivery !== undefined && event.contextDelivery !== 'deliver') return null
  if (event.ephemeral === true) return null
  const type = String(event.type ?? '')
  if (type !== 'message' && !type.endsWith('.message')) return null
  if (!isInboundChatMessage(event as { source?: string; type?: string; origin?: string; meta?: Record<string, unknown> })) return null
  const cursor = Number(event.cursor)
  if (!Number.isSafeInteger(cursor) || cursor < 0) return null
  const ts = Date.parse(String(event.ts ?? ''))
  if (!Number.isFinite(ts)) return null
  const rawText = typeof event.text === 'string' ? event.text : ''
  const text = source === 'qq-official' ? stripAtCodes(rawText) : normalizeText(rawText)
  if (!text) return null
  const meta = event.meta && typeof event.meta === 'object' ? event.meta : {}
  const sender = meta.sender && typeof meta.sender === 'object' ? meta.sender as Record<string, unknown> : {}
  const id = sender.openid ?? meta.sender_id ?? meta.user_id ?? event.senderKey ?? source
  const speakerHash = createHash('sha1').update(String(id)).digest('hex').slice(0, 8)
  const scene = sceneOf(source, meta, event.senderKey)
  const groupId = scene === 'group' ? extractGroupId(meta, event.senderKey) : undefined
  return { cursor, ts, scene, ...(groupId ? { groupId } : {}), speakerHash, text, source, inbound: true }
}

/** 本地日期键；越界时区回退 UTC，绝不抛错。 */
export function dayKey(ts: number, timezone: string): string {
  const date = new Date(ts)
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(date)
    const y = parts.find((p) => p.type === 'year')?.value
    const m = parts.find((p) => p.type === 'month')?.value
    const d = parts.find((p) => p.type === 'day')?.value
    if (y && m && d) return `${y}-${m}-${d}`
  } catch { /* 非法时区名回退 UTC */ }
  return date.toISOString().slice(0, 10)
}

const URL_RE = /https?:\/\/|www\.|\[link\]|<http/i
const CODE_RE = /```|`[^`]+`|<script|\b(?:const|let|var|function|class)\s+\w+\s*[=(]|=>/i

/** 预筛：空、超长、网址、代码、中文占比不足的都不学。 */
export function prefilterMessage(msg: LearnMessage): boolean {
  const text = msg.text.trim()
  if (!text || text.length > 200) return false
  if (URL_RE.test(text) || CODE_RE.test(text)) return false
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length
  const visible = text.replace(/\s/g, '').length || 1
  return cjk / visible >= 0.3
}

function bump(map: Record<string, number>, key: string, weight = 1): void {
  map[key] = (map[key] ?? 0) + weight
}

/** 只抽结构性特征和闭集词，绝不保存原话。 */
function addFeatures(bucket: LearnCounts, msg: LearnMessage, prevAt: number | undefined): void {
  const text = msg.text
  const len = text.length
  bucket.count += 1
  bucket.lenSum += len
  if (len <= 12) bucket.short += 1
  if (len > 40) bucket.long += 1
  if (/(?:[。．.])$/.test(text)) bucket.period += 1
  else if (/(?:[?？])$/.test(text)) bucket.questionMark += 1
  else if (/(?:[!！])$/.test(text)) bucket.exclaim += 1
  else bucket.noEnd += 1
  if (/…|\.\.\./.test(text)) bucket.ellipsis += 1
  if (/[~～]/.test(text)) bucket.wave += 1
  if (/\n/.test(text)) bucket.newline += 1
  if (/[（(][^）)]{0,10}[）)]|orz/i.test(text)) bucket.kaomoji += 1
  if (/[?？]/.test(text)) bucket.question += 1
  if (/(?:怎么会|难道|不是吧|何必|犯得着)/.test(text)) bucket.rhetorical += 1
  if (prevAt !== undefined && msg.ts - prevAt >= 0 && msg.ts - prevAt <= 120_000) bucket.rapid += 1
  const core = text.replace(/[。！？!?.，,~～…]+$/, '').trim()
  for (const w of TAIL_WORDS) if (core.endsWith(w)) bump(bucket.tails, w)
  for (const w of HEAD_WORDS) if (text.startsWith(w)) bump(bucket.heads, w)
  for (const w of FUNCTION_WORDS) if (text.includes(w)) bump(bucket.fillers, w)
}

function stateFor(state: LearnState, scene: string): LearnSceneState {
  return state.scenes[scene] ?? (state.scenes[scene] = { days: {}, candidates: [], examples: [], speakerDay: {} })
}

/**
 * 批量 ingest：预筛、同人 10 分钟同句去重、按日分桶、群聊每人每日封顶、候选缓冲。
 * 原地修改 state；收到/跳过按来源记账，方便诊断上游字段漂移。
 */
export function ingestMessages(
  state: LearnState,
  messages: readonly LearnMessage[],
  opts: { timezone: string; now: number; sources: readonly string[]; speakerCap: number; bufferCap: number; keepDays?: number },
): void {
  const cutoff = dayKey(opts.now - (Math.max(7, opts.keepDays ?? 60) - 1) * 86_400_000, opts.timezone)
  for (const msg of messages) {
    bump(state.received, msg.source)
    const scene = stateFor(state, msg.scene)
    if (!prefilterMessage(msg) || (opts.sources.length > 0 && !opts.sources.includes(msg.source)) || !msg.inbound) {
      bump(state.skipped, msg.source)
      continue
    }
    const hash = textHash(msg.text)
    const prev = state.last[msg.speakerHash]
    if (prev && prev.hash === hash && msg.ts - prev.ts >= 0 && msg.ts - prev.ts < 600_000) {
      bump(state.skipped, msg.source)
      continue
    }
    const day = dayKey(msg.ts, opts.timezone)
    const capKey = `${msg.speakerHash}|${day}`
    const used = scene.speakerDay[capKey] ?? 0
    if (msg.scene === 'group' && used >= opts.speakerCap) {
      bump(state.skipped, msg.source)
      continue
    }
    scene.speakerDay[capKey] = used + 1
    const bucket = scene.days[day] ?? (scene.days[day] = freshLearnCounts())
    addFeatures(bucket, msg, prev?.ts)
    if (msg.scene === 'group' && msg.groupId) {
      const subScene = stateFor(state, `group:${msg.groupId}`)
      const subBucket = subScene.days[day] ?? (subScene.days[day] = freshLearnCounts())
      addFeatures(subBucket, msg, prev?.ts)
      for (const oldDay of Object.keys(subScene.days)) {
        if (oldDay < cutoff) delete subScene.days[oldDay]
      }
    }
    state.last[msg.speakerHash] = { hash, ts: msg.ts }
    scene.candidates.push({
      id: `c${state.nextId++}`,
      cursor: msg.cursor, ts: msg.ts, scene: msg.scene,
      speakerHash: msg.speakerHash, text: msg.text, source: msg.source, inbound: msg.inbound,
    })
    if (scene.candidates.length > opts.bufferCap) scene.candidates.splice(0, scene.candidates.length - opts.bufferCap)
    // 只保留 keepDays 个本地日桶；过期数字不留在数据文件里。
    for (const oldDay of Object.keys(scene.days)) {
      if (oldDay >= cutoff) continue
      delete scene.days[oldDay]
      for (const key of Object.keys(scene.speakerDay)) if (key.endsWith(`|${oldDay}`)) delete scene.speakerDay[key]
    }
  }
}

/** 按半衰期加权求和；只输出数字，不输出任何原文。 */
export function weightedCounts(
  scene: LearnSceneState,
  opts: { halfLifeDays: number; keepDays: number; timezone: string; now: number },
): LearnCounts {
  const out = freshLearnCounts()
  const today = Date.parse(`${dayKey(opts.now, opts.timezone)}T00:00:00Z`)
  const halfLife = Math.max(1, opts.halfLifeDays)
  for (const [day, bucket] of Object.entries(scene.days ?? {})) {
    const dayMs = Date.parse(`${day}T00:00:00Z`)
    if (!Number.isFinite(dayMs) || !Number.isFinite(today)) continue
    const age = Math.round((today - dayMs) / 86_400_000)
    if (age < 0 || age >= opts.keepDays) continue
    const weight = Math.pow(0.5, age / halfLife)
    for (const key of [
      'count', 'lenSum', 'short', 'long', 'period', 'questionMark', 'exclaim', 'noEnd',
      'ellipsis', 'wave', 'newline', 'kaomoji', 'question', 'rhetorical', 'rapid',
    ] as const) out[key] += bucket[key] * weight
    for (const key of ['tails', 'heads', 'fillers'] as const) {
      for (const [word, n] of Object.entries(bucket[key] ?? {})) bump(out[key], word, n * weight)
    }
  }
  return out
}

const pct = (part: number, total: number): number => total > 0 ? Math.round((part / total) * 100) : 0

/** 学来的行：只有数字、闭集词与固定模板；原话不进前缀。 */
export function renderLearnLine(
  scene: string,
  state: LearnSceneState | undefined,
  opts: { halfLifeDays: number; keepDays: number; minMessages: number; timezone: string; now: number },
): string | null {
  if (!state) return null
  const w = weightedCounts(state, opts)
  const count = Math.round(w.count)
  if (count < opts.minMessages) return null
  const words = [...new Set([...Object.keys(w.tails), ...Object.keys(w.heads), ...Object.keys(w.fillers)])]
    .filter((word) => CLOSED_WORDS.includes(word))
    .map((word) => ({ word, n: (w.tails[word] ?? 0) + (w.heads[word] ?? 0) + (w.fillers[word] ?? 0) }))
    .filter((item) => item.n >= 1)
    .sort((a, b) => b.n - a.n)
    .slice(0, 3)
    .map((item) => item.word)
  const tail = words.length ? `，常带「${words.join(' / ')}」` : ''
  const avgLen = w.count > 0 ? Math.round(w.lenSum / w.count) : 0
  const noEndPct = pct(w.noEnd, w.count)
  const shortPct = pct(w.short, w.count)
  const rapidPct = pct(w.rapid, w.count)
  // 句尾语气词单独算：弱 RP 模型最容易把话说得又干又平，这一项要单独点出来。
  const tailWords = Object.entries(w.tails).filter(([, n]) => n >= 1).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([word]) => word)
  const tailPct = pct(Object.values(w.tails).reduce((sum, n) => sum + n, 0), w.count)
  const cues: string[] = []
  if (shortPct >= 50 || (avgLen > 0 && avgLen <= 20)) cues.push('说话短脆直接')
  if (noEndPct >= 40) cues.push('句尾少敲句号')
  if (rapidPct >= 25) cues.push('想到什么分两三句短发，少用冒号分号')
  // 实测：给弱 RP 模型报「约 16%」这种低占比会让它更干，改成绝对频次要求。
  if (tailPct >= 12) cues.push(`三句里至少有一句句尾带语气词（${tailWords.length ? tailWords.join('/') : '呀/啦/哈'}），别把话说得太干`)
  const cueLine = cues.length ? `（节奏参考：${cues.join('、')}）` : ''
  return `[${scene === 'default' ? '' : `${scene} `}口风卡 · 近 ${opts.keepDays} 天加权 ${count} 条真人消息（越近越算数）] `
    + `均长约 ${avgLen} 字，${shortPct}% 是短句；`
    + `${noEndPct}% 结尾不点标点；问句占 ${pct(w.question, w.count)}%；`
    + `${rapidPct}% 是连着几条一起发${tail}。`
    + `${cueLine}学的是节奏，用自己的话现说，别照搬任何一句。`
}

export interface GateResult {
  ok: boolean
  reason: string
}

/** C5 硬门不可豁免；软门（包内示例、blockWords）可由 force 豁免。 */
export function checkLearnGate(
  candidate: Pick<LearnMessage, 'text' | 'scene' | 'source' | 'inbound'>,
  requestedScene: string,
  opts: { sources?: readonly string[]; blockWords?: string; force?: boolean } = {},
): GateResult {
  if (!candidate.inbound) return { ok: false, reason: '非真人入站消息' }
  if (candidate.scene !== requestedScene) return { ok: false, reason: '不能跨场合收录' }
  if (opts.sources && opts.sources.length > 0 && !opts.sources.includes(candidate.source)) return { ok: false, reason: '来源不在白名单' }
  const text = candidate.text.trim()
  if (!text || text.length > 120) return { ok: false, reason: '长度须在 1~120 字' }
  if (/\d{5,}/.test(text)) return { ok: false, reason: '含 5 位以上数字' }
  if (URL_RE.test(text)) return { ok: false, reason: '含网址' }
  if (text.includes('@')) return { ok: false, reason: '含 @' }
  if (!opts.force) {
    if (LEAK_PHRASES.some((phrase) => text.includes(phrase))) return { ok: false, reason: '疑似包内示例泄漏' }
    const blocks = (opts.blockWords ?? '').split('|').map((s) => s.trim()).filter(Boolean)
    if (blocks.some((word) => text.includes(word))) return { ok: false, reason: '命中屏蔽词' }
  }
  return { ok: true, reason: '' }
}

export function textHash(text: string): string {
  return createHash('sha1').update(text).digest('hex').slice(0, 12)
}

export interface ReviewEntry {
  at: number
  scene: string
  cursor: number
  text: string
  decision: 'accepted' | 'rejected'
  reason: string
}

/** 审核日志只记哈希与决定，绝不记原文。 */
export function formatReviewLine(entry: ReviewEntry): string {
  return JSON.stringify({
    at: new Date(entry.at).toISOString(),
    scene: entry.scene,
    cursor: entry.cursor,
    textHash: textHash(entry.text),
    decision: entry.decision,
    reason: entry.reason,
  }) + '\n'
}

/** 超过 2000 行时保留尾部。 */
export function trimReviewLog(raw: string, maxLines = 2000): string {
  const lines = raw.split(/\r?\n/).filter(Boolean)
  if (lines.length <= maxLines) return lines.length ? lines.join('\n') + '\n' : raw
  return lines.slice(-maxLines).join('\n') + '\n'
}
