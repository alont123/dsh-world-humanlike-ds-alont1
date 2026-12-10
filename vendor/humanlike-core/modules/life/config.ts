/** 生活状态的配置段：worlds.life。 */
import type { ConfigGroup } from 'cortico/core/types.ts';
import type { LifeProfile } from './content.ts';

export interface LifeConfigSection {
  /** 生活作息人设包：default=通用日常，student=学生党，worker=打工人，homebody=宅家摸鱼。 */
  profile?: LifeProfile;
  /** 可选自定义日常活动（混入随机池，最多 12 条）。 */
  customActivities?: string[];
  /** 换「在干嘛」的间隔下限（分钟） */
  activityMinMinutes: number;
  /** 换「在干嘛」的间隔上限（分钟） */
  activityMaxMinutes: number;
  /** 换心情的间隔下限（分钟） */
  moodMinMinutes: number;
  /** 换心情的间隔上限（分钟） */
  moodMaxMinutes: number;
  /** 一天最多攒几条小事 */
  maxEventsPerDay: number;
  /** 攒一条小事的概率（每次 tick，tick 默认每分钟一次） */
  eventChance: number;
  /** 往系统前缀里放几条最近的小事 */
  eventsInPrompt: number;
  /** 刷新间隔（毫秒）。状态随时可算，这个主要决定落盘频率 */
  tickMs: number;

  // ── 主动性 ──
  // 真人不会只在被叫的时候才存在；会突然想起某个人，主动说句话。
  /** 开不开主动搭话 */
  reachOut: boolean;
  /** 是否让开口效用模型（utility）真正拦截低效用主动搭话（默认 false，留给 A/B 对照） */
  utilityGate?: boolean;
  /** 两次主动之间至少隔多久（分钟） */
  reachMinGapMinutes: number;
  /** 每个 reachMinGapMinutes 间隔最多判定一次的概率（0~1）。 */
  reachChance: number;
  /** 至少要这个交情才主动找别人 */
  reachMinScore: number;
  /** 那个人的账号标识（支持 QQ 号、Discord/Telegram/微信/飞书 ID、console 等）。0 或空串 = 不设。 */
  favoredId: number | string;
  /** 那个人的交情分。主动找他时按这个算，不受好感度账本影响。 */
  favoredScore: number;
  /**
   * 也把那个人当成主动搭话的对象，而且优先于别人。
   *
   * 关闭后此账号不参与候选。
   *
   * 只在设了 favoredId 时才有意义。
   */
  reachFavored: boolean;
  /** 找那个人隔多久算合适（分钟）。跟他可以比跟别人勤得多 */
  reachFavoredGapMinutes: number;
  /** 每个 reachFavoredGapMinutes 间隔最多判定一次的概率（0~1）。 */
  reachFavoredChance: number;
}

export const LIFE_DEFAULTS: LifeConfigSection = {
  profile: 'default',
  customActivities: [],
  activityMinMinutes: 25,
  activityMaxMinutes: 70,
  moodMinMinutes: 15,
  moodMaxMinutes: 45,
  maxEventsPerDay: 5,
  eventChance: 0.012,
  eventsInPrompt: 3,
  tickMs: 60_000,
  reachOut: false,
  utilityGate: false,
  reachMinGapMinutes: 180,
  reachChance: 0.25,
  reachMinScore: 40,
  favoredId: 0,
  favoredScore: 100,
  reachFavored: true,
  reachFavoredGapMinutes: 55,
  reachFavoredChance: 0.4,
};

