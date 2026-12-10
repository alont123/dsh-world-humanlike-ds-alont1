import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeChannelKey } from './room.ts'
import { createDebouncedJsonWriter, readJsonSafe, type DebouncedJsonWriter } from './store-util.ts'

export interface RhythmConfig {
  quietFrom: number
  quietTo: number
  dailyPushes: number
  pushGapSec: number
}

export interface RhythmPulseState {
  energyPercent?: number
  positiveMood?: boolean
  anniversaryToday?: boolean
  /** 情绪对主动推送的系数（0.35~1）。<1 时最小间隔按 1/factor 拉长；到点提醒不受影响。 */
  pushFactor?: number
}

export interface RhythmStatus {
  day: string
  pushesToday: number
  dailyLimit: number
  minimumGapSec: number
  quietFrom: number
  quietTo: number
  quietNow: boolean
  lastPushAt: number
  energyPercent: number | null
  resumeCooldownUntil: number
  allowed: boolean
  reason: string
  /** 用户是否说了「先别吵」：置真后所有主动推送立即停。 */
  hushed: boolean
  /** 连续几次推送没人回应；到上限停推，任何用户回合复位。 */
  silences: number
  silenceLimit: number
  /** 有一条推送正等着用户回应。 */
  pending: boolean
  /** 审计日志当前行数（滚动上限）。 */
  auditLines: number
  /** 连续被婉拒几次；每次婉拒让非 urgent 主动推送的最小间隔乘一次退避系数，接受即复位。 */
  declines: number
  /** 当前婉拒退避系数（min(cap, multiplier^declines)）。 */
  backoff: number
}

interface ChannelRhythmBucket {
  hushed?: boolean
  silences?: number
  pendingAt?: number
  /** 挂着的那条主动是否带了具体由头（口袋/念头/话头）；带由头没被接住不算「戳了个空」。 */
  pendingReason?: boolean
  declines?: number
}

interface RhythmData {
  version: 1
  day: string
  pushesToday: number
  lastPushAt: number
  lastObservedAt: number
  hushed?: boolean
  silences?: number
  pendingAt?: number
  pendingReason?: boolean
  lastUserTurnAt?: number
  declines?: number
  /** 按归一化渠道键分账的 hush / silences / pendingAt / declines（每日额度仍全局）。 */
  channels?: Record<string, ChannelRhythmBucket>
}

const RESUME_GAP_MS = 30 * 60_000
const RESUME_COOLDOWN_MS = 60_000
/** 推出去多久没人理算一次沉默。 */
export const SILENCE_WINDOW_MS = 10 * 60_000
/** 连续沉默几次后停推；任何用户回合复位。 */
export const SILENCE_LIMIT = 3
/** 审计日志滚动上限；超过后保留后半段。 */
export const AUDIT_MAX_LINES = 500
/** 婉拒退避的底数：每被婉拒一次，非 urgent 最小间隔乘一次（口径同 pausecorner，MIT）。 */
export const DECLINE_MULTIPLIER = 2
/** 婉拒退避封顶系数。 */
export const DECLINE_MULTIPLIER_CAP = 8

/**
 * 纯函数：decline 退避系数 = min(cap, multiplier^declines)，下限 1。
 * 防呆同 pausecorner：multiplier 小于 1 视作 1，declines 负数视作 0。
 */
export function backoffMultiplier(declines: number, multiplier = DECLINE_MULTIPLIER, cap = DECLINE_MULTIPLIER_CAP): number {
  return Math.min(cap, Math.max(1, multiplier) ** Math.max(0, declines))
}

function dayAt(now: number, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date(now))
}

function hourAt(now: number, timezone: string): number {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', hour12: false }).format(new Date(now)))
  return hour % 24
}

export function isQuietTime(now: number, timezone: string, quietFrom: number, quietTo: number): boolean {
  const from = Math.max(0, Math.min(23, Math.trunc(quietFrom)))
  const to = Math.max(0, Math.min(23, Math.trunc(quietTo)))
  if (from === to) return false
  const hour = hourAt(now, timezone)
  return from > to ? hour >= from || hour < to : hour >= from && hour < to
}

/**
 * Shared proactive scheduler for mind, life and clock. It limits outbound events across
 * modules, persists counters, and suppresses one recovery window after long pauses.
 */
