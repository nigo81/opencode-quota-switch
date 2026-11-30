/**
 * 侧栏额度面板（Solid）。
 *
 * 视觉与交互对齐 opencode-glm-vistatus@1.5.0 的 GlmQuotaPanel
 * （dist/tui.js `src/ui/panel.tsx` 模块段，L714-1154），但换成 Solid 组件 +
 * 冻结契约里的 QuotaSnapshot 驱动，并修掉参考实现的三个已知问题：
 *
 * 1. 倒计时每秒真的在走（参考实现在 L841-842 把 countdown/clock 算成 frozen
 *    const 塞进节点，只有几分钟一次的数据刷新才会让它跳）。
 * 2. accent / info 真的来自宿主主题（参考的 v2 mapTheme 漏了这两项，
 *    静默回落到硬编码色，见 ./theme.ts 顶部说明）。
 * 3. usedPct === undefined 的窗口照常渲染标签（参考实现会把这类窗口按
 *    0% 画一条空条，或者干脆不显示）。
 *
 * 运行时依赖只有 solid-js / @opentui/solid / @opencode-ai/plugin，
 * 全部由宿主提供 —— 绝不能写进 package.json 的 dependencies，
 * 否则会多出一份渲染库实例，Solid 信号订阅桥不到宿主渲染循环，首帧就冻住。
 */

import { Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import type { JSX } from "@opentui/solid"
import type { BoxRenderable } from "@opentui/core"
import type { TuiKV, TuiTheme } from "@opencode-ai/plugin/tui"
import { magpiePrimaryWindow, magpieProviderShort, magpieWindowFamilies } from "../parsers/magpie.js"
import type { MagpieSnapshot, MagpieWindowFamily, QuotaSnapshot, QuotaWindow } from "../types.js"
import {
  formatClockShort,
  formatNumber,
  formatPercentage,
  formatResetClock,
  formatResetCountdown,
  resolveResetAt,
} from "./format.js"
import { buildPalette, dimColor, quotaColor, type ThemeColors } from "./theme.js"
import {
  BAR_BRACKETS,
  BAR_GAP,
  DEFAULT_PANEL_WIDTH,
  HEADER_PREFIX,
  MIN_PANEL_WIDTH,
  PCT_WIDTH,
  progressBar,
  truncateVisual,
  UNLIMITED_GLYPH,
  visualWidth,
} from "./widgets.js"

/** kv 键名前缀，与宿主其它插件隔离。 */
export const KV_NAMESPACE = "quota_switch"

const FOLD_OPEN = "▼ "
// ▸/▾：emoji-regex 命中区外（▶ U+25B6 会命中，宿主 Bun.stringWidth 口径算 2 列，
// 而插件的 charColumns 算 1 列——两种口径不一致就折行串位，实测教训见 README）。
const FOLD_SHUT = "▸ "
const FOLD_SUB_OPEN = "▾ "
const FOLD_SUB_SHUT = "▸ "
const SEP = "─"

/** magpie 渲染用的最小结构别名（避免整个 UI 层依赖 magpie 契约细节） */
type MagpieWindowLike = MagpieSnapshot["accounts"][number]["windows"][number]
type MagpieAccountLike = MagpieSnapshot["accounts"][number]

export type QuotaPanelProps = {
  /** 当前 provider 的快照；首轮请求在飞时为 null */
  snapshot: () => QuotaSnapshot | null
  /** 面板标题，如 "GLM 额度" —— provider 名字由调用方给 */
  title: () => string
  theme: TuiTheme
  kv: TuiKV
  /** 可选：标题右侧的版本号，如 "1.5.0"，渲染成 `v1.5.0` */
  version?: string
  /** 宿主探测到的当前 modelID（如 tier-fast），路由行标签用；未探测到为 undefined */
  routeModelID?: () => string | undefined
  /**
   * 当前模型组的上次路由观测（main.ts 从持久化观测查，含跨重启恢复的历史）。
   * 返回 { provider, lastSeen } = 上次谁服务过这个组；undefined = 从未观测到。
   */
  routeHint?: () => { provider: string; lastSeen: number } | undefined
  /** 主会话的 subagent 子会话 id（近 15 分钟，updated 降序）；模型由面板 join activeSessions */
  subModels?: () => Array<{ id: string; updated: number }>
}

export function QuotaPanel(props: QuotaPanelProps): JSX.Element {
  const [panelWidth, setPanelWidth] = createSignal(DEFAULT_PANEL_WIDTH)
  const [open, setOpen] = createSignal(true)
  const [l3Open, setL3Open] = createSignal(false)
  const [borderVisible, setBorderVisible] = createSignal(true)
  // 已知 bug 修复 #1：每秒推进一次的时间源，倒计时/钟点全部由它推导。
  const [now, setNow] = createSignal(Date.now())

  let boxEl: BoxRenderable | undefined
  let tickTimer: ReturnType<typeof setInterval> | undefined
  let kvPollTimer: ReturnType<typeof setTimeout> | undefined

  // ---------------------------------------------------------------- 主题
  // 主题未就绪的极小窗口（上游 imperative 版 L336-340 处理过同一个问题）：
  // 下面所有取色都走 buildPalette(undefined) 的 FALLBACK，渲染出一棵空树，
  // 不崩、不空指针，等宿主主题就绪后自动补上。
  const themeReady = () => props.theme.ready && !!props.theme.current
  const pal = createMemo<ThemeColors>(() => {
    // 读一次 selected：宿主换主题会换掉整个 theme 对象，这里跟着失效重算
    void props.theme.selected
    return buildPalette(themeReady() ? props.theme.current : undefined)
  })

  // ---------------------------------------------------------------- kv
  const persist = (key: string, value: unknown): void => {
    try {
      props.kv.set(`${KV_NAMESPACE}.${key}`, value)
    } catch {
      /* kv 没就绪 / 写失败：静默降级为本次会话有效 */
    }
  }

  const applyStoredConfig = (): void => {
    try {
      setOpen(props.kv.get<boolean>(`${KV_NAMESPACE}.open`, true) !== false)
      setBorderVisible(props.kv.get<boolean>(`${KV_NAMESPACE}.border`, true) !== false)
      setL3Open(props.kv.get<boolean>(`${KV_NAMESPACE}.magpie_l3`, false) === true)
    } catch {
      /* 保持默认值 */
    }
  }

  const restoreConfig = (): void => {
    try {
      if (props.kv.ready) {
        applyStoredConfig()
        return
      }
      // kv 冷启动可能要几十毫秒：短轮询等它 ready，最多等 1s
      let tries = 0
      const poll = (): void => {
        if (props.kv.ready || ++tries > 100) {
          applyStoredConfig()
          return
        }
        kvPollTimer = setTimeout(poll, 10)
      }
      poll()
    } catch {
      /* 保持默认值 */
    }
  }

  onMount(() => {
    tickTimer = setInterval(() => setNow(Date.now()), 1000)
    restoreConfig()
  })

  onCleanup(() => {
    if (tickTimer !== undefined) clearInterval(tickTimer)
    if (kvPollTimer !== undefined) clearTimeout(kvPollTimer)
  })

  // ---------------------------------------------------------------- 布局
  // 注意：`quota_switch.border` 只在挂载时读一次。要做运行中实时切换的设置菜单，
  // 得把 visible 提成 main.ts 持有的 signal 再传进来，光写 kv 面板不会跟着变。
  const gutter = createMemo(() => (borderVisible() ? 6 : 0))
  /** 内容可用列数（去掉边框左右各 1 + 内边距左右各 2） */
  const gauge = createMemo(() => panelWidth() - gutter())
  const sep = createMemo(() => SEP.repeat(Math.max(1, gauge())))

  const measure = (): void => {
    const raw = boxEl && typeof boxEl.width === "number" && boxEl.width > 0 ? boxEl.width : DEFAULT_PANEL_WIDTH
    const w = Math.max(MIN_PANEL_WIDTH, raw)
    setPanelWidth((prev) => (prev === w ? prev : w))
  }

  // 边框开关会改变可用列数，切换后重新量一次
  createEffect(() => {
    borderVisible()
    measure()
  })

  const borderProps = (): { border: boolean; borderColor?: string } =>
    borderVisible() ? { border: true, borderColor: pal().border } : { border: false }

  // ---------------------------------------------------------------- 数据
  const snap = (): QuotaSnapshot | null => props.snapshot()
  const quota = () => snap()?.quota

  /** 折叠态显示的百分比：第一个有百分比语义的窗口。 */
  const headPct = (): number | undefined => {
    // magpie：整面板折叠态显示默认视图的最大已用%（designer 定稿 §一：
    // 取默认窗口行的 max 而不是最紧窗口——否则折叠态比展开态更吓人）
    const m = magpieSnap()
    if (m) {
      const winRows = magpieDefaultRows(m)
      if (winRows.length === 0) return 0
      return winRows.reduce((b, r) => (r.fam.usedPct > b ? r.fam.usedPct : b), 0)
    }
    for (const w of quota()?.windows ?? []) {
      if (w.usedPct !== undefined) return w.usedPct
    }
    return undefined
  }

  // ---------------------------------------------------------------- 组件
  /**
   * 右对齐的填充空格。放得下才补，放不下返回空串 —— 千万别用 Math.max(1, …)：
   * 侧栏被压窄时（标题+版本+时钟已经超宽）那 1 个空格会把整行顶出内容区，
   * opentui 随即折行，后面的行跟着串位（实测终端宽 26 时整张面板错位）。
   * 宁可少显示一个时钟，也不要折行。
   */
  const spaces = (n: number): string => (n >= 1 ? " ".repeat(n) : "")
  const padTo = (head: string, tail: string, width: number): string =>
    spaces(width - visualWidth(head) - visualWidth(tail))

  const LabeledValue = (p: { label: string; value: string }): JSX.Element => {
    // 放得下：右对齐；放不下：标签后跟一个空格，值截断
    const pad = createMemo(() => padTo(p.label, p.value, gauge()))
    const tight = createMemo(
      () => " " + truncateVisual(p.value, Math.max(1, gauge() - visualWidth(p.label) - 1)),
    )
    return (
      <text>
        <span style={{ fg: pal().info }}>{p.label}</span>
        <Show when={pad()}>
          <span style={{ fg: pal().accent }}>{pad() + p.value}</span>
        </Show>
        <Show when={!pad()}>
          <span style={{ fg: pal().accent }}>{tight()}</span>
        </Show>
      </text>
    )
  }

  const QuotaBlock = (p: { win: QuotaWindow }): JSX.Element => {
    const win = () => p.win
    // 无限量窗口（如未购周包时的周窗口）：没有百分比语义，只有 ∞。
    // resetLabel 天然为空，所以下面的重置行会自动整行跳过，无需额外判断。
    const isUnlimited = (): boolean => win().unlimited === true
    const hasPct = (): boolean => win().usedPct !== undefined
    const pct = (): number => win().usedPct ?? 0

    const usedTotal = (): string => {
      const u = win().used
      const l = win().limit
      return u !== undefined && l !== undefined ? `${formatNumber(u)}/${formatNumber(l)}` : ""
    }

    const label = (): string => truncateVisual(win().label, Math.max(1, gauge()))
    const labelPad = (): string => padTo(label(), usedTotal(), gauge())
    // 标签 + 已用/总量放不下时退化成 `标签 值`，值截断，绝不折行
    const labelTight = (): string =>
      " " + truncateVisual(usedTotal(), Math.max(1, gauge() - visualWidth(label()) - 1))

    const pctText = (): string => formatPercentage(pct())
    // 百分比右对齐成固定宽度，条形图长度才不会随 7% / 28% 抖动
    const pctPad = (): string => " ".repeat(Math.max(BAR_GAP, PCT_WIDTH - visualWidth(pctText())))
    const barWidth = (): number => Math.max(1, gauge() - BAR_BRACKETS - visualWidth(pctPad()) - visualWidth(pctText()))
    /** 条形行整行放不下（极窄侧栏）就不画条 */
    const barFits = (): boolean => gauge() - BAR_BRACKETS - visualWidth(pctPad()) - visualWidth(pctText()) >= 1

    const reset = () => resolveResetAt(win().resetLabel, now())
    // 没有钟点信息（"MM-DD"）就原样回显标签，别拿午夜 00:00 冒充真实重置时间
    const resetClock = (): string => {
      const r = reset()
      if (!r) return ""
      return r.hasClock ? formatResetClock(r.at, now()) : truncateVisual(win().resetLabel ?? "", 8)
    }
    const resetHead = (): string => truncateVisual("重置: " + formatResetCountdown(reset()!.at, now()), gauge())
    // 括号里的钟点只在塞得下时才出现
    const resetTailPad = (): string => padTo(resetHead(), resetClock(), gauge())

    return [
      <text>
        <span style={{ fg: pal().info }}>{label()}</span>
        <Show when={usedTotal() && labelPad()}>
          <span style={{ fg: pal().accent }}>{labelPad() + usedTotal()}</span>
        </Show>
        <Show when={usedTotal() && !labelPad()}>
          <span style={{ fg: pal().accent }}>{labelTight()}</span>
        </Show>
      </text>,
      // 无限量窗口：只画一个 ∞，不画条、不画百分比（hasPct 为 false 时下面的条形行自动跳过）
      <Show when={isUnlimited()}>
        <text>
          <span style={{ fg: pal().info }}>{" " + UNLIMITED_GLYPH}</span>
        </text>
      </Show>,
      // 已知 bug 修复 #3：没有百分比语义就整行不画 —— 既不画一条假的 0% 空条，
      // 也不把整个窗口藏起来。标签行右边的 used/limit 照常显示。
      <Show when={hasPct()}>
        <Show
          when={barFits()}
          fallback={
            <text>
              <span style={{ fg: quotaColor(pct(), pal()) }}>{pctPad() + pctText()}</span>
            </text>
          }
        >
          <text>
            <span style={{ fg: quotaColor(pct(), pal()) }}>[{progressBar(pct(), barWidth())}]</span>
            <span style={{ fg: pal().accent }}>{pctPad() + pctText()}</span>
          </text>
        </Show>
      </Show>,
      <Show when={reset()}>
        <text>
          <span style={{ fg: pal().muted }}>{resetHead()}</span>
          <Show when={resetClock() && resetTailPad()}>
            <span style={{ fg: dimColor(pal().muted, 0.75) }}>{" (" + resetClock() + ")"}</span>
          </Show>
        </text>
      </Show>,
    ]
  }

  const Notice = (p: { icon: string; text: string; fg: string }): JSX.Element => (
    <text>
      <span style={{ fg: p.fg }}>{p.icon + " "}</span>
      <span style={{ fg: p.fg }}>{truncateVisual(p.text, Math.max(1, gauge() - 2))}</span>
    </text>
  )

  // ---------------------------------------------------------------- 头部
  /** 版本号后缀；侧栏不够宽时直接不显示，而不是把标题顶出内容区 */
  const headMeta = (): string => {
    const tag = props.version ? ` v${props.version}` : ""
    const room = gauge() - HEADER_PREFIX - 6
    return visualWidth(props.title()) + visualWidth(tag) <= room ? tag : ""
  }
  const headTitle = (): string =>
    truncateVisual(props.title(), Math.max(1, gauge() - HEADER_PREFIX - visualWidth(headMeta())))
  const headClock = (): string => {
    const s = snap()
    return s ? formatClockShort(new Date(s.fetchedAt)) : ""
  }
  /** 标题 + 版本已经占掉的列 */
  const headPrefixW = (): number => HEADER_PREFIX + visualWidth(headTitle()) + visualWidth(headMeta())

  const foldedPct = (): string => {
    const v = headPct()
    return v === undefined ? "" : formatPercentage(v)
  }
  const headPad = (): string => spaces(gauge() - headPrefixW() - visualWidth(headClock()))
  const foldedPad = (): string => spaces(gauge() - headPrefixW() - visualWidth(foldedPct()))

  // ---------------------------------------------------------------- magpie 分支
  // 一个网关聚合 20+ 上游账号，形状与五家（单账号 windows/extras）完全不同，
  // 走独立渲染。已用% 极性与五家一致（quotaColor 阈值 70/90）。
  const magpieSnap = (): MagpieSnapshot | undefined => {
    const q = snap()?.quota
    if (!q) return undefined
    const m = (q as { magpie?: unknown }).magpie
    if (m === undefined || m === null || typeof m !== "object") return undefined
    const cand = m as MagpieSnapshot
    return Array.isArray(cand.accounts) && Array.isArray(cand.noWindowAccounts) ? cand : undefined
  }

  /** 短倒计时：<1h → 45m；<1d → 4h12m；≥1d → 4d13h；无重置 → 空串（designer 措辞表） */
  const shortCountdown = (w: MagpieWindowLike): string => {
    if (w.resetAt === undefined) return ""
    const diff = w.resetAt - now()
    if (diff <= 0) return ""
    const totalMin = Math.floor(diff / 60_000)
    if (totalMin >= 1440) {
      const d = Math.floor(totalMin / 1440)
      const h = Math.floor((totalMin % 1440) / 60)
      return h > 0 ? `${d}d${h}h` : `${d}d`
    }
    const h = Math.floor(totalMin / 60)
    const m = totalMin % 60
    return h > 0 ? `${h}h${m.toString().padStart(2, "0")}m` : `${m}m`
  }

  /**
   * L3 排序（designer 定稿 §三，替代 D8 三桶）：5% 量化降序 + 同档字母序。
   * 量化同样抗 ±0.5% 抖动，但不会把 46% 和 98% 排成邻居；● 负责定位路由号，不钉顶。
   */
  const magpieSorted = (m: MagpieSnapshot): MagpieAccountLike[] => {
    const quant = (a: MagpieAccountLike): number => Math.floor((magpiePrimaryWindow(a)?.usedPct ?? 0) / 5) * 5
    return [...m.accounts].sort((a, b) => {
      const d = quant(b) - quant(a)
      return d !== 0 ? d : a.label.localeCompare(b.label)
    })
  }

  /**
   * 默认视图行（oracle 聚合定则 2026-11-30）：多账号 provider 按「池」聚合显示。
   * 行描述符两形态：amount（有绝对量 → 剩 rem/limit）| pct（订阅窗 → 条+%）。
   * 路由 provider：有 Total 族 → 1 行合计；否则 short 族（resetAt 升序 ≤2）+ pool 补位 <2；
   * 单账号走同一算法退化（无 *N）。
   */
  const magpieDefaultRows = (
    m: MagpieSnapshot,
    providerOverride?: string,
  ): Array<{ kind: "amount" | "pct"; fam: MagpieWindowFamily }> => {
    const effective = m.route.provider ?? providerOverride
    const routed = m.accounts.filter((a) => a.provider === effective)
    const fams = magpieWindowFamilies(routed)
    const rows: Array<{ kind: "amount" | "pct"; fam: MagpieWindowFamily }> = []
    const total = fams.find((f) => f.total === true)
    if (total) {
      rows.push({ kind: total.limitNum !== undefined ? "amount" : "pct", fam: total })
      return rows
    }
    const short = fams
      .filter((f) => f.cycle === "short")
      .sort((a, b) => (a.resetAt ?? Infinity) - (b.resetAt ?? Infinity))
      .slice(0, 2)
    rows.push(...short.map((f) => ({ kind: (f.limitNum !== undefined ? "amount" : "pct") as "amount" | "pct", fam: f })))
    // short 不足 2：pool 族补位（最宽裕优先），回答「基础分用完了还有什么可用」
    if (rows.length < 2) {
      const pool = fams
        .filter((f) => f.cycle === "pool" && !rows.some((r) => r.fam.name === f.name))
        .sort((a, b) => a.usedPct - b.usedPct)
      for (const f of pool) {
        if (rows.length >= 2) break
        rows.push({ kind: f.limitNum !== undefined ? "amount" : "pct", fam: f })
      }
    }
    return rows
  }

  /**
   * L3 行构造（纯字符串，供列宽门与面板共用语义）：
   * 「●名 窗口 已用%」三列，条形图去掉（挤色块根因），百分比是唯一着色元素。
   * 死号合并：≥2 同族（label 去掉 #n 后相同）、同窗口短名、全 100% → 一行 `族*N` 灰字。
   */
  const magpieL3Rows = (m: MagpieSnapshot): Array<{ text: string; muted: boolean; routed: boolean }> => {
    const routed = m.route.provider
    const items = magpieSorted(m).map((a) => {
      const t = magpiePrimaryWindow(a)
      const pct = t ? Math.round(t.usedPct) : 0
      const wl = t ? t.label : "额度"
      return { label: a.label, pct, wl, routed: a.provider === routed, dead: pct >= 100 }
    })
    const rows: Array<{ text: string; muted: boolean; routed: boolean }> = []
    const deadFamily = new Map<string, { pct: number; wl: string; n: number; routed: boolean }>()
    for (const it of items) {
      if (!it.dead) continue
      const family = it.label.replace(/#\d+$/, "")
      const key = `${family}|${it.wl}`
      const acc = deadFamily.get(key)
      if (acc) acc.n += 1
      else deadFamily.set(key, { pct: it.pct, wl: it.wl, n: 1, routed: it.routed })
    }
    const mergedKeys = new Set([...deadFamily.entries()].filter(([, v]) => v.n >= 2).map(([k]) => k))
    for (const it of items) {
      if (it.dead) {
        const family = it.label.replace(/#\d+$/, "")
        const key = `${family}|${it.wl}`
        if (mergedKeys.has(key)) {
          const acc = deadFamily.get(key)!
          if (!it.label.endsWith(`#${acc.n}`)) continue // 同族只渲染一次（最后一个编号时输出）
          rows.push({ text: `${family}*${acc.n}  ${acc.wl}  ${acc.pct}%`, muted: true, routed: false })
          continue
        }
      }
      const mark = it.routed ? "●" : " "
      const name = it.label.length > 8 ? it.label.slice(0, it.label.startsWith("小浣熊") ? 5 : 7) + (it.label.includes("#") ? it.label.slice(-2) : "") : it.label
      rows.push({ text: `${mark}${name}  ${it.wl}  ${it.pct}%`, muted: it.dead, routed: it.routed })
    }
    return rows
  }

  /** L3 脚注（灰字）：被裁掉的活号数 + 无额度窗口账号数 */
  const magpieL3Footers = (m: MagpieSnapshot, shownCount: number): string[] => {
    const footers: string[] = []
    const hidden = m.accounts.length - shownCount
    if (hidden > 0) footers.push(`另 ${hidden} 个未列出`)
    if (m.noWindowAccounts.length > 0) footers.push(`另 ${m.noWindowAccounts.length} 个无额度窗口`)
    return footers
  }

  /** magpie 主体（designer 重设计：默认 5 行，一行一个问题、一个颜色信号、永不截断） */
  const magpieBody = (m: MagpieSnapshot): JSX.Element => {
    const rows: JSX.Element[] = []

    // 密钥受限条件行（仅 limited 时出现，唯一的前置例外）
    if (m.keyLimit?.limited === true) {
      rows.push(<Notice icon="!" text={`密钥 ${m.keyLimit.key} 受限`} fg={pal().error} />)
    }

    // ② 路由行：账号 + 实际服务的模型（servedModel，route?session= 独有）——
    // 「我现在用的到底是什么」的直接答案；served 缺席时退回路由组名（tier-fast）。
    // 本次快照没观测到 → 用持久化的上次观测（路由组配置稳定，历史依然准确）；
    // 从未观测过 → 模型名 + 灰字「路由待观测」，发第一条消息后几秒内自动补上
    const hint = props.routeHint?.()
    const acctRaw = m.route.provider ?? hint?.provider
    const acctLabel = acctRaw ? magpieProviderShort(acctRaw) : undefined
    const served = m.servedModel?.includes("/") ? m.servedModel.slice(m.servedModel.indexOf("/") + 1) : m.servedModel
    const modelLabel = served ?? magpieRouteModelLabel()
    // 在途子会话 join activeSessions：subagent 正在用的模型组（剔除主组），去重
    const children = props.subModels?.() ?? []
    const childIds = new Set(children.map((c) => c.id))
    const mainGroup = m.route.group
    const subGroups = new Set<string>()
    for (const a of m.activeSessions ?? []) {
      if (!childIds.has(a.session)) continue
      if (a.model === mainGroup) continue
      subGroups.add(a.model)
    }
    const subCount = subGroups.size
    const subSuffix = subCount > 0 ? ` +${subCount}` : ""
    const routeBase = acctLabel ? `${acctLabel} · ${modelLabel}` : modelLabel
    rows.push(
      <text>
        <span style={{ fg: pal().info }}>
          {truncateVisual(routeBase + subSuffix, gauge() - (m.route.activeNow ? 2 : 0) - (acctLabel ? 0 : 10))}
        </span>
        <Show when={m.route.activeNow}>
          <span style={{ fg: pal().accent }}>{" ●"}</span>
        </Show>
        <Show when={!acctLabel}>
          <span style={{ fg: pal().muted }}>{" · 路由待观测"}</span>
        </Show>
      </text>,
    )

    // ③④ 默认窗口行：`5h  ▓░░░░░░░  7%  4h12m` 一行一窗口（周期 ≤7d，按周期升序）
    const winRows = magpieDefaultRows(m, acctRaw)
    for (const { kind, fam } of winRows) {
      const cd = fam.sameReset && fam.resetAt !== undefined ? shortCountdown({ resetAt: fam.resetAt } as MagpieWindowLike) : ""
      if (kind === "amount") {
        // 剩 余/总量（用户定则：看总积分的「实际可用」，「剩」字标极性；% 保持全站已用口径）
        const rem = formatNumber(fam.remainingNum ?? 0)
        const lim = formatNumber(fam.limitNum ?? 0)
        const frac = `剩${rem}/${lim}`
        const pctText = `${Math.round(fam.usedPct)}%`
        // 阶梯（oracle §3.6）：放不下先丢倒计时 → *N → pct → 分母，永不截断
        const star = fam.counted > 1 ? `*${fam.counted}` : ""
        let label = fam.label + star
        let line = `${label} ${frac} ${pctText}`
        if (visualWidth(line) + (cd ? 1 + visualWidth(cd) : 0) <= gauge()) line += cd ? " " + cd : ""
        else if (star && visualWidth(`${fam.label} ${frac} ${pctText}`) + (cd ? 1 + visualWidth(cd) : 0) <= gauge()) {
          label = fam.label
          line = `${label} ${frac} ${pctText}` + (cd ? " " + cd : "")
        } else if (visualWidth(`${label} ${frac}`) + 1 + 4 <= gauge()) {
          line = `${label} ${frac} ${pctText}`
        } else {
          line = `${label} ${frac}`
        }
        rows.push(
          <text>
            <span style={{ fg: pal().muted }}>{truncateVisual(label, 6)}</span>
            <span style={{ fg: quotaColor(fam.usedPct, pal()) }}>{" " + frac}</span>
            <span style={{ fg: pal().muted }}>{" " + pctText}</span>
            <Show when={line.endsWith(cd) && cd !== ""}>
              <span style={{ fg: pal().muted }}>{cd}</span>
            </Show>
          </text>,
        )
        continue
      }
      // pct 形态（订阅窗/无绝对量族）：label*N + 条 + % + 倒计时
      const star = fam.counted > 1 ? `*${fam.counted}` : ""
      const pctText = `${Math.round(fam.usedPct)}%`.padStart(4)
      const barWidth = Math.max(1, Math.min(8, gauge() - 4 - 2 - 4 - 2 - 5 - visualWidth(star)))
      const bar = progressBar(fam.usedPct, barWidth)
      const cdText = cd === "" ? "" : (" ".repeat(Math.max(1, gauge() - 4 - visualWidth(star) - 1 - barWidth - 1 - 4 - 1 - visualWidth(cd))) + cd)
      rows.push(
        <text>
          <span style={{ fg: pal().muted }}>{truncateVisual(fam.label + star, 6)}</span>
          <span style={{ fg: pal().text }}>{" " + bar}</span>
          <span style={{ fg: quotaColor(fam.usedPct, pal()) }}>{" " + pctText}</span>
          <Show when={cdText}>
            <span style={{ fg: pal().muted }}>{cdText}</span>
          </Show>
        </text>,
      )
    }
    // 路由 provider 无任何额度窗口：如实一行，不顶替。
    // 两种情况：按量 key（zhipu 根本不在 quotas 条目里）/ 有条目但零窗口（免费号）
    if (acctRaw !== undefined && winRows.length === 0) {
      rows.push(<Notice icon=">" text="该账号无额度窗口（按量计费？）" fg={pal().muted} />)
    }

    // ⑤ 折叠头：`账号池 12/15 可用`——两种折叠态同一文案不跳变（designer §四）；
    // 颜色只在 usable < total 时转 warning
    const poolLine = `账号池 ${m.pool.usable}/${m.pool.total} 可用`
    rows.push(
      <text onMouseUp={toggleL3}>
        <span style={{ fg: pal().muted }}>{l3Open() ? FOLD_SUB_OPEN : FOLD_SUB_SHUT}</span>
        <span style={{ fg: m.pool.usable < m.pool.total ? pal().warning : pal().success }}>
          {truncateVisual(poolLine, gauge() - 2)}
        </span>
      </text>,
    )

    // L3 展开：账号行（三列无条形）+ 死号合并 + 灰字脚注
    if (l3Open()) {
      const l3rows = magpieL3Rows(m)
      const MAX = 12
      const shown = l3rows.slice(0, MAX)
      for (const r of shown) {
        rows.push(
          <text>
            <span style={{ fg: r.muted ? pal().muted : r.routed ? pal().accent : pal().info }}>
              {truncateVisual(r.text, gauge())}
            </span>
          </text>,
        )
      }
      // subagent 模型明细：在途子会话 join activeSessions → 模型组短名
      for (const g of [...subGroups].slice(0, 2)) {
        const shortModel = g.startsWith("group/") ? g.slice(6) : g
        rows.push(
          <text>
            <span style={{ fg: pal().muted }}>{truncateVisual(` 子代理 → ${shortModel}`, gauge())}</span>
          </text>,
        )
      }
      if (subGroups.size > 2) {
        rows.push(
          <text>
            <span style={{ fg: pal().muted }}>{` 另 ${subGroups.size - 2} 个子模型`}</span>
          </text>,
        )
      }
      for (const f of magpieL3Footers(m, shown.length)) {
        rows.push(
          <text>
            <span style={{ fg: pal().muted }}>{truncateVisual(f, gauge())}</span>
          </text>,
        )
      }
    }
    return <>{rows}</>
  }

  /** magpie 路由行的模型标签：宿主探测到的 modelID（tier-fast）。探测层没给就不编造。 */
  const magpieRouteModelLabel = (): string => props.routeModelID?.() ?? "magpie"

  /**
   * 百分比着色阈值（designer §三）：<70 默认色 / 70-89 黄 / ≥90 红。
   * quotaColor 就是这个阈值——常对面板是安静的（7% 和 50% 都不着色）。
   */
  function toggleL3(): void {
    setL3Open((prev) => {
      const next = !prev
      persist("magpie_l3", next)
      return next
    })
  }

  const body = (): JSX.Element => {
    const s = snap()
    if (!s) return <Notice icon=">" text="加载中…" fg={pal().muted} />
    // magpie 分支：快照带 magpie 字段即走聚合渲染（形状与五家完全不同）
    const m = magpieSnap()
    if (m && s.ok) {
      const rows: JSX.Element[] = []
      // stale 条件行：数据是上次快照的，本次刷新失败——必须可见（design D11）
      if (s.stale === true && s.error) rows.push(<Notice icon="!" text={truncateVisual(s.error, gauge() - 2)} fg={pal().warning} />)
      const magRows = magpieBody(m)
      return (
        <>
          {rows}
          {magRows}
        </>
      )
    }
    // 活跃 provider 还没探测到：这不是查询失败，是还没开始查。两者必须区分，
    // 否则启动头几秒会拿候选列表首个（GLM）的额度冒充当前 provider。
    if (s.detecting) return <Notice icon=">" text="探测当前 provider…" fg={pal().muted} />
    // 当前模型不在本插件支持范围（如 Claude）：这不是查询失败，是「查不了这个 provider」，
    // 所以给中性提示而不是红色报错。判断必须排在 !s.ok 前面 —— 这两种快照的 ok 都是 false。
    if (s.unsupported)
      return <Notice icon=">" text={`当前模型 ${s.unsupported} 不在本插件支持范围`} fg={pal().muted} />
    if (!s.ok) return <Notice icon="⚠" text={s.error ?? "查询失败"} fg={pal().error} />
    const q = s.quota
    if (!q) return <Notice icon=">" text="暂无数据" fg={pal().muted} />

    const rows: JSX.Element[] = []
    if (s.provider) rows.push(<LabeledValue label="平台:" value={s.provider} />)
    if (q.level) rows.push(<LabeledValue label="套餐:" value={q.level} />)
    for (const w of q.windows) rows.push(<QuotaBlock win={w} />)
    for (const e of q.extras) rows.push(<LabeledValue label={e.label} value={e.value} />)
    if (rows.length === 0) rows.push(<Notice icon=">" text="暂无数据" fg={pal().muted} />)
    return rows
  }

  return (
    <box
      {...borderProps()}
      ref={boxEl}
      paddingTop={0}
      paddingBottom={0}
      paddingLeft={borderVisible() ? 2 : 0}
      paddingRight={borderVisible() ? 2 : 0}
      flexDirection="column"
      gap={0}
      onSizeChange={measure}
    >
      <text onMouseUp={toggle}>
        <span style={{ fg: pal().muted }}>{open() ? FOLD_OPEN : FOLD_SHUT}</span>
        <span style={{ fg: pal().primary }}>{headTitle()}</span>
        <Show when={headMeta()}>
          <span style={{ fg: dimColor(pal().muted, 0.6) }}>{headMeta()}</span>
        </Show>
        <Show when={open() && headClock() && headPad()}>
          <span style={{ fg: snap()?.stale === true ? pal().warning : dimColor(pal().muted, 0.7) }}>
            {headPad() + headClock()}
          </span>
        </Show>
        <Show when={!open() && foldedPct() && foldedPad()}>
          <span style={{ fg: quotaColor(headPct() ?? 0, pal()) }}>{foldedPad() + foldedPct()}</span>
        </Show>
      </text>
      <Show when={open()}>
        <text fg={pal().muted}>{sep()}</text>
        {body()}
      </Show>
    </box>
  )

  function toggle(): void {
    setOpen((prev) => {
      const next = !prev
      persist("open", next)
      return next
    })
  }
}
