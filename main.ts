/**
 * opencode-quota-switch — TUI 侧栏「跟随当前 provider」的套餐用量面板
 *
 * 编排层：判定活跃 provider → 取 adapter → 拉数据 → 交给 Solid 面板渲染。
 * 判定逻辑在 ./src/active-provider（零依赖纯函数），取数在 ./src/providers，界面在 ./src/ui。
 */
import { createSignal } from "solid-js"
import { createComponent } from "@opentui/solid"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { TuiPlugin, TuiPluginApi } from "@opencode-ai/plugin/tui"
import { detectActiveProvider } from "./src/active-provider.js"
import { authFileProviders, authFileTrace } from "./src/authfile.js"
import { configProviders, configTrace } from "./src/opencode-config.js"
import {
  availableAdapters,
  adapterForProviderId,
  fetchQuota,
  isMagpieEntry,
  isSupportedProviderID,
} from "./src/providers/index.js"
import { QuotaPanel } from "./src/ui/index.js"
import { resolveKV } from "./src/kv-adapter.js"
import type { MagpieSnapshot, ProviderLike, QuotaSnapshot } from "./src/types.js"

/**
 * 排障 trace：宿主加载 TUI 插件时，槽位注册与渲染这两阶段不写任何日志，
 * 面板不显示时无法从 opencode.log 区分「没加载 / 没注册 / 没渲染」。
 * 这里同步追加到文件（同步写不会被进程退出吞掉）。
 *
 * ⚠️ 默认完全静默，要开必须自己 export 环境变量（任意非空值即开）：
 *     OPENCODE_QUOTA_SWITCH_TRACE=1 opencode
 * 之前是无条件写 `/tmp/opencode-quota-switch.log`，这个仓是 **公开插件**，
 * 任意用户装上就往 /tmp 落一个 0644 文件——同机别的用户能直接读到，
 * 里面还有 `~/.local/share/opencode/auth.json` 这种带用户名的绝对路径。
 * 而且 watchTimer 3s 一轮、约 10KB/分钟，长挂一天能涨到十几 MB。
 * 三处一起收紧：默认不写 → 落 `~/.local/state/` 且 0600 → 超 512KB 清空重写。
 */
const TRACE_ENABLED =
  process.env.OPENCODE_QUOTA_SWITCH_TRACE !== undefined &&
  process.env.OPENCODE_QUOTA_SWITCH_TRACE !== ""
const TRACE_MAX_BYTES = 512 * 1024
const TRACE_FILE = path.join(os.homedir(), ".local", "state", "opencode", "quota-switch.log")

/**
 * trace 里绝不出现 home 绝对路径（含用户名）。这条是兜底：具体业务日志自己
 * 也要按需脱敏（见 authFileTraceSafe），但万一漏了，home 前缀至少会被压成 ~。
 */
function redactHome(s: string): string {
  const home = os.homedir()
  return home ? s.split(home).join("~") : s
}

function trace(msg: string): void {
  if (!TRACE_ENABLED) return
  try {
    fs.mkdirSync(path.dirname(TRACE_FILE), { recursive: true })
    // open 的 mode 只在**创建**时生效，碰上历史遗留的宽权限文件不会自动收紧，
    // 所以写入前显式 chmod 一次 0600（trace 默认关闭，这点开销无所谓）
    try {
      fs.chmodSync(TRACE_FILE, 0o600)
    } catch {
      /* 文件还不存在：下面 open 时用 0600 建出来 */
    }
    const fd = fs.openSync(TRACE_FILE, "a", 0o600)
    try {
      // 长挂进程不让日志无限膨胀：超阈值就清空重写（O_APPEND 没法原地截断）
      if (fs.fstatSync(fd).size > TRACE_MAX_BYTES) {
        fs.ftruncateSync(fd, 0)
        fs.writeSync(fd, `[${new Date().toISOString()}] (超过 ${TRACE_MAX_BYTES}B，日志已清空)\n`)
        return
      }
      fs.writeSync(fd, `[${new Date().toISOString()}] ${redactHome(msg)}\n`)
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    /* trace 失败不影响插件功能 */
  }
}
trace(`=== 模块加载 (pid=${process.pid}) ===`)

/**
 * authFileTrace() 的首段是 auth.json 的**绝对路径**（含用户名，见
 * src/authfile.ts 的 readAuthFile → from）。公开插件的 trace 随时可能被贴进
 * issue，所以这里只留 basename：变成 `auth.json → [provider 列表]`。
 * 不去改 authfile.ts：那边本来是给本机人看的原始信息，脱敏放在调用点。
 */
function authFileTraceSafe(): string {
  const raw = authFileTrace()
  const i = raw.indexOf("→")
  if (i < 0) return path.basename(raw)
  return `${path.basename(raw.slice(0, i).trim())} ${raw.slice(i)}`
}

type SwitchOptions = {
  /** 白名单，空/缺省 = 全部启用。值是 adapter id 或展示名 */
  providers?: string[]
  /** 刷新间隔毫秒，默认 60000，下限 15000 */
  intervalMs?: number
  /** 面板标题前缀，默认按 provider 名自动生成 */
  title?: string
}

function readOptions(raw: Record<string, unknown> | undefined): SwitchOptions {
  const num = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) ? v : undefined
  const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined)
  const list = (v: unknown): string[] | undefined =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined
  return { providers: list(raw?.providers), intervalMs: num(raw?.intervalMs), title: str(raw?.title) }
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
}

