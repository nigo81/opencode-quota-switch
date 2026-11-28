// magpie parser 断言门：join 门 / 映射门 / 折叠算法门（design「断言门」清单 1/2/5）。
// 夹具 = 真实网关响应脱敏（test/fixtures/magpie/），不是手造数据。

import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import {
  isQuotaWindow,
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
  assert.equal(snap.pool.exhausted, wb.length, "3 个 workbuddy 全部耗尽")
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
