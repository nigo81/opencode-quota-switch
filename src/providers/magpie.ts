// magpie 网关 adapter：一个网关聚合 20+ 上游订阅账号，与五家「单厂商单凭证」形态不同。
//
// 数据源（全部只读、全部可降级，样本 test/fixtures/magpie/）：
//   GET {base}/magpie/quotas?kept=1    必需 —— 账号×窗口额度（网关缓存，不触发厂商查询）
//   GET {base}/magpie/concurrency      可选 —— 路由观测（在途请求 model → provider）
//   GET {base}/magpie/limit            可选 —— 网关密钥限额
// kept=1 = 官方语义「用上次读取结果、不问厂商」；不带 kept 会让网关去打上游，
// 有触发厂商风控的风险，轮询一律带 kept=1。
//
// 不碰的端点：/v1/magpie/admin/*（需 admin key，普通 gateway key 403）、
// /v1/magpie/usage*（86-132KB 且尾延迟 10s 级会撞 8s 超时）、/v1/models（147KB）。
//
// 本地/远程/跨平台（design D3）：远程 baseURL 来自 opencode.json 的 providers.magpie；
// 本地默认 http://127.0.0.1:3425（官方 key 用 "magpie" 占位即可）。localhost 在
// mac/Windows 都可能先解析 ::1，而 magpie 只听 127.0.0.1，所以统一改写。

import { getJson, matchesAny } from "../http.js"
import { parseMagpieSnapshot } from "../parsers/magpie.js"
import { configModelID } from "../opencode-config.js"
import type { FetchCtx, ProviderLike, ProviderQuota } from "../types.js"
import type { MagpieSnapshot } from "../types.js"

const LOCAL_DEFAULT = "http://127.0.0.1:3425"

const isMagpie = (p: ProviderLike): boolean =>
  matchesAny(`${p.id ?? ""} ${p.name ?? ""}`, ["magpie"]) ||
  matchesAny(p.baseURL ?? "", ["magpie"]) ||
  (p.baseURL ?? "").includes(":3425")

/** 有 baseURL 的条目优先（同 id 多条时，带地址的那份才能定位统计端点） */
const preferWithBaseURL = (p: ProviderLike): boolean => typeof p.baseURL === "string" && p.baseURL !== ""

/**
 * 统计端点基座：baseURL → "http(s)://host[:port]/v1"（去尾斜杠）。
 * - "https://h:999/v1" → 原样（已带 /v1）
 * - "https://h:999"    → 补 /v1（OpenAI 兼容约定）
 * - "http://localhost:3425" → http://127.0.0.1:3425/v1（localhost→127.0.0.1，见文件头）
 */
export function magpieStatsBase(baseURL: string): string {
  const raw = baseURL.trim()
  if (raw === "") return `${LOCAL_DEFAULT}/v1` // 空串回落本地默认（?? 不认空串，评审 P2）
  let s = raw.replace(/\/+$/, "")
  // localhost 换 127.0.0.1：magpie 只听回环 IPv4，localhost 可能先解析 ::1 连不上。
  // 大小写不敏感、带不带端口都认（评审 P2）。
  s = s.replace(/^http:\/\/localhost(:\d+)?/i, (m) => m.replace(/localhost/i, "127.0.0.1"))
  if (/\/v\d+$/.test(s)) return s
  return `${s}/v1`
}

async function getMagpieJson(url: string, apiKey: string): Promise<unknown> {
  return getJson(url, {
    Authorization: `Bearer ${apiKey}`,
    Accept: "application/json",
  })
}

/** 401/403/404 的中文文案映射（错误映射门 T3.9 断言） */
function mapStatusError(e: unknown): Error {
  const msg = e instanceof Error ? e.message : String(e)
  const m = /^HTTP (\d+)$/.exec(msg)
  if (m) {
    const code = Number(m[1])
    if (code === 401) return new Error("magpie 网关密钥无效或已停用（HTTP 401）")
    if (code === 403) return new Error("magpie 密钥无权读取额度：magpie gateway-key quotas <id> on（HTTP 403）")
    if (code === 404) return new Error("该地址不是 magpie 网关（HTTP 404）")
  }
  if (/fetch failed|ECONNREFUSED|ConnectionRefused/i.test(msg)) {
    try {
      return new Error(`本机 magpie 未运行（${LOCAL_DEFAULT.replace("http://", "")}）或网关不可达`)
    } catch {
      return e instanceof Error ? e : new Error(msg)
    }
  }
  return e instanceof Error ? e : new Error(msg)
}

async function fetchMagpie(p: ProviderLike, ctx?: FetchCtx): Promise<ProviderQuota & { magpie: MagpieSnapshot }> {
  if (!p.apiKey) throw new Error("magpie provider 缺少 apiKey（本地网关可在配置里把 key 填成 magpie）")
  const statsBase = magpieStatsBase(p.baseURL ?? LOCAL_DEFAULT)

  const readAt = Date.now()
  const group = ctx?.modelID ? (configModelID(ctx.modelID) ?? ctx.modelID) : undefined
  // route?session=：按会话精确的路由观测（空闲也有值，oracle 2026-11-30 调查）
  const routeUrl = ctx?.sessionID
    ? `${statsBase}/magpie/route?session=${encodeURIComponent(ctx.sessionID)}`
    : undefined
  const settled = await Promise.allSettled([
    getMagpieJson(`${statsBase}/magpie/quotas?kept=1`, p.apiKey),
    getMagpieJson(`${statsBase}/magpie/concurrency`, p.apiKey),
    getMagpieJson(`${statsBase}/magpie/limit`, p.apiKey),
    routeUrl ? getMagpieJson(routeUrl, p.apiKey) : Promise.resolve(undefined),
  ])
  // quotas 是必需端点：失败整张快照失败（文案走映射）
  if (settled[0].status !== "fulfilled") throw mapStatusError(settled[0].reason)
  const quotas = settled[0].value
  const concurrency = settled[1].status === "fulfilled" ? settled[1].value : undefined
  const limit = settled[2].status === "fulfilled" ? settled[2].value : undefined
  const routePayload = settled[3].status === "fulfilled" ? settled[3].value : undefined

  const snap0 = parseMagpieSnapshot({ quotas, concurrency, routePayload, limit, modelID: group, readAt })
  // coding plan key（如 zhipu）不在 /quotas 列表里：对路由命中的缺席 provider 补一次
  // history 采样（~21KB，成功后合成账号窗口）。
  // effective 要把 hintProvider 也算上：长 shell 执行期间 route?session= 偶发空、
  // concurrency 空闲恒空，此时账号来自持久化 hint——不触发 history 就会窗口行消失
  // + 误报「按量计费」（真机 2026-11-30 截图）
  const effective = snap0.route.provider ?? ctx?.hintProvider
  let history: unknown
  if (effective !== undefined && !snap0.accounts.some((a) => a.provider === effective)) {
    try {
      history = await getMagpieJson(
        `${statsBase}/magpie/quotas/history?kept=1&provider=${encodeURIComponent(effective)}`,
        p.apiKey,
      )
    } catch {
      /* history 失败静默：账号缺席就缺席，无窗口提示兜底 */
    }
  }

  const snap = parseMagpieSnapshot({
    quotas,
    concurrency,
    routePayload,
    limit,
    modelID: group,
    history,
    historyProvider: effective,
    readAt,
  })
  return {
    magpie: snap,
    windows: [],
    extras: [],
  }
}

export const magpieAdapter = {
  id: "magpie",
  label: "Magpie",
  match: isMagpie,
  prefer: preferWithBaseURL,
  fetch: fetchMagpie,
} as const
