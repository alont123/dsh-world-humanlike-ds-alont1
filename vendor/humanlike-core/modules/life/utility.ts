/**
 * 主动开口的效用模型（纯函数，无 IO、无随机）。
 *
 * 移植自 `cortico-world-private-companion@0.10.1` 的 `src/utility.ts`（MIT License）。
 * Copyright (c) 2026 yaya-super；原项目的机制设计参考 menglimi/astrbot_plugin_private_companion。
 * 本包只并入「决策计算」这一段，未引入其记忆库、QQ/B站通道、Python 依赖与任何运行时依赖。
 *
 * 公式：score = 由头值 − 打扰成本
 *   由头值 = 显著性 × 来源价值 × 黏人度 × 关系系数
 *   打扰成本 = 基础 + 忙/夜/刚聊/刚主动/未回应/重复，再按来源历史回复率缩放
 *   放行 = score ≥ 阈值 且 未回应 < 2 且 不重复 且 不在休息时段
 *
 * 在本包里只用于**解释**「为什么开口 / 为什么没开口」：审计日志与只读诊断工具。
 * 不改变 life 模块现有的推送决策（rhythm 硬闸 + score × silentHours 排序），
 * 以免污染正在进行的 momentsInPrompt A/B 对照。
 */

export interface UtilityInput {
  /** 由头来源：thread / memory / body / social / contact / agenda / weather … */
  source: string;
  /** 由头本身的显著性（0-1），由触发方给出。 */
  salience: number;
  /** 当前日程是否繁忙。只加成本，不硬拦。 */
  busy?: boolean;
  /** 是否在免打扰窗口；调用方通常已拦掉，这里保留给离线评分。 */
  quiet?: boolean;
  /** 是否在睡觉；同上。 */
  sleeping?: boolean;
  /** 距对方上一次说话多少分钟；未知为 null。 */
  minutesSinceUser?: number | null;
  /** 距上一次主动开口多少小时；未知为 null。 */
  hoursSinceProactive?: number | null;
  /** 连续未回应次数（0-3）。 */
  unanswered?: number;
  /** 最近是否说过相似的话。 */
  repeated?: boolean;
  /** 场子里是否正有他人在热聊/双人密聊（不打断别人对话）。 */
  othersTalking?: boolean;
  /** 记忆类由头绕过「刚聊过」成本：想起来的事值得打断。 */
  bypassRecentChat?: boolean;
  /** 关系亲密度 0-1，默认 0.6。 */
  closeness?: number;
  /** 这个来源历史上被回复的比例 0-1，默认 0.5。 */
  replyRate?: number;
  /** 黏人度 0-2：1 = 中性，越大越愿意开口；只放大由头值，不动打扰成本。 */
  clinginess?: number;
  /** 放行阈值，默认 0.12。 */
  threshold?: number;
}

export interface UtilityTerm {
  label: string;
  /** 对 score 的贡献，正为值、负为成本。 */
  value: number;
}

export type UtilityCode = 'send' | 'busy' | 'quiet' | 'unanswered' | 'duplicate' | 'low-value';

export interface UtilityResult {
  ok: boolean;
  /** 值 − 成本，范围约 -1..1。 */
  score: number;
  benefit: number;
  cost: number;
  threshold: number;
  terms: UtilityTerm[];
  code: UtilityCode;
  /** 给审计日志 / 面板看的一句人话。 */
  reason: string;
}

export const SOURCE_VALUE: Record<string, number> = {
  thread: 0.95,
  promise: 0.95,
  anniversary: 0.9,
  milestone: 0.9,
  memory: 0.8,
  emotion: 0.75,
  body: 0.7,
  social: 0.6,
  qq: 0.68,
  bili: 0.62,
  contact: 0.5,
  holiday: 0.5,
  agenda: 0.45,
  weather: 0.35,
};

export const UTILITY_DEFAULTS = {
  threshold: 0.12,
  clinginess: 1.3,
  baseCost: 0.16,
  busyCost: 0.4,
  quietCost: 0.5,
  recentChatCost: 0.28,
  recentChatMin: 30,
  recentChatHalfMin: 120,
  recentProactiveCost: 0.25,
  recentProactiveHours: 6,
  unansweredCost: 0.18,
  repeatCost: 0.5,
  closenessBase: 0.85,
  closenessSpan: 0.15,
} as const;

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