export class RhythmScheduler {
  private data: RhythmData = { version: 1, day: '', pushesToday: 0, lastPushAt: 0, lastObservedAt: 0 }
  private readonly writer: DebouncedJsonWriter
  private readonly file: string
  private readonly auditFile: string
  private readonly reservations = new Map<number, number>()
  private nextReservation = 1
  private resumeCooldownUntil = 0
  private lastObservedAt = 0
  private lastAuditReason = ''
  private pulseProvider: (() => RhythmPulseState) | null = null

  constructor(private readonly options: {
    dataDir: string
    timezone: string
    config: RhythmConfig
    now?: () => number
    resumeGapMs?: number
    resumeCooldownMs?: number
  }) {
    this.file = join(options.dataDir, 'rhythm.json')
    this.auditFile = join(options.dataDir, 'rhythm-audit.jsonl')
    this.load()
    this.writer = createDebouncedJsonWriter(this.file, 250, 1)
    this.observe(this.now())
  }

  private load(): void {
    const raw = readJsonSafe<Partial<RhythmData>>(this.file, () => ({}), 'rhythm.json')
    const now = this.now()
    const day = dayAt(now, this.options.timezone)
    this.data = {
      version: 1,
      day: typeof raw.day === 'string' ? raw.day : day,
      pushesToday: Number.isFinite(raw.pushesToday) ? Math.max(0, Number(raw.pushesToday)) : 0,
      lastPushAt: Number.isFinite(raw.lastPushAt) ? Math.max(0, Number(raw.lastPushAt)) : 0,
      lastObservedAt: Number.isFinite(raw.lastObservedAt) ? Math.max(0, Number(raw.lastObservedAt)) : now,
      hushed: raw.hushed === true,
      silences: Number.isFinite(raw.silences) ? Math.max(0, Math.floor(Number(raw.silences))) : 0,
      pendingAt: Number.isFinite(raw.pendingAt) ? Math.max(0, Number(raw.pendingAt)) : undefined,
      lastUserTurnAt: Number.isFinite(raw.lastUserTurnAt) ? Math.max(0, Number(raw.lastUserTurnAt)) : undefined,
      declines: Number.isFinite(raw.declines) ? Math.max(0, Math.floor(Number(raw.declines))) : 0,
      channels: sanitizeChannels(raw.channels),
    }
    this.lastObservedAt = this.data.lastObservedAt
  }

  private bucketOf(channel?: string): ChannelRhythmBucket | null {
    if (!channel) return null
    const key = canonicalRhythmChannel(channel)
    this.data.channels ??= {}
    let b = this.data.channels[key]
    if (!b) {
      b = {}
      this.data.channels[key] = b
    }
    return b
  }

  /** 备份导入前调用：把当日计数落盘，避免 250ms 缓冲覆盖新文件。 */
  flushPending(): void {
    this.flush()
  }

  /** 备份恢复后重读磁盘；内存里的预约与冷却窗口不清。 */
  reload(): void {
    this.load()
  }

  private now(): number { return this.options.now?.() ?? Date.now() }

  setPulseStateProvider(provider: (() => RhythmPulseState) | null): void {
    this.pulseProvider = provider
  }

  naturalShareAllowed(): boolean {
    const state = this.pulseProvider?.()
    return state?.positiveMood === true || state?.anniversaryToday === true
  }

  /** 「先别吵」：传 channel 仅静默该渠道；不传则全局停推。 */
  setHushed(on: boolean, channel?: string): void {
    const b = this.bucketOf(channel)
    if (b) b.hushed = on
    else this.data.hushed = on
    this.writer.schedule(this.data)
    this.audit(on ? 'hush-on' : 'hush-off', false)
  }

  /**
   * 任何用户回合结束都算互动：清沉默与挂起的推送（传 channel 仅复位该渠道，同时复位全局挂起）。
   */
  registerUserTurn(now = this.now(), channel?: string): void {
    const b = this.bucketOf(channel)
    let changed = this.data.pendingAt !== undefined || (this.data.silences ?? 0) !== 0
    this.data.pendingAt = undefined
    this.data.silences = 0
    this.data.lastUserTurnAt = now
    if (b) {
      if (b.pendingAt !== undefined || (b.silences ?? 0) !== 0) changed = true
      b.pendingAt = undefined
      b.silences = 0
    }
    if (changed) this.writer.schedule(this.data)
  }

