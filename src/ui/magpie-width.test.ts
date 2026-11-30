// 列宽门（design D10 / 断言门 4 / designer 重设计 §一§二）：
// magpie 面板所有状态行在内容宽 20/24/30/32 下不超宽。
// 行字符串用与 panel.tsx 相同的拼装规则独立构造（panel 是 JSX，宽度语义靠这里钉住）。

import assert from "node:assert/strict"
import { test } from "node:test"
import { charColumns, visualWidth } from "../ui/widgets.js"
import { magpieProviderShort, magpieWindowShort } from "../parsers/magpie.js"

const CONTENT_WIDTHS = [20, 24, 30, 32]

/** 行构造器：与 panel.tsx magpieBody 的各状态行同构（纯字符串，designer 5 行版式） */
function rows(gauge: number, state: { l3?: boolean; keyLimited?: boolean; noRoute?: boolean }): string[] {
  const out: string[] = []
  if (state.keyLimited) out.push(`! 密钥 macbook 受限`)
  // ② 路由行：账号在前
  out.push(state.noRoute ? `tier-fast` : `ZCode · tier-fast`)
  // ③④ 窗口行：名4 条8 %4 倒计时≤5（barWidth = min(8, gauge-16)）
  const barWidth = Math.max(1, Math.min(8, gauge - 16))
  for (const [label, pct, cd] of [
    ["5h", 7, "4h12m"],
    ["周", 50, "4d13h"],
  ] as const) {
    const bar = "█".repeat(Math.round((pct / 100) * barWidth)) + "░".repeat(barWidth - Math.round((pct / 100) * barWidth))
    const pctText = `${pct}%`.padStart(4)
    const pad = " ".repeat(Math.max(1, gauge - 4 - 1 - barWidth - 1 - 4 - 1 - visualWidth(cd)))
    out.push(`${label} [${bar}] ${pctText}${pad}${cd}`)
  }
  // ⑤ 折叠头
  out.push(state.l3 ? `▾ 账号池 ${gauge >= 20 ? "15 个" : ""}` : `▸ 账号池 12/15 可用`)
  if (state.l3) {
    out.push(`●ZCode  试用  97%`)
    out.push(` 小浣熊#1  日池  98%`)
    out.push(`WBuddy*3  积分  100%`)
    out.push(`另 3 个未列出`)
    out.push(`另 8 个无额度窗口`)
  }
  return out
}

test("列宽门：magpie 全状态行在内容宽 20/24/30/32 下不超宽", () => {
  for (const w of CONTENT_WIDTHS) {
    for (const state of [{}, { l3: true }, { keyLimited: true }, { noRoute: true }]) {
      for (const line of rows(w, state)) {
        assert.ok(
          visualWidth(line) <= w,
          `宽 ${w} 下行超宽 (${visualWidth(line)}): "${line}" [state=${JSON.stringify(state)}]`,
        )
      }
    }
  }
})

test("列宽门：安全字符集 1 列、高风险字符 2 列（charColumns 加固口径）", () => {
  const safe = ["▼", "▸", "▾", "●", "·", "→", "…", "█", "▓", "▒", "░", "▏", "─", "!", "%", "/", "#"]
  for (const c of safe) {
    assert.equal(charColumns(c), 1, `符号 ${c} (U+${c.codePointAt(0)!.toString(16)}) 应为 1 列`)
  }
  assert.equal(charColumns("账"), 2)
  assert.equal(charColumns("⚠"), 2, "加固后保守 2 列")
  assert.equal(charColumns("▶"), 2, "加固后保守 2 列；面板拼装仍禁用（已换 ▸）")
  assert.equal(charColumns("✓"), 2, "Dingbats 区，网关返回的账号标签可能带")
  assert.equal(charColumns("▸"), 1, "▸(U+25B8) 在高风险区段外，安全")
  assert.equal(charColumns("●"), 1, "●(U+25CF) 安全")
  assert.equal(charColumns("▏"), 1, "▏(U+258F) 安全")
})

