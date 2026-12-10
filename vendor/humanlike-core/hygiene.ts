import type { OutputTap } from 'cortico/core/types.ts'

export interface HygieneDeps {
  isRpBoostOn: () => boolean
  sceneMode: () => 'group' | 'work' | 'private'
  isGroupCold: (threshold?: number) => boolean
  hasCopiedSample: (reply: string) => boolean
  recordOutboundRound: (hasText: boolean) => void
  onFootprint?: (kind: 'qzone' | 'file' | 'sticker' | 'draw', summary: string) => void
}

/** 零成本输出表达卫生哨兵：检测 AI 腔、前摇、无实体免责声明、网文旁白与句尾书面句号。 */
export function detectAiCliche(latest: string, opts: { rpOn: boolean; workMode: boolean }): string {
  if (!latest) return ''
  if (/(?:这句|这条|这话|这波|那句|算)我认|我记住了|记下了|我收下了|翻过去了|你自己掂量|这格|那格|现读|对账|名册/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句滑出了生硬的「判词/账本腔」，下一句直接换成日常口语（比如“行吧算你赢”“懂了”“懒得掰扯”），顺着当下感受说。'
  }
  if (/排面拉满|瞬间破功|画风破功|直接拿捏|狠狠拿捏|属于是|懂的都懂|建议直接|情绪价值拉满/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句带出了刻意玩梗的「网感豆味」，下一句收回到松弛自然的日常口语。'
  }
  if (/(?:这?不是.{1,12}而是|不仅.{1,12}更|一方面.{1,15}另一方面|稳稳(?:地)?接住|赋能|闭环|底层逻辑|显著提升|无缝|希望对你有帮助|如果您想|需要我.{0,8}吗|未来可期|温柔以待)/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句带出了「对称套路/客服大词腔」，下一句直接用大白话说重点，想到啥说啥。'
  }
  if (/^(?:我回你一句短的|简单说|直说吧|重说|那我也认真说)[:：。]/.test(latest) || /(?:你教我，我记着|学到了，记下)/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句带了说话前摇或表演式表态，下一句直接开口说内容，别预告自己怎么说话。'
  }
  if (/(?:我没手没|给不了你.{0,8}人|没有实体|只是一段代码|只是个AI|这点我得老实讲)/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句滑出了「无实体/AI 自我免责声明」，下一句顺着正常聊天的情绪接住或俏皮带过，别突然严肃做哲学式自我剖析。'
  }
  if (/^(?:……|\.{3})我.{1,8}[了]。|我愣了|顿了三秒/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句带了「网文心理旁白腔」，下一句直接像发微信一样说出口语反应，别写内心独白。'
  }
  if (!opts.workMode && /\b(?:overnight|actually|basically|anyway|literally)\b/i.test(latest)) {
    return '## 腔调纠偏（动态检测）\n日常聊天不用夹杂英文普通副词，下一句直接用顺口的中文说。'
  }
  if (!opts.workMode && /(?:^|\n)\s*(?:1\.|①|第一[，,、]|首先[，,、])/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n日常聊天不用列「1. / 首先」的序号清单，下一句直接用普通口语连着说。'
  }
  if (!opts.workMode && /(?:我理解你的感受|非常抱歉|谢谢你的夸奖|有什么(?:我可以|需要我)帮|不管怎样[，,]|总而言之|总的来说)/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句带出了生硬的「AI 客服/总结腔」，下一句直接说真实想法，说完就停。'
  }
  // 格式泄漏：把入站事件的原文格式（时间戳+账号、群/私聊标记、投递提示语）带进正文。
  if (/(?:\[\d{1,2}:\d{2}\]\s*\d{5,}|【(?:群|私聊)\s*\d+|（要回的话)/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句把消息原文的格式（时间戳、群号、投递提示语）带进正文了，下一句只说人话，不要引用任何格式标记。'
  }
  // DeepSeek 头号八股：「不是 X，是 Y」/「不是 X，而是 Y」。(?<!是) 排除「是不是…还是…」这类正常问句。
  if (/(?<!是)不是[^。！？\n]{1,24}(?:而是|[，,]\s*是)[^。！？\n]/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句用了「不是……是……」这种对照句式，这是 DeepSeek 最重的八股。下一句直接把结论说出来，别先否定再肯定。'
  }
  // —— DeepSeek 系高频八股（社区反馈：500+ 条 RP/陪伴用户吐槽 + 角色卡黑名单）——
  // 走「事后检测 + 下一轮纠偏」，不写进前置禁词表——反馈里明确指出禁词表会被当提词器，越禁越多。
  if (/(?:这就够了|那就够了|这就足够|那就足够|语气平淡|像在说今天的天气|稳稳(?:地)?兜住|把你(?:稳稳)?接住)/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句用了「这就够了 / 稳稳接住 / 语气平淡」这类被写烂的收尾模板，下一句直接说具体的事，或者干脆不说，别用现成句子收尾。'
  }
  if (/(?:眨了眨眼|喉结滚动|嘴角弯了|嘴角勾起|眼眶一热|指尖发白|呼吸一滞|肩膀塌下|睫毛颤了)/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句带了小说动作描写（眨眼/喉结/嘴角这类），聊天不是写小说，下一句直接把反应说出口。'
  }
  if (/(?:[^。！？\n]{1,8}[。]){3,}/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句堆了「我知道。你喜欢。我也喜欢。」这种小短句排比，下一句合成一句正常口语。'
  }
  if (/(?:^|\n)\s*(?:[-*+]\s|#{1,3}\s|>\s)|\*\*[^*\n]{2,20}\*\*/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句用了 Markdown 的列表/标题/加粗，聊天里直接用口语说，别排版。'
  }
  if (/(?:作为(?:一个)?(?:AI|人工智能|语言模型|助手)|我无法|这是个好问题|有什么可以帮您|随时找我|希望(?:这个回答)?对你有帮助)/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句滑回「AI 助手腔」（作为AI / 我无法 / 这是个好问题 / 有什么可以帮您），下一句用群友的口气直接接。'
  }
  if (/(?:保证|绝对|一绝|真管用|强烈推荐|包你满意|强烈安利|信我一次)/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句带了推销/保证腔，下一句把话说实一点，别用「保证/绝对/一绝」这种词。'
  }
  if (/(?:你要知道|你得明白|听我的|我建议你|你应该|不是我说你|做人要|你这样不行)/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句带出了居高临下的说教口吻，下一句改成陪着、吐槽或直接给反应，别教育人。'
  }
  if (/(?:你说得对|你说啥都对|都听你的|都是我的错|是我不对|你永远是对的)/.test(latest)) {
    return '## 腔调纠偏（动态检测）\n上一句过度顺着对方认错讨好，下一句可以有自己的看法，不同意就直说。'
  }
  if (opts.rpOn && !opts.workMode && latest.length > 80) {
    return '## 节奏纠偏（动态检测）\n上一条写得太长了（聊天不是写作文），下一条只说最想说的那一句，压到 40 字以内；剩下的等对方接了再补，别一口气写完。'
  }
  const dashCount = (latest.match(/——/g) ?? []).length
  if (dashCount >= 2 || (opts.rpOn && /(?:[（(][^）)]{2,18}[）)]|\*[^*]{2,18}\*)$/.test(latest))) {
    return '## 腔调纠偏（动态检测）\n上一句用了破折号或括号动作，下一句直接用普通口语表达，不用破折号和括号。'
  }
  if (opts.rpOn && /\n/.test(latest)) {
    return '## 节奏纠偏（动态检测）\n上一句换行拆段了，下一句压回同一行短口语，不敲回车分段。'
  }
  if (opts.rpOn && !opts.workMode && /。$/.test(latest) && latest.length <= 60) {
    return '## 节奏纠偏（动态检测）\n日常聊天句尾少敲书面句号，像平时发微信一样说完直接发出去就行。'
  }
  return ''
}

