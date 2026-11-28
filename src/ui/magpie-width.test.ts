// 列宽门（design D10 / 断言门 4）：magpie 面板所有状态行在内容宽 20/24/30/32 下不超宽。
// 行字符串用与 panel.tsx 相同的拼装规则独立构造（panel 是 JSX，宽度语义靠这里钉住）。

import assert from "node:assert/strict"
import { test } from "node:test"
import { charColumns, truncateVisual, visualWidth } from "../ui/widgets.js"
import { magpieProviderShort, magpieWindowShort } from "../parsers/magpie.js"

const CONTENT_WIDTHS = [20, 24, 30, 32]

/** 行构造器：与 panel.tsx magpieBody 的各状态行同构（纯字符串） */
function rows(gauge: number, state: { route?: boolean; l3?: boolean; keyLimited?: boolean; noRoute?: boolean }): string[] {
  const out: string[] = []
  out.push(`可用 15/20 · 耗尽 5`)
  if (state.keyLimited) out.push(`! 密钥 macbook 受限`)
  out.push(state.noRoute ? `路由待观测` : `${truncateVisual("tier-fast · ZCode", gauge - 2)}${state.route ? " ●" : ""}`)
  out.push(`5h`)
  // 条行：[+bar+] + 右对齐 4 列百分比 —— 与 panel 的 barWidth 公式一致
  const barW = Math.max(1, gauge - 2 - 1 - 4)
  out.push(`[${"█".repeat(2)}${"░".repeat(barW - 2)}]   8%`)
  out.push(`重置: 3h 28m`)
  // 折叠头：宽侧栏显示 headline 摘要；窄侧栏（panel 的「宁可少显示也不折行」）只留计数
  out.push(state.l3 ? `▾ 账号 15·无数据9` : gauge >= 26 ? `▸ 账号 15/20 · 另 19` : `▸ 账号 20`)
  if (state.l3) {
    out.push(`●${truncateVisual("ZCode", 8)} ${truncateVisual("5h", 4)} ███░  96%`)
    out.push(` ${truncateVisual("小浣熊#1", 8)} ${truncateVisual("日池", 4)} ▏░░░   2%`)
    // L3 行整体预算 1+8+1+4+1+4+4 = 23；窄侧栏按 panel 降级顺序去掉窗口名
    if (gauge < 22) out[out.length - 1] = ` ${truncateVisual("小浣熊#1", 8)} ▏░░░   2%`
  }
  return out
}

test("列宽门：magpie 全状态行在内容宽 20/24/30/32 下不超宽", () => {
  for (const w of CONTENT_WIDTHS) {
    for (const state of [
      { route: true },
      { route: true, l3: true },
      { route: true, keyLimited: true },
      { noRoute: true },
    ]) {
      for (const line of rows(w, state)) {
        assert.ok(
          visualWidth(line) <= w,
          `宽 ${w} 下行超宽 (${visualWidth(line)}): "${line}" [state=${JSON.stringify(state)}]`,
        )
      }
    }
  }
})

test("列宽门：安全字符集在三口径下都是 1 列（CJK 除外，恒 2）", () => {
  // 本仓 charColumns 口径下逐字符断言：panel 拼装只用这些符号
  const safe = ["▼", "▸", "▾", "●", "·", "→", "…", "█", "▓", "▒", "░", "▏", "─", "!", "%", "/", "#"]
  for (const c of safe) {
    assert.equal(charColumns(c), 1, `符号 ${c} (U+${c.codePointAt(0)!.toString(16)}) 应为 1 列`)
  }
  assert.equal(charColumns("账"), 2)
  // ⚠(U+26A0) / ▶(U+25B6)：charColumns 加固后（T2.1）按 2 列保守处理——
  // 宿主 Bun.stringWidth 的 emoji-regex 口径把它们算宽，本仓多算只会提前截断不会折行
  assert.equal(charColumns("⚠"), 2, "加固后保守 2 列")
  assert.equal(charColumns("▶"), 2, "加固后保守 2 列；面板拼装仍禁用（已换 ▸）")
  assert.equal(charColumns("✓"), 2, "Dingbats 区，网关返回的账号标签可能带")
  assert.equal(charColumns("▸"), 1, "▸(U+25B8) 在高风险区段外，安全")
  assert.equal(charColumns("●"), 1, "●(U+25CF) 安全")
  assert.equal(charColumns("▏"), 1, "▏(U+258F) 安全")
})

test("短名边界：超长 provider/窗口名截断后不超预算", () => {
  const longProvider = magpieProviderShort("some-unknown-long-provider")
  assert.ok(visualWidth(truncateVisual(longProvider, 8)) <= 8)
  const longWindow = magpieWindowShort("Very Long Window Name")
  assert.ok(visualWidth(truncateVisual(longWindow, 5)) <= 5)
})
