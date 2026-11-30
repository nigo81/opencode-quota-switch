// magpie 数据解析：网关归一化响应 → MagpieSnapshot。
// 纯函数、零网络、零依赖（规矩同 parsers/common.ts）。
//
// 数据来源（全部实测，样本见 test/fixtures/magpie/）：
//   GET /v1/magpie/quotas    → { data: [ { provider, name, plan?, user, windows: [...] } ] }
//   GET /v1/magpie/concurrency → { active: [ { model, provider, ... } ] }
//   GET /v1/magpie/limit     → { key, full, limited }
//
// 关键语义（oracle 实测结论，别凭直觉改）：
// - remaining 是剩余百分比，used + remaining === 100；面板全站是已用% 口径，
//   这里统一换算 usedPct = 100 - remaining 后 clamp。
// - 窗口分类按字段规则不按名字：Credits 多带 resetsAt；不重置的是
//   「Extra credits」（只有 runsOutAt、balance 占位）。名字相似不构成证据。
// - user 字段可能是邮箱/手机，本仓是公开插件，绝不进渲染输出——
//   判别符用稳定排序后的 #n 序号。

import { asRecord, toNum, timeToMs } from "../parsers/common.js"
import type { MagpieAccount, MagpieSnapshot, MagpieWindow, MagpieWindowFamily } from "../types.js"

// ---------------------------------------------------------------------------
// 短名表：24 列预算里 provider/窗口名必须压缩到 ≤8/≤5 列。
// 可被插件选项覆盖的部分走 magpieShortName 的参数化入口（T2 再接 options）。
// ---------------------------------------------------------------------------

const PROVIDER_SHORT: Record<string, string> = {
  zcode: "ZCode",
  workbuddy: "WBuddy",
  "workbuddy-ai": "WBuddyAI",
  minimaxcn: "MM-CN",
  "minimax-cn": "MM-CN",
  "minimax-code": "MM-Code",
  "opencode-zen-free": "ZenFree",
  raccoon: "小浣熊",
  "trae-cn": "Trae",
  doubaowork: "豆包",
  codearts: "CArts",
  "cloudflare-workers-ai": "CF",
  marvis: "Marvis",
  "autoclaw-cn": "AutoClaw",
  "agnes-code": "Agnes",
  qwenwork: "Qwen",
  zhipu: "Zhipu",
}

type WindowShortRule = [RegExp, string, MagpieWindow["cycle"]]

const WINDOW_SHORT: WindowShortRule[] = [
  // 周期直出（designer 定稿 §三：cycle 与短名同处赋值；短名硬上限 4 列）
  [/^5\s*hours?$/i, "5h", "short"],
  [/^4\s*hours?$/i, "4h", "short"],
  [/^1\s*hours?$/i, "1h", "short"],
  [/^\d+\s*hours?$/i, "小时", "short"],
  [/^weekly$/i, "周", "short"],
  [/^7\s*days?$/i, "7d", "short"],
  [/^daily\s*pool$/i, "日池", "short"],
  // 类型词（积分池）
  [/^credits?$/i, "积分", "pool"],
  [/^total\s*credits?$/i, "合计", "pool"],
  [/^总积分$/, "合计", "pool"],
  [/^extra\s*credits?$/i, "赠额", "pool"],
  [/^额度/, "额度", "pool"],
  [/^积分/, "积分", "pool"],
  [/^视频/i, "视频", "pool"],
  [/令牌/, "令牌", "pool"],
  // 长周期窗口（真机截图 2026-11-28：GLM Trial 月窗 → 试用；MCP 月窗 → MCP）
  [/^GLM-.*Trial/i, "试用", "long"],
  [/^MCP/i, "MCP", "long"],
  [/^Neurons?/i, "令牌", "pool"],
  [/^Token/i, "令牌", "pool"],
]
export function magpieProviderShort(provider: string): string {
  return PROVIDER_SHORT[provider] ?? provider
}

/**
 * 窗口短名兜底（designer 重设计 §五）：映射不到就按周期语义泛化，**永不渲染 `…` 截断**
 * ——「GLM-…」剩 1 个有效字符等于零信息。短名硬上限 4 列，默认视图与 L3 共用。
 */
