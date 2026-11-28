// opencode 配置文件凭证源：magpie 的 baseURL + apiKey 只在 opencode.json(c) 里
// （auth.json / SQLite credential 表实测都没有 magpie 条目，且这两条路从不带 baseURL）。
//
// 安全纪律（沿用 authfile.ts）：apiKey 只在内存里传给网关自己的 origin，绝不落盘、
// 绝不进日志；configTrace() 只回显 provider id 列表。

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { ProviderLike } from "./types.js"

/** 配置条目的 models 段：键 → 网关模型 id（如 tier-fast → group/tier-fast） */
export type ConfigModels = Record<string, string>

export type ConfigProvider = ProviderLike & { models?: ConfigModels }

/** 模型键 → 网关模型 id 的映射（跨所有配置 provider 合并；magpie 渲染要用） */
const modelsCache: { map: ConfigModels } = { map: {} }

/** opencode 配置目录：$OPENCODE_CONFIG_DIR，否则 ~/.config/opencode */
function configDir(): string {
  const env = process.env.OPENCODE_CONFIG_DIR
  if (env && env.trim() !== "") return env
  return path.join(os.homedir(), ".config", "opencode")
}

/**
 * JSONC 去注释 + 去尾逗号：字符串感知（不碰字符串字面量内部的 //，如 URL 的 https://）。
 * 尾逗号：`}`/`]` 前的 `,` 直接丢弃（本机真实 opencode.jsonc 实测就有，oracle 评审 P1-5）。
 */
export function stripJsonComments(src: string): string {
  let out = ""
  let i = 0
  const n = src.length
  let inStr = false
  let esc = false
  // 尾逗号判定：当前字符是 `,`（调用方保证），且源串 i 之后（跳过注释/空白）的
  // 下一个有效字符是 `}` 或 `]`
  const isTrailingComma = (): boolean => {
    let k = i + 1
    while (k < n) {
      if (src[k] === "/" && src[k + 1] === "/") {
        while (k < n && src[k] !== "\n") k += 1
        continue
      }
      if (src[k] === "/" && src[k + 1] === "*") {
        k += 2
        while (k < n && !(src[k] === "*" && src[k + 1] === "/")) k += 1
        k += 2
        continue
      }
      if (src[k] === " " || src[k] === "\t" || src[k] === "\n" || src[k] === "\r") {
        k += 1
        continue
      }
      return src[k] === "}" || src[k] === "]"
    }
    return false
  }
  while (i < n) {
    const c = src[i]
    if (inStr) {
      out += c
      if (esc) esc = false
      else if (c === "\\") esc = true
      else if (c === '"') inStr = false
      i += 1
      continue
    }
    if (c === '"') {
      inStr = true
      out += c
      i += 1
      continue
    }
    if (c === "," && isTrailingComma()) {
      // 尾逗号：丢弃。out 里已输出过这个逗号吗？没有——isTrailingComma 在输出前调用。
      // 但注意 src[i]===',' 还没 out +=，直接跳过即可。
      i += 1
      continue
    }
    if (c === "/" && src[i + 1] === "/") {
      while (i < n && src[i] !== "\n") i += 1
      continue
    }
    if (c === "/" && src[i + 1] === "*") {
      i += 2
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i += 1
      i += 2
      continue
    }
    out += c
    i += 1
  }
  return out
}

/** 宽松解析：普通 JSON 直接 parse；失败则去注释后重试（.jsonc 场景） */
function parseConfigFile(raw: string): Record<string, unknown> | undefined {
  const tryParse = (s: string): Record<string, unknown> | undefined => {
    try {
      const v = JSON.parse(s) as unknown
      return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
    } catch {
      return undefined
    }
  }
  return tryParse(raw) ?? tryParse(stripJsonComments(raw))
}

/** {env:VAR} 占位展开；返回 undefined 表示该占位用不了（非 magpie 条目静默跳过） */
function resolveApiKey(v: unknown): { ok: true; value?: string } | { ok: false; reason: string } {
  if (typeof v !== "string") return { ok: true, value: undefined }
  const t = v.trim()
  if (t === "") return { ok: true, value: undefined }
  const envM = /^\{env:([^}]+)\}$/.exec(t)
  if (envM) {
    const val = process.env[envM[1]]
    return { ok: true, value: val && val.trim() !== "" ? val : undefined }
  }
  if (/^\{file:/.test(t)) {
    return { ok: false, reason: `apiKey 使用了 {file:} 占位，本插件不支持（请改用明文或 {env:VAR}）` }
  }
  return { ok: true, value: t }
}

