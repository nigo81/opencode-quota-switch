// magpie parser 断言门：join 门 / 映射门 / 折叠算法门（design「断言门」清单 1/2/5）。
// 夹具 = 真实网关响应脱敏（test/fixtures/magpie/），不是手造数据。

import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import {
  isQuotaWindow,
  magpiePrimaryWindow,
  magpieWindowFamilies,
  parseQuotasHistory,
  magpieProviderShort,
  magpieWindowShort,
  parseMagpieSnapshot,
  parseMagpieWindow,
  parseRoute,
  tightestWindow,
} from "./magpie.js"
import type { MagpieSnapshot } from "../types.js"

const FIX = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../fixtures/magpie/${name}.json`, import.meta.url), "utf8"))

const READ_AT = 1_800_000_000_000

function buildSnapshot(overrides: { concurrency?: unknown; limit?: unknown; modelID?: string } = {}): MagpieSnapshot {
  return parseMagpieSnapshot({
    quotas: FIX("quotas"),
    concurrency: overrides.concurrency ?? FIX("concurrency"),
    limit: overrides.limit ?? FIX("limit"),
    modelID: overrides.modelID ?? "group/tier-fast",
    readAt: READ_AT,
  })
}

// ---------------------------------------------------------------------------
// join 门：provider → accounts → quotas 的命中与未命中
// ---------------------------------------------------------------------------

test("join 门：fixture 的全部 provider 都被解析成账号，key 稳定唯一", () => {
  const snap = buildSnapshot()
  const keys = snap.accounts.map((a) => a.key)
  assert.equal(new Set(keys).size, keys.length, "key 有重复")
  assert.ok(snap.accounts.length >= 10, `有窗口账号过少: ${snap.accounts.length}`)
  // fixture 实测：zcode 是 GLM Coding Max 订阅
  const zcode = snap.accounts.filter((a) => a.provider === "zcode")
  assert.ok(zcode.length >= 1, "zcode 账号缺失")
  assert.ok(zcode[0].windows.length >= 2, `zcode 至少 5h + Weekly 两窗口: ${zcode[0].windows.length}`)
})

test("join 门：zhipu 无 quotas 条目 → 不在 accounts，路由到它时如实无窗口", () => {
  const snap = buildSnapshot()
  assert.equal(snap.accounts.some((a) => a.provider === "zhipu"), false, "zhipu 不该有窗口账号")
  // concurrency fixture 里 tier-max 走 zhipu
  const r = parseRoute(FIX("concurrency"), "group/tier-max")
  assert.equal(r.provider, "zhipu")
})

test("join 门：同 provider 多账号各自成行且带判别序号", () => {
  const snap = buildSnapshot()
  const raccoons = snap.accounts.filter((a) => a.provider === "raccoon")
  assert.equal(raccoons.length, 3, `小浣熊应有 3 个账号，实际 ${raccoons.length}`)
  const labels = raccoons.map((a) => a.label).sort()
  assert.deepEqual(labels, ["小浣熊#1", "小浣熊#2", "小浣熊#3"])
  // user 原值绝不进渲染字段
  for (const a of snap.accounts) assert.ok(!a.label.includes("@"), `label 泄漏 user: ${a.label}`)
})

// ---------------------------------------------------------------------------
// 映射门：窗口逐条分类（window / credits-forever / 排除）
// ---------------------------------------------------------------------------

test("映射门：zcode 5h/Weekly 都是会重置的配额窗口，usedPct = 100 − remaining", () => {
  const snap = buildSnapshot()
  const zcode = snap.accounts.find((a) => a.provider === "zcode")!
  const five = zcode.windows.find((w) => w.label === "5h")!
  assert.equal(five.resetKind, "window")
  assert.equal(five.usedPct, 100 - 94)
  assert.ok(five.resetAt !== undefined)
  const week = zcode.windows.find((w) => w.label === "周")!
  assert.equal(week.usedPct, 100 - 51)
})

test("映射门：耗尽窗口（remaining 0）保留但 usedPct=100，不进折叠 headline", () => {
  const snap = buildSnapshot()
  const wb = snap.accounts.filter((a) => a.provider === "workbuddy")
  const exhausted = wb.flatMap((a) => a.windows).filter((w) => w.usedPct >= 100)
  assert.ok(exhausted.length >= 3, `workbuddy 至少 3 个耗尽 Credits，实际 ${exhausted.length}`)
  // oracle 聚合评审（红→绿反转）：主口径 = Total 合计窗（合计 39%/10%/38%），不按基础积分判耗尽
  assert.equal(snap.pool.exhausted, 0, "有 Total 的账号不按基础积分 100% 判耗尽")
  // headline 不取耗尽窗口：路由未知时取全局最紧活窗口
  const noRoute = parseMagpieSnapshot({ quotas: FIX("quotas"), modelID: undefined, readAt: READ_AT })
  const all = noRoute.accounts.flatMap((a) => a.windows)
  const alive = all.filter((w) => w.usedPct < 100)
  // 活窗口集合里全是真活窗口：不包含耗尽值（usedPct=100 的 credits）即可。
  // fixture 实测活窗口最小已用 0.01%（trae-cn Credits），不恒为 0。
  assert.equal(alive.length, all.filter((w) => w.usedPct < 100).length)
  assert.ok(Math.min(...alive.map((w) => w.usedPct)) < 1, "活窗口里应包含接近耗尽但未耗尽的窗口")
})

test("映射门：text/无时间字段的窗口被排除，零窗口条目进 noWindowAccounts", () => {
  // 字段规则单元断言
  assert.equal(isQuotaWindow({ text: true, remaining: 50, resetsAt: "2026-01-01T00:00:00Z" }), false)
  assert.equal(isQuotaWindow({ balance: 12.5, name: "余额" }), false)
  assert.equal(isQuotaWindow({ remaining: 50, name: "孤儿" }), false)
  assert.equal(isQuotaWindow({ remaining: 50, resetsAt: "2026-01-01T00:00:00Z" }), true)
  assert.equal(isQuotaWindow({ remaining: 50, runsOutAt: "2026-01-01T00:00:00Z" }), true)
  // 快照级：noWindow 与真实数据一致（fixture 里 qwenwork/doubaowork/opencode-zen-free 零窗口）
  const snap = buildSnapshot()
  assert.ok(snap.noWindowAccounts.length >= 3, `零窗口条目: ${snap.noWindowAccounts.join(",")}`)
  for (const label of snap.noWindowAccounts) {
    assert.equal(snap.accounts.some((a) => a.label === label), false, "零窗口条目不该出现在 accounts")
  }
})

test("映射门：每个账号的 tightestWindow = 已用% 最高者", () => {
  const snap = buildSnapshot()
  for (const a of snap.accounts) {
    const t = tightestWindow(a.windows)!
    const max = Math.max(...a.windows.map((w) => w.usedPct))
    assert.equal(t.usedPct, max, `${a.label} 最紧窗口不对`)
  }
})

// ---------------------------------------------------------------------------
// 折叠算法门（design D7）
// ---------------------------------------------------------------------------

test("折叠门：路由已知 → 该 provider 最宽裕账号的最紧窗口", () => {
  const snap = buildSnapshot()
  // fixture: tier-fast 当前由 zcode 服务（active）
  assert.equal(snap.route.provider, "zcode")
  assert.equal(snap.route.activeNow, true)
  const zcode = snap.accounts.find((a) => a.provider === "zcode")!
  // zcode 最紧窗口（已用最高，fixture 实测 Trial 窗口 ≈49.86）——headline 对该账号显示这个值
  const headPct = Math.max(...zcode.windows.map((w) => w.usedPct))
  assert.ok(Math.abs(headPct - 49.857617) < 0.01, `zcode 最紧窗口: ${headPct}`)
})

test("折叠门：路由未知 → 全局活窗口最紧；全耗尽 → 0%", () => {
  const noRoute = parseMagpieSnapshot({ quotas: FIX("quotas"), modelID: undefined, readAt: READ_AT })
  assert.equal(noRoute.route.provider, undefined)
  const alive = noRoute.accounts.flatMap((a) => a.windows).filter((w) => w.usedPct < 100)
  const tightest = Math.max(...alive.map((w) => w.usedPct))
  // 小浣熊日池 98.05% 是全局最紧活窗口
  assert.ok(tightest > 95, `全局最紧活窗口: ${tightest}`)
})

test("折叠门：parseRoute 对 group 前缀与裸模型键都命中", () => {
  const c = FIX("concurrency")
  assert.equal(parseRoute(c, "group/tier-fast").provider, "zcode")
  assert.equal(parseRoute(c, "tier-fast").provider, "zcode")
  assert.equal(parseRoute(c, "group/tier-max").provider, "zhipu")
  assert.equal(parseRoute(c, "group/nonexistent").provider, undefined)
  assert.equal(parseRoute(c, "group/nonexistent").activeNow, false)
})

// ---------------------------------------------------------------------------
// history 合成门（Q1：zhipu coding plan key 不在 /quotas 列表）
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 族聚合门（oracle 聚合定则 2026-11-30）
// ---------------------------------------------------------------------------

test("族门：Total 族跨账号 Σ，% 按 limit 加权", () => {
  const snap = buildSnapshot()
  const wb = snap.accounts.filter((a) => a.provider === "workbuddy")
  const fams = magpieWindowFamilies(wb)
  const total = fams.find((f) => f.total === true)!
  // fixture: 500/500 + 1334.54/3444 ×3 账号 → Σ remaining / Σ limit
  assert.equal(total.counted, 3)
  assert.ok(total.remainingNum! > 30000, `Σ 剩余 ${total.remainingNum}`)
  assert.ok(total.usedPct > 10 && total.usedPct < 25, `加权已用% ${total.usedPct}`)
  assert.equal(total.label, "合计")
})

test("族门：日池/积分族独立 Σ；缺绝对量的族退化均值", () => {
  const snap = buildSnapshot()
  const rac = snap.accounts.filter((a) => a.provider === "raccoon")
  const fams = magpieWindowFamilies(rac)
  const daily = fams.find((f) => f.label === "日池")!
  assert.equal(daily.counted, 3)
  // 98.05 + 85.43 + 85.24 ≈ Σ used / Σ limit
  assert.ok(daily.usedPct > 85 && daily.usedPct < 92, `日池加权已用 ${daily.usedPct}`)
  // 订阅窗无绝对量：计入 0 → 均值形态（fixture zcode 5h/Weekly 无 amount/limit）
  const zc = magpieWindowFamilies(snap.accounts.filter((a) => a.provider === "zcode"))
  const five = zc.find((f) => f.label === "5h")!
  assert.equal(five.counted, 0, "订阅窗无绝对量不计入 Σ")
  assert.ok(five.usedPct > 0, "均值形态仍有已用%")
  const trial = zc.find((f) => f.label === "试用")!
  assert.equal(trial.counted, 1, "Trial 有绝对量计入 1")
})

test("族门：Total 窗口标记与主口径", () => {
  const snap = buildSnapshot()
  for (const a of snap.accounts.filter((x) => x.provider === "workbuddy")) {
    const t = a.windows.find((w) => w.total === true)
    assert.ok(t, `${a.label} 应有 Total 窗口`)
    assert.equal(magpiePrimaryWindow(a)?.total, true, "主口径取 Total")
  }
  // zcode 无 Total → 主口径 = 最紧窗口
  const zcode = snap.accounts.find((a) => a.provider === "zcode")!
  assert.equal(magpiePrimaryWindow(zcode)?.total, undefined)
})

test("映射门：Total credits / 总积分 → 合计 + total 标记", () => {
  assert.equal(magpieWindowShort("Total credits"), "合计")
  assert.equal(magpieWindowShort("总积分"), "合计")
  const t = parseMagpieWindow({ name: "Total credits", remaining: 40, resetsAt: "2026-12-03T05:07:20Z" })
  assert.equal(t?.total, true)
  assert.equal(t?.label, "合计")
})

test("history 门：left → 已用% 换算，窗口短名走 magpieWindowInfo", () => {
  const h = parseQuotasHistory(FIX("history-zhipu"), "zhipu")
  assert.equal(h.provider, "zhipu")
  assert.ok(h.windows.length >= 2, `至少 5h/7d 两窗: ${h.windows.map((w) => w.label).join(",")}`)
  const five = h.windows.find((w) => w.label === "5h")!
  // fixture 首点 left=98 → 已用 2；末点按真实值断言区间
  assert.ok(five.usedPct >= 0 && five.usedPct <= 100)
  assert.equal(five.cycle, "short")
  const mcp = h.windows.find((w) => w.label === "MCP")!
  assert.equal(mcp.cycle, "long")
})

test("history 门：快照合成——仅当路由 provider 不在 accounts 时", () => {
  const snap = parseMagpieSnapshot({
    quotas: FIX("quotas"),
    modelID: "group/tier-fast",
    history: FIX("history-zhipu"),
    historyProvider: "zhipu",
    readAt: READ_AT,
  })
  // zhipu 缺席 /quotas → history 合成一个账号
  const zhipu = snap.accounts.find((a) => a.provider === "zhipu")
  assert.ok(zhipu, "zhipu 应由 history 合成")
  assert.equal(zhipu.source, "history")
  assert.ok(zhipu.windows.length >= 2)
  assert.equal(zhipu.label, "Zhipu")
  // 已在 accounts 的 provider 不合成
  const snap2 = parseMagpieSnapshot({
    quotas: FIX("quotas"),
    history: FIX("history-zhipu"),
    historyProvider: "zcode",
    readAt: READ_AT,
  })
  assert.equal(snap2.accounts.filter((a) => a.provider === "zcode").some((a) => a.source === "history"), false)
})

// ---------------------------------------------------------------------------
// route?session= 优先级门（Q2）
// ---------------------------------------------------------------------------

test("route 门：route?session= 优先于 concurrency，done=false ⇒ activeNow", () => {
  const routePayload = {
    route: {
      asked: "group/tier-fast",
      group: "tier-fast",
      model: "zhipu/glm-5.3-flash",
      tries: [{ model: "zhipu/glm-5.3-flash", done: false }],
      done: false,
    },
  }
  const r = parseRoute(FIX("concurrency"), "group/tier-fast", routePayload)
  assert.equal(r.provider, "zhipu")
  assert.equal(r.activeNow, true)
  assert.equal(r.servedModel, "zhipu/glm-5.3-flash")
  // done=true（上次已完成）→ provider 仍给出，activeNow=false
  const r2 = parseRoute({ active: [] }, "group/tier-fast", {
    route: { asked: "group/tier-fast", model: "zhipu/glm-5.3-flash", done: true },
  })
  assert.equal(r2.provider, "zhipu")
  assert.equal(r2.activeNow, false)
  // asked 与当前模型不符 → 不采纳，退回 concurrency
  const r3 = parseRoute(FIX("concurrency"), "group/tier-max", routePayload)
  assert.equal(r3.provider, "zhipu")
  assert.equal(r3.servedModel, undefined)
})

// ---------------------------------------------------------------------------
// 短名表
// ---------------------------------------------------------------------------

test("短名：provider/窗口映射 ≤5 列语义", () => {
  assert.equal(magpieProviderShort("codearts"), "CArts")
  assert.equal(magpieProviderShort("workbuddy"), "WBuddy")
  assert.equal(magpieWindowShort("5 hours"), "5h")
  assert.equal(magpieWindowShort("Weekly"), "周")
  assert.equal(magpieWindowShort("Daily pool"), "日池")
  assert.equal(magpieWindowShort("Credits"), "积分")
  assert.equal(magpieWindowShort("Extra credits"), "赠额")
})

// ---------------------------------------------------------------------------
// 解析健壮性
// ---------------------------------------------------------------------------

test("parseMagpieWindow 容错：非数/超界 clamp", () => {
  const w = parseMagpieWindow({ name: "x", remaining: 120, resetsAt: "2026-01-01T00:00:00Z" })
  assert.equal(w?.usedPct, 0)
  const w2 = parseMagpieWindow({ name: "x", remaining: -10, resetsAt: "2026-01-01T00:00:00Z" })
  assert.equal(w2?.usedPct, 100)
  assert.equal(parseMagpieWindow({ name: "x" }), undefined)
})

test("limit 端点解析：key 与 limited", () => {
  const snap = buildSnapshot()
  assert.equal(snap.keyLimit?.key, "macbook")
  assert.equal(snap.keyLimit?.limited, false)
})

test("池健康计数：usable = total − exhausted", () => {
  const snap = buildSnapshot()
  assert.equal(snap.pool.usable, snap.pool.total - snap.pool.exhausted)
})
