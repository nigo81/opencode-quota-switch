# magpie-provider-support

## Why

用户在 opencode 里配置了 magpie 网关（`providers.magpie`，OpenAI 兼容，本地 `127.0.0.1:3425` 或远程自建如 `magpie.auditdog.cn:999`）后，面板显示「当前模型 magpie 不在本插件支持范围」。magpie 聚合 20+ 上游订阅账号（每账号多个额度窗口），现有 5 家 adapter（glm/minimax/kimi/deepseek/opencode-go）的「单厂商单凭证」模式覆盖不了。

## What

新增 `magpie` adapter + 第三凭证源（opencode 配置文件）+ magpie 专属面板渲染：

1. **凭证发现**：新增 `src/opencode-config.ts` 读 `opencode.json(c)`（v2 `providers.<id>.settings` / v1 `provider.<id>.options` 两种 schema，支持 `{env:VAR}` 展开），与 auth.json / SQLite credential 合并。
2. **adapter**：`src/providers/magpie.ts`，match = id/name 含 "magpie" ‖ baseURL 主机含 "magpie" ‖ 端口 3425。数据源三端点并发（全部可选降级）：
   - `GET /v1/magpie/quotas?kept=1`（必需，轮询）：账号×窗口额度
   - `GET /v1/magpie/concurrency`（事件驱动补采 + 轮询顺带）：路由观测
   - `GET /v1/magpie/limit`（可选）：密钥限额，仅 limited 时显示
3. **渲染**：已用% 极性（与五家一致，quotaColor 阈值 70/90）。已用% = 100 − remaining。MVP 面板行集（每行 ≤24 列，charColumns 口径）：
   - L0 标题 `▼ Magpie Quota`，折叠态右侧「<路由provider> 已用N%」（取该 provider 最宽裕账号最紧窗口；路由未知时全局最紧活窗口；候选排除耗尽/无 resetsAt 的窗口）
   - 池健康行 `可用 N/M · 耗尽 K`
   - 主模型路由行 `tier-fast · ZCode ●`（● = 最近一次 concurrency 快照有该 group 在途请求；空闲去 ● 不删行；未观测显示「路由待观测」）
   - 路由 provider 的最紧 2 个窗口（3 行/窗口：名称、进度条、重置倒计时；积分类无 resetsAt 显示「积分余额 · 不重置」）
   - 其他活跃组各一行 `tier-max → Zhipu 无窗口`（2h 内有观测的 magpie 模型组，最多 3 组）
   - 条件行：密钥受限 `! 密钥 macbook 受限`；多账号 `CodeArts×3`
   - L3 折叠头 `账号余量 N+M ▸`，展开每账号一行（已用% 降序分桶：≥30%警告 → 10-30% → <10%，桶内字母序，路由 provider 置顶不占 12 行名额），尾行「另 N 个 · 无窗口 M 个」
4. **刷新**：60s 轮询（quotas/limit/concurrency，~15KB/分钟）+ `message.updated`（节流 ≥5s）/`session.idle` 事件触发 concurrency 补采；倒计时本地推导。失败保留上次快照、时钟转 warning 色。

## 明确不在范围（P2+）

- 账号级路由归因（concurrency 无账号 id，需网关配合加 pin 键）
- 历史路由聚合（usage/requests 86-132KB 且延迟不稳定 0.17-10.1s）
- 今日用量汇总、强制问厂商刷新（30s 限流）、本地 3425 自动探测开关
- 已用/剩余极性跨 provider 重构、L3 行倒计时、readAt 陈旧标记、行数上限配置
- `QuotaSnapshot` 契约改造（另起 `MagpieSnapshot`，不动冻结契约）

## Impact

- 受影响规格：新增 provider-coverage（或并入现有产品规格）——「配置了 magpie 的宿主当前模型走 magpie 时，面板显示 magpie 快照而非不支持提示」
- 代码：新增 3 文件（opencode-config.ts / providers/magpie.ts / parsers/magpie.ts 或并入 adapter），修改 providers/index.ts（注册+FetchCtx）、main.ts（hostProviders 合并配置源、modelID 透传、事件订阅）、types.ts（MagpieSnapshot）、panel.tsx（MagpiePanel 分支）、widgets.ts（charColumns 加固 + ▶→▸）
- 凭证安全：配置里的 apiKey 只在内存发往 baseURL 同 origin；trace 只打 id 不打 URL/key
- 不碰 admin 端点（`/v1/magpie/admin/*` 需 admin key，普通 gateway key 403）

## 评审记录

- oracle 方案闸（ses_ddf00c435ffea4M94ah9HME3WB）：单 adapter 形态、配置源必要性（auth.json/credential 表无 magpie 且不带 baseURL）、match 不与 glm 误配、kept=1 轮询、不默认探测本地。P0/P1 已吸收进 What。
- designer UI 闸（ses_dddf38129ffeVDEYpm5SbO9NNp）：已用% 极性（用户拍板与五家一致）、24 列逐列实测、路由行三态、密钥行条件显示、L3 单行无条形图用颜色、#n 账号判别符、⚠ 字符禁用。
- oracle 复审（ses_dddf38128ffeFy0UBokpu1fvGO）：join 键只能到 provider 级（MVP 按 provider）、折叠态算法按作用域+排除规则、排序分桶防抖、usage/requests 不进轮询（10.1s 尾延迟会撞 8s 超时）、失败保留上次快照、charColumns 加固、断言门清单。

## 验收判据（MVP）

1. 当前模型 `magpie/tier-fast` 时面板标题 `Magpie Quota`，「不在本插件支持范围」消失。
2. 面板各行 ≤24 列（列宽门测试），极性与五家一致（已用%，quotaColor 阈值）。
3. 路由行、窗口行、折叠列表数据与 `curl /v1/magpie/quotas` 手工核对一致（值级验证，真实样本）。
4. 断言门先红后绿：join 门 / 窗口映射门 / 排序恒等门（±0.5 不换序）/ 列宽门 / 折叠算法门。
5. `tsc --noEmit` + 全量单测绿；magpie 未配置时五家面板行为不变（回归）。

## 回滚

单 commit 序列，revert 即回。无持久化数据、无 schema 变更、无宿主配置变更。
