# Design — magpie-provider-support

> 取证与评审来源见 proposal.md「评审记录」。本文只记决策与契约，不复述背景。

## 决策

### D1. 单 adapter，不拆 per-厂商
magpie 数据是网关归一化形状（账号×窗口），不是厂商原生形状；厂商 adapter 需要厂商自己的 key。magpieAdapter 注册到 `PROVIDERS` 末尾。

### D2. 第三凭证源 opencode-config.ts
auth.json / SQLite credential 都不含 magpie（实测），baseURL 只在 opencode.json。
- 路径：`$OPENCODE_CONFIG_DIR` 否则 `~/.config/opencode/`；`opencode.json` 与 `opencode.jsonc` 合并（jsonc 去 // 注释——字符串感知，避免误伤 URL 里的 //）。
- schema：v2 `providers.<id>.settings.{baseURL,apiKey}` + `models.<键>.modelID`；v1 `provider.<id>.options.{baseURL,apiKey}` + `models.<键>.id`。
- `{env:VAR}` 展开；`{file:...}` 明确报错不解析。
- merge 顺序：auth.json → credential → config（config 的 magpie 条目 id 固定 `magpie`，与现有五家 id 不冲突）。
- 本地无 key：baseURL 回环且 apiKey 空 → 占位 `"magpie"`（官方：回环不验 key）。
- 只有 key 没有 baseURL：只试 `http://127.0.0.1:3425/v1` 一次，不通报「未找到 magpie 地址」，不猜远程。

### D3. URL 归一
`magpieStatsBase(baseURL)`：`https://h:999/v1` → 原样去尾斜杠拼 `/magpie/*`；`http://localhost:3425` → `http://127.0.0.1:3425/v1`（localhost 在 mac/Windows 都可能先解析 ::1；magpie 只听 127.0.0.1）。

