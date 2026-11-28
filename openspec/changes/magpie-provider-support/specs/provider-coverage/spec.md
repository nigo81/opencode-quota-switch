# Delta Spec — provider-coverage（新增）

## ADDED Requirements

### Requirement: magpie 网关额度显示

宿主配置了 magpie provider（本地或远程网关）且当前模型属于该 provider 时，面板 SHALL 显示 magpie 快照（标题 `Magpie Quota`），SHALL NOT 显示「不在本插件支持范围」。

#### Scenario: 当前模型走 magpie

- **WHEN** 宿主当前模型为 `magpie/<model>`（含多段如 `magpie/zhipu/glm-5.3`）
- **THEN** 探测 providerID 为 `magpie`，面板走 magpie 分支

#### Scenario: magpie 未配置

- **WHEN** opencode 配置中无 magpie 条目且本机 3425 未启用（不主动探测）
- **THEN** magpie adapter 不出现在候选，五家面板行为不变

### Requirement: 凭证发现

magpie 的 baseURL 与 apiKey SHALL 从 opencode 配置文件（`opencode.json`/`opencode.jsonc`，v2 `providers.<id>.settings` 与 v1 `provider.<id>.options` 双 schema）读取；`{env:VAR}` SHALL 展开，`{file:...}` SHALL 明确报错。回环地址且无 key 时 SHALL 使用占位 key。

#### Scenario: 远程网关

- **GIVEN** `providers.magpie.settings.baseURL = "https://host:999/v1"` 且 apiKey 有效
- **THEN** 统计端点为 `https://host:999/v1/magpie/*`，请求带该 key

#### Scenario: 本地网关无 key

- **GIVEN** baseURL 为 `http://localhost:3425` 且 apiKey 缺失
- **THEN** 主机归一为 `127.0.0.1`、补 `/v1` 路径、key 用占位 `magpie`

### Requirement: 额度数据与轮询

额度数据 SHALL 来自 `GET /v1/magpie/quotas?kept=1`（网关缓存，不触发厂商查询），轮询间隔沿用 60s；路由观测 SHALL 来自 `GET /v1/magpie/concurrency`，并在 `message.updated`（节流 ≥5s）与 `session.idle` 事件时补采；密钥限额 SHALL 来自 `GET /v1/magpie/limit` 且仅在 limited 时显示。admin 端点、usage 端点、/v1/models SHALL NOT 进入轮询。

#### Scenario: 空闲时面板

- **WHEN** 无在途请求
- **THEN** 路由行保留（无 ● 标记），额度窗口与倒计时正常显示

#### Scenario: quotas 拉取失败

- **WHEN** quotas 请求失败或超时
- **THEN** 保留上次快照，时钟转 warning 色停在最后成功时刻；五家面板不受影响

### Requirement: 面板版式与极性

magpie 面板 SHALL 使用已用% 极性（与现有五家一致，quotaColor 阈值 70/90），窗口已用% = 100 − remaining。所有行 SHALL 不超过面板可用宽度（按 charColumns 口径，预算 24 列）；SHALL NOT 使用 emoji-regex 命中字符（⚠、▶ 等）作为 UI 符号。

#### Scenario: 折叠态

- **GIVEN** 路由 provider 已观测且其账号有配额窗口
- **THEN** 折叠态标题右侧显示该 provider 最宽裕账号的最紧窗口已用%
- **AND** 候选窗口排除已耗尽（remaining≤0）、纯文本、余额占位、无任何重置时间字段的窗口

#### Scenario: 路由 provider 无额度窗口（按量 key）

- **WHEN** 路由观测到的 provider 在 quotas 中无配额窗口条目
- **THEN** 如实显示「无窗口」，SHALL NOT 用其他账号数据顶替

### Requirement: 多模型活跃组

当前选中模型之外的 magpie 模型组若在最近 2 小时内有路由观测记录，SHALL 各显示一行 `<model> → <provider>`（最多 3 组，会话内有效）。

#### Scenario: 多 agent 并用

- **GIVEN** tier-max/tier-fast/tier-cheap 在 2h 内均有观测
- **THEN** 主模型完整块 + 其他两组各一行；无观测的组不显示

### Requirement: 账号明细折叠列表

面板 SHALL 提供 L3 折叠列表（默认折叠）：每账号一行（provider 短名+#n 判别符、最紧窗口短名、4 格条、已用% 按 quotaColor 上色），排序 = 路由 provider 置顶（不占行数名额）→ 已用% 降序分桶（≥30%/10-30%/<10%）→ 桶内字母序；同 provider 多账号按 user 稳定序编号，SHALL NOT 渲染 user 原值。

#### Scenario: 排序防抖

- **WHEN** 相邻两次轮询某账号已用% 变化 < 跨桶阈值
- **THEN** 行序不变（仅跨桶换行）

#### Scenario: 同厂商多账号

- **GIVEN** workbuddy 有 3 个账号
- **THEN** 三行分别以 #1/#2/#3 判别，同名 plan 不塌缩