/** 从单个配置根对象里收 provider 条目。v2 providers.<id>.settings / v1 provider.<id>.options 双 schema */
function collectProviders(root: Record<string, unknown>): ConfigProvider[] {
  const out: ConfigProvider[] = []
  const sections: unknown[] = [root["providers"], root["provider"]]
  for (const section of sections) {
    const rec = section !== null && typeof section === "object" && !Array.isArray(section)
      ? (section as Record<string, unknown>)
      : undefined
    if (!rec) continue
    for (const [id, value] of Object.entries(rec)) {
      const entry = value !== null && typeof value === "object" ? (value as Record<string, unknown>) : undefined
      if (!entry) continue
      const settings =
        (entry.settings !== null && typeof entry.settings === "object" ? (entry.settings as Record<string, unknown>) : undefined) ??
        (entry.options !== null && typeof entry.options === "object" ? (entry.options as Record<string, unknown>) : undefined)
      if (!settings) continue
      const baseURL = typeof settings.baseURL === "string" && settings.baseURL.trim() !== "" ? settings.baseURL : undefined
      // {file:} 等不支持的占位：该条目按无 key 处理（不抛——抛出去会炸掉整个插件 setup，
      // oracle 评审 P1-6）；magpie adapter 取数时发现没 key 会给出明确中文文案。
      const keyRes = resolveApiKey(settings.apiKey)
      const apiKey = keyRes.ok ? keyRes.value : undefined
      const name = typeof entry.name === "string" ? entry.name : undefined
      const models: ConfigModels = {}
      const modelsRaw = entry.models
      if (modelsRaw !== null && typeof modelsRaw === "object") {
        for (const [key, mv] of Object.entries(modelsRaw as Record<string, unknown>)) {
          const mr = mv !== null && typeof mv === "object" ? (mv as Record<string, unknown>) : undefined
          const mid = typeof mr?.modelID === "string" ? mr.modelID : typeof mr?.id === "string" ? mr.id : undefined
          if (mid) models[key] = mid
        }
      }
      out.push({ id, name, baseURL, apiKey, models: Object.keys(models).length > 0 ? models : undefined })
    }
  }
  return out
}

let cache: { at: number; list: ConfigProvider[] } | null = null
const TTL_MS = 30_000

/**
 * opencode 配置里的 provider 条目（带 baseURL 与 models 映射）。
 * opencode.json 与 opencode.jsonc 都读、都合并（实测两文件可以同时生效）。
 * 配置语法坏 → 跳过该文件（不抛）；凭证占位不支持（如 {file:}）→ 该条目按无 key 处理，
 * magpie 取数时才报错（抛出去会炸掉整个插件 setup，oracle 评审 P1-6）。
 */
export function configProviders(): ConfigProvider[] {
  const now = Date.now()
  if (cache && now - cache.at < TTL_MS) return cache.list
  const dir = configDir()
  const list: ConfigProvider[] = []
  const seen = new Set<string>()
  for (const fname of ["opencode.json", "opencode.jsonc"]) {
    const p = path.join(dir, fname)
    try {
      if (!fs.existsSync(p)) continue
      const root = parseConfigFile(fs.readFileSync(p, "utf8"))
      if (!root) continue
      const entries = collectProviders(root)
      for (const entry of entries) {
        if (entry.id !== undefined && seen.has(entry.id)) continue
        if (entry.id !== undefined) seen.add(entry.id)
        list.push(entry)
      }
    } catch {
      // 单个文件坏了不影响另一个：继续
    }
  }
  // 合并全部 models 映射（供 magpie 把模型键 tier-fast 映射到 group/tier-fast）
  const map: ConfigModels = {}
  for (const p of list) Object.assign(map, p.models ?? {})
  modelsCache.map = map
  cache = { at: now, list }
  return list
}

/** 模型键 → 网关模型 id（configProviders 的伴随缓存；未命中返回 undefined） */
export function configModelID(modelKey: string): string | undefined {
  return modelsCache.map[modelKey]
}

/** 给人看的来源摘要：只回显 id 列表，绝不回显 URL/key */
export function configTrace(): string {
  return `opencode.json(c) [${configProviders().map((p) => p.id).join(",") || "(空)"}]`
}

/** 测试用：清 TTL 缓存 */
export function resetConfigCache(): void {
  cache = null
  modelsCache.map = {}
}
