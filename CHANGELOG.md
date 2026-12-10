
## 0.10.0

- **包名与定位**：以 `dsh-world-humanlike-ds-alont1` 独立发布，是 `dsh-world-humanlike` 的 DeepSeek 特攻分支；插件名仍是 `humanlike`，**不要与原版同时安装**。
- **内核同步到人味 DS 特攻 0.10.0**：自动学话统计不再被重启清空、新增 `ds_rp` 预设、八股/腔调事后纠偏（含「不是…是…」硬禁令与检测、判词账本腔、格式泄漏、单条过长）、口风卡语气词绝对频次提示、`voice.showExamples` 参考句开关。
- **主动性连续性（治「戳一下跳一下」）**：
  - `rhythm` 闸门不再硬停：连续沉默 ≥2 次时，没有具体由头的主动一律拦下（`need-reason`）；3 次起只降频（封顶 ×4）；
  - 带由头的主动（口袋 / 话头 / 余温）最小间隔减半，且没被接住不记沉默；
  - `life.reach` 带上未结话头、没有就要求顺手开一个；`desireProvider` 把话头当由头；
  - `mind.freetime` 结束前必须沉淀成 `humanlike_mind_want` 或待分享口袋；
  - 口袋优先：`desireToSpeak` 加成 0.25 → 0.45。
- **DSH 宿主桥接补齐**：
  - 新增 `pushEvent` / `pushDeferred`（映射到唤醒队列），人味子模块的主动事件与每轮纠偏提示才能真正送达；
  - `store` 补 `latestCursor()` 并给事件补 `cursor`（原先缺游标，`adaptEvent` 会把全部事件判为非法，自动学话一条都收不到）；
  - `resolveBindingHumanlikeConfig` 对 `voice.learn` 做深合并（只配 `learn.enabled` 不再丢其它默认值）。

# Changelog

## 0.1.1

- 同步 `cortico-world-humanlike-alont1@0.9.3` 核心升级：
  - 情绪引擎深化：写入惯性（`inertiaMix=0.6`）、有原因情绪 90 分钟保持（`causeHoldMinutes=90`）、心情词 40 分钟防抖（`labelHoldMinutes=40`）、`note` 摘要与信任轴消歧。
  - 安全护栏（`safety/`）：防路径穿越、无损落盘校验（`-0` 归一化为 `0`）、不可重试错误快速止损、破坏性操作原子滚动授权账本。
  - 提示词与 Bug 修复：修复作息语气“困了+精力充足”矛盾、`compactTools` 工具名口径统一、清零硬禁令词与空状态占位废话。

## 0.1.0

- 首次发布 DeepSeek Harness（DSH）全功能人味养娃扩展，完整适配 `cortico-world-humanlike-alont1@0.9.2`：
  - 支持全部 10 大子模块（`affinity`、`life`、`together`、`mind`、`pulse`、`learn`、`clock`、`real`、`voice`、`feeling`）及多合一紧凑工具模式（`compactTools`）。
  - 完整继承自主念头与待分享口袋（`humanlike_agency`）、统一节律闸门与婉拒退避（`humanlike_feedback`）、健康自检（`humanlike_doctor`）、AI 腔哨兵与长文弱信号轻自检（`OutputHygiene`）、长期偏好蒸馏过滤、隔夜情绪余温、自定义模块 `scope` 真裁剪与 600 字前缀体检。
  - 新增 DSH 专用 `humanlike_studio` 管理工具，无需额外 WebUI 即可管理自定义提示词/模块、偏好、足迹、群内角色网、AI 腔复盘明细与 11 份状态 JSON 备份恢复。
  - 按 DSH 主会话 `sessionId` 严格隔离数据目录与工具作用域，拒绝子会话误挂，内置 `skills/humanizer/SKILL.md`。
