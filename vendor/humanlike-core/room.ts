/**
 * 实时读空气（RoomSense）：按归一化渠道键维护 10 分钟内存滚动窗口。
 *
 * 设计原则：
 * 1. 纯内存滚动，不每条群消息写盘；重启自然清零，符合「当下场子温度」语义。
 * 2. 粗粒度分桶输出（不输出精确分钟数），且放进前缀末尾，避免击穿 KV Prefix Cache。
 * 3. 严格双人对话判定（3 分钟内 ≥6 条 + 独立发言人恰好 2 位 + 5 分钟内无人 @bot），宁漏勿误。
 * 4. 按渠道记录 lastSpeaker，根治多群并发时单槽串台。
 */

const WINDOW_MS = 10 * 60_000
const DUO_WINDOW_MS = 3 * 60_000
const DUO_MIN_MSGS = 6
const MENTION_GRACE_MS = 5 * 60_000
const MAX_EVENTS_PER_CHANNEL = 60
const MAX_CHANNELS = 48

export interface RoomMessageEvent {
  channel: string
  senderId?: string
  isBot?: boolean
  mentionedBot?: boolean
  at?: number
}

interface StoredEvent {
  at: number
  senderId: string
  isBot: boolean
  mentionedBot: boolean
}

interface ChannelWindow {
  events: StoredEvent[]
  lastInboundAt: number
  lastMentionAt: number
  lastSpeaker: string
}

export interface RoomSnapshot {
  /** 10 分钟内消息数 */
  msgCount: number
  /** 10 分钟内独立人类发言人数 */
  activeHumans: number
  /** 10 分钟内 bot 消息占比（0~1） */
  botRatio: number
  /** 是否处于严格双人私聊感（3 分钟 ≥6 条 & 恰好 2 位人类 & 5 分钟无人 @bot） */
  duoChat: boolean
  /** 距上次被 @ 是否在 5 分钟内 */
  recentlyMentioned: boolean
  /** 距上一条外部消息经过的毫秒数（无记录时为 Infinity） */
  idleMs: number
  /** 该渠道最近一位人类发言人 ID */
  lastSpeaker: string
}

/** 统一归一化渠道键（兼容 qq:group:123 / qq.group.123 / dsh:c2c:xxx），消除多格式分裂。 */
export function normalizeChannelKey(raw: string): string {
  const s = String(raw ?? '').trim()
  if (!s) return 'default'
  return s.replace(/\./g, ':').replace(/:+/g, ':').toLowerCase()
}

export class RoomSense {
  private readonly channels = new Map<string, ChannelWindow>()

  constructor(private readonly now: () => number = () => Date.now()) {}

  record(ev: RoomMessageEvent): void {
    const key = normalizeChannelKey(ev.channel)
    const at = Number.isFinite(ev.at) ? (ev.at as number) : this.now()
    let win = this.channels.get(key)
    if (!win) {
      if (this.channels.size >= MAX_CHANNELS) {
        const oldest = this.channels.keys().next().value
        if (oldest) this.channels.delete(oldest)
      }
      win = { events: [], lastInboundAt: 0, lastMentionAt: 0, lastSpeaker: '' }
      this.channels.set(key, win)
    }
    const senderId = String(ev.senderId ?? '').trim()
    const isBot = Boolean(ev.isBot)
    const mentionedBot = Boolean(ev.mentionedBot)
    win.events.push({ at, senderId, isBot, mentionedBot })
    if (win.events.length > MAX_EVENTS_PER_CHANNEL) {
      win.events.splice(0, win.events.length - MAX_EVENTS_PER_CHANNEL)
    }
    if (!isBot) {
      win.lastInboundAt = Math.max(win.lastInboundAt, at)
      if (senderId) win.lastSpeaker = senderId
    }
    if (mentionedBot) {
      win.lastMentionAt = Math.max(win.lastMentionAt, at)
    }
    this.pruneChannel(win, at)
  }

  lastSpeakerOf(channel: string): string {
    const win = this.channels.get(normalizeChannelKey(channel))
    return win?.lastSpeaker ?? ''
  }

  snapshot(channel: string, now = this.now()): RoomSnapshot {
    const win = this.channels.get(normalizeChannelKey(channel))
    if (!win) {
      return {
        msgCount: 0,
        activeHumans: 0,
        botRatio: 0,
        duoChat: false,
        recentlyMentioned: false,
        idleMs: Number.POSITIVE_INFINITY,
        lastSpeaker: '',
      }
    }
    this.pruneChannel(win, now)
    const evs = win.events
    const msgCount = evs.length
    const humans = new Set<string>()
    let botMsgs = 0
    for (const e of evs) {
      if (e.isBot) botMsgs += 1
      else if (e.senderId) humans.add(e.senderId)
    }
    const recentlyMentioned = win.lastMentionAt > 0 && now - win.lastMentionAt <= MENTION_GRACE_MS
    // 严格双人对话判定：3 分钟内 ≥6 条人类消息 + 独立发言人恰好 2 位 + 5 分钟内无人 @bot
    const recentHumans = evs.filter((e) => !e.isBot && now - e.at <= DUO_WINDOW_MS)
    const duoSpeakers = new Set(recentHumans.map((e) => e.senderId).filter(Boolean))
    const duoChat = !recentlyMentioned && recentHumans.length >= DUO_MIN_MSGS && duoSpeakers.size === 2

    return {
      msgCount,
      activeHumans: humans.size,
      botRatio: msgCount > 0 ? botMsgs / msgCount : 0,
      duoChat,
      recentlyMentioned,
      idleMs: win.lastInboundAt > 0 ? Math.max(0, now - win.lastInboundAt) : Number.POSITIVE_INFINITY,
      lastSpeaker: win.lastSpeaker,
    }
  }

  /**
   * 渲染粗粒度群空气提示（1 行，无精确分钟数防 KV Cache 击穿）；
   * 无明显信号时返回空串（0 token）。
   */
  renderGroupCue(channel: string, now = this.now()): string {
    const snap = this.snapshot(channel, now)
    if (snap.msgCount === 0 && !Number.isFinite(snap.idleMs)) return ''
    if (snap.duoChat) {
      return '群里此刻：像两个人在单独聊得挺密，没叫你时先别硬插话。'
    }
    if (snap.botRatio >= 0.5 && snap.msgCount >= 4 && !snap.recentlyMentioned) {
      return '群里此刻：最近你自己说话占比偏高，先收着点看大家聊。'
    }
    if (snap.activeHumans >= 3 && snap.msgCount >= 6) {
      return snap.recentlyMentioned
        ? '群里此刻：大家聊得正热，刚有人叫你，顺着接一句短的就行。'
        : '群里此刻：大家聊得正热，有顺口的短梗再插一嘴。'
    }
    if (snap.idleMs >= 20 * 60_000 && Number.isFinite(snap.idleMs)) {
      return '群里此刻：冷了好一会儿了。'
    }
    if (snap.recentlyMentioned) {
      return '群里此刻：刚有人 @ 你。'
    }
    return ''
  }

  /** 是否存在他人在热聊（供 utility 计算 othersTalking 成本项，不打断别人对话）。 */
  isOthersTalking(channel: string, now = this.now()): boolean {
    const snap = this.snapshot(channel, now)
    return snap.duoChat || (snap.activeHumans >= 2 && snap.msgCount >= 6 && !snap.recentlyMentioned)
  }

  private pruneChannel(win: ChannelWindow, now: number): void {
    const cutoff = now - WINDOW_MS
    while (win.events.length > 0 && win.events[0].at < cutoff) {
      win.events.shift()
    }
  }
}