/** 窗口短名 + 周期分类一起出（映射不到走泛化链，永不 `…` 截断） */
export function magpieWindowInfo(name: string): { label: string; cycle: MagpieWindow["cycle"] } {
  const t = name.trim()
  for (const [re, label, cycle] of WINDOW_SHORT) if (re.test(t)) return { label, cycle }
  // 泛化链（cycle 跟着走，映射不到的名字不会掉错视图）
  if (/月/i.test(t)) return { label: "月窗", cycle: "long" }
  if (/周|week/i.test(t)) return { label: "周", cycle: "short" }
  if (/日|day/i.test(t)) return { label: "日池", cycle: "short" }
  if (/时|hour/i.test(t)) return { label: "小时", cycle: "short" }
  return { label: "额度", cycle: "pool" }
}

export function magpieWindowShort(name: string): string {
  return magpieWindowInfo(name).label
}

// ---------------------------------------------------------------------------
// 窗口分类：候选配额窗口的字段规则（design D5）
// ---------------------------------------------------------------------------

type RawWindow = Record<string, unknown>

/**
 * 是不是「有配额语义」的窗口。规则按字段，不按名字（映射门 T3.2 逐条断言）：
 * - text === true：纯文本说明，无数值语义
 * - balance 有值且无 limit：余额占位（如账户余额），不是配额窗口
 * - resetsAt / runsOutAt 都没有：无法重置也无法判紧急度的孤儿窗口
 */
export function isQuotaWindow(w: RawWindow): boolean {
  if (w["text"] === true) return false
  const balance = toNum(w["balance"])
  const limit = toNum(w["limit"])
  if (balance !== undefined && limit === undefined) return false
  if (timeToMs(w["resetsAt"]) === undefined && timeToMs(w["runsOutAt"]) === undefined) return false
  return true
}

/** 单窗口解析：已用% 换算 + 重置时刻 + 三态分类。返回 undefined = 排除。 */
export function parseMagpieWindow(raw: RawWindow): MagpieWindow | undefined {
  if (!isQuotaWindow(raw)) return undefined
  const remaining = toNum(raw["remaining"])
  const used = toNum(raw["used"])
  // 正常窗口至少有 remaining 或 used 其一；都没有就没有百分比语义
  let usedPct: number
  if (remaining !== undefined) usedPct = 100 - remaining
  else if (used !== undefined) usedPct = used
  else return undefined
  usedPct = Math.max(0, Math.min(100, usedPct))

  const resetMs = timeToMs(raw["resetsAt"])
  const runsOutMs = timeToMs(raw["runsOutAt"])
  const resetKind: MagpieWindow["resetKind"] =
    resetMs !== undefined ? "window" : runsOutMs !== undefined ? "credits-forever" : "unknown"

  const winName = typeof raw["name"] === "string" ? raw["name"] : "?"
  const { label, cycle } = magpieWindowInfo(winName)
  // 积分池 refine：带 resetsAt 的基础积分（如 workbuddy Credits，每日刷新）语义上是
  // 短周期窗口——100% 只代表「今晚 24 点前基础分用完」，该进默认视图如实显示；
  // 赠额（runsOutAt）/合计保持 pool 不动
  const resetMs0 = timeToMs(raw["resetsAt"])
  const effCycle = label === "积分" && resetMs0 !== undefined ? "short" : cycle
  // Total 窗口（Total credits / 总积分 = 基础+赠额合计）：聚合主口径
  const isTotal = /^total\s+credits?$/i.test(winName) || winName.trim() === "总积分"
  return {
    name: winName,
    label,
    cycle: effCycle,
    ...(isTotal ? { total: true as const } : {}),
    usedNum: toNum(raw["amount"]),
    limitNum: toNum(raw["limit"]),
    usedPct,
    resetAt: resetMs ?? runsOutMs,
    resetKind,
  }
}

/** 主口径窗口（oracle 聚合定则）：有 Total 取 Total，否则最紧窗口。同时驱动默认视图/L3/池健康 */
export function magpiePrimaryWindow(a: { windows: MagpieWindow[] }): MagpieWindow | undefined {
  const total = a.windows.find((w) => w.total === true)
  return total ?? tightestWindow(a.windows)
}

/**
 * 同名窗口族聚合（跨账号 Σ remaining/Σ limit，只计入同时有 usedNum+limitNum 的账号）。
 * 无绝对量的族退化为算术平均已用%；倒计时只在族内 resetAt 全同时给出。
 */