/**
 * 合并两个凭证来源：宿主 provider 列表（权威，能拿到 baseURL）+ auth.json 兜底。
 *
 * v2.0.21 实测宿主没有 api.state，`api.state?.provider` 恒为 undefined，第一个来源通常是空的；
 * auth.json 那条路才是实际生效的。合并时宿主条目优先（同一个 id 保留带 baseURL 的那份），
 * 因为 baseURL 能区分 coding 端点与 paas 端点，auth.json 只有一把 key。
 * 必须在调用时惰性读取，且宿主不打印 setup 内的异常栈，所以只记 getter 不在 setup 阶段取值。
 */
function hostProviders(api: TuiPluginApi): () => ProviderLike[] {
  return () => {
    const list = (api as { state?: { provider?: readonly unknown[] } }).state?.provider
    const fromHost: ProviderLike[] = Array.isArray(list)
      ? list.map((p: unknown): ProviderLike => {
          const rec = asRecord(p)
          const options = asRecord(rec?.options)
          const id = rec?.id
          const name = rec?.name
          const baseURL = options?.baseURL
          const apiKey = options?.apiKey
          return {
            id: typeof id === "string" ? id : undefined,
            name: typeof name === "string" ? name : undefined,
            baseURL: typeof baseURL === "string" ? baseURL : undefined,
            apiKey: typeof apiKey === "string" ? apiKey : undefined,
          }
        })
      : []

    const merged: ProviderLike[] = [...fromHost]
    for (const entry of authFileProviders()) {
      const existing = merged.find((p) => p.id === entry.id)
      if (!existing) merged.push(entry)
      else if (!existing.apiKey) existing.apiKey = entry.apiKey
    }
    // 配置源只补 magpie 条目（oracle 评审 P1-7）：配置里的五家 baseURL（如 minimax 的
    // minimax.cn）会改变厂商 adapter 的端点选择——验收判据要求「magpie 未配置时五家行为不变」，
    // 所以五家继续走 auth.json/credential 的 key + 各自默认 origin。magpie 的 baseURL+apiKey
    // 只在配置里（auth.json/credential 实测没有），models 映射由 opencode-config 的伴随缓存
    // 全量提供，不依赖这里的条目。
    for (const entry of configProviders()) {
      if (!isMagpieEntry(entry)) continue
      const { models: _models, ...like } = entry
      void _models
      const existing = merged.find((p) => p.id === like.id)
      if (!existing) merged.push(like)
      else {
        if (!existing.apiKey && like.apiKey) existing.apiKey = like.apiKey
        if (!existing.baseURL && like.baseURL) existing.baseURL = like.baseURL
      }
    }
    return merged
  }
}

/**
 * 槽位注册：宿主有两代 API 并存，运行时特性探测。
 * 新代（宿主 v2.0.21 实际实现，类型包尚未收录）：api.ui.slot({prepend, render})
 * 旧代（1.15.10 类型包里有）：api.slots.register({order, slots})
 * 槽名也不同：sidebar.content（点）vs sidebar_content（下划线）。
 * 写死任何一代都会在另一代上静默不渲染，故两条都探测。
 */
function registerSidebarSlot(
  api: TuiPluginApi,
  render: () => unknown,
): { ok: boolean; dispose?: () => void } {
  try {
    const modern = (api.ui as { slot?: (cfg: Record<string, unknown>) => (() => void) | void } | undefined)
      ?.slot
    if (typeof modern === "function") {
      trace("注册：走新代 api.ui.slot，槽名 sidebar.content")
      const off = modern.call(api.ui, { prepend: "sidebar.content", render })
      return { ok: true, dispose: typeof off === "function" ? off : undefined }
    }
    trace(`注册：新代 api.ui.slot 不存在（api.ui=${api.ui === undefined ? "undefined" : typeof api.ui}）`)
    const register = api.slots?.register
    if (typeof register !== "function") {
      trace("注册失败：api.ui.slot 与 api.slots.register 都不存在")
      return { ok: false }
    }
    // 旧代 register 返回 string 句柄（插件 id），不是 disposer，故无可清理对象
    trace("注册：走旧代 api.slots.register，槽名 sidebar_content")
    register.call(api.slots, {
      order: 40,
      slots: { sidebar_content: render },
    } as unknown as Parameters<typeof register>[0])
    return { ok: true }
  } catch (e) {
    trace(`注册抛异常: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`)
    return { ok: false }
  }
}

/**
 * 注册 `/quota-refresh`：两代命令 API 特性探测。
 * 新代 keymap.layer（宿主实现，类型包未收录）/ 旧代 command.register（已 deprecated 但类型里有）。
 * 两条都不可用时静默跳过——面板仍会按 interval 自动刷新。
 */
