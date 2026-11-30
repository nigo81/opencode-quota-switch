// 共享数据契约：UI 层与 provider 层唯一的耦合点。
// 任何一方改动此文件，必须同步另一方——先改这里，再改实现。

/** 单个配额窗口（进度条一行）。余额类 provider 不产出 window，只产出 extra。 */
export type QuotaWindow = {
  /** 窗口名："5h" / "周" / "MCP" / "额度" */
  label: string
  /** 该窗口无限量（如 MiniMax 未购周包时周窗口恒为 status=3）。面板渲染为 ∞，不画条、无重置倒计时 */
  unlimited?: boolean
  /** 已用百分比 0-100。undefined 表示该窗口无百分比语义（不画进度条） */
  usedPct?: number
  used?: number
  limit?: number
  /** "HH:mm"（当天）或 "MM-DD"（跨天） */
  resetLabel?: string
}

/** 键值附加信息：套餐等级、余额、月消等 */
export type QuotaExtra = { label: string; value: string }

export type ProviderQuota = {
  level?: string
  windows: QuotaWindow[]
  extras: QuotaExtra[]
}

export type QuotaSnapshot = {
  /** 展示用 provider 名，如 "GLM" / "MiniMax" */
  provider: string
  ok: boolean
  error?: string
  quota?: ProviderQuota
  fetchedAt: number
  /**
   * 活跃 provider 还没探测到，尚未发起任何取数。
   * 与 ok=false 的「查询失败」区分开：这时展示「探测中…」，
   * 避免启动头几秒拿候选列表首个（GLM）的数据冒充当前 provider。
   */
  detecting?: boolean
  /**
   * 探测到的当前模型不在本插件支持范围（如 Claude）时的 providerID。
   * 与 detecting / ok=false 区分开：这不是查询失败，是「这个 provider 本插件查不了」，
   * 所以面板显示中性提示而不是红色报错；有上一次可保持的数据时则保持不动，不显示此提示。
   */
  unsupported?: string
  /**
   * magpie 失败降级（design D11）：本次刷新失败但保留了上次的快照数据。
   * 面板据此把头部时钟转 warning 色并加错误行——数据是旧的这件事必须可见。
   */
  stale?: boolean
}

// ---------------------------------------------------------------------------
// magpie 网关快照：独立契约，不动上面冻结的 QuotaSnapshot（单账号形状 + 已用% 语义由
// 各 adapter 自己保证；magpie 是「一个网关聚合多账号」的另一种形状，硬塞进 windows/
// extras 会把两边渲染逻辑搅在一起）。渲染层据此走 MagpiePanel 分支。
// ---------------------------------------------------------------------------

/** magpie 账号的额度窗口。usedPct 已换算成全站统一的已用% 口径（= 100 − remaining） */
export type MagpieWindow = {
  /** 网关原始窗口名（如 "5 hours" / "Daily pool"） */
  name: string
  /** ≤5 列短名（"5h" / "周" / "日池" / "积分"），供窄侧栏行 */
  label: string
  /** 已用百分比 0-100（clamp 后） */
  usedPct: number
  /** 绝对用量（网关 amount 字段，如基础积分 500 / 赠额 834.54）。积分池窗口显示 已用/总量 用 */
  usedNum?: number
  /** 绝对总量（网关 limit 字段，如 500 / 2944） */
  limitNum?: number
  /** Total 窗口标记（Total credits / 总积分 = 基础+赠额合计）。聚合主口径：有 Total 的 provider 只看它 */
  total?: true
  /** 重置/失效时刻（epoch ms）。resetsAt 优先，缺了用 runsOutAt */
  resetAt?: number
  /**
   * 周期分类（designer 定稿 §三，唯一契约改动）：
   * short = 会重置的短周期窗口（5h/日池/周，默认视图候选）；
   * long = 长周期窗口（月窗/试用/MCP，只进 L3，≥90% 且 >3d 才升级）；
   * pool = 积分/余额池（不重置或长周期，只进 L3）
   */
  cycle: "short" | "long" | "pool"
  /**
   * window = 会重置的配额窗口（有 resetsAt）；
   * credits-forever = 不重置的余额/赠额（只有 runsOutAt）；
   * unknown = 两个时间字段都没有（如实显示，不编重置时间）
   */
  resetKind: "window" | "credits-forever" | "unknown"
}

