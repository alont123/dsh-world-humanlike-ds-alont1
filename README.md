# 人味 DS 特攻（DSH 版）· `dsh-world-humanlike-ds-alont1`

> **这是 `dsh-world-humanlike` 的 DeepSeek 特攻分支**（插件名仍是 `humanlike`，**不要与原版同时安装**）。
> 内核同步自 `cortico-world-humanlike-ds-alont1@0.10.0`：修掉「自动学话统计活不过重启」的 bug、
> `ds_rp` 一键预设、八股/腔调事后纠偏（不是…是… / 判词账本腔 / 格式泄漏 / 单条过长）、
> rpBoost 的 DS 专项硬规则与正反对照、口风卡参考句开关。
>
> DSH 侧额外补齐：宿主桥接新增 `pushEvent` / `pushDeferred`（映射到唤醒队列）、
> `store.latestCursor()` 与事件 `cursor`（否则自动学话一条都收不到）、`voice.learn` 深合并。



DeepSeek Harness（**DSH**）全功能「人味」养娃扩展 —— 完整移植并适配 [`cortico-world-humanlike-alont1@0.9.2`](https://github.com/alont123/cortico-world-humanlike-alont1)，**无需安装 Cortico**，单包即可在 DSH 里养出有作息、有情绪、会惦记、会主动找你、有自主好奇心且去 AI 味的专属娃。

## 全功能清单（零阉割）

- **10 大子模块全部保留、自由开关**：
  - 默认开启：`affinity`（交情/好感/群画风/群角色网）、`life`（作息与动机驱动主动找你）、`together`（共同经历与悬着话头）、`mind`（自己惦记的事/定时提醒/空闲时间）、`pulse`（心境/精力节律/重要日子本）、`feeling`（内在情绪 8 轴与联动桥接）。
  - 按需开启：`learn`（联网学梗与口语笔记）、`voice`（口风参照与自动学话）、`clock`（时间感）、`real`（只读本机观察）。
- **自主性与去 AI 味全链路**：
  - `humanlike_agency`（念头本 / 待分享口袋 / 6 小时防复读 / 长期偏好蒸馏自动过滤临时报错词 / 12h 跨渠道足迹 / 隔夜情绪余温）。
  - `humanlike_feedback`（统一节律闸门 + 婉拒退避）。
  - `humanlike_doctor`（健康自检 + 最终模板前缀字节/token 精确统计）。
  - `OutputHygiene`（实时捕获 AI 腔、工具回执念说明书、连续反问与长文弱信号叠加）。
  - `humanlike_studio`（DSH 专用管理工具：预览 600 字前缀体检、编辑自定义提示词/模块、增删偏好/足迹/群角色、一键导出/恢复 11 份状态备份）。
  - 内置 `skills/humanizer/SKILL.md` 去 AI 味按需技能。
- **DSH 深度兼容与多娃隔离**：
  - 兼容 DSH `0.2.2-rc.1`（`>=0.2.2-rc.1 <0.3.0`）与 `@deepseek-ai/cordis` `^4.1.0`。
  - 按 `sessionId` 一娃一目录（默认 `~/.dsh/worlds/humanlike/<id>/`），多只娃互不串记忆、互不串情绪；自动拦截子会话（`subagent`）避免误挂。
  - 自动剥离部分模型不支持的 JSON Schema 关键字并在执行层补齐严格校验。

## 安装与配置

1. 在 DSH profile（如 `~/.dsh/profiles/web`）中安装成品包：

```bash
npm i dsh-world-humanlike
# 或安装本地 tgz：
npm i /path/to/dsh-world-humanlike-0.1.0.tgz
```

2. 在 profile 的 `cordis.patch.yml` 中为你的养娃会话添加绑定：

```yaml
- insert:
    - id: humanlike
      name: dsh-world-humanlike
      config:
        wakeDebounceMs: 1500
        bindings:
          - id: xiaoshen
            sessionId: "你的DSH主会话ID"
            enabled: true
            timezone: "Asia/Shanghai"
            silentMode: false
            humanlike:
              rpBoost: false
              compactTools: true
              modules:
                affinity: true
                life: true
                together: true
                mind: true
                pulse: true
                feeling: true
                learn: true
                voice: false
                clock: false
                real: false
```

3. 重启 DSH 即可生效。

## 开发与测试

```bash
npm install
npm test
npm pack
```