  /**
   * 模型回报用户对某条主动提醒的当场回应：接受复位 declines；婉拒 declines+1。
   * 传 channel 时仅影响该渠道退避；不传时更新全局退避。
   */
  registerFeedback(accepted: boolean, channel?: string): void {
    const b = this.bucketOf(channel)
    if (accepted) {
      if (b) b.declines = 0
      else this.data.declines = 0
      this.writer.schedule(this.data)
      this.audit('feedback-accept', true)
      return
    }
    if (b) {
      b.declines = (b.declines ?? 0) + 1
      b.pendingAt = undefined
      b.silences = 0
    } else {
      this.data.declines = (this.data.declines ?? 0) + 1
      this.data.pendingAt = undefined
      this.data.silences = 0
    }
    this.writer.schedule(this.data)
    this.audit('feedback-decline', false)
  }

  /** 审计：只在原因变化时写一行，避免每个 tick 都刷屏；滚动上限 500 行。 */
  private audit(reason: string, allowed: boolean): void {
    if (reason === this.lastAuditReason) return
    this.lastAuditReason = reason
    try {
      const lines = existsSync(this.auditFile)
        ? readFileSync(this.auditFile, 'utf8').split('\n').filter(Boolean)
        : []
      lines.push(JSON.stringify({ ts: new Date(this.now()).toISOString(), kind: 'gate', reason, allowed }))
      const kept = lines.length > AUDIT_MAX_LINES ? lines.slice(-Math.floor(AUDIT_MAX_LINES / 2)) : lines
      writeFileSync(this.auditFile, `${kept.join('\n')}\n`)
    } catch {
      // 审计是尽力而为；写不进去不影响主流程。
    }
  }

  private auditLineCount(): number {
    try {
      return existsSync(this.auditFile) ? readFileSync(this.auditFile, 'utf8').split('\n').filter(Boolean).length : 0
    } catch {
      return 0
    }
  }

  /**
   * 读审计日志尾部 n 行（默认 12），按时间正序返回。只读，无写副作用（与 status() 的 peek 纪律一致）。
   * 坏行跳过；字段缺失给安全缺省（ts 空串、reason 原样、allowed 布尔）。文件不存在返回 []。
   */
  auditTail(n = 12): Array<{ ts: string; reason: string; allowed: boolean }> {
    try {
      if (!existsSync(this.auditFile) || n <= 0) return []
      const lines = readFileSync(this.auditFile, 'utf8').split('\n').filter(Boolean)
      const out: Array<{ ts: string; reason: string; allowed: boolean }> = []
      for (const line of lines.slice(-n)) {
        try {
          const raw = JSON.parse(line) as Record<string, unknown> | null
          if (!raw || typeof raw !== 'object') continue
          out.push({
            ts: typeof raw.ts === 'string' ? raw.ts : '',
            reason: typeof raw.reason === 'string' ? raw.reason : '',
            allowed: typeof raw.allowed === 'boolean' ? raw.allowed : false,
          })
        } catch {
          // 坏行（截断/非 JSON）直接跳过，不影响其余读数。
        }
      }
      return out
    } catch {
      return []
    }
  }

  /** 清空闸门日志（面板「清空日志」按钮用）。清后复位去重锚点，下一条闸门决策即记新行。 */
  clearAudit(): void {
    try {
      writeFileSync(this.auditFile, '')
      this.lastAuditReason = ''
    } catch {
      // 尽力而为；清不掉不炸面板。
    }
  }

  /** Returns true once a long sleep/restart is detected; timestamps are advanced, no event is emitted. */
  observe(now = this.now()): boolean {
    let resumed = false
    const threshold = this.options.resumeGapMs ?? RESUME_GAP_MS
    if (this.lastObservedAt > 0 && now - this.lastObservedAt > threshold) {
      this.resumeCooldownUntil = Math.max(this.resumeCooldownUntil, now + (this.options.resumeCooldownMs ?? RESUME_COOLDOWN_MS))
      resumed = true
    }
    this.lastObservedAt = now
    this.data.lastObservedAt = now
    const day = dayAt(now, this.options.timezone)
    if (this.data.day !== day) {
      this.data.day = day
      this.data.pushesToday = 0
      this.data.lastPushAt = 0
    }
    this.writer.schedule(this.data)
    return resumed
  }