export const LIFE_CONFIG_GROUP: ConfigGroup = {
  id: 'world:life',
  owner: 'world:life',
  schema: {
    type: 'object',
    title: '生活状态',
    description: '她自己的一条时间线：这会儿在干嘛、心情如何、今天遇到了什么。改完热生效。',
    properties: {
      'worlds.life.profile': {
        type: 'string',
        enum: ['default', 'student', 'worker', 'homebody'],
        title: '生活作息人设包',
        'x-hot': true,
        description: '按角色身份切换日常活动池：default=通用日常，student=学生党（早八/食堂/图书馆），worker=打工人（通勤/工位/下班瘫），homebody=宅家摸鱼。',
      },
      'worlds.life.activityMinMinutes': {
        type: 'integer', title: '换「在干嘛」最短', minimum: 5, maximum: 240,
        'x-suffix': '分钟', 'x-hot': true, description: '太短会显得坐不住，太长会显得僵。',
      },
      'worlds.life.activityMaxMinutes': {
        type: 'integer', title: '换「在干嘛」最长', minimum: 5, maximum: 480,
        'x-suffix': '分钟', 'x-hot': true, description: '一般 25~70 分钟最像人。',
      },
      'worlds.life.moodMinMinutes': {
        type: 'integer', title: '换心情最短', minimum: 5, maximum: 240,
        'x-suffix': '分钟', 'x-hot': true, description: '心情比在干嘛飘得勤。',
      },
      'worlds.life.moodMaxMinutes': {
        type: 'integer', title: '换心情最长', minimum: 5, maximum: 480,
        'x-suffix': '分钟', 'x-hot': true, description: '',
      },
      'worlds.life.maxEventsPerDay': {
        type: 'integer', title: '一天最多几件小事', minimum: 0, maximum: 20,
        'x-suffix': '条', 'x-hot': true, description: '太多了就不像"小事"了。',
      },
      'worlds.life.eventChance': {
        type: 'number', title: '攒事的概率', minimum: 0, maximum: 1,
        'x-hot': false, description: '每次刷新一次判定。0.012 约等于每 1.4 小时一件。',
      },
      'worlds.life.eventsInPrompt': {
        type: 'integer', title: '提示词里放几条', minimum: 0, maximum: 10,
        'x-suffix': '条', 'x-hot': true, description: '仅为兼容旧配置保留，不再把活动或事件原文放入前缀；请使用 life_now 读取。',
      },
      'worlds.life.reachOut': {
        type: 'boolean', title: '让她主动找人说话',
        'x-hot': true,
        description: '开了之后她会偶尔"突然想起某个人"并主动发消息。'
          + '真人不会只在被叫的时候才存在——但太频繁会烦人，先用默认值观察几天。',
      },
      'worlds.life.utilityGate': {
        type: 'boolean', title: '启用效用模型拦截低价值主动搭话',
        'x-hot': true,
        description: '默认关闭（只做诊断记录）；开启后当效用分低于阈值或他人在热聊时自动跳过本次主动搭话。',
      },
      'worlds.life.reachMinGapMinutes': {
        type: 'integer', title: '两次主动至少隔', minimum: 10, maximum: 2880,
        'x-suffix': '分钟', 'x-hot': true,
        description: '防骚扰的主要闸门。默认 180 分钟（3 小时）。',
      },
      'worlds.life.reachChance': {
        type: 'number', title: '每个间隔选中的概率', minimum: 0, maximum: 1,
        'x-hot': true,
        description: '间隔满后只判定一次，未选中也重新计时；判定时刻随状态保存。0 = 不主动选择普通候选。',
      },
      'worlds.life.reachMinScore': {
        type: 'number', title: '至少这个交情才主动', minimum: 0, maximum: 100,
        'x-hot': true,
        description: '对陌生群友不会主动搭话，那不合理。默认 40（熟人档以上）。',
      },
      'worlds.life.favoredId': {
        type: 'integer', title: '特别优待的那个人',
        'x-hot': false,
        description: '这个账号主动搭话时不受交情门槛限制。0 = 不设，所有人一视同仁。改完重启生效。',
      },
      'worlds.life.favoredScore': {
        type: 'number', title: '那个人的交情分',
        minimum: 0, maximum: 100, 'x-hot': false,
        description: '主动找他时按这个分数算，不看好感度账本。默认 100（最高）。',
      },
      'worlds.life.reachFavored': {
        type: 'boolean', title: '也主动找那个人，且优先于别人',
        'x-hot': true,
        description: '关闭后该账号不参与候选。开启后按单独的间隔与概率优先选择。',
      },
      'worlds.life.reachFavoredGapMinutes': {
        type: 'integer', title: '找那个人至少隔', minimum: 5, maximum: 2880,
        'x-suffix': '分钟', 'x-hot': true,
        description: '跟他可以比跟别人勤得多。默认 55 分钟；觉得太黏就往上调。',
      },
      'worlds.life.reachFavoredChance': {
        type: 'number', title: '找那个人每个间隔选中的概率', minimum: 0, maximum: 1,
        'x-hot': true,
        description: '间隔满后只判定一次，未选中也重新计时；判定时刻随状态保存。0 = 不主动选择该账号。',
      },
    },
  },
};