export interface ClicheHitRecord {
  at: string
  kind: string
  excerpt: string
}

/** 识别 AI 腔分类标签（供 Studio 复盘统计；未命中返回 null）。 */
export function classifyAiCliche(latest: string, opts: { rpOn: boolean; workMode: boolean }): string | null {
  if (!latest) return null
  if (/(?:这句|这条|这话|这波|那句|算)我认|我记住了|记下了|我收下了|翻过去了|你自己掂量|这格|那格|现读|对账|名册/.test(latest)) return '判词/账本腔'
  if (/排面拉满|瞬间破功|画风破功|直接拿捏|狠狠拿捏|属于是|懂的都懂|建议直接|情绪价值拉满/.test(latest)) return '网感套梗'
  if (/(?:这?不是.{1,12}而是|不仅.{1,12}更|一方面.{1,15}另一方面|稳稳(?:地)?接住|赋能|闭环|底层逻辑|显著提升|无缝|希望对你有帮助|如果您想|需要我.{0,8}吗|未来可期|温柔以待)/.test(latest)) return '对称套路/客服词'
  if (/^(?:我回你一句短的|简单说|直说吧|重说|那我也认真说)[:：。]/.test(latest) || /(?:你教我，我记着|学到了，记下)/.test(latest)) return '说话前摇/表态'
  if (/(?:我没手没|给不了你.{0,8}人|没有实体|只是一段代码|只是个AI|这点我得老实讲)/.test(latest)) return '无实体免责腔'
  if (/^(?:……|\.{3})我.{1,8}[了]。|我愣了|顿了三秒/.test(latest)) return '网文旁白'
  if (!opts.workMode && /\b(?:overnight|actually|basically|anyway|literally)\b/i.test(latest)) return '夹杂英文副词'
  if (!opts.workMode && /(?:^|\n)\s*(?:1\.|①|第一[，,、]|首先[，,、])/.test(latest)) return '序号清单腔'
  if (!opts.workMode && /(?:我理解你的感受|非常抱歉|谢谢你的夸奖|有什么(?:我可以|需要我)帮|不管怎样[，,]|总而言之|总的来说)/.test(latest)) return '客服/总结腔'
  if (/(?:\[\d{1,2}:\d{2}\]\s*\d{5,}|【(?:群|私聊)\s*\d+|（要回的话)/.test(latest)) return '格式泄漏'
  if (/(?<!是)不是[^。！？\n]{1,24}(?:而是|[，,]\s*是)[^。！？\n]/.test(latest)) return '不是…是句式'
  if (/(?:这就够了|那就够了|这就足够|那就足够|语气平淡|像在说今天的天气|稳稳(?:地)?兜住|把你(?:稳稳)?接住)/.test(latest)) return 'DS八股收尾'
  if (/(?:眨了眨眼|喉结滚动|嘴角弯了|嘴角勾起|眼眶一热|指尖发白|呼吸一滞|肩膀塌下|睫毛颤了)/.test(latest)) return '小说动作描写'
  if (/(?:[^。！？\n]{1,8}[。]){3,}/.test(latest)) return '小短句排比'
  if (/(?:^|\n)\s*(?:[-*+]\s|#{1,3}\s|>\s)|\*\*[^*\n]{2,20}\*\*/.test(latest)) return 'Markdown排版'
  if (/(?:作为(?:一个)?(?:AI|人工智能|语言模型|助手)|我无法|这是个好问题|有什么可以帮您|随时找我|希望(?:这个回答)?对你有帮助)/.test(latest)) return 'AI助手腔'
  if (/(?:保证|绝对|一绝|真管用|强烈推荐|包你满意|强烈安利|信我一次)/.test(latest)) return '推销保证腔'
  if (/(?:你要知道|你得明白|听我的|我建议你|你应该|不是我说你|做人要|你这样不行)/.test(latest)) return '说教登味'
  if (/(?:你说得对|你说啥都对|都听你的|都是我的错|是我不对|你永远是对的)/.test(latest)) return '谄媚认错'
  if (opts.rpOn && !opts.workMode && latest.length > 80) return '单条过长'
  if ((latest.match(/——/g) ?? []).length >= 2 || (opts.rpOn && /(?:[（(][^）)]{2,18}[）)]|\*[^*]{2,18}\*)$/.test(latest))) return '破折号/括号动作'
  if (opts.rpOn && /\n/.test(latest)) return '多行分段'
  if (opts.rpOn && !opts.workMode && /。$/.test(latest) && latest.length <= 60) return '句尾书面句号'
  return null
}

/** 长文/说说弱信号叠加检测（吸收 humanizer 第 3 节弱信号分级：单次放行，≥2 种叠加才轻提醒）。 */
export function hasStackedLongProseSignals(text: string): boolean {
  if (!text || text.length < 120) return false
  let signals = 0
  if (/——/.test(text)) signals += 1
  // 破折号成对出现是 DeepSeek 长文的常见习惯，单个只算弱信号。
  if ((text.match(/——/g) ?? []).length >= 2) signals += 1
  if (/(?:不是.{1,14}而是|不仅.{1,14}更|并非.{1,14}而是)/.test(text)) signals += 1
  if ((text.match(/(?:^|\n)\s*[-•*]\s+/g) ?? []).length >= 3) signals += 1
  if (/(?:归根结底|说到底|意义在于|温柔|生活本身)/.test(text)) signals += 1
  return signals >= 2
}

/** 独立管理输出监听、表达纠偏与复读/AI 腔统计，与 World 总装生命周期解耦。 */
export class OutputHygiene {
  private readonly recentReplies: string[] = []
  private readonly _recentHits: ClicheHitRecord[] = []
  private roundTextBuf = ''
  private plainTextStreak = 0
  private dryStreak = 0
  private _aiClicheHits = 0
  private lastRoundUsedReadTool = false
  private lastRoundLongProseWarn = false

  constructor(private readonly deps: HygieneDeps) {}

  get aiClicheHits(): number {
    return this._aiClicheHits
  }

  recentHits(): ClicheHitRecord[] {
    return [...this._recentHits]
  }

  clearRecentHits(): void {
    this._recentHits.length = 0
  }

  private pushHit(kind: string, excerpt: string): void {
    this._recentHits.push({ at: new Date().toISOString(), kind, excerpt: excerpt.slice(0, 48) })
    if (this._recentHits.length > 10) this._recentHits.shift()
  }

  styleFatigueHint(): string {
    const latest = this.recentReplies[this.recentReplies.length - 1] ?? ''
    const rpOn = this.deps.isRpBoostOn()
    const mode = this.deps.sceneMode()
    const clicheHint = detectAiCliche(latest, { rpOn, workMode: mode === 'work' })
    if (clicheHint) return clicheHint
    if (this.lastRoundUsedReadTool && /(?:根据(?:查询|读取|搜索|返回)结果|已为您(?:查询|读取|发送)|查询到以下|工具返回|文件内容如下|结果显示)/.test(latest)) {
      return '## 腔调纠偏（动态检测）\n上一句刚查完工具就照着回执念说明书了，下一句把查到的事用自己平常说话的口气转述，别报「根据查询结果」。'
    }
    if (this.lastRoundLongProseWarn) {
      return '## 长文轻自检（humanizer）\n上一条长段叠了好几种书面套路（如破折号+对称句+升华），接下来写长文、日记或说说时尽量直陈细节、说完就停。'
    }
    if (this.dryStreak >= 3) {
      return '## 语气微调（动态检测）\n已经连着三句说得又干又平了，下一句句尾带上语气词（呀/啦/哈/呗/呢），或者直接用上称呼，别像在念稿。'
    }
    if (this.deps.hasCopiedSample(latest)) {
      return '## 腔调纠偏（动态检测）\n上一句和参考例句太接近了，按那种自然节奏用自己的话重新接，别直接套原句。'
    }
    if (this.deps.isGroupCold(2)) {
      return '## 群聊收敛（动态检测）\n刚才在群里连着接话但没人继续聊，接下来没被 @ 或没特别顺口的梗就先安静看戏，别刷屏。'
    }
    if (this.plainTextStreak >= 6) {
      return '## 节奏微调（表情包节律）\n已经连续几轮纯文字了，如果当前语境合拍且情绪到位，可以顺手丢个贴脸的表情包；不合适就继续纯文字，别硬塞。'
    }
    const qThreshold = (rpOn || mode === 'group') ? 2 : 3
    if (this.recentReplies.length >= qThreshold) {
      const lastQ = this.recentReplies.slice(-qThreshold)
      if (lastQ.every((s) => /[?？]$/.test(s))) {
        return '## 节奏微调（动态防复读）\n刚才连着几句都在用反问句结尾，下一句换个直接陈述、半句吐槽或表态，说完就停，别再追问。'
      }
    }
    if (this.recentReplies.length >= 3) {
      const last3 = this.recentReplies.slice(-3)
      const heads = last3.map((s) => s.slice(0, 2))
      if (heads[0] && heads[0].length === 2 && heads[0] === heads[1] && heads[1] === heads[2]) {
        return `## 节奏微调（动态防复读）\n刚才连着几句都用「${heads[0]}」开头，下一句换个起手词，别卡在同一个句式里。`
      }
    }
    return ''
  }

  createOutputTap(delegate?: OutputTap): OutputTap {
    let roundUsedSticker = false
    let roundSawDelta = false
    let roundCalledReadTool = false
    return {
      onEvent: (event) => {
        delegate?.onEvent(event)
        const ev = event as {
          type?: string
          text?: unknown
          delta?: unknown
          name?: unknown
          toolName?: unknown
          item?: { type?: string; status?: string; name?: unknown; arguments?: unknown; content?: Array<{ text?: unknown }> }
        }
        if (ev.type === 'tool_call') {
          const toolName = typeof ev.name === 'string' ? ev.name : typeof ev.toolName === 'string' ? ev.toolName : ''
          if (toolName.toLowerCase().includes('sticker')) roundUsedSticker = true
          else if (toolName && !/(?:^|_)send(?:_|$)|reply/i.test(toolName)) roundCalledReadTool = true
        }
        if (ev.type === 'response.output_text.delta' && typeof ev.delta === 'string' && ev.delta) {
          roundSawDelta = true
          this.roundTextBuf += ev.delta
        }
        if (ev.type === 'response.output_item.done' && ev.item) {
          if (ev.item.type === 'function_call' && (ev.item.status === undefined || ev.item.status === 'completed')) {
            const name = typeof ev.item.name === 'string' ? ev.item.name : ''
            if (name.toLowerCase().includes('sticker')) roundUsedSticker = true
            else if (name && !/(?:^|_)send(?:_|$)|reply/i.test(name)) roundCalledReadTool = true
            emitFootprintIfMatched(name, this.deps.onFootprint)
            if (/(?:^|_)send(?:_|$)|reply/i.test(name) && typeof ev.item.arguments === 'string') {
              try {
                const parsed = JSON.parse(ev.item.arguments) as Record<string, unknown>
                const sent = typeof parsed.text === 'string'
                  ? parsed.text
                  : typeof parsed.message === 'string'
                    ? parsed.message
                    : typeof parsed.content === 'string'
                      ? parsed.content
                      : ''
                if (sent) this.roundTextBuf += (this.roundTextBuf ? '\n' : '') + sent
              } catch { /* ignore malformed json */ }
            }
          } else if (ev.item.type === 'message' && !roundSawDelta && Array.isArray(ev.item.content)) {
            const txt = ev.item.content.map((c) => (typeof c.text === 'string' ? c.text : '')).join('')
            if (txt) this.roundTextBuf += (this.roundTextBuf ? '\n' : '') + txt
          }
        }
        if (ev.type === 'text' || ev.type === 'text_delta' || ev.type === 'content') {
          const chunk = typeof ev.text === 'string' ? ev.text : typeof ev.delta === 'string' ? ev.delta : ''
          if (chunk) {
            if (ev.type === 'text_delta') roundSawDelta = true
            this.roundTextBuf += chunk
          }
        }
      },
      externalizes: (event) => delegate?.externalizes?.(event) ?? false,
      onRoundEnd: () => {
        delegate?.onRoundEnd?.()
        const raw = this.roundTextBuf.trim()
        const cleaned = raw.replace(/\s+/g, ' ').trim()
        const usedSticker = roundUsedSticker || raw.includes('[表情包:')
        this.roundTextBuf = ''
        roundUsedSticker = false
        roundSawDelta = false
        this.lastRoundUsedReadTool = roundCalledReadTool
        roundCalledReadTool = false
        if (usedSticker) {
          this.plainTextStreak = 0
        } else if (cleaned.length >= 2) {
          this.plainTextStreak += 1
        }
        if (cleaned.length >= 2) {
          this.deps.recordOutboundRound(true)
          const stored = raw.includes('\n') ? raw.slice(0, 80) : cleaned.slice(0, 80)
          const opts = { rpOn: this.deps.isRpBoostOn(), workMode: this.deps.sceneMode() === 'work' }
          // 「说得太干」计数：短句、没语气词、没称呼、没波浪号。连续两句才提醒，避免每轮刷提示。
          const dry = opts.rpOn && !opts.workMode && stored.length >= 4 && stored.length <= 30
            && !/[呀啦嘛哈哦呢吧呗哒喽噢欸][？?！!~～…]*$/.test(stored)
            && !/(?:宝宝|笨蛋|宝子|主人|崽)/.test(stored)
            && !/[~～]/.test(stored)
          this.dryStreak = dry ? this.dryStreak + 1 : 0
          const hitKind = classifyAiCliche(stored, opts)
          if (hitKind) {
            this._aiClicheHits += 1
            this.pushHit(hitKind, stored)
          } else if (this.lastRoundUsedReadTool && /(?:根据(?:查询|读取|搜索|返回)结果|已为您(?:查询|读取|发送)|查询到以下|工具返回|文件内容如下|结果显示)/.test(stored)) {
            this._aiClicheHits += 1
            this.pushHit('工具回执念说明书', stored)
          }
          this.lastRoundLongProseWarn = hasStackedLongProseSignals(raw)
          if (this.lastRoundLongProseWarn) {
            this.pushHit('长文弱信号叠加', stored)
          }
          this.recentReplies.push(stored)
          if (this.recentReplies.length > 5) this.recentReplies.shift()
        }
      },
      onAbort: (reason) => {
        delegate?.onAbort?.(reason)
        this.roundTextBuf = ''
        roundUsedSticker = false
        roundSawDelta = false
        this.lastRoundUsedReadTool = roundCalledReadTool
        roundCalledReadTool = false
      },
    }
  }
}

function emitFootprintIfMatched(
  toolName: string,
  emit?: (kind: 'qzone' | 'file' | 'sticker' | 'draw', summary: string) => void,
): void {
  if (!emit || !toolName) return
  const low = toolName.toLowerCase()
  if (low.includes('qzone_post')) emit('qzone', '刚发了一条 QQ 空间说说')
  else if (low.includes('read_file')) emit('file', '刚读过一份 QQ 文件')
  else if (low.includes('send_file')) emit('file', '刚给别人发了份 QQ 文件')
  else if (low.includes('sticker_save')) emit('sticker', '刚收藏了张新表情包')
  else if (low.includes('draw')) emit('draw', '刚画了张图')
}
