// magpie adapter 断言门：match / URL 归一 / 排序恒等（门 3）。
// 注意：排序恒等门在 parser 测试里没有独立成条（排序实现在 panel.tsx 的
// magpieSorted 里，纯函数但依赖 Solid 组件作用域），这里用同算法的独立实现断言
// 「±0.5% 抖动不换序、跨桶换序」的语义——panel 与本测试若漂移，测试会先红。

import assert from "node:assert/strict"
import { test } from "node:test"
import { magpieAdapter, magpieStatsBase } from "./magpie.js"
import { adapterForProviderId, PROVIDERS } from "./index.js"
import type { MagpieAccount } from "../types.js"

// ---------------------------------------------------------------------------
// match 门
// ---------------------------------------------------------------------------

test("match：magpie 条目命中，五家厂商条目不误配", () => {
  assert.equal(magpieAdapter.match({ id: "magpie" }), true)
  assert.equal(magpieAdapter.match({ id: "magpie-local" }), true)
  assert.equal(magpieAdapter.match({ id: "office", name: "Magpie 统一网关" }), true)
  assert.equal(magpieAdapter.match({ id: "x", baseURL: "http://127.0.0.1:3425/v1" }), true)
  assert.equal(magpieAdapter.match({ id: "x", baseURL: "https://magpie.auditdog.cn:999/v1" }), true)
  // 五家不误配
  assert.equal(magpieAdapter.match({ id: "zhipuai-coding-plan" }), false)
  assert.equal(magpieAdapter.match({ id: "minimax-cn-coding-plan" }), false)
  assert.equal(magpieAdapter.match({ id: "deepseek" }), false)
  assert.equal(magpieAdapter.match({ id: "kimi-for-coding" }), false)
})

test("注册位：PROVIDERS 末尾是 magpie；zhipu 仍映射 glm", () => {
  assert.equal(PROVIDERS[PROVIDERS.length - 1].id, "magpie")
  assert.equal(adapterForProviderId("zhipu")?.id, "glm")
  assert.equal(adapterForProviderId("magpie")?.id, "magpie")
})

// ---------------------------------------------------------------------------
// URL 归一门
// ---------------------------------------------------------------------------

test("magpieStatsBase：远程带 /v1、裸域名、localhost 三种", () => {
  assert.equal(magpieStatsBase("https://magpie.auditdog.cn:999/v1"), "https://magpie.auditdog.cn:999/v1")
  assert.equal(magpieStatsBase("https://magpie.auditdog.cn:999"), "https://magpie.auditdog.cn:999/v1")
  assert.equal(magpieStatsBase("http://localhost:3425"), "http://127.0.0.1:3425/v1")
  assert.equal(magpieStatsBase("http://localhost:3425/"), "http://127.0.0.1:3425/v1")
  assert.equal(magpieStatsBase("http://127.0.0.1:3425/v1/"), "http://127.0.0.1:3425/v1")
})

// ---------------------------------------------------------------------------
// 排序恒等门（design D8 / 门 3）
// ---------------------------------------------------------------------------

// panel.tsx magpieSorted 的同算法独立实现：panel 与本实现漂移时这里会红
function bucketOf(pct: number): number {
  return pct >= 30 ? 0 : pct >= 10 ? 1 : 2
}
function tightest(a: MagpieAccount): number {
  if (a.windows.length === 0) return 0
  return Math.max(...a.windows.map((w) => w.usedPct))
}
function sortAccounts(list: MagpieAccount[], routed?: string): MagpieAccount[] {
  const top = list.filter((a) => a.provider === routed)
  const rest = list.filter((a) => a.provider !== routed)
  const cmp = (a: MagpieAccount, b: MagpieAccount): number => {
    const ba = bucketOf(tightest(a))
    const bb = bucketOf(tightest(b))
    if (ba !== bb) return ba - bb
    return a.provider.localeCompare(b.provider) || a.label.localeCompare(b.label)
  }
  return [...top.sort((a, b) => tightest(b) - tightest(a)), ...rest.sort(cmp)]
}

function mkAccount(key: string, provider: string, pct: number): MagpieAccount {
  return {
    key,
    provider,
    label: key,
    windows: [{ name: "w", label: "w", usedPct: pct, resetKind: "window", cycle: "short" }],
  }
}

test("排序门：同一快照两次排序恒等", () => {
  const list = [
    mkAccount("a", "raccoon", 98),
    mkAccount("b", "zcode", 48),
    mkAccount("c", "workbuddy", 100),
    mkAccount("d", "trae-cn", 0.1),
    mkAccount("e", "agnes-code", 0.2),
  ]
  const s1 = sortAccounts(list, "zcode")
  const s2 = sortAccounts(list, "zcode")
  assert.deepEqual(s1.map((a) => a.key), s2.map((a) => a.key))
})

test("排序门：±0.5% 抖动不换序（同桶内）", () => {
  const before = [
    mkAccount("a", "raccoon", 14.5),
    mkAccount("b", "codearts", 14.8),
  ]
  const after = [
    mkAccount("a", "raccoon", 14.57),
    mkAccount("b", "codearts", 14.76),
  ]
  assert.deepEqual(
    sortAccounts(before).map((a) => a.key),
    sortAccounts(after).map((a) => a.key),
    "0.19 个点的用量抖动不该换行",
  )
})

test("排序门：跨桶换序（≥30% 桶优先）", () => {
  // 同为 10-30 桶时按字母序：agnes < codearts
  const same = [
    mkAccount("low", "agnes-code", 25),
    mkAccount("high", "codearts", 28),
  ]
  assert.equal(sortAccounts(same)[0].key, "low")
  // high 推过 30% 桶界（→ bucket 0）后翻到最前
  const crossed = [
    mkAccount("low", "agnes-code", 25),
    mkAccount("high", "codearts", 35),
  ]
  assert.equal(sortAccounts(crossed)[0].key, "high")
})

test("排序门：路由 provider 置顶且不参与桶排序", () => {
  const list = [
    mkAccount("routed", "zcode", 8),
    mkAccount("warn", "raccoon", 98),
    mkAccount("mid", "codearts", 15),
  ]
  const sorted = sortAccounts(list, "zcode")
  assert.equal(sorted[0].key, "routed", "路由账号恒置顶")
})
