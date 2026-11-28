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
import type { MagpieSnapshot, QuotaSnapshot, QuotaWindow } from "../types.js"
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
    // magpie：折叠态显示 headline 的数值（各账号最紧窗口里最宽裕的那个，评审 P1-2）
    const m = magpieSnap()
    if (m) {
      const routed = m.route.provider
      const alive = (w: MagpieWindowLike): boolean => w.usedPct < 100
      if (routed) {
        const perAccount = m.accounts
          .filter((a) => a.provider === routed)
          .map((a) => a.windows.filter(alive).reduce<number | undefined>(
            (worst, w) => (worst === undefined || w.usedPct > worst ? w.usedPct : worst),
            undefined,
          ))
          .filter((x): x is number => x !== undefined)
        if (perAccount.length > 0) return Math.min(...perAccount)
        return 0
      }
      const all = m.accounts.flatMap((a) => a.windows.filter(alive))
      if (all.length === 0) return 0
      return all.reduce((b, w) => (w.usedPct > b ? w.usedPct : b), 0)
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

  /**
   * L3 排序（design D8，排序恒等门断言）：
   * 路由 provider 置顶 → 已用% 降序分桶（≥30% / 10-30% / <10%）→ 桶内字母序。
   * 只跨桶换行：±0.5% 的抖动在桶内不改变顺序。
   */
  const magpieSorted = (m: MagpieSnapshot): MagpieAccountLike[] => {
    const bucket = (pct: number): number => (pct >= 30 ? 0 : pct >= 10 ? 1 : 2)
    const routed = m.route.provider
    const top = m.accounts.filter((a) => a.provider === routed)
    const rest = m.accounts.filter((a) => a.provider !== routed)
    const byTight = (a: MagpieAccountLike): number => {
      const t = magpieTightest(a)
      return t ? t.usedPct : 0
    }
    const cmp = (a: MagpieAccountLike, b: MagpieAccountLike): number => {
      const ba = bucket(byTight(a))
      const bb = bucket(byTight(b))
      if (ba !== bb) return ba - bb
      return a.provider.localeCompare(b.provider) || a.label.localeCompare(b.label)
    }
    return [...top.sort((a, b) => byTight(b) - byTight(a)), ...rest.sort(cmp)]
  }

  const magpieTightest = (a: MagpieAccountLike): MagpieWindowLike | undefined => {
    if (a.windows.length === 0) return undefined
    return [...a.windows].sort((x, y) => {
      if (y.usedPct !== x.usedPct) return y.usedPct - x.usedPct
      const rx = x.resetAt ?? Number.POSITIVE_INFINITY
      const ry = y.resetAt ?? Number.POSITIVE_INFINITY
      return ry - rx
    })[0]
  }

  /**
   * 折叠态 headline（design D7，oracle 评审 P1-2 修正）：路由已知 → 该 provider
   * **各账号取自己的最紧窗口，再取最宽裕的账号**（回答「还能不能用」）；
   * 路由未知 → 全局活窗口最紧。候选排除耗尽（usedPct>=100）——folded 算法门断言。
   */
  const magpieHeadline = (m: MagpieSnapshot): string => {
    const routed = m.route.provider
    const alive = (w: MagpieWindowLike): boolean => w.usedPct < 100
    const tightestOf = (a: MagpieAccountLike): MagpieWindowLike | undefined => {
      const cand = a.windows.filter(alive)
      if (cand.length === 0) return undefined
      return cand.reduce((worst, w) => (w.usedPct > worst.usedPct ? w : worst), cand[0])
    }
    if (routed) {
      const perAccount = m.accounts
        .filter((a) => a.provider === routed)
        .map((a) => ({ label: a.label, tight: tightestOf(a) }))
        .filter((x): x is { label: string; tight: MagpieWindowLike } => x.tight !== undefined)
      if (perAccount.length > 0) {
        // 最宽裕账号 = 最紧窗口已用% 最低的那个
        const best = perAccount.reduce((b, x) => (x.tight.usedPct < b.tight.usedPct ? x : b), perAccount[0])
        return `${best.label} ${formatPercentage(best.tight.usedPct)}`
      }
      // 路由 provider 的窗口全耗尽：显示 0%（真信号），label 照常
      const label = m.accounts.find((a) => a.provider === routed)?.label
      if (label) return `${label} 0%`
      // 路由 provider 无条目（如按量 key Zhipu）：如实无窗口
      if (m.noWindowProviders.includes(routed)) return "无窗口"
      return "—"
    }
    const all = m.accounts.flatMap((a) => a.windows.filter(alive))
    if (all.length === 0) return "0%"
    const tightest = all.reduce((b, w) => (w.usedPct > b.usedPct ? w : b), all[0])
    return `最紧 ${formatPercentage(tightest.usedPct)}`
  }

  /** magpie 主体（design 版式：路由行 / 最紧窗口 / 活跃组行 / 条件行 / L3） */
  const magpieBody = (m: MagpieSnapshot): JSX.Element => {
    const rows: JSX.Element[] = []

    // 池健康行
    rows.push(
      <text>
        <span style={{ fg: m.pool.exhausted > 0 ? pal().warning : pal().success }}>
          {`可用 ${m.pool.usable}/${m.pool.total}`}
        </span>
        <Show when={m.pool.exhausted > 0}>
          <span style={{ fg: pal().error }}>{` · 耗尽 ${m.pool.exhausted}`}</span>
        </Show>
      </text>,
    )

    // 密钥受限条件行（仅 limited 时出现）
    if (m.keyLimit?.limited === true) {
      rows.push(<Notice icon="!" text={`密钥 ${m.keyLimit.key} 受限`} fg={pal().error} />)
    }

    // 路由行：● = 最近一次 concurrency 快照有在途（事件驱动补采，D6）；
    // 空闲去 ● 不删行；未观测显示「路由待观测」
    const routeLabel = m.route.provider
      ? `${magpieRouteModelLabel()} · ${m.route.provider}`
      : "路由待观测"
    rows.push(
      <text>
        <span style={{ fg: pal().info }}>{truncateVisual(routeLabel, Math.max(1, gauge() - 2))}</span>
        <Show when={m.route.activeNow}>
          <span style={{ fg: pal().accent }}>{" ●"}</span>
        </Show>
      </text>,
    )

    // 路由 provider 的最紧 2 个窗口（复用 QuotaBlock 的 3 行/窗口视觉）
    const routedAccounts = m.accounts.filter((a) => a.provider === m.route.provider)
    const topWindows: MagpieWindowLike[] = routedAccounts
      .flatMap((a) => a.windows)
      .sort((a, b) => b.usedPct - a.usedPct)
      .slice(0, 2)
    if (m.route.provider !== undefined && topWindows.length === 0 && m.noWindowProviders.includes(m.route.provider)) {
      rows.push(<Notice icon=">" text="无窗口（按量计费？）" fg={pal().muted} />)
    }
    for (const w of topWindows) {
      rows.push(
        <MagpieWindowBlock
          win={w}
          now={now()}
        />,
      )
    }

    // 其他活跃组行（会话内观测，最多 3 组）——数据来自快照的 activeGroups（多模型观测），
    // 排除当前组（键=网关模型 id，与写入侧同形，评审 P1-3）
    for (const g of m.activeGroups ?? []) {
      if (g.group === m.route.group || g.group === magpieRouteModelLabel()) continue
      const hasWindow = !m.noWindowProviders.includes(g.provider)
      const line = `${g.group} → ${g.provider}${hasWindow ? "" : " 无窗口"}`
      rows.push(
        <text>
          <span style={{ fg: pal().muted }}>{truncateVisual(line, gauge())}</span>
        </text>,
      )
    }

    // L3 折叠头 + 展开（评审 P1-8：分段拼装，放不下先丢「· 另 N 账号」，绝不折行）
    const l3 = magpieSorted(m)
    const routedKeys = new Set(m.accounts.filter((a) => a.provider === m.route.provider).map((a) => a.key))
    const l3Head = (): string => (l3Open() ? `▾ 账号 ${l3.length}` : `▸ 账号 ${magpieHeadline(m)}`)
    const l3Tail = (): string => {
      if (l3Open()) return m.noWindowAccounts.length > 0 ? `· 无数据${m.noWindowAccounts.length}` : ""
      const others = Math.max(0, l3.length - 1)
      return others > 0 ? `· 另 ${others}` : ""
    }
    const l3TailBudget = (): string => {
      const tail = l3Tail()
      if (tail === "") return ""
      const room = gauge() - visualWidth(l3Head()) - 1
      return room >= visualWidth(tail) ? ` ${tail}` : ""
    }
    rows.push(
      <text onMouseUp={toggleL3}>
        <span style={{ fg: pal().muted }}>{l3Open() ? FOLD_SUB_OPEN : FOLD_SUB_SHUT}</span>
        <span style={{ fg: pal().info }}>{truncateVisual(l3Head(), gauge())}</span>
        <Show when={l3TailBudget()}>
          <span style={{ fg: pal().muted }}>{l3TailBudget()}</span>
        </Show>
      </text>,
    )
    if (l3Open()) {
      const MAX = 12
      const top = l3.filter((a) => routedKeys.has(a.key))
      const rest = l3.filter((a) => !routedKeys.has(a.key))
      const all = [...top, ...rest]
      const shown = all.slice(0, MAX)
      for (const a of shown) {
        const t = magpieTightest(a)
        if (!t) continue
        const isRouted = routedKeys.has(a.key)
        const mark = isRouted ? "●" : " "
        const name = truncateVisual(a.label, 8)
        const wlabel = truncateVisual(t.label, 4)
        const bar = progressBar(t.usedPct, 4)
        const pctText = `${Math.round(t.usedPct)}%`.padStart(4)
        rows.push(
          <text>
            <span style={{ fg: isRouted ? pal().accent : pal().muted }}>{mark}</span>
            <span style={{ fg: pal().info }}>{name}</span>
            <span style={{ fg: pal().muted }}>{" " + wlabel}</span>
            <span style={{ fg: quotaColor(t.usedPct, pal()) }}>{" " + bar + pctText}</span>
          </text>,
        )
      }
      const tail = all.length - shown.length
      if (tail > 0) rows.push(<Notice icon=" " text={`…另 ${tail} 个`} fg={pal().muted} />)
    }
    return <>{rows}</>
  }

  /**
   * magpie 路由行的模型标签：宿主探测到的 modelID（tier-fast）。
   * 探测层没给（第 2 层以后的反推路径）就退回快照 provider 名，不编造。
   */
  const magpieRouteModelLabel = (): string => props.routeModelID?.() ?? "magpie"

  /** magpie 账号窗口块：与五家 QuotaBlock 同视觉（名称/满宽条/重置行），数据形状不同 */
  const MagpieWindowBlock = (p: { win: MagpieWindowLike; now: number }): JSX.Element => {
    const pct = (): number => p.win.usedPct
    const pctText = (): string => formatPercentage(pct())
    const pctPad = (): string => " ".repeat(Math.max(BAR_GAP, PCT_WIDTH - visualWidth(pctText())))
    const barWidth = (): number => Math.max(1, gauge() - BAR_BRACKETS - visualWidth(pctPad()) - visualWidth(pctText()))
    const barFits = (): boolean => gauge() - BAR_BRACKETS - visualWidth(pctPad()) - visualWidth(pctText()) >= 1

    const resetAt = p.win.resetAt
    const countdown = (): string => {
      if (resetAt === undefined) return ""
      const diff = resetAt - p.now
      if (diff <= 0) return ""
      return formatResetCountdown(resetAt, p.now)
    }
    const resetLine = (): string => {
      if (p.win.resetKind === "credits-forever") return "积分余额 · 不重置"
      if (resetAt === undefined) return "重置: —"
      const c = countdown()
      return c === "" ? "" : `重置: ${c}`
    }

    return [
      <text>
        <span style={{ fg: pal().info }}>{truncateVisual(p.win.label, Math.max(1, gauge()))}</span>
      </text>,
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
      </Show>,
      <Show when={resetLine() !== ""}>
        <text>
          <span style={{ fg: pal().muted }}>{truncateVisual(resetLine(), gauge())}</span>
        </text>
      </Show>,
    ]
  }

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