function registerRefreshCommand(api: TuiPluginApi, refresh: () => void): () => void {
  const layer = (api.keymap as { layer?: (fn: () => unknown) => unknown }).layer
  if (typeof layer === "function") {
    // 实测 v2.0.22 keymap provider 从插件的响应式 owner **永远够不到**：setup 阶段抛
    // `Keymap.Provider is missing`，8s 后直调同样抛，塞进全新 createRoot 里也抛——
    // Solid 的 context 是按 owner 链向上找的，插件闭包里没有 Keymap 祖先，重试/重建
    // owner 都无解（重试机制试过并已撤）。/quota-refresh 在 2.0.22 上因此注册不上，
    // 60s 自动刷新是唯一刷新路径。命令只在旧宿主上生效，失败静默降级。
    try {
      const off = layer.call(api.keymap, () => ({
        mode: "global",
        commands: [
          {
            id: "quota-switch.refresh",
            title: "Quota: 立即刷新",
            description: "立即重新拉取当前 provider 的套餐用量",
            group: "Quota",
            palette: true,
            slash: { name: "quota-refresh" },
            run: refresh,
          },
        ],
      }))
      trace("命令注册成功：/quota-refresh")
      return typeof off === "function" ? (off as () => void) : () => {}
    } catch (e) {
      trace(`keymap.layer 抛异常，降级（不影响自动刷新）: ${e instanceof Error ? e.message : String(e)}`)
      return () => {}
    }
  }
  const register = api.command?.register
  if (typeof register !== "function") return () => {}
  try {
    return register.call(api.command, () => [
      {
        title: "立即刷新套餐用量",
        value: "quota-refresh",
        description: "立即重新拉取当前 provider 的套餐用量",
        category: "Quota",
        slash: { name: "quota-refresh" },
        onSelect: refresh,
      },
    ])
  } catch (e) {
    trace(`command.register 抛异常，降级: ${e instanceof Error ? e.message : String(e)}`)
    return () => {}
  }
}

/** 渲染器未就绪时上游会漏注册，轮询到就绪为止，1.5s 兜底（沿用上游实测做法） */
function whenRendererReady(api: TuiPluginApi, run: () => void): () => void {
  if (api.renderer?.isRunning) {
    run()
    return () => {}
  }
  const poll = setInterval(() => {
    if (api.renderer?.isRunning) {
      clearInterval(poll)
      clearTimeout(fallback)
      run()
    }
  }, 50)
  const fallback = setTimeout(() => {
    clearInterval(poll)
    run()
  }, 1500)
  return () => {
    clearInterval(poll)
    clearTimeout(fallback)
  }
}