  private gate(now: number, urgent: boolean, naturalShare: boolean, peek = false, channel?: string, hasReason = false): { allowed: boolean; reason: string; energyPercent: number | null } {
    const resumed = this.observe(now)
    const energy = this.pulseProvider?.().energyPercent
    const energyPercent = Number.isFinite(energy) ? Number(energy) : null
    const ch = channel ? this.data.channels?.[canonicalRhythmChannel(channel)] : undefined
    // peek（status 用）只答「现在为什么不推」，不记沉默、不写审计——查询不许有写副作用。
    const block = (reason: string) => {
      if (!peek) this.audit(reason, false)
      return { allowed: false, reason, energyPercent }
    }
    if (this.data.hushed || ch?.hushed) return block('hushed')
    if (resumed || now < this.resumeCooldownUntil) return block('resume-cooldown')
    if (isQuietTime(now, this.options.timezone, this.options.config.quietFrom, this.options.config.quietTo)) {
      return block('quiet-hours')
    }
    const dailyLimit = Math.max(0, this.options.config.dailyPushes)
    if (dailyLimit > 0 && this.data.pushesToday + this.reservations.size >= dailyLimit) {
      return block('daily-limit')
    }
    const pendingAt = channel ? ch?.pendingAt : this.data.pendingAt
    const pendingReason = channel ? ch?.pendingReason : this.data.pendingReason
    const silences = channel ? (ch?.silences ?? 0) : (this.data.silences ?? 0)
    if (!urgent && pendingAt !== undefined) {
      if (now - pendingAt >= SILENCE_WINDOW_MS) {
        if (peek) {
          if (!pendingReason && silences + 1 >= SILENCE_LIMIT) return block('silence-decay')
        } else {
          // 带具体由头的主动没被接住不算「戳了个空」，不记沉默。
          if (channel) {
            const b = this.bucketOf(channel)!
            if (!pendingReason) b.silences = (b.silences ?? 0) + 1
            b.pendingAt = undefined
            b.pendingReason = undefined
          } else {
            if (!pendingReason) this.data.silences = (this.data.silences ?? 0) + 1
            this.data.pendingAt = undefined
            this.data.pendingReason = undefined
          }
          this.writer.schedule(this.data)
          this.audit('silence', false)
        }
      } else {
        return block('pending-response')
      }
    }
    const silencesAfter = channel ? (this.data.channels?.[canonicalRhythmChannel(channel)]?.silences ?? 0) : (this.data.silences ?? 0)
    // 沉默 2 次起：没有具体由头的主动一律拦下，逼它换由头再来；不再硬停（硬停正是「戳一下跳一下」的来源）。
    if (!urgent && silencesAfter >= 2 && !hasReason) return block('need-reason')
    const pulse = this.pulseProvider?.() ?? {}
    if (!urgent && energyPercent !== null && energyPercent < 25 && !pulse.positiveMood && !pulse.anniversaryToday) {
      return block('low-energy')
    }
    const baseGap = Math.max(0, this.options.config.pushGapSec) * 1000
    const multiplier = !urgent && !naturalShare && energyPercent !== null && energyPercent < 45 ? 2 : 1
    // 情绪低落时把间隔拉长（factor 0.35 ≈ 间隔 ×2.9），到点提醒不受影响。
    const moodFactor = urgent ? 1 : Math.max(0.35, Math.min(1, Number(pulse.pushFactor ?? 1) || 1))
    // 婉拒退避：连续被婉拒后拉长间隔（×2 封顶 ×8），urgent 直通不受影响；daily-limit 不乘。
    const declines = channel ? (ch?.declines ?? 0) : (this.data.declines ?? 0)
    const declineFactor = urgent ? 1 : backoffMultiplier(declines)
    // 连续沉默后只降频不硬停：3 次起每多一次间隔翻倍，封顶 ×4。带由头的主动间隔减半（口袋优先）。
    const silenceFactor = !urgent && silencesAfter >= 3 ? Math.min(4, 2 ** (silencesAfter - 2)) : 1
    const reasonFactor = !urgent && hasReason ? 0.5 : 1
    const minGap = baseGap * multiplier * declineFactor * silenceFactor * reasonFactor / moodFactor
    const latestReservation = Math.max(0, ...this.reservations.values())
    const previous = Math.max(this.data.lastPushAt, latestReservation)
    if (minGap > 0 && previous > 0 && now - previous < minGap) return block('minimum-gap')
    if (!peek) this.audit('allowed', true)
    return { allowed: true, reason: 'allowed', energyPercent }
  }