/** magpie 上游订阅账号（同 provider 多账号用 #n 判别，绝不渲染 user 原值） */
export type MagpieAccount = {
  /** 稳定唯一键：provider + "#" + 序号 */
  key: string
  /** 上游 provider id（如 zcode / workbuddy / raccoon）——路由归因的 join 键 */
  provider: string
  /** 展示短名（如 ZCode / WBuddy#1 / 小浣熊#2） */
  label: string
  plan?: string
  windows: MagpieWindow[]
  /** 路由观测命中该 provider（最近一次 concurrency 快照里有本组的在途请求） */
  active?: boolean
  /**
   * 账号来源：list = /quotas 列表（订阅/plan 类）；history = /quotas/history 合成
   *（coding plan key 如 zhipu，magpie 不把它标进 /quotas 列表，但 history 有它的窗口）
   */
  source?: "list" | "history"
  /** history 合成时的采样时刻（epoch ms）；history 采样间隔约 7-14 分钟 */
  sampledAt?: number
}

/** 同名窗口族聚合（designer/oracle 定则：多账号 provider 按「池」显示，不按单账号最紧窗口）
 *  剩余/总量 = Σ(各账号 remaining)/Σ(limit)，只计入同时有 usedNum+limitNum 的账号；% 按 limit 加权 */
export type MagpieWindowFamily = {
  /** 原始窗口名（族键，精确匹配不撞名） */
  name: string
  /** 短名（≤4 列，与单窗口共用 magpieWindowInfo） */
  label: string
  /** 计入 Σ 的账号数（缺 amount/limit 的账号不计入） */
  counted: number
  usedNum?: number
  limitNum?: number
  remainingNum?: number
  /** 已用%（按 limit 加权；无绝对量时 = 族内算术平均） */
  usedPct: number
  resetAt?: number
  /** 族内全部计入账号 resetAt 相同才为 true（不同不显示倒计时，不编造单一时刻） */
  sameReset: boolean
  resetKind: "window" | "credits-forever" | "unknown"
  cycle: "short" | "long" | "pool"
  total?: true
}

export type MagpieSnapshot = {
  /** 有配额窗口的账号（零窗口条目在 noWindowAccounts，不进列表） */
  accounts: MagpieAccount[]
  /** 有条目但零配额窗口的账号短名（排障信号：凭证过期/上游不暴露额度） */
  noWindowAccounts: string[]
  /** 上面对应的 provider id（供路由 join 判断） */
  noWindowProviders: string[]
  /** 池健康：usable = total − exhausted（主口径窗口——Total 优先，缺了最紧窗口——已用≥100% 的账号数） */
  pool: { usable: number; total: number; exhausted: number }
  /** 路由观测。provider=undefined 表示还没观测到过；activeNow=本次快照里有在途；group=当前组的网关模型 id */
  route: { provider?: string; group?: string; activeNow: boolean; observedAt: number }
  /** 路由命中的上游模型名（route?session= 独有，如 zhipu/glm-5.3-flash） */
  servedModel?: string
  /** 此刻全部在途请求（session 级）：subagent 模型显示的权威数据源（SDK Session 类型无 model 字段，session.list 不可靠） */
  activeSessions: Array<{ session: string; model: string; provider: string }>
  /** 本次快照里全部有在途请求的组（多模型观测，活跃组行用） */
  activeGroups: Array<{ group: string; provider: string }>
  /** 网关密钥限额（limit 端点；失败为 undefined） */
  keyLimit?: { key: string; limited: boolean }
  readAt: number
}

/** 宿主 provider 条目的最小形状（运行时逐字段收窄，不信任 SDK 类型） */
export type ProviderLike = {
  id?: string
  name?: string
  baseURL?: string
  apiKey?: string
}

/**
 * fetchQuota 的可选上下文。modelID = 宿主当前模型的 modelID；sessionID = 当前会话 id
 * （route?session= 用）；hintProvider = 持久化观测里的上次路由 provider（route 端点
 * 空手而归时，history 合成仍要按它补发——真机 2026-11-30：长 shell 执行期间
 * route?session= 偶发空，导致窗口行消失 + 误报「按量计费」）
 */
export type FetchCtx = { modelID?: string; sessionID?: string; hintProvider?: string }