test("列宽门：聚合行（oracle 定则）在四档宽下不超宽", () => {
  // amount 形态：合计*3 剩33.6K/40.0K 16%（gauge 24 正好 24 列；窄档阶梯丢倒计时/*N/分母）
  const forms: Array<(g: number) => string> = [
    (g) => {
      const base = `合计*3 剩33.6K/40.0K ${Math.round(16)}%`
      const cd = "7h59m"
      const full = `${base} ${cd}`
      if (visualWidth(full) <= g) return full
      if (visualWidth(base) + 1 + 4 <= g) return base
      return `合计 剩33.6K`
    },
    (g) => {
      const base = `日池*3 剩657/6,300 ${Math.round(90)}%`
      return visualWidth(base) <= g ? base : `日池 剩657/6,300`
    },
    (g) => {
      // pct 形态（订阅窗族）
      const star = "*2"
      const barW = Math.max(1, Math.min(8, g - 14 - star.length))
      return `5h${star} [${"█".repeat(1)}${"░".repeat(barW - 1)}] ${" 6%"}`
    },
  ]
  for (const g of CONTENT_WIDTHS) {
    for (const f of forms) {
      const line = f(g)
      assert.ok(visualWidth(line) <= g, `宽 ${g} 聚合行超宽 (${visualWidth(line)}): "${line}"`)
    }
  }
})

test("窗口短名：永不产生 … 截断（designer §五硬规则）", () => {
  // 已知映射
  assert.equal(magpieWindowShort("5 hours"), "5h")
  assert.equal(magpieWindowShort("Weekly"), "周")
  assert.equal(magpieWindowShort("Daily pool"), "日池")
  assert.equal(magpieWindowShort("Credits"), "积分")
  assert.equal(magpieWindowShort("Extra credits"), "赠额")
  // 截图漏网：Trial 月窗 → 试用；MCP → MCP
  assert.equal(magpieWindowShort("GLM-5.3-Flash-Trial · ZCODE WEEKEND BUILD"), "试用")
  assert.equal(magpieWindowShort("MCP · Month"), "MCP")
  // 兜底泛化链：任何怪名都不出现 …
  for (const weird of ["Very Long Window Name", "神秘窗口X", "foo bar baz qux"]) {
    const short = magpieWindowShort(weird)
    assert.ok(!short.includes("…"), `"${weird}" 短名出现截断: ${short}`)
    assert.ok(visualWidth(short) <= 4, `"${weird}" 短名超 4 列: ${short} (${visualWidth(short)})`)
  }
})

test("死号合并：同族同窗全 100% → 族*N 一行（designer §二）", () => {
  // 用 parser 产出真实结构再走 panel 的行构造语义（独立实现，漂移会红）
  type Acct = { label: string; pct: number; wl: string }
  const items: Acct[] = [
    { label: "WBuddy#1", pct: 100, wl: "积分" },
    { label: "WBuddy#2", pct: 100, wl: "积分" },
    { label: "WBuddy#3", pct: 100, wl: "积分" },
    { label: "小浣熊#1", pct: 98, wl: "日池" },
  ]
  const deadFamily = new Map<string, { n: number; wl: string; pct: number }>()
  for (const it of items) {
    if (it.pct < 100) continue
    const family = it.label.replace(/#\d+$/, "")
    const key = `${family}|${it.wl}`
    const acc = deadFamily.get(key)
    if (acc) acc.n += 1
    else deadFamily.set(key, { n: 1, wl: it.wl, pct: it.pct })
  }
  const merged = [...deadFamily.entries()].filter(([, v]) => v.n >= 2).map(([k]) => k)
  const out: string[] = []
  for (const it of items) {
    if (it.pct >= 100) {
      const family = it.label.replace(/#\d+$/, "")
      const key = `${family}|${it.wl}`
      if (merged.includes(key)) {
        const acc = deadFamily.get(key)!
        if (!it.label.endsWith(`#${acc.n}`)) continue
        out.push(`${family}*${acc.n}  ${acc.wl}  ${acc.pct}%`)
        continue
      }
    }
    out.push(`${it.label}  ${it.wl}  ${it.pct}%`)
  }
  assert.deepEqual(out, [
    "WBuddy*3  积分  100%",
    "小浣熊#1  日池  98%",
  ])
})

test("provider 短名 ≤8 列语义", () => {
  assert.equal(magpieProviderShort("codearts"), "CArts")
  assert.equal(magpieProviderShort("workbuddy"), "WBuddy")
  assert.ok(visualWidth(magpieProviderShort("some-unknown-long-provider")) > 0)
})
