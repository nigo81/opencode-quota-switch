# Tasks — magpie-provider-support

## Phase 0：实测确认（动手前）

- [ ] T0.1 `OPENCODE_QUOTA_SWITCH_TRACE=1 opencode` 确认宿主 v2.4.2 的 api.state.provider / api.client.provider 成员，决定配置源主路/兜底（design 不确定项 1）
- [ ] T0.2 面板 trace boxEl.width 复核 24 列口径（不确定项 2）
- [ ] T0.3 保存脱敏样本：quotas / concurrency / limit / accounts 四端点真实响应 → test/fixtures/magpie/*.json（user/email/key 掩码）

## Phase 1：数据层（MVP 核心）

- [ ] T1.1 `src/opencode-config.ts`：读 opencode.json(c)，双 schema、JSONC 字符串感知去注释、{env:} 展开、{file:} 报错、merge 顺序 auth→credential→config、回环无 key 占位；`configTrace()` 只回显 id
- [ ] T1.2 `src/parsers/magpie.ts`：parseMagpieQuota（quotas+concurrency+limit+modelID → MagpieSnapshot）；窗口字段规则分类（D5）；短名表（provider/窗口，可被插件选项覆盖）；已用% = 100-remaining clamp
- [ ] T1.3 `src/providers/magpie.ts`：magpieStatsBase URL 归一（D3）；match/prefer（id/name 含 magpie ‖ host 含 magpie ‖ 端口 3425；prefer 有 baseURL）；fetch 编排 allSettled 三端点（D4）；错误映射（401/403/404/ECONNREFUSED 中文文案）
- [ ] T1.4 `src/providers/index.ts`：PROVIDERS 末尾注册；FetchCtx 类型 + fetchQuota 透传（D14）；pickProvider 排除谓词（magpie 条目不参与五家挑选，R6）
- [ ] T1.5 `main.ts`：hostProviders() 合并配置源；modelID 透传；message.updated（≥5s 节流）/session.idle 触发 concurrency 补采；PLUGIN_VERSION → 0.2.0
- [ ] T1.6 `src/types.ts`：MagpieAccount/MagpieWindow/MagpieSnapshot 类型；ProviderQuota 不动
- [ ] T1.7 ProbeResult 加可选 modelID（active-provider.ts）

## Phase 2：渲染层（MVP 版式）

- [ ] T2.1 `src/ui/widgets.ts`：charColumns 加固（emoji 区段/零宽符保守多算）；FOLD_SHUT `▶`→`▸`；progressBar 半格 `▏`
- [ ] T2.2 MagpiePanel：默认视图（L0/池健康/路由行/最紧2窗口/活跃组行/条件行/L3 折叠头）按 proposal 版式；折叠态 headline（D7 算法）；展开 L3（排序 D8、#n 判别符、尾行计数）
- [ ] T2.3 失败降级：magpie 分支保留上次快照 + 时钟 warning（D11，五家行为不动）
- [ ] T2.4 窄侧栏降级：17-23 列去倒计时 → ≤16 去条 → 最窄只标题+池行（列宽预算内先砍后折）

## Phase 3：测试（先红后绿）

- [ ] T3.1 join 门：provider→accounts→quotas 命中/未命中（Zhipu 无条目、多账号、同 plan 双账号）
- [ ] T3.2 映射门：52 窗口逐条分类 + 每账号最紧窗口期望值
- [ ] T3.3 排序门：两次排序恒等；±0.5 不换序；跨桶换序；路由置顶不占名额
- [ ] T3.4 列宽门：内容宽 20/24/30/32 全状态行不超宽
- [ ] T3.5 折叠算法门：headline 不取耗尽窗口；路由未知走全局最紧；全耗尽 0%
- [ ] T3.6 match 测试：{id:magpie}/magpie-local/localhost:3425/name 含 Magpie 为真；zhipuai-coding-plan/minimax-cn-coding-plan 为假；adapterForProviderId("zhipu") 仍是 glm
- [ ] T3.7 URL 测试：https://h:999/v1 / http://localhost:3425 / 尾斜杠三种
- [ ] T3.8 配置源测试：双 schema、JSONC 注释、两文件合并、{env:} 展开、trace 不含 key/URL
- [ ] T3.9 错误映射测试：401/403 gateway_key_held/404/ECONNREFUSED 文案
- [ ] T3.10 回归：现有测试全绿；magpie 未配置时五家路径不变

## Phase 4：收尾

- [ ] T4.1 `tsc --noEmit` + 全量单测 + build.mjs 通过；真机面板核对（curl 手工比对路由行/窗口行数值）
- [ ] T4.2 README：magpie 章节（本地/远程配置示例、端点、短名表覆盖选项）、平台表、0.2.0
- [ ] T4.3 oracle 代码闸：git diff + 测试证据交 oracle review，P0/P1 修复后重跑
- [ ] T4.4 commit（分批：数据层/渲染层/测试/文档）+ push github；`openspec archive magpie-provider-support`
