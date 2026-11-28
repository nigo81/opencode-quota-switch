# opencode-quota-switch

OpenCode v2 TUI 插件：**侧边栏自动跟随当前会话正在用的 provider** 显示套餐用量。

切到 MiniMax 就显示 MiniMax，切到 GLM 就显示 GLM，配置了 [magpie](https://github.com/yetone/magpie) 网关就显示「当前路由账号 + 全池账号额度」—— 不用手动切开关。

![GLM 面板](docs/screenshot-glm.png)

*GLM：三窗口（5h · 周 · MCP）+ 套餐等级。窗口名 / 进度条 / 重置倒计时三层，标题行可点击折叠，右上角是本次抓取时间。*

![MiniMax 面板](docs/screenshot.png)

*MiniMax：同一个面板自动换成 MiniMax 的数据。周窗口显示 `∞` 是因为该档位不设限 —— 各家有多少窗口、显示什么，全由接口返回决定，插件不编造。*

## 支持的平台

探测到当前会话用的 provider 后，按下表拉取用量。

| Provider | 展示内容 | 额度端点 | 状态 |
|---|---|---|---|
| **GLM / 智谱**<br>`zhipuai-coding-plan` | 5h · 周 · MCP 三窗口 + 套餐等级 | `open.bigmodel.cn/api/monitor/usage/quota/limit` | ✅ 实测跑通 |
| **MiniMax**<br>`minimax-cn-coding-plan` | 5h + 周（该窗口不设限时显示 `∞`） | `api.minimaxi.com/v1/token_plan/remains` | ✅ 实测跑通 |
| **Kimi for Coding**<br>`kimi-for-coding` | 周窗口（+ 接口返回的其它窗口 · 月消金额） | `api.kimi.com/coding/v1/usages` | ✅ 实测跑通 |
| **DeepSeek**<br>`deepseek` | 仅账户余额 | `api.deepseek.com/user/balance` | ✅ 实测跑通 |
| **OpenCode Go**<br>`opencode-go` | 5h · 周 · 月三窗口 | `opencode.ai/zen/go/v1/usage` | ⚠️ 已实现，成功路径待验证 |
| **Magpie 网关**<br>`magpie` | 池健康 · 当前路由 + 最紧 2 窗口 · 活跃模型组 · 折叠的多账号明细 | `<你的网关>/v1/magpie/quotas?kept=1` + `concurrency` + `limit` | ✅ 实测跑通（本地+远程） |

**Magpie（本地/远程 AI 网关，聚合 20+ 上游订阅）**：baseURL 和 apiKey 从 `~/.config/opencode/opencode.json(c)` 的 `providers.magpie.settings` 读取（本地网关 apiKey 可以填 `magpie` 占位；远程网关填 gateway key）。与五家「单账号」面板不同，magpie 面板显示：

- **池健康**：`可用 12/15 · 耗尽 3`（多少上游账号还有额度）
- **当前路由**：路由组实际由哪个上游账号服务（`tier-fast · ZCode ●`，`●` = 此刻有在途请求）
- **最紧 2 窗口**：该账号的 5h/周窗口进度条 + 重置倒计时（已用% 极性与五家一致）
- **活跃模型组**：多个 agent 用不同模型时各组一行（`group/tier-max → zhipu`）
- **账号明细**（折叠）：全部上游账号的单行列表，路由账号置顶、按已用% 分桶排序

轮询一律带 `kept=1`（读网关缓存，不触发厂商查询，约 15KB/分钟）；`/v1/magpie/admin/*` 不碰。

**OpenCode Go 需要你登录过才会激活**：`opencode auth login opencode-go`。本仓库的开发机上没有该订阅，代码只验证到了 401 鉴权失败分支，200 成功响应的字段名取自社区实现 —— 首次拿到 key 后请对照真实 body 校对 `src/parsers/opencode-go.ts` 的 `WINDOW_LABELS`，并观察面板自动刷新确认。

> **DeepSeek 只显示余额是完整实现，不是残缺。** DeepSeek 没有 Coding Plan，只按量计费，`/user/coding_plan`、`/coding/v1/usages`、`/user/usage`、`/api/monitor/usage/quota/limit` 全部 404 —— 没有任何配额窗口接口可查。

### 试过但做不了的

这几家不是没写，是**纯 API key 调不通**：

| Provider | 卡在哪 |
|---|---|
| 火山方舟 / 豆包 | 控制面只认 volc-sso 登录态或 AK/SK V4 签名。凭证表里的 key 是**数据面** key，对配额无效（`arkcli usage plan --api-key` 明确报 `--api-key only applies to data-plane commands`） |
| 阿里百炼 | 官方 FAQ 原文「暂无法查看」「不支持」，实测 10 个候选路径全 404 |
| 腾讯混元 | `api.lkeap.cloud.tencent.com` 先鉴权后路由，假 key 探测路径完全无效 |
| 阶跃星辰 | `/v1/accounts` 可用，但 Step Plan 是独立 Credit 体系，12 个候选路径全 404 |
| 小米 MiMo | cookie 门禁（`api-platform_serviceToken`），拿不到纯 key 接口 |
| 百度文心 | OpenCode 根本不支持百度 provider |
| 硅基流动 | `/v1/user/info` 已废弃，返回 `HTTP 410 {"code":20092}`；无公开余额接口 |

要做火山方舟/百炼只能 shell out 官方 CLI（需要额外登录态），或做本地估算（数消息条数 × 官方额度表）—— 两者都不是真实用量，故未实现。

## 安装

```bash
git clone https://github.com/nigo81/opencode-quota-switch.git
cd opencode-quota-switch
npm install && npm run build
./install.sh
```

`install.sh` 把仓库软链进 OpenCode 的 TUI 插件缓存（`~/.cache/opencode/npm/`），并在 `~/.config/opencode/cli.json` 的 `plugins` 数组注册裸包名。**改完代码重跑 `npm run build && ./install.sh`，重启 OpenCode 客户端即生效**，不用重新发布。

> **为什么不用 `opencode plugin add <git-url>`**：这是宿主安装器自身的 bug，2.0.21 报 `NpmInstallFailedError: git dep preparation failed`，2.0.22 更隐蔽 —— **静默失败**：无任何输出、`~/.cache/opencode/npm/` 下只留一个空目录，还顺手把 `~/.config/opencode/cli.json` 的 `plugins` 清空成 `[]`（等于把已装的插件全卸了）。同一个 git 依赖用 npm 与 bun 单独安装都成功，所以不是依赖本身的问题。本地路径 spec（`./x`、`file:./x`）在 V2 也不支持。缓存注入走的是宿主加载 npm 插件时本来就会读的目录，实测可用。

**API key 从哪来**：宿主没有暴露 provider 列表和凭证，插件自己只读地读两个来源，**SQLite 优先**：

| 来源 | 路径 | 说明 |
|---|---|---|
| **v2 主来源** | `~/.local/share/opencode/opencode.db` 的 `credential` 表 | TUI `/connect` 换账号后凭证落在这里，明文 JSON（`{"type":"key","key":"sk-…"}`）。只认 `type = "key"` 的行；同一 `integration_id` 多行时 `active = 1` 优先，其次 `active IS NULL`（从 auth.json 迁来的老凭证），`active = 0`（已被新凭证取代）直接忽略 |
| **旧版本 / 降级** | `~/.local/share/opencode/auth.json` | v2 只在迁移时读它一次，运行时**不再读**。保留作 1.x 和干净安装的降级路径，SQLite 缺哪个 `integration_id` 就用它补 |

只读打开（`readOnly` / `readonly`），30s TTL 缓存，**每次读完立刻关句柄**（DB 有 8.2 GB，不能留给 GC）。key 只放进内存去打厂商自己的 HTTPS 接口 —— 不落盘、不打日志、不进错误文案、不进 trace。SQLite 读不出来（运行时没有 `node:sqlite`/`bun:sqlite`、文件不存在、没有 `credential` 表、解析失败）就静默降级到 auth.json，绝不抛错打断面板。

runtime 探测：宿主二进制是 bun 打包的，但静态看不出插件跑在哪个 runtime，所以 `node:sqlite` 的 `DatabaseSync` 和 `bun:sqlite` 的 `Database` 都会**动态 import 试一遍**，先成功的赢；两个都没有也不报错。

### 卸载

```bash
opencode plugin remove opencode-quota-switch
rm -rf ~/.cache/opencode/npm/opencode-quota-switch@latest
```

## 工作原理

```
渲染 props.sessionID（宿主 render props 传的当前会话 id）
      ↓
api.client.session.list()      宿主 API
      ↓
      ├─ ① 按 id 精确匹配（唯一能确定「是哪个会话」的信号）
      │    └─ 命中 → model.providerID
      │
      └─ ② 没命中才按时间猜：排除子会话 + tier 分档排序
                 （tier1 = 有 time.viewed 优先，档内时间倒序）
           └─ model.providerID
                     ↓
        白名单校验（必须在有凭证的 providerID 内）
                     ↓
src/dbcredential.ts + src/authfile.ts   凭证来源合并：opencode.db 的 credential 表优先，auth.json 补漏
      ↓
src/providers/index.ts         providerID → adapter
      ↓
src/parsers/*.ts               纯函数解析，无网络、无依赖
      ↓
src/ui/panel.tsx               Solid 面板渲染进 api.ui.slot({prepend:"sidebar.content"})
```

**判定当前 provider 的过程**：分五层，从上往下，命中即返回。

1. **`api.ui.model.current()`**（首选）：宿主**主动告知**的当前模型，与状态栏显示的同源（`host.local.model.selection()`），零往返、不依赖任何会话启发式 —— 比「会话里存的最后用过的模型」更接近「我现在在用什么」。返回 `{ providerID, modelID, variant }`。
2. **按 `sessionID` 精确匹配**：宿主把当前会话 id 通过槽位 render props 传进来（`props.sessionID`，camelCase，2.0.22 起；`props.session_id` 留作旧版兜底）。拿它去 `client.session.list()` 的返回里找 `id` 对得上的那条，读它的 `model.providerID`。这是**唯一能确定「是哪个会话」的信号** —— 会话条目里的 `model` 是「**该会话最后用过的模型**」，不是宿主当前选中的模型，光靠时间排序猜不出来。
3. **`client.session.list()` 按时间猜**：排除子会话 + tier 分档排序。**只在没有精确匹配时才生效** —— 宿主没给 sessionID，或那个会话已经不在列表里。
4. **`api.data.session` 的成员方法**：独立事件总线，侧边栏插槽可能同步得比 client 更早。
5. **`client.model` 列表**：没有「当前」语义，只把出现过的 providerID 列出来供对照。

第 2 层和第 3 层共用同一次 `client.session.list()` 的结果，每轮探测只打一遍 API。

**探到了但本插件不支持的 provider 怎么办**：探测结果先过一道「本插件支持吗」的检查（`isSupportedProviderID`，即能不能映射到某个 adapter）。不支持的（Claude 的 `anthropic`、`github-copilot` 等）**不覆盖**上一次的结果 —— 面板保持上一次的 provider 数据不动，也不发任何厂商请求。启动时当前模型就不支持、还没有「上一次」可保持时，面板显示中性提示「当前模型 X 不在本插件支持范围」，标题保持「套餐 Quota」，不写死任何 provider 名。这一条不能省：覆盖成不支持的 provider 会让 adapter 查找落空、回落到候选列表首个（GLM），拿 GLM 的额度冒充当前模型。同理，`providers` 白名单里没列的 provider 也按「不支持」处理 —— 白名单是用户的显式意图，不能被探测结果绕过。

几个踩过的坑（都在 `src/active-provider.ts` 注释里）：

- `session.active()` **不是「当前会话」，是「正在生成中的会话」**，回复一结束就返回空
- 会话的时间字段在 API 层叫 `time`（对象），**不叫** `time_viewed` / `time_updated`（那是 DB 列名）
- 白名单是必须的：`api.data.session.status()` 会返回字符串 `"idle"`，不校验就会把 `"idle"` 当成 providerID
- 探测失败时**沿用上次结果**，不回落成列表第一个（否则每 3 秒闪一次 GLM）
- **宿主 API 的成员可能是方法不是值**：`api.ui.model.current` 在 v2.2.5 是**方法**（`current() { … host.local.model.selection() … }`），插件早期版本把它当「值」读，而取值工具只接受对象 → 函数被拒收 → **这一层实际是死代码**。探测层要「是函数就调用它」，返回值再解析。
- **`session.list()` 默认只返回最新 50 条**（SDK 注释原文 "Defaults to the newest 50 sessions"），子会话也占行 —— 重度使用 subagent 时当前会话会掉出这批，精确匹配直接失效。探测要**显式传 limit**（插件用 `{ limit: 200 }`，失败则退回无参调用）。
- **会话里的 `model` 是「这个会话最后用过的模型」，不是宿主当前选中的模型** —— 只靠时间排序定位不到「是哪个会话」，得用宿主给的 `sessionID` 精确匹配（2026-11-01 修）
- **tier 分档的档位必须升序排**（`a.tier - b.tier`）：写成降序（`b.tier - a.tier`）会让「没被打开过的会话」压过「用户正在看的会话」（2026-11-01 修，面板显示成 DeepSeek 就是这么来的，详见下）

子会话不污染判定（2026-10-21 修）：子会话（subagent 跑的会话）**没有** `time.viewed`，而它们的 `time.updated` 总是最新 —— 子 agent 最后才结束。原先没有 `viewed` 就回落到 `updated`，于是刚结束的 oracle 子会话（跑在 GLM 上）会把面板抢成 GLM。现在改成：

- 有 `parentID` / `parent_id` 的**子会话直接排除**
- 打分**分两档**：tier 1 = 有 `time.viewed`（或 `time` 是裸数字），tier 2 = 只有 `time.updated` / `time.created`
- 候选先按档位排、档内按时间倒序 —— 只要还有一条带 `viewed` 的，第一名一定来自 viewed 档；全部都没有 `viewed` 时才整体回落到 `updated`（保底）

⚠️ 档位是**升序**排的（tier 1 在前），这一条**写反过**（2026-11-01 修）：写成降序（`b.tier - a.tier`）时，没被打开过的会话会压过用户正在看的会话。宿主 v2.2.5 的 `GET /api/session` 实测 50 条会话里只有 9 条带 `time.viewed`，没 `viewed` 的那一大池（探针会话、从未打开过的会话）按 `time.updated` 排到了最前 —— 2026-11-01 上午面板显示成 DeepSeek 就是这么来的：两条 `opencode run --model deepseek/deepseek-flash` 探针根会话在那一池里 `time.updated` 最新，顶掉了用户真正在看的 MiniMax 会话。用户新建 tab 后曾短暂显示正确（新会话还没 `viewed`，落在 tier 2 且 `updated` 最新＝它自己），等宿主给它补上 `viewed` 升到 tier 1 后，反被探针会话压下去又变回 DeepSeek。

### 刷新时机

| 时机 | 行为 |
|---|---|
| 每 **60 秒** | 重新拉一次用量（面板右上角的时钟就是 `fetchedAt`） |
| 每 **3 秒** | 只探测 provider，**不**请求任何厂商配额接口（探测只调宿主本地 API，如 `client.session.list()`）；探测到变了才立刻拉一次 |
| `/quota-refresh` | 立即重新拉取。⚠️ opencode 2.0.22 上**注册不上**（宿主 bug，见下文「厂商接口的坑」），60s 自动刷新是唯一刷新路径 |
| 点标题行 | 折叠 / 展开。⚠️ 折叠/边框状态在 2.0.22 上**仅本次会话内有效**（宿主 `api.storage` 每次调用都抛异常，见下文），重启后回到默认展开 |

切到白名单外的模型（比如 Claude）时，面板**保持上次的值不动** —— 刻意如此，比显示一个乱跳的数字好。实现方式：探测到不支持的 provider 时不覆盖上一次的结果、也不发厂商请求（详见上文「工作原理」）；启动时当前模型就不支持的话，面板显示中性提示「当前模型 X 不在本插件支持范围」。

## 配置

`cli.json` 的 `plugins` 数组项可带 `options`：

```jsonc
{
  "plugins": [
    "opencode-quota-switch",
    { "package": "opencode-quota-switch",
      "options": { "intervalMs": 60000, "providers": ["GLM", "MiniMax"] } }
  ]
}
```

| option | 默认 | 说明 |
|---|---|---|
| `intervalMs` | `60000` | 拉取间隔，下限 15000 |
| `providers` | 全部 | 白名单，值为 adapter id（`glm`/`minimax`/`kimi`/`deepseek`/`opencode-go`/`magpie`）或展示名 |
| `title` | 按 provider 自动 | 面板标题前缀 |

## 扩展新 provider

三步，provider 之间零耦合：

1. `src/parsers/<name>.ts` — 写一个 `(json: unknown) => ProviderQuota` 纯函数
2. `src/providers/<name>.ts` — 导出 adapter：`{ id, label, match, fetch }`
3. `src/providers/index.ts` — 把 adapter 加进 `PROVIDERS` 数组

`QuotaWindow.usedPct` 的语义是**已用百分比**（不是剩余），`sortByDisplayOrder` 会按 `windowRank` 排序（5h → 周 → 其余）。

`match` 决定认领哪些宿主 provider 条目，**要精确**。反面教材：想匹配 `opencode-go` 时如果写成裸 `"opencode"`，会把 `opencode-zen` 等同族 provider 也吞掉导致面板串台。

`src/parsers/common.ts` 里的 `asRecord` / `toNum` / `strField` / `pctOf` / `formatReset` 是共享工具，别重复造。

## 厂商接口的坑

**这些不是能靠读文档绕过的，每一条都是实测踩出来的。**

### 通用

- **`dependencies` 必须保持为空。** `@opentui/solid` / `@opentui/core` / `solid-js` 全部走宿主提供（只放 `devDependencies`）。插件自带一份渲染库会出现**两个 Solid 实例**，信号订阅桥接不到宿主渲染循环，面板**永久冻结在首帧**。上游 `opencode-quota-usage` 正是因为把 `@opentui/core` 钉在 `dependencies` 里，才被迫从 Solid 降级成命令式渲染。
- **模块必须同时导出 `{ id, tui, setup }`。** 只导出 `tui` 的话，模块顶层会执行但入口永不被调用（V2 宿主读的是 `setup`）。
- **必须用 `createComponent(QuotaPanel, {...})` 在宿主的响应式 owner 内实例化**，直接调 `QuotaPanel({...})` 不建 owner、不渲染。
- **打包必须用 `generate: "universal"` + `moduleName: "@opentui/solid"`**（默认的 `solid-js/web` 是 DOM 那套，渲染到 opentui 上不显示），且产物必须是预打包的 `dist/tui.js` —— 宿主加载 npm 缓存中的 TUI 插件走「已打包产物」路径，发裸 TS 会报 `Cannot find package 'solid-js' imported from .../src/ui/panel.tsx`。
- **宿主不打印 setup 内的异常栈**，且 `api.lifecycle` 在 2.0.21 和 2.0.22 上都是 `undefined`（`@opencode-ai/plugin` 的类型声明仍停在 1.15.10，与 v2 运行时不同步，别信它）。排查只能自己建 trace，**默认静默**，要开必须自己 export 环境变量：

  ```bash
  OPENCODE_QUOTA_SWITCH_TRACE=1 opencode
  cat ~/.local/state/opencode/quota-switch.log
  ```

  日志落在 `~/.local/state/opencode/quota-switch.log`（0600，超 512KB 自动清空），home 绝对路径会被压成 `~`。**改这个插件前别猜字段名**——先把 trace 打开看宿主的真实 API 成员，踩过的坑都记在 `src/active-provider.ts` 注释里。
- **`api.keymap.layer` 在 2.0.22 上永远抛 `Keymap.Provider is missing`。** setup 阶段抛，8 秒后直调也抛，塞进全新 `createRoot` 里还是抛——Solid 的 context 按 owner 链向上找，插件闭包里没有 Keymap 祖先，重试/重建 owner 都无解（重试机制试过并已撤）。结果就是 `/quota-refresh` 在该版本注册不上，只剩 60s 自动刷新。
- **`api.storage` 在 2.0.22 上是坏的，每次调用都抛。** `store`/`memory` 实际是 `(key, value?)` 函数（宿主自动加 `plugin.<pluginId>.` 前缀），读恒抛 `undefined is not an object (evaluating 'b.initial')`，写连 `{a:1}`、`false` 都报 `Storage values must be JSON-compatible objects`；setup/+4s/+12s 表现一致，不是初始化竞态。面板的折叠/边框状态在该版本上因此仅会话内有效（适配层 `src/kv-adapter.ts` 保留探测分支：宿主修好后持久化自动生效，无需改代码）。
- **修复记录**：侧栏折叠再展开后面板曾**永久消失**——之前缓存了 Solid 组件实例，宿主卸载侧栏时会 dispose 挂载树，缓存实例成死树，重挂时递回去的就是尸体。现在每次 render 都新建实例（`onCleanup` 保证不泄漏定时器）。
- **v2 的 `/connect` 根本不写 auth.json，面板却还在读它。** 现象：在 TUI 里 `/connect` 换成新账号，面板配额数字纹丝不动，还是旧账号的。原因：OpenCode 2.x 把 `/connect` 的凭证写进 SQLite `~/.local/share/opencode/opencode.db` 的 `credential` 表（`value` 是明文 JSON `{"type":"key","key":…}`），而 auth.json 在 v2 只被一次 migration 读过，**运行时不再读** —— 插件于是一直拿着被停用的旧 key。`active` 语义有坑：`1`=生效中、`0`=被新凭证取代、`NULL`=从 auth.json 迁移来的老凭证，所以 `ORDER BY active DESC` 会把停用的旧 key 排到最前。修复：新增 `src/dbcredential.ts` 只读 `credential` 表（`active = 1` > `active IS NULL`，`active = 0` 直接忽略，只认 `type = "key"`），SQLite 优先、auth.json 补漏合并进 `authFileProviders()`；DB 不存在 / 无表 / 解析失败静默降级。`node:sqlite` 与 `bun:sqlite` 动态 import 挨个试（宿主是 bun 打包但静态看不出 runtime），两个都没有也不报错。

### GLM

- **监控接口用裸 key**（`Authorization: <key>`，不带 `Bearer`）。国际站 `api.z.ai` 反而要 `Bearer`。混用会静默认证失败。
- **业务失败返回 HTTP 200**（`{success: false, code, msg}`），必须校验信封，否则空的 `data.limits` 会伪装成「没有窗口」。
- **5h / 周窗口靠字段判定，不能按重置时间排序。** 新套餐实测 `unit=3/number=5` 是 5h、`unit=6/number=1` 是周；但 5h 窗口重置的瞬间 `nextResetTime` 可能缺失，按时间排序会错位标签（实证事故）。
- `TOKENS_LIMIT`（老套餐）和 `CREDIT_LIMIT`（新套餐）形状不同，两者都要认；`TIME_LIMIT` 是 MCP 窗口。

### MiniMax

- **`*_usage_count` 是「剩余」不是「已用」。** 字段语义与老版 `coding_plan/remains` 相反，直接读会得到反向数字。只用 `current_*_remaining_percent`，`usedPct = 100 - remaining`。
- **`*_status === 3` 表示「该窗口对你的档位不设限」**，必须整个窗口显示 `∞`，不是显示 0%。
- 老端点 `/v1/api/openplatform/coding_plan/remains` 已加 cookie 门禁（`status_code 1004`），不可用。

### Kimi

- **必须带 `/v1`**：`api.kimi.com/coding/usages` 是 404，`/coding/v1/usages` 才是 200。

### DeepSeek

- 无 Coding Plan（见上文「支持的平台」），只走 `/user/balance`。余额通过 `extras` 展示，不是配额窗口。

### OpenCode Go

- **`percent` 是「已用」0-100**，和 MiniMax 的 `*_remaining_percent`（剩余）语义**相反**。照抄 MiniMax 的 `100 - percent` 会把进度条画反。
- **`status === "rate-limited"` 表示 0% 剩余 = 已用 100%**，且此时 `percent` 可能仍是旧值甚至缺失。必须让 `status` 优先于 `percent`，否则限流后反而显示剩余额度。
- **`/zen/go/v1/models` 不校验鉴权，无效 key 也返回 200** —— 不能拿它当连通性测试或兜底。

### 通用坑：控制台型接口的错误信封是 HTTP 200

Z.AI 这类接口业务失败返回 **HTTP 200 + body 里带错误码**（`{"code":401,"success":false}`）。只看 HTTP status 会把失败当成功。`getJsonRaw()` 就是为此加的：非 2xx 也把 body 交回 adapter 自己判，同时 403 必须读 body 才能区分「没订阅」和「鉴权失败」。

## 开发

```bash
npm install
npm run build       # tsc --noEmit + esbuild 打包成 dist/tui.js
npm run typecheck
npm test            # node 自带 test runner（33 个用例：凭证源合并 16 + 活跃 provider 探测 14 + provider 支持判定 3，无外部测试依赖）
npx tsx scripts/smoke-quota.ts   # 绕开 UI 直连各家真实接口，验 parser 契约
```

**改完 adapter 先跑 smoke。** 它走 `authFileProviders()`（SQLite `credential` 表优先、auth.json 补漏）拿真实存在的凭证去打真实接口，打印每家的窗口和百分比 —— 比开 OpenCode 看面板快得多。没有凭证的 provider 会自动跳过。

测试用 `node --test` 跑 TS，靠 `scripts/ts-resolve.mjs` 把 `./x.js` specifier 映射到 `./x.ts`（Node 的类型剥离不重写路径，tsc/tsx 会）。SQLite 依赖用 `src/dbcredential.ts` 导出的 `__setSqliteOpener()` 注入假 opener，生产路径不引入任何单例或依赖。

`reference/` 存放上游 `opencode-quota-usage@0.3.7` 的原始文件，仅供对照开发，不参与编译也不发布。

## 参考项目

本项目在以下开源工作的基础上构建，感谢原作者：

- **[opencode-quota-usage](https://www.npmjs.com/package/opencode-quota-usage)**（MIT）— **本项目的代码基座**。GLM / Kimi / DeepSeek 的解析器与 provider 匹配逻辑派生自它的 `parsers.ts` 与 `main.ts`，其字段语义踩坑注释被完整保留在对应代码上。
- **[opencode-glm-vistatus](https://github.com/WuJunkai2004/opencode-glm-vistatus)**（MIT）— 侧边栏面板的**视觉与交互参考**。折叠行为、低饱和调色、半格进度条字形、CJK 宽度对齐工具、重置倒计时格式均参照其实现。
- **[steipete/CodexBar](https://github.com/steipete/CodexBar)** — 各 provider 额度端点、鉴权头与字段语义的主要考证来源，其 `docs/<provider>.md` 是端点事实的可靠出处。
- **[openchamber/openchamber](https://github.com/openchamber/openchamber/blob/main/packages/web/server/lib/quota/DOCUMENTATION.md)** — 额度接口**字段语义陷阱**的权威整理（MiniMax 端点上 `*_usage_count` 返回「剩余」而非「已用」这一点即出自此处）。
- **[farion1231/cc-switch](https://github.com/farion1231/cc-switch/blob/main/src-tauri/src/services/coding_plan.rs)** — 多 provider 套餐额度实现的参照（Kimi / GLM / MiniMax / 火山方舟 / OpenCode Go）。
- **[MiniMax 官方文档](https://platform.minimaxi.com/docs/token-plan/faq)** — `/v1/token_plan/remains` 端点的官方出处。

## License

MIT

`src/parsers/{glm,kimi,deepseek}.ts` 与 `src/http.ts` 派生自 `opencode-quota-usage`（MIT，Copyright its contributors）。`src/ui/` 的渲染手法参照 `opencode-glm-vistatus`（MIT，Copyright WuJunkai2004）。