const tui: TuiPlugin = async (api, options) => {
 try {
  trace(`setup 开始 renderer=${String(api.renderer?.isRunning)}`)
  // 排障用：把宿主实际给了什么打出来。setup 阶段 api.state 为 undefined，
  // 与类型声明（api.state: TuiState）不符，故不能假设字段一定存在。
  trace(`api 成员: ${Object.keys(api as unknown as Record<string, unknown>).join(",")}`)
  trace(
    `api 子成员: ui=[${Object.keys((api.ui ?? {}) as Record<string, unknown>).join(",")}] ` +
      `slots=[${Object.keys((api.slots ?? {}) as Record<string, unknown>).join(",")}]`,
  )
  // 逐个探测未知成员的形状：真实运行时与 1.15.10 类型声明不一致，只能实测
  for (const key of ["data", "options", "keymap", "client", "storage", "model"] as const) {
    const v = (api as unknown as Record<string, unknown>)[key]
    const kind = v === null ? "null" : Array.isArray(v) ? `array(${v.length})` : typeof v
    const sub =
      v !== null && typeof v === "object"
        ? `[${Object.keys(v as Record<string, unknown>).slice(0, 20).join(",")}]`
        : ""
    trace(`  api.${key} = ${kind}${sub}`)
  }
  const opts = readOptions(options as Record<string, unknown> | undefined)
  const intervalMs = Math.max(15_000, opts.intervalMs ?? 60_000)
  // 惰性读取：setup 阶段 api.state 还是 undefined，不能在这里取值
  const getProviders = hostProviders(api)
  const allowed = opts.providers
  const candidates = (): ReturnType<typeof availableAdapters> =>
    availableAdapters(getProviders()).filter(
      (a) => !allowed || allowed.length === 0 || allowed.some((n) => n === a.id || n === a.label),
    )

  const [snapshot, setSnapshot] = createSignal<QuotaSnapshot | null>(null)
  const [title, setTitle] = createSignal(opts.title ?? "套餐用量")

  // ---------------------------------------------------------------- 活跃 provider
  // v2.0.21 没有 api.state，且当时槽位 render 回调读不到 session（2.0.22 实测传
  // camelCase sessionID，render 里已适配），所以活跃 provider 仍主要靠探测宿主模型状态。
  // 探测是异步的，结果缓存在 detectedProviderID 里供同步的 activeAdapter 读。
  let detectedProviderID: string | undefined
  /**
   * 第 1 层探测顺带拿到的 modelID（如 tier-fast / group/tier-fast）：
   * magpie 的路由 join（concurrency.model === "group/<modelID>"）要用。
   * 只有 ui.model 层可靠，其余层不写这个字段。
   */
  let detectedModelID: string | undefined
  /** 主会话的 subagent 子会话 id（近 15 分钟、updated 降序）；模型由面板 join activeSessions */
  let detectedSubModels: Array<{ id: string; updated: number }> = []
  /**
   * magpie 路由观测（kv 持久化，跨重启）：模型组 → { provider, lastSeen }。
   * concurrency.active[] 只在请求在途的几秒里有数据——重启后内存观测清空，
   * 空闲时面板就只剩「tier-fast」孤行（真机截图 2026-11-30 的教训）。
   * 路由组配置是稳定的，几小时前的观测依然准确；>7 天的观测视为过期丢弃。
   */
  const magpieGroupSeen = new Map<string, { provider: string; lastSeen: number }>()
  /** 当前模型的持久化上次路由 provider（routeHint 与 FetchCtx.hintProvider 共用） */
  function magpieHintProvider(): string | undefined {
    if (!detectedModelID) return undefined
    const group = detectedModelID.startsWith("group/") ? detectedModelID : `group/${detectedModelID}`
    return magpieGroupSeen.get(group)?.provider ?? magpieGroupSeen.get(detectedModelID)?.provider
  }
  const MAGPIE_SEEN_FILE = path.join(os.homedir(), ".local", "state", "opencode", "quota-switch-magpie.json")
  let magpieSeenDirty = false
  /** 观测落盘（0600，只含 组→厂商名 不含 key；沿用 trace 文件的同款纪律） */
  function persistMagpieSeen(): void {
    magpieSeenDirty = true
  }
  function flushMagpieSeen(): void {
    if (!magpieSeenDirty) return
    try {
      fs.mkdirSync(path.dirname(MAGPIE_SEEN_FILE), { recursive: true })
      try {
        fs.chmodSync(MAGPIE_SEEN_FILE, 0o600)
      } catch {
        /* 首次创建时下面 open 用 0600 */
      }
      const obj: Record<string, { provider: string; lastSeen: number }> = {}
      for (const [group, v] of magpieGroupSeen) obj[group] = v
      const tmp = `${MAGPIE_SEEN_FILE}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 })
      fs.renameSync(tmp, MAGPIE_SEEN_FILE)
      magpieSeenDirty = false
    } catch {
      /* 写失败不影响功能：下次更新再试 */
    }
  }
  function loadMagpieSeen(): void {
    try {
      if (!fs.existsSync(MAGPIE_SEEN_FILE)) return
      const raw = JSON.parse(fs.readFileSync(MAGPIE_SEEN_FILE, "utf8")) as Record<string, { provider: string; lastSeen: number }>
      const cutoff = Date.now() - 7 * 86_400_000
      for (const [group, v] of Object.entries(raw ?? {})) {
        if (v && typeof v.provider === "string" && typeof v.lastSeen === "number" && v.lastSeen > cutoff) {
          magpieGroupSeen.set(group, v)
        }
      }
      trace(`magpie 路由观测(文件恢复): ${[...magpieGroupSeen.keys()].join(",") || "(无)"}`)
    } catch {
      /* 坏文件当没有 */
    }
  }
  loadMagpieSeen()
  /**
   * 探测到了、但本插件不支持的 providerID（如 Claude 的 anthropic）。
   * 与 detectedProviderID 是两回事：detected 是「上次探到的、支持的那个」，
   * 这个是「当前模型查不了」—— 面板要保持上一次的 provider 数据不动，
   * 启动时就没有「上一次」可保持，才用它显示中性提示。
   */
  let unsupportedProviderID: string | undefined
  /**
   * 宿主当前会话 id（槽位 render props 传进来的 sessionID，2.0.22 起是 camelCase）。
   * 探测活跃 provider 时按它精确匹配会话 —— 会话条目里的 model 是「该会话最后用过的
   * 模型」，靠时间排序猜不出「是哪个会话」（实测 11:33 被两条 deepseek 探针会话带偏）。
   * ⚠️ 必须声明在 refreshActiveProvider 之前：whenRendererReady 在 renderer 已就绪时
   * 会**同步**调 run() → load(true) → refreshActiveProvider()，那时若还在 let 的
   * 暂时性死区里，读它直接抛 ReferenceError（首轮探测被 try/catch 吞掉，白探一轮）。
   */
  let currentSessionID: string | undefined
  /** 是否曾经成功探测到过活跃 provider。false 时面板显示「探测中…」而不是拿 GLM 冒充 */
  let hasDetected = false
  let probeInFlight = false
  async function refreshActiveProvider(): Promise<void> {
    if (probeInFlight) return
    probeInFlight = true
    try {
      // 白名单 = 本插件实际拿得到凭证的 opencode providerID（如 minimax-cn-coding-plan），
      // 探测结果必须落在这个集合内才采信，否则 api.data.session.status() 的 "idle" 之类会被当 provider
      const known = getProviders()
        .map((p) => p.id)
        .filter((x): x is string => typeof x === "string" && x !== "")
      // 带上当前会话 id：宿主已经告诉我们「是哪个会话」，不必再靠时间排序猜
      const r = await detectActiveProvider(api, { sessionID: currentSessionID, known })
      r.notes.forEach((n) => trace(`  探测: ${n}`))
      // modelID 只在 provider 被采纳时跟随更新（评审 P1-4）：
      // 探测到不支持的 provider（如 Claude）时保留旧值，否则 magpie 路由行会显示
      // `<claude model> · zcode` 这种两条管道时钟错位的组合。
      if (r.modelID !== undefined && !unsupportedProviderID) detectedModelID = r.modelID
      if (r.subModels !== undefined && !unsupportedProviderID) detectedSubModels = r.subModels
      // 探测失败时保留上一次成功的值。之前这里无条件覆盖成 undefined，
      // activeAdapter() 于是回落到 candidates[0]（GLM），面板每 3s 闪一次。
      if (r.providerID === undefined) {
        trace(`探测未命中，沿用上次结果 ${detectedProviderID ?? "(无，仍显示默认)"}`)
        return
      }
      // 探测到的 provider 本插件**不支持**（如 Claude），或用户用 providers 白名单把它排除了：
      // 两者都按「不支持」处理 —— 不覆盖上一次的结果，面板保持上一次的 provider 数据不动。
      // 覆盖成它会让 activeAdapter() 找不到 adapter、回落到候选列表首个（GLM），
      // 拿 GLM 的额度冒充当前模型 —— 正是「面板显示的不是我用的模型」那类问题。
      // 白名单这一条要单独判：candidates() 还叠了「adapter 有可用凭证」的过滤，
      // 那一条不改（探测到的 provider 一定有凭证，否则它不会出现在会话的 model 里）。
      const adapter = adapterForProviderId(r.providerID)
      const excludedByWhitelist =
        adapter !== undefined &&
        allowed !== undefined &&
        allowed.length > 0 &&
        !allowed.some((n) => n === adapter.id || n === adapter.label)
      if (!isSupportedProviderID(r.providerID) || excludedByWhitelist) {
        const why = adapter === undefined ? "本插件不支持" : "被 providers 白名单排除"
        if (unsupportedProviderID !== r.providerID) {
          trace(`探测到${why}的 provider ${r.providerID}，保持上次结果 ${detectedProviderID ?? "(无)"}`)
        }
        unsupportedProviderID = r.providerID
        return
      }
      // 支持的 provider：清掉「不支持」的记录，正常覆盖
      unsupportedProviderID = undefined
      if (r.providerID !== detectedProviderID) {
        trace(`活跃 provider: ${detectedProviderID ?? "(无)"} → ${r.providerID}`)
        detectedProviderID = r.providerID
        hasDetected = true
      }
    } catch (e) {
      trace(`探测活跃 provider 抛异常: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`)
    } finally {
      probeInFlight = false
    }
  }

  function activeAdapter() {
    const list = candidates()
    const byId = detectedProviderID ? adapterForProviderId(detectedProviderID) : undefined
    if (byId && list.includes(byId)) return byId
    // ⚠️ 这里的 `if (byId) return byId` 只兜「adapter 存在但当前没有凭证」的情况，
    // **不是**白名单的漏网之处：providers 白名单的拦截在 refreshActiveProvider 里做 ——
    // 白名单外的 provider 根本不会被写进 detectedProviderID（按「不支持」处理掉了）。
    // 在这里回落 candidates[0] 就等于拿别的 provider 的额度冒充当前模型。
    if (byId) return byId
    return list[0]
  }

  /** 面板标题：`${provider} Quota`，与参考实现 opencode-glm-vistatus 的 `GLM Quota v1.5.0` 对齐 */
  function panelTitle(): string {
    // 还没探测到活跃 provider 时不写死 GLM 的名字，否则标题先于数据误导。
    // 启动时当前模型就不支持（如一上来就在 Claude 上）也走这条：此时既没有
    // 可显示的 provider 名，也没有数据可显示，写「套餐 Quota」最中性。
    if (!hasDetected) return "套餐 Quota"
    return `${activeAdapter()?.label ?? "套餐"} Quota`
  }

  let lastFetch = 0
  let inFlight = false
  let retryCount = 0
  /**
   * 请求序号：切 provider 时，旧 provider 的慢响应可能后到，把新结果盖掉——
   * 用户看到的是「标题已经切到新 provider，内容还是上一家的额度」。
   * 做法是**在 await 之前领号**（而不是之后 ++），回来时号不是最新的就丢弃。
   */
  let fetchSeq = 0
  /** dispose 之后不再重排重试、不再触发新的一轮 load */
  let stopped = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined

  /** 探测活跃 provider 是异步的，首次可能扑空，阶梯重试几次 */
  function scheduleRetry(): void {
    if (stopped) return
    if (retryCount >= 6) return
    const delay = Math.min(4000, 300 * 2 ** retryCount)
    retryCount += 1
    // 句柄必须留着：dispose 要能 clearTimeout，否则插件卸载后这一轮还会
    // 跑起来 load(true) 并再排下一轮，dispose 之后仍然在打接口
    if (retryTimer !== undefined) clearTimeout(retryTimer)
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      if (stopped) return
      void load(true)
    }, delay)
  }

  /**
   * @returns true = 本轮真的跑了（或主动渲染了探测中状态）；false = 被跳过。
   *         调用方（watchTimer）靠这个返回值判断要不要补一次，否则「已有请求
   *         在飞 → 直接丢弃」会把 provider 切换整个吞掉：标题已经切成新
   *         provider，内容还停在上一家，正是 #2 要消灭的那个现象。
   * @param probed 调用方**已经探好**的活跃 provider（watchTimer 每 3s 探过一次）。
   *        传了就跳过 load 内部的 refreshActiveProvider()：切 provider 那一瞬间
   *        session.list() 会被打两遍，两次结果还可能打架，白花一次往返。
   *        注意值本身不覆盖 detectedProviderID —— refreshActiveProvider() 已经
   *        写进去了，这里只是复用，不重复写。
   */
  async function load(force: boolean, probed?: { providerID: string | undefined }): Promise<boolean> {
    const now = Date.now()
    if (!force && now - lastFetch < intervalMs - 1000) return false
    if (inFlight) {
      trace("load：已有请求在飞，本次跳过")
      return false
    }
    // ⚠️ 必须在第一个 await 之前置位。原来它夹在 `await refreshActiveProvider()`
    // 后面，守卫窗口正好落在最需要的 await 期间：watchTimer 判定 provider 变化
    // → load(true) 的探测还没返回，session.idle 触发的 load(true) 就一起冲进来了。
    inFlight = true
    try {
      if (probed) {
        trace(`load：复用调用方已探结果 provider=${probed.providerID ?? "(未命中)"}`)
      } else {
        // 每轮取数前先重新探测一次活跃 provider：用户切模型/切会话后能自动跟上
        await refreshActiveProvider()
      }
      // 当前模型不在本插件支持范围（如 Claude）：这不是查询失败，是「查不了这个 provider」。
      // 有上一次的 provider 数据 → 保持不动、不发厂商请求；没有 → 显示中性提示。
      // ⚠️ 这一段必须排在下面的 !hasDetected 之前：启动就不支持时 hasDetected 也是 false，
      // 先走 !hasDetected 只会显示「探测中…」，中性提示永远轮不到。
      if (unsupportedProviderID) {
        if (hasDetected) {
          trace(
            `load：当前模型 ${unsupportedProviderID} 不支持，保持上次的 provider 数据不动（不发厂商请求）`,
          )
          return true
        }
        trace(`load：当前模型 ${unsupportedProviderID} 不支持，显示中性提示`)
        setSnapshot({
          provider: unsupportedProviderID,
          ok: false,
          error: "",
          unsupported: unsupportedProviderID,
          fetchedAt: now,
        })
        // 排一轮重试：用户随时可能切回支持的模型，重试能让面板第一时间跟上
        scheduleRetry()
        return true
      }
      // 还没探测到过活跃 provider：什么都不取，只显示「探测中…」。
      // 否则 activeAdapter() 会回落到候选列表首个（GLM），把 GLM 的数据
      // 冒充成当前 provider 显示——启动头几秒会闪一次 GLM。
      if (!hasDetected) {
        trace("load：活跃 provider 尚未探测到，显示探测中")
        setSnapshot({ provider: "", ok: false, error: "", detecting: true, fetchedAt: now })
        scheduleRetry()
        return true
      }
      const adapter = activeAdapter()
      if (!adapter) {
        trace(`load：未找到可用 adapter（第 ${retryCount} 次，将重试）`)
        setSnapshot({ provider: "—", ok: false, error: "未找到可用的套餐 provider", fetchedAt: now })
        scheduleRetry()
        return true
      }
      retryCount = 0
      lastFetch = now
      const mySeq = ++fetchSeq
      try {
        const quota = await fetchQuota(adapter, getProviders(), { modelID: detectedModelID, sessionID: currentSessionID, hintProvider: magpieHintProvider() })
        // 过期响应直接丢：晚到的旧 provider 数据会盖掉新的，用户看到串台。
        // 对调用方来说这算「跑过了」——已经有更新的请求在途，不用补。
        if (mySeq !== fetchSeq) {
          trace(`丢弃过期响应 provider=${adapter.label} seq=${mySeq}/${fetchSeq}`)
          return true
        }
        trace(`load 成功 provider=${adapter.label} windows=${quota.windows.length} extras=${quota.extras.length}`)
        setTitle(panelTitle())
        setSnapshot({ provider: adapter.label, ok: true, quota, fetchedAt: now })
        // magpie：记录全部在途组观测（parser 已解析 activeGroups，键=网关模型 id，
        // 与 panel 的 m.route.group 同形——评审 P1-3 的键形不一致已由此修正）
        const mag = (quota as { magpie?: MagpieSnapshot }).magpie
        if (mag) {
          for (const g of mag.activeGroups) magpieGroupSeen.set(g.group, { provider: g.provider, lastSeen: Date.now() })
          persistMagpieSeen()
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        // 失败路径同样要过序号：旧 provider 的报错不该盖掉新 provider 的成功结果
        if (mySeq !== fetchSeq) {
          trace(`丢弃过期失败 provider=${adapter.label} seq=${mySeq}/${fetchSeq} err=${msg}`)
          return true
        }
        // magpie 失败降级（design D11 / 评审 P1-1）：上次快照还是 magpie 时保留旧数据，
        // 只置 stale 标记——列表型面板被错误态整块覆盖、23 账号全部消失是倒退。
        const lastQuota = (snapshot() as QuotaSnapshot | null)?.quota
        const lastMagpie = lastQuota as { magpie?: unknown } | undefined
        if (adapter.id === "magpie" && lastQuota && lastMagpie?.magpie) {
          trace(`load 失败(保留上次 magpie 快照) provider=${adapter.label} err=${msg}`)
          setSnapshot({ provider: adapter.label, ok: true, quota: lastQuota, fetchedAt: now, stale: true, error: msg })
          return true
        }
        trace(`load 失败 provider=${adapter.label} err=${msg}`)
        setSnapshot({
          provider: adapter.label,
          ok: false,
          error: msg,
          fetchedAt: now,
        })
      }
      return true
    } finally {
      inFlight = false
    }
  }

  // 槽位 props 里的 sessionID 决定「当前 provider」（值存在 currentSessionID 里），
  // 由宿主在切换会话时重新调用 render
  const kv = resolveKV(api)
  let renderCount = 0
  const render = (slotProps?: unknown): unknown => {
    renderCount += 1
    const props = asRecord(slotProps)
    // 宿主 2.0.22 实测传的是 camelCase `sessionID`；snake_case `session_id` 留作旧版兜底。
    // 之前只读 session_id，恒为 undefined，next 永远回落到旧值，「切会话→重载」分支从不触发。
    const next =
      typeof props?.sessionID === "string"
        ? props.sessionID
        : typeof props?.session_id === "string"
          ? props.session_id
          : currentSessionID
    // 每次 render 都打一行带计数的 trace：宿主到底调了几次 render，日志要能对上。
    trace(`render #${renderCount} session=${next ?? "(none)"}`)
    if (next !== currentSessionID) {
      currentSessionID = next
      setTitle(panelTitle())
      // 切会话时靠这条链路让面板跟着切：sessionID 变了 → 重新探测 → 重新取数
      void load(true)
    }
    // 必须在宿主的响应式 owner 内实例化；直接调 QuotaPanel({...}) 不建 owner，组件不渲染（实测踩过）。
    // ⚠️ 每次 render 都必须**新建**实例，不能缓存：宿主卸载侧栏时会 dispose 挂载树，
    // 缓存的组件实例随之变成死树，重挂时递回去的就是尸体——面板永久消失（#? 实测：
    // render #1 创建后可见，折叠→展开 render #2 复用缓存后面板再不出现）。
    // 旧注释拿 opencode-glm-vistatus 的 `if (!card) card = new QuotaCard(...)` 类比缓存，
    // 那是命令式对象、自己持有可重挂的节点，不适用 Solid 组件——类比不成立，注释已删。
    // 不会泄漏 interval：panel.tsx 的 onCleanup 会在宿主 dispose 时清掉 tickTimer/kvPollTimer。
    // 宿主把每个 slot claim 都包在 ErrorBoundary(wK) 里：render 一旦抛异常，宿主
    // 吞掉、弹一个转瞬即逝的 "Plugin crashed" toast、然后给该槽渲染 null——症状就是
    // 「面板凭空消失、旁边 Context/MCP 毫发无伤」。宿主不打印异常栈，所以这里自己兜住
    // 并写 trace，否则一旦在重建侧栏的路径上抛错，现场永远查不出来。
    try {
      return createComponent(QuotaPanel, {
        snapshot,
        title,
        theme: api.theme,
        kv,
        routeModelID: () => detectedModelID,
        subModels: () => detectedSubModels,
        routeHint: () => {
          if (!detectedModelID) return undefined
          const group = detectedModelID.startsWith("group/") ? detectedModelID : `group/${detectedModelID}`
          const hit = magpieGroupSeen.get(group) ?? magpieGroupSeen.get(detectedModelID)
          return hit ? { provider: hit.provider, lastSeen: hit.lastSeen } : undefined
        },
      })
    } catch (err) {
      trace(`render #${renderCount} THREW: ${err instanceof Error ? err.stack ?? err.message : String(err)}`)
      // 重新抛出，交给宿主 ErrorBoundary（保持既有降级语义），但 trace 已留下证据。
      throw err
    }
  }

  const stopReady = whenRendererReady(api, () => {
    const { ok, dispose } = registerSidebarSlot(api, render)
    if (!ok) {
      guard("toast", () => api.ui.toast({ variant: "error", message: "quota-switch: 未能注册 sidebar 插槽" }))
    } else if (dispose) {
      guard("onDispose(dispose)", () => api.lifecycle.onDispose(dispose))
    }
    guard("setTitle", () => setTitle(panelTitle()))
    void load(true)
  })

  // /quota-refresh：直接强制绕过 interval 节流重取一次。
  // 这里**不需要**再 bump 什么刷新信号：面板读的是 snapshot signal，setSnapshot
  // 一改它自己就重算了。原来那条「信号 → panel 空转 effect」的链路已整条删除。
  const offRefresh = registerRefreshCommand(api, () => {
    void load(true)
  })

  // 消息更新 = 可能换 provider；空闲 = 一次问答结束，两个都要重新判定。
  // v2.0.21 实测没有 api.event，事件总线是 api.data.on（成员 on/listen/session/project/…）。
  trace(`准备注册，candidates=${candidates().map((c) => c.id).join(",") || "(无)"}`)
  trace(`凭证来源 ${authFileTraceSafe()} | ${configTrace()}`)
  trace(`合并后 provider 条目: ${getProviders().map((p) => `${p.id}${p.baseURL ? "(有baseURL)" : ""}`).join(",") || "(无)"}`)
  const dataNS = asRecord(asRecord(api)?.data)
  const dataOn = dataNS?.on as ((e: string, cb: () => void) => unknown) | undefined
  // magpie 路由观测的事件驱动补采（design D6 / T1.5）：在途请求只持续 3.5-43s，
  // 靠 60s 轮询去撞命中率只有 5%-70%。message.updated 在问答期间高频触发，
  // 节流 ≥5s 补采一次 /concurrency（677B），把「●」从碰运气变成发消息后几秒内点亮。
  let lastConcurrencyProbe = 0
  const probeConcurrency = (): void => {
    const nowMs = Date.now()
    if (nowMs - lastConcurrencyProbe < 5_000) return
    if (detectedProviderID !== "magpie") return
    lastConcurrencyProbe = nowMs
    void (async () => {
      try {
        const adapter = adapterForProviderId("magpie")
        if (!adapter) return
        const q = (await fetchQuota(adapter, getProviders(), { modelID: detectedModelID, sessionID: currentSessionID, hintProvider: magpieHintProvider() })) as {
          magpie?: { route?: { provider?: string; activeNow: boolean }; activeGroups?: Array<{ group: string; provider: string }> }
        }
        const mag = q.magpie
        if (!mag) return
        // 只更新路由/活跃组观测，额度窗口仍走 60s 主轮询（kept=1 缓存账本）
        for (const g of mag.activeGroups ?? []) {
          magpieGroupSeen.set(g.group, { provider: g.provider, lastSeen: Date.now() })
          persistMagpieSeen()
        }
        const cur = snapshot()
        const quota = cur?.quota as { magpie?: NonNullable<unknown> } | undefined
        if (quota?.magpie && cur) {
          const m = quota.magpie as { route?: { provider?: string; activeNow: boolean; observedAt: number }; activeGroups?: unknown }
          m.route = { provider: mag.route?.provider, activeNow: mag.route?.activeNow === true, observedAt: mag.route?.activeNow === true ? Date.now() : m.route?.observedAt ?? 0 }
          m.activeGroups = mag.activeGroups ?? []
          // 触发面板重渲染（snapshot 引用未变，靠 setSnapshot 换个壳）
          setSnapshot({ ...cur, fetchedAt: cur.fetchedAt })
        }
      } catch {
        // 补采失败静默：路由沿用上次，无 ●（design D11 同款语义）
      }
    })()
  }
  const offs = (
    guard("data.on", () =>
      typeof dataOn === "function"
        ? [
            dataOn.call(dataNS, "message.updated", () => {
              probeConcurrency()
              void load(false)
            }),
            dataOn.call(dataNS, "session.updated", () => void load(false)),
            dataOn.call(dataNS, "session.idle", () => void load(true)),
          ]
        : [],
    ) ?? []
  ).filter((off): off is () => void => typeof off === "function")

  const timer = setInterval(() => void load(false), intervalMs)

  // 切 provider 的响应要快：每 3s 只探不取，只有探到变化时才重新取数。
  // 60s 的取数节流保持不变，所以这个轮询几乎不产生额外请求。
  // 探到的结果直接透传给 load：否则 load 内部又会 refreshActiveProvider() 一遍，
  // 切 provider 那一瞬间 session.list() 白打两次。
  const watchTimer = setInterval(() => {
    flushMagpieSeen()
    void (async () => {
      if (stopped) return
      const before = detectedProviderID
      const beforeModel = detectedModelID
      // 记住刷新前是不是「不支持」状态：从 Claude 切回支持的 provider 时，
      // detectedProviderID 不会变（覆盖策略是保持上次结果），但面板该立刻恢复，
      // 所以把「从不支持切回支持」也算作一次变化。
      const wasUnsupported = unsupportedProviderID !== undefined
      await refreshActiveProvider()
      if (stopped) return
      // magpie 内切模型（tier-fast→tier-max）providerID 不变但 modelID 变：
      // 路由 join 键跟着变，也必须重取（评审 P1-4）
      const modelChanged = detectedModelID !== undefined && detectedModelID !== beforeModel
      if (detectedProviderID !== before || modelChanged || (wasUnsupported && !unsupportedProviderID)) {
        setTitle(panelTitle())
        // modelID 变化时让旧 provider 的在飞响应作废（同 provider 但路由键已不同）
        if (modelChanged) fetchSeq += 1
        // load 被跳过（慢请求在飞）的话这次切换就丢了，补一轮阶梯重试
        if (!load(true, { providerID: detectedProviderID })) {
          trace("watchTimer：本次 load 被跳过，排一轮重试")
          scheduleRetry()
        }
      }
    })()
  }, 3000)

  const dispose = (): void => {
    stopped = true
    if (retryTimer !== undefined) clearTimeout(retryTimer)
    clearInterval(timer)
    clearInterval(watchTimer)
    stopReady()
    offRefresh()
    offs.forEach((off) => off())
  }
  // v2.0.21 没有 api.lifecycle.onDispose（trace 实测 undefined），试几个可能的挂载点，挂不上就算了：
  // 泄漏的只是一个 setInterval，插件重载时会被宿主整体换掉。
  for (const [obj, path] of [
    [api, "api.lifecycle.onDispose"],
    [asRecord(api)?.app, "api.app.onDispose"],
    [asRecord(api)?.renderer, "api.renderer.onDispose"],
  ] as const) {
    const fn = (obj as Record<string, unknown> | undefined)?.onDispose
    if (typeof fn === "function") {
      guard(path, () => (fn as (cb: () => void) => void).call(obj, dispose))
      break
    }
  }
  trace(`setup 走完，未抛异常（offs=${offs.length} timer=${intervalMs}ms watch=3000ms）`)
  } catch (e) {
    // 宿主调用 setup 时若抛异常，外层不会打印栈，排障全靠这里。
    // 不再 re-throw：槽位已经注册成功，抛出去反而可能让宿主把整块 UI 拆掉。
    trace(`setup 抛异常（已吞掉，不影响已注册的槽位）: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`)
  }
}

/** setup 内任何一步失败都只记录、不中断——面板本体才是主线，附属能力一律降级 */
function guard<T>(label: string, fn: () => T): T | undefined {
  try {
    return fn()
  } catch (e) {
    trace(`${label} 抛异常，已跳过: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`)
    return undefined
  }
}

/**
 * 双格式导出，缺一不可：
 * - `tui`   → V1 宿主读这个字段
 * - `setup` → V2 宿主读这个字段
 * 只导出 `tui` 时，模块顶层代码会执行（看起来像加载成功），但入口函数永远
 * 不会被调用，插件静默无任何表现——实测踩过：trace 只写出一行「模块加载」。
 * 两个字段指向同一个函数体，避免两代行为分叉。
 */
export default { id: "quota-switch", tui, setup: tui }
