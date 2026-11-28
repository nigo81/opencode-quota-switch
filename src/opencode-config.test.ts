// opencode 配置源测试：双 schema / JSONC / {env:} 展开 / trace 脱敏。
// 全部走临时目录（OPENCODE_CONFIG_DIR），不碰真实 ~/.config/opencode。

import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, test } from "node:test"
import { configProviders, configTrace, resetConfigCache, stripJsonComments } from "./opencode-config.js"

const cleanups: Array<() => void> = []
afterEach(() => {
  cleanups.forEach((f) => f())
  cleanups.length = 0
  delete process.env.OPENCODE_CONFIG_DIR
  resetConfigCache()
})

function withConfigDir(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "oqs-config-"))
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(dir, name), content)
  process.env.OPENCODE_CONFIG_DIR = dir
  resetConfigCache() // 每个用例独立目录，清掉上一例的 TTL 缓存
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test("stripJsonComments：字符串内的 // 不被当注释", () => {
  const src = `{
    // 行注释
    "url": "https://example.com/v1", /* 块注释 */
    "n": 1
  }`
  const parsed = JSON.parse(stripJsonComments(src))
  assert.equal(parsed["url"], "https://example.com/v1")
  assert.equal(parsed["n"], 1)
})

test("v2 schema：providers.<id>.settings + models.<键>.modelID", () => {
  withConfigDir({
    "opencode.json": JSON.stringify({
      providers: {
        magpie: {
          name: "Magpie 统一网关",
          settings: { baseURL: "https://host:999/v1", apiKey: "sk-test" },
          models: { "tier-fast": { modelID: "group/tier-fast" } },
        },
      },
    }),
  })
  const list = configProviders()
  const mag = list.find((p) => p.id === "magpie")
  assert.ok(mag)
  assert.equal(mag.baseURL, "https://host:999/v1")
  assert.equal(mag.apiKey, "sk-test")
})

test("stripJsonComments：尾逗号被移除（本机真实 jsonc 有这种写法）", () => {
  const src = `{
    "providers": {
      "magpie": {
        "settings": {
          "baseURL": "https://h:1/v1",
          "apiKey": "k",
        },
      },
    },
    // 注释后跟尾逗号
    "x": [1, 2, 3,],
  }`
  const parsed = JSON.parse(stripJsonComments(src))
  assert.equal(parsed["providers"]["magpie"]["settings"]["apiKey"], "k")
  assert.deepEqual(parsed["x"], [1, 2, 3])
})

test("v1 schema：provider.<id>.options + models.<键>.id", () => {
  withConfigDir({
    "opencode.jsonc": `{
      // v1 写法
      "provider": {
        "magpie": {
          "options": { "baseURL": "http://127.0.0.1:3425", "apiKey": "magpie" },
          "models": { "auto": { "id": "auto/auto" } }
        }
      }
    }`,
  })
  const list = configProviders()
  const mag = list.find((p) => p.id === "magpie")
  assert.ok(mag)
  assert.equal(mag.baseURL, "http://127.0.0.1:3425")
  assert.equal(mag.apiKey, "magpie")
})

test("双文件合并：json 与 jsonc 同读，同 id 以 json 优先", () => {
  withConfigDir({
    "opencode.json": JSON.stringify({
      providers: { magpie: { settings: { baseURL: "https://from-json:1/v1", apiKey: "a" } } },
    }),
    "opencode.jsonc": `{"providers": {"magpie": {"settings": {"baseURL": "https://from-jsonc:2/v1", "apiKey": "b"}}}}`,
  })
  const mag = configProviders().find((p) => p.id === "magpie")!
  assert.equal(mag.baseURL, "https://from-json:1/v1")
})

test("{env:VAR} 展开；{file:} 报错", () => {
  process.env.OQS_TEST_KEY = "sk-env"
  withConfigDir({
    "opencode.json": JSON.stringify({
      providers: { magpie: { settings: { baseURL: "https://h:1/v1", apiKey: "{env:OQS_TEST_KEY}" } } },
    }),
  })
  assert.equal(configProviders().find((p) => p.id === "magpie")?.apiKey, "sk-env")

  withConfigDir({
    "opencode.json": JSON.stringify({
      providers: { magpie: { settings: { baseURL: "https://h:1/v1", apiKey: "{file:/tmp/k}" } } },
    }),
  })
  // {file:} 不支持 → 条目按无 key 处理（不抛：抛出去会炸掉整个插件 setup，评审 P1-6）
  const noKey = configProviders().find((p) => p.id === "magpie")
  assert.ok(noKey)
  assert.equal(noKey.apiKey, undefined)
})

test("configTrace：只回显 id，不含 URL/key", () => {
  withConfigDir({
    "opencode.json": JSON.stringify({
      providers: { magpie: { settings: { baseURL: "https://secret-host:999/v1", apiKey: "sk-secret" } } },
    }),
  })
  const t = configTrace()
  assert.ok(t.includes("magpie"))
  assert.ok(!t.includes("secret-host"))
  assert.ok(!t.includes("sk-secret"))
})

test("坏文件容错：jsonc 语法错误时跳过该文件不抛", () => {
  const dir = withConfigDir({ "opencode.jsonc": "{ not json" })
  assert.equal(dir.length > 0, true)
  // 无 magpie 条目，列表为空但不抛
  assert.equal(configProviders().some((p) => p.id === "magpie"), false)
})