export function magpieWindowFamilies(accounts: MagpieAccount[]): MagpieWindowFamily[] {
  type Acc = {
    name: string
    label: string
    cycle: MagpieWindowFamily["cycle"]
    total?: true
    n: number
    usedNum: number
    limitNum: number
    remainingNum: number
    pctSum: number
    pctN: number
    resets: Set<number>
    resetKind: MagpieWindowFamily["resetKind"]
  }
  const fams = new Map<string, Acc>()
  for (const a of accounts) {
    for (const w of a.windows) {
      const key = w.name
      let f = fams.get(key)
      if (!f) {
        f = {
          name: w.name,
          label: w.label,
          cycle: w.cycle,
          total: w.total,
          n: 0,
          usedNum: 0,
          limitNum: 0,
          remainingNum: 0,
          pctSum: 0,
          pctN: 0,
          resets: new Set<number>(),
          resetKind: w.resetKind,
        }
        fams.set(key, f)
      }
      if (w.usedNum !== undefined && w.limitNum !== undefined && w.limitNum > 0) {
        f.n += 1
        f.usedNum += w.usedNum
        f.limitNum += w.limitNum
        f.remainingNum += Math.max(0, w.limitNum - w.usedNum)
      }
      f.pctSum += w.usedPct
      f.pctN += 1
      if (w.resetAt !== undefined) f.resets.add(w.resetAt)
    }
  }
  return [...fams.values()].map((f) => ({
    name: f.name,
    label: f.label,
    counted: f.n,
    usedNum: f.n > 0 ? f.usedNum : undefined,
    limitNum: f.n > 0 ? f.limitNum : undefined,
    remainingNum: f.n > 0 ? f.remainingNum : undefined,
    usedPct:
      f.n > 0 && f.limitNum > 0
        ? Math.max(0, Math.min(100, (f.usedNum / f.limitNum) * 100))
        : f.pctN > 0
          ? f.pctSum / f.pctN
          : 0,
    resetAt: f.resets.size === 1 ? [...f.resets][0] : undefined,
    sameReset: f.resets.size <= 1,
    resetKind: f.resetKind,
    cycle: f.cycle,
    ...(f.total ? { total: true as const } : {}),
  }))
}

/** 账号的最紧窗口 = 已用% 最高者；并列时已知的重置时刻靠后者更糟（晚恢复）在前 */
export function tightestWindow(windows: MagpieWindow[]): MagpieWindow | undefined {
  if (windows.length === 0) return undefined
  return [...windows].sort((a, b) => {
    if (b.usedPct !== a.usedPct) return b.usedPct - a.usedPct
    const ra = a.resetAt ?? Number.POSITIVE_INFINITY
    const rb = b.resetAt ?? Number.POSITIVE_INFINITY
    return rb - ra
  })[0]
}

// ---------------------------------------------------------------------------
// 快照解析
// ---------------------------------------------------------------------------

function parseQuotas(payload: unknown): { accounts: MagpieAccount[]; noWindow: Array<{ provider: string; label: string }> } {
  const root = asRecord(payload)
  const data = root?.["data"]
  const accounts: MagpieAccount[] = []
  const noWindow: Array<{ provider: string; label: string }> = []
  if (!Array.isArray(data)) return { accounts, noWindow }

  // 同 provider 多账号按 user 稳定排序后编号（绝不渲染 user 原值）
  const seqByProvider = new Map<string, number>()

  // 先按 provider 分组，组内按 user 稳定排序，再编号
  type Entry = { rec: Record<string, unknown>; provider: string; user: string }
  const entries: Entry[] = []
  for (const item of data) {
    const rec = asRecord(item)
    if (!rec) continue
    const provider = typeof rec["provider"] === "string" ? rec["provider"] : "?"
    const user = typeof rec["user"] === "string" ? rec["user"] : ""
    entries.push({ rec, provider, user })
  }
  entries.sort((a, b) => a.provider.localeCompare(b.provider) || a.user.localeCompare(b.user))

  for (const { rec, provider } of entries) {
    const plan = typeof rec["plan"] === "string" && rec["plan"].trim() !== "" ? rec["plan"] : undefined
    const rawWindows = Array.isArray(rec["windows"]) ? rec["windows"] : []
    const windows: MagpieWindow[] = []
    for (const w of rawWindows) {
      const wr = asRecord(w)
      if (!wr) continue
      const parsed = parseMagpieWindow(wr)
      if (parsed) windows.push(parsed)
    }
    const short = magpieProviderShort(provider)
    const count = seqByProvider.get(provider) ?? 0
    seqByProvider.set(provider, count + 1)
    // 同 provider 多条（entries 已按 provider+user 排序，序号稳定）：#1 起全部编号。
    // 先全量数一遍：多账号才加后缀，单账号保持干净短名。
    const n = count + 1
    const total = entries.filter((e) => e.provider === provider).length
    const label = total > 1 ? `${short}#${n}` : short
    if (windows.length === 0) {
      noWindow.push({ provider, label: short })
      continue
    }
    accounts.push({ key: `${provider}#${n}`, provider, label, plan, windows })
  }
  return { accounts, noWindow }
}