### D4. 抓取编排
`Promise.allSettled` 三请求：quotas（必需）/ concurrency / limit（可选降级）。8s 超时沿用 http.ts。轮询一律 `kept=1`。不进轮询：usage、usage/requests、/v1/models、admin/*。

### D5. MagpieSnapshot 独立契约
不动 `QuotaSnapshot`（冻结，已用% 极性 + 单账号形状）。

```ts
// types.ts 新增
type MagpieAccount = {
  key: string              // provider + "#" + 序号（user 稳定排序），唯一
  provider: string         // 上游 id，如 zcode / workbuddy / raccoon
  label: string            // 短名，如 ZCode / WBuddy1 / 小浣熊1
  plan?: string
  windows: MagpieWindow[]
  active?: boolean         // 路由观测命中该 provider
}
type MagpieWindow = {
  name: string             // 原名
  label: string            // 短名（≤5 列）：5h / 周 / 日池 / 积分 / 额度
  usedPct: number          // 已用% = 100 - remaining（clamp 0-100）
  resetAt?: number         // epoch ms
  resetKind: "window" | "credits-forever" | "unknown"
                           // 有 resetsAt→window；无且 balance 占位→credits-forever；否则 unknown
}
type MagpieSnapshot = {
  accounts: MagpieAccount[]
  noWindowAccounts: string[]      // 有条目但零配额窗口的 label（含 quotas 8 个 + accounts 独有）
  pool: { usable: number; total: number; exhausted: number }
  route?: { provider?: string; group?: string; activeNow: boolean; observedAt: number }
  keyLimit?: { key: string; limited: boolean }
  readAt: number
}
```

窗口分类按**字段规则**不按名字（oracle 实测 Credits 多带 resetsAt，不重置的是 Extra credits 的 `runsOutAt`）：候选配额窗口 = `text !== true` ∧ 非（balance 有值 ∧ 无 limit）∧（有 resetsAt ∨ runsOutAt）。分类表必须过映射门（52 窗口逐条断言）。

### D6. 路由观测（provider 级）
concurrency.active[] 只有 provider 没有账号 id → MVP 归因到 provider。`route.provider` = 最近一次快照中 `model === "group/<modelID>"`（或模型键原名前缀匹配）的在途条目。事件驱动：`message.updated`（≥5s 节流）与 `session.idle` 各触发一次 concurrency 补采（main.ts:613-615 已订阅这两个事件）。`●` 仅 activeNow；空闲去 ● 不删行；从未观测显示「路由待观测」。文案「最近路由」语义，不写「实时」。

### D7. 折叠态 headline（L0 右侧）
路由已知：路由 provider 的各账号最紧窗口中**最宽裕**的那个 → `ZCode 已用51%`。路由未知：全局活窗口最紧 → `最紧 已用98%`。候选排除：`text===true`、余额占位、无 resetsAt∧无 runsOutAt、remaining≤0（耗尽如实显示在 L3 但不进 headline）。全部排除时显示 0%（真信号）。

### D8. 排序防抖（L3）
1. 路由 provider 行置顶（●，不占 12 行名额），组内已用% 降序
2. 其余按桶：已用 ≥30%（warning）→ 10-30%（正常）→ <10%（muted），桶边界即 quotaColor 阈值语义（按 magpie 已用% 口径映射：≥90 红 / ≥70 黄 / 其余正常——与五家 quotaColor 完全一致）
3. 同桶 provider 字母序 → 账号标签序
只跨桶才换行；±0.5% 内不换序（排序恒等门断言）。

### D9. 账号判别符
同 provider 多账号（workbuddy×3 / raccoon×3 / codearts×3 / autoclaw-cn×3）→ 短名 + `#n`（user 字符串稳定排序后编序）。**不渲染 user 原值**（可能是邮箱/手机，公开插件）。

### D10. 宽度口径
预算 24 列（gauge 最窄 14）。所有行过列宽门（20/24/30/32 四档内容宽断言不超宽）。charColumns 加固：emoji 区段与零宽符按保守多算（宁折行不串位）。禁用字符：`⚠`（U+26A0，emoji-regex 命中，专指查询失败语义不动）、`▶`（同命中；FOLD_SHUT 顺手换 `▸`）。安全集：ASCII / 中文 / `▼ ▸ ● · → … █ ▓ ▒ ░ ▏ ─`（三口径实测 1 列）。动态标签（网关返回的 alias）过加固后的 charColumns 截断。

### D11. 失败降级
quotas 失败/超时：保留上次快照，时钟 warning 色停在最后成功时刻（改掉 main.ts:522-527 用错误态整块覆盖的行为——仅对 magpie 分支，五家行为不动）。concurrency 失败：沿用上次路由、无 ●。limit 失败：静默。

### D12. 活跃组行（多 agent 多模型）
主模型 = 宿主 ui.model.current()。其他活跃组 = 最近 2h 内路由观测到过（concurrency 历史观测，会话内 Map<group, lastSeen/provider>）的其他 magpie 模型组，最多 3 组，每组一行 `<model> → <provider>`（无窗口追加「 无窗口」）。无其他组则不显示。会话内有效，不持久化。

### D13. UI 组件
另起 `MagpiePanel` + `MagpieSnapshot`（src/ui/panel.tsx 内分支或独立文件均可，实现时定），复用 theme/format/widgets/QuotaBlock 的窗口块（3 行/窗口）。L3 行格式：`●ZCode    周   ██░░ 51%`（标记1+名8+窗口4+条4+%4 = 23 列）。条形图 4 格；0 < 剩余 < 1 格画 `▏`（progressBar(2,4) 全空与 0% 分不开的修正）。

### D14. FetchCtx 透传 modelID
`ProviderAdapter.fetch(p, ctx?: { modelID?: string })`；fetchQuota 透传；ProbeResult 加可选 modelID（active-provider.ts:289-292 宿主本就给）。仅 magpie adapter 消费，五家忽略第二参（零改动）。

## 不确定项 → Phase 0 实测

1. 宿主 v2.4.2 的 api.state.provider 是否存在（决定配置源是主路还是兜底；`OPENCODE_QUOTA_SWITCH_TRACE=1 opencode` 看 trace log）。
2. 24 列口径复核（面板 trace boxEl.width；截图量约 32 列内容，按 24 做预算、宽时加分）。
3. `/accounts` 端点稳定性（5.8KB 带 id/pin/on/providerName/label，启动拉一次作可选增强）。
4. `kept` 与 `limit.limited/full` 确切语义（语义未证实但实测无害，保留）。

## 断言门（先红后绿，node:test 纯函数 + 脱敏真实样本）

1. **join 门**：provider → accounts → quotas 命中/未命中（覆盖 Zhipu 无条目、同 provider 多账号、双账号同 plan）。
2. **映射门**：52 窗口逐条分类（window/credits-forever/排除）+ 每账号最紧窗口期望值。
3. **排序门**：同一快照两次排序恒等；已用 ±0.5 不换序；跨桶换序；路由置顶不占名额。
4. **列宽门**：内容宽 20/24/30/32 全状态行不超宽。
5. **折叠算法门**：headline 永不取耗尽窗口；路由未知走全局最紧；全耗尽显示 0%。

夹具：真实响应脱敏（user/email/key 掩码）入 test/fixtures/。

## 回滚

revert commit 序列即可；无持久化、无宿主配置变更。