function clamp(value: number, lo: number, hi: number): number {
  return Number.isFinite(value) ? Math.min(hi, Math.max(lo, value)) : lo;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * 计算一条候选的开口效用。
 *
 * `busy` 只加成本不硬拦；调用方要硬拦自行判断 `result.code`。
 */
export function computeUtility(input: UtilityInput): UtilityResult {
  const d = UTILITY_DEFAULTS;
  const threshold = Number.isFinite(input.threshold) ? Number(input.threshold) : d.threshold;
  const salience = clamp01(input.salience);
  const closeness = clamp01(input.closeness ?? 0.6);
  const sourceValue = SOURCE_VALUE[input.source] ?? 0.5;
  const replyRate = clamp01(input.replyRate ?? 0.5);
  const cling = clamp(input.clinginess ?? d.clinginess, 0, 2);

  const rawBase = salience * sourceValue;
  const base = rawBase * (0.7 + 0.3 * cling);
  const relationFactor = d.closenessBase + d.closenessSpan * closeness;
  const benefit = base * relationFactor;

  const terms: UtilityTerm[] = [{ label: '由头', value: round3(rawBase) }];
  if (Math.abs(base - rawBase) > 0.001) {
    terms.push({ label: '黏人度', value: round3(base - rawBase) });
  }
  terms.push({ label: '关系', value: round3(benefit - base) });

  const costParts: Array<{ label: string; amount: number }> = [{ label: '基础打扰', amount: d.baseCost }];
  if (input.busy) costParts.push({ label: '日程繁忙', amount: d.busyCost });
  if (input.quiet || input.sleeping) costParts.push({ label: '休息时段', amount: d.quietCost });
  if (!input.bypassRecentChat
    && typeof input.minutesSinceUser === 'number' && Number.isFinite(input.minutesSinceUser)) {
    if (input.minutesSinceUser <= d.recentChatMin) {
      costParts.push({ label: '刚聊过', amount: d.recentChatCost });
    } else if (input.minutesSinceUser <= d.recentChatHalfMin) {
      costParts.push({ label: '刚聊过', amount: d.recentChatCost / 2 });
    }
  }
  if (typeof input.hoursSinceProactive === 'number' && Number.isFinite(input.hoursSinceProactive)
    && input.hoursSinceProactive < d.recentProactiveHours) {
    costParts.push({ label: '刚主动过', amount: d.recentProactiveCost });
  }
  const unanswered = Math.max(0, Math.min(3, Math.floor(input.unanswered ?? 0)));
  if (unanswered > 0) costParts.push({ label: '上次没回', amount: d.unansweredCost * unanswered });
  if (input.repeated) costParts.push({ label: '最近说过', amount: d.repeatCost });
  if (input.othersTalking) costParts.push({ label: '他人在热聊', amount: 0.25 });

  // 回复率高 → 打扰更便宜；总被忽略 → 更贵。replyRate=0.5 时系数正好 1。
  const factor = Math.min(1.25, Math.max(0.75, 1 + (0.5 - replyRate) * 0.5));
  const rawCost = costParts.reduce((sum, part) => sum + part.amount, 0);
  const cost = rawCost * factor;
  for (const part of costParts) {
    terms.push({ label: part.label, value: -round3(part.amount * factor) });
  }

  const score = round3(benefit - cost);
  const resting = Boolean(input.quiet || input.sleeping);
  const ok = !input.repeated && unanswered < 2 && !resting && score >= threshold;
  const code: UtilityCode = ok
    ? 'send'
    : input.repeated
      ? 'duplicate'
      : unanswered >= 2
        ? 'unanswered'
        : resting
          ? 'quiet'
          : input.busy
            ? 'busy'
            : 'low-value';

  const topCost = [...terms].filter((term) => term.value < 0).sort((a, b) => a.value - b.value)[0];
  const tail = ok
    ? ''
    : topCost ? `，主要打扰：${topCost.label} ${Math.abs(topCost.value).toFixed(2)}` : '';
  // 措辞：这里的正项是「价值」（已含黏人度与关系系数），逐项里的「由头」是原始分项。
  // 两者不能用同一个词，否则面板上会出现「由头 0.74」与「由头 +0.72」对不上的错觉。
  const reason = `值 ${score.toFixed(2)} = 价值 ${benefit.toFixed(2)} − 打扰 ${cost.toFixed(2)}`
    + `${ok ? ' ≥ ' : ' < '}${threshold}${tail}`;

  return {
    ok,
    score,
    benefit: round3(benefit),
    cost: round3(cost),
    threshold,
    terms,
    code,
    reason,
  };
}