/** 路由观测解析结果：当前组 + 全部在途组（活跃组行 D12 用） */
export type RouteInfo = {
  /** 当前模型组实际路由到的 provider（未观测为 undefined） */
  provider?: string
  /** 当前模型组的网关模型 id（如 "group/tier-fast"，解析后的 join 键） */
  group?: string
  /** 本次快照里当前组有在途请求 */
  activeNow: boolean
  /** 本次快照里全部有在途请求的组 → provider（多模型观测） */
  activeGroups: Array<{ group: string; provider: string }>
  /** 此刻全部在途请求（session 级） */
  activeSessions: Array<{ session: string; model: string; provider: string }>
  /** 路由到的上游模型名（route?session= 独有，如 zhipu/glm-5.3-flash） */
  servedModel?: string
}

/**
 * 路由观测解析。优先级（oracle 调查 2026-11-30）：
 * 1. route?session= 按会话精确（空闲也有值，done=false ⇒ activeNow），model 的 / 前段即 provider
 * 2. concurrency.active[] 组级观测（请求在途才有）
 */
export function parseRoute(
  concurrencyPayload: unknown,
  modelID: string | undefined,
  routePayload?: unknown,
): RouteInfo {
  const root = asRecord(concurrencyPayload)
  const active = root && Array.isArray(root["active"]) ? root["active"] : []
  const activeGroups: Array<{ group: string; provider: string }> = []
  const activeSessions: Array<{ session: string; model: string; provider: string }> = []
  for (const item of active) {
    const rec = asRecord(item)
    if (!rec) continue
    const m = typeof rec["model"] === "string" ? rec["model"] : ""
    const p = typeof rec["provider"] === "string" ? rec["provider"] : undefined
    const sid = typeof rec["session"] === "string" ? rec["session"] : undefined
    if (m === "" || !p) continue
    if (!activeGroups.some((g) => g.group === m && g.provider === p)) activeGroups.push({ group: m, provider: p })
    if (sid) activeSessions.push({ session: sid, model: m, provider: p })
  }
  const candidates = modelID ? new Set([`group/${modelID}`, modelID]) : undefined

  // 1) route?session=：按会话精确
  const routeRec = asRecord(asRecord(routePayload)?.["route"])
  if (routeRec) {
    const asked = typeof routeRec["asked"] === "string" ? routeRec["asked"] : undefined
    const model = typeof routeRec["model"] === "string" ? routeRec["model"] : undefined
    const done = routeRec["done"] === true
    const isMine = asked !== undefined && (!candidates || candidates.has(asked))
    if (isMine && model !== undefined && model !== "") {
      const slash = model.indexOf("/")
      return {
        provider: slash > 0 ? model.slice(0, slash) : undefined,
        group: asked,
        activeNow: !done,
        activeGroups,
        activeSessions,
        servedModel: model,
      }
    }
  }

  // 2) concurrency 组级
  if (!modelID || !candidates) return { activeNow: false, activeGroups, activeSessions }
  const mine = activeGroups.find((g) => candidates.has(g.group))
  return {
    provider: mine?.provider,
    group: mine?.group ?? [...candidates].find((c) => activeGroups.some((g) => g.group === c)),
    activeNow: mine !== undefined,
    activeGroups,
    activeSessions,
  }
}

/**
 * /quotas/history 合成账号窗口（coding plan key 如 zhipu：magpie 不把它标进 /quotas
 * 列表，但 history 端点有它的窗口采样）。取 lines[].last：left → 已用% 换算。
 * 响应形状：{ data: [ { provider, user, lines: [ { name, points[], last:{left,resetsAt} } ] } ] }
 */