  reserve(options: { now?: number; urgent?: boolean; naturalShare?: boolean; channel?: string; hasReason?: boolean } = {}): { allowed: boolean; reason: string; commit: () => void; cancel: () => void } {
    const now = options.now ?? this.now()
    const urgent = options.urgent === true
    const naturalShare = options.naturalShare === true
    const channel = options.channel
    const hasReason = options.hasReason === true
    const result = this.gate(now, urgent, naturalShare, false, channel, hasReason)
    if (!result.allowed) return { ...result, commit() {}, cancel() {} }
    const id = this.nextReservation++
    this.reservations.set(id, now)
    let completed = false
    return {
      ...result,
      commit: () => {
        if (completed) return
        completed = true
        this.reservations.delete(id)
        this.data.pushesToday += 1
        this.data.lastPushAt = now
        if (channel) {
          const b = this.bucketOf(channel)!
          b.pendingAt = now
          b.pendingReason = hasReason
        } else {
          this.data.pendingAt = now
          this.data.pendingReason = hasReason
        }
        this.writer.schedule(this.data)
      },
      cancel: () => {
        if (completed) return
        completed = true
        this.reservations.delete(id)
      },
    }
  }

  status(now = this.now()): RhythmStatus {
    const result = this.gate(now, false, false, true)
    return {
      day: dayAt(now, this.options.timezone),
      pushesToday: this.data.pushesToday,
      dailyLimit: Math.max(0, this.options.config.dailyPushes),
      minimumGapSec: Math.max(0, this.options.config.pushGapSec),
      quietFrom: this.options.config.quietFrom,
      quietTo: this.options.config.quietTo,
      quietNow: isQuietTime(now, this.options.timezone, this.options.config.quietFrom, this.options.config.quietTo),
      lastPushAt: this.data.lastPushAt,
      energyPercent: result.energyPercent,
      resumeCooldownUntil: this.resumeCooldownUntil,
      allowed: result.allowed,
      reason: result.reason,
      hushed: this.data.hushed === true,
      silences: this.data.silences ?? 0,
      silenceLimit: SILENCE_LIMIT,
      pending: this.data.pendingAt !== undefined,
      auditLines: this.auditLineCount(),
      declines: this.data.declines ?? 0,
      backoff: backoffMultiplier(this.data.declines ?? 0),
    }
  }

  flush(): void { this.writer.flush() }
}

function sanitizeChannels(raw: unknown): Record<string, ChannelRhythmBucket> {
  if (!raw || typeof raw !== 'object') return {}
  const out: Record<string, ChannelRhythmBucket> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue
    const rec = v as Record<string, unknown>
    const key = canonicalRhythmChannel(k)
    const bucket: ChannelRhythmBucket = {}
    if (rec.hushed === true) bucket.hushed = true
    if (Number.isFinite(rec.silences) && Number(rec.silences) > 0) bucket.silences = Math.floor(Number(rec.silences))
    if (Number.isFinite(rec.pendingAt) && Number(rec.pendingAt) > 0) bucket.pendingAt = Number(rec.pendingAt)
    if (Number.isFinite(rec.declines) && Number(rec.declines) > 0) bucket.declines = Math.floor(Number(rec.declines))
    if (Object.keys(bucket).length) out[key] = bucket
  }
  return out
}

/** 统一私聊/群聊渠道键：纯账号与 qq:c2c:<id>/qq:private:<id> 全部归一到 dm:<id>，消除 life.reach 与 onEvent 键错位。 */
export function canonicalRhythmChannel(raw: string): string {
  const norm = normalizeChannelKey(raw)
  if (!norm || norm === 'default') return 'default'
  if (/(?:^|:)(?:group|channel|guild|room):/.test(norm)) return norm
  const dmMatch = norm.match(/(?:^|:)(?:c2c|private|dm|dms|user):([^:]+)$/)
  if (dmMatch?.[1]) return `dm:${dmMatch[1]}`
  if (!norm.includes(':')) return `dm:${norm}`
  return norm
}