export function parseQuotasHistory(payload: unknown, providerWanted?: string): {
  provider?: string
  windows: MagpieWindow[]
} {
  const root = asRecord(payload)
  const data = root && Array.isArray(root["data"]) ? root["data"] : []
  const entry = data.map(asRecord).find((r) => r && (providerWanted === undefined || r["provider"] === providerWanted))
  if (!entry) return { provider: undefined, windows: [] }
  const provider = typeof entry["provider"] === "string" ? entry["provider"] : undefined
  const lines = Array.isArray(entry["lines"]) ? entry["lines"] : []
  const windows: MagpieWindow[] = []
  for (const line of lines) {
    const rec = asRecord(line)
    if (!rec) continue
    const name = typeof rec["name"] === "string" ? rec["name"] : "?"
    // 优先 last；窗口刚重置后 last 为 null → 回退 points 末点（同形状）
    const last = asRecord(rec["last"]) ?? (() => {
      const pts = Array.isArray(rec["points"]) ? rec["points"] : []
      const lastPt = pts.length > 0 ? asRecord(pts[pts.length - 1]) : undefined
      return lastPt
    })()
    if (!last) continue
    const left = toNum(last["left"])
    if (left === undefined) continue
    const usedPct = Math.max(0, Math.min(100, 100 - left))
    const resetAt = timeToMs(last["resetsAt"])
    const { label, cycle } = magpieWindowInfo(name)
    windows.push({
      name,
      label,
      usedPct,
      resetAt,
      resetKind: resetAt !== undefined ? "window" : "unknown",
      cycle,
    })
  }
  return { provider, windows }
}

/**
 * 主入口：端点响应 → 面板快照。
 * @param input.routePayload GET /magpie/route?session= 的响应（可选，优先于 concurrency）
 * @param input.history GET /magpie/quotas/history?provider= 的响应（可选，
 *        仅当路由 provider 不在 accounts 列表时由 adapter 补发后传入）
 * @param input.historyProvider 发起 history 请求的 provider（合成账号的归属）
 */
export function parseMagpieSnapshot(input: {
  quotas: unknown
  concurrency?: unknown
  routePayload?: unknown
  limit?: unknown
  modelID?: string
  history?: unknown
  historyProvider?: string
  readAt: number
}): MagpieSnapshot {
  const { accounts, noWindow } = parseQuotas(input.quotas)

  const modelID = input.modelID
  const route = parseRoute(input.concurrency, modelID, input.routePayload)
  const observedAt = route.activeNow ? input.readAt : 0
  if (route.provider !== undefined) {
    for (const a of accounts) {
      if (a.provider === route.provider) a.active = true
    }
  }

  // history 合成：路由 provider 缺席账号列表（coding plan key 如 zhipu）时补一个账号
  if (input.historyProvider !== undefined && !accounts.some((a) => a.provider === input.historyProvider)) {
    const h = parseQuotasHistory(input.history, input.historyProvider)
    if (h.provider === input.historyProvider && h.windows.length > 0) {
      accounts.push({
        key: `${h.provider}#history`,
        provider: h.provider,
        label: magpieProviderShort(h.provider),
        windows: h.windows,
        source: "history",
        sampledAt: input.readAt,
      })
    }
  }

  const limitRec = asRecord(input.limit)
  const keyLimit =
    limitRec && typeof limitRec["key"] === "string"
      ? { key: limitRec["key"], limited: limitRec["limited"] === true }
      : undefined

  // 池健康：主口径窗口（Total 优先，缺了最紧窗口）已用>=100% 算耗尽——
  // 基础积分 100% 但赠额还有量的账号不是耗尽（oracle 聚合评审：口径统一）
  let exhausted = 0
  for (const a of accounts) {
    const t = magpiePrimaryWindow(a)
    if (t && t.usedPct >= 100) exhausted += 1
  }
  const pool = { usable: accounts.length - exhausted, total: accounts.length, exhausted }

  return {
    accounts,
    noWindowAccounts: noWindow.map((n) => n.label),
    noWindowProviders: noWindow.map((n) => n.provider),
    pool,
    route: { provider: route.provider, group: route.group, activeNow: route.activeNow, observedAt },
    activeGroups: route.activeGroups,
    activeSessions: route.activeSessions,
    servedModel: route.servedModel,
    keyLimit,
    readAt: input.readAt,
  }
}
