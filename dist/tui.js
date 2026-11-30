// main.ts
import { createSignal as createSignal2 } from "solid-js";
import { createComponent } from "@opentui/solid";
import fs4 from "node:fs";
import os4 from "node:os";
import path4 from "node:path";

// src/active-provider.ts
function rec(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? v : void 0;
}
function isSubSession(s) {
  for (const key of ["parentID", "parent_id"]) {
    const v = s[key];
    if (typeof v === "string" && v !== "") return true;
  }
  return false;
}
function sessionTimeScore(s) {
  const t = s.time;
  if (typeof t === "number") return { t, by: "time", tier: 1 };
  const r = rec(t);
  if (!r) return void 0;
  const viewed = r.viewed;
  if (typeof viewed === "number") return { t: viewed, by: "time.viewed", tier: 1 };
  for (const k of ["updated", "created"]) {
    const v = r[k];
    if (typeof v === "number") return { t: v, by: `time.${k}`, tier: 2 };
  }
  for (const k of Object.keys(r)) {
    const v = r[k];
    if (typeof v === "number") return { t: v, by: `time.${k}`, tier: 2 };
  }
  return void 0;
}
function rankSessions(list) {
  const cands = [];
  for (const item of list) {
    const s = rec(item);
    if (!s) continue;
    if (isSubSession(s)) continue;
    const score = sessionTimeScore(s);
    if (!score) continue;
    cands.push({ s, t: score.t, by: score.by, tier: score.tier });
  }
  cands.sort((a, b) => a.tier - b.tier || b.t - a.t);
  return cands;
}
function collectChildSessions(arr, mainID, nowMs) {
  const cutoff = nowMs - 15 * 6e4;
  const out = /* @__PURE__ */ new Map();
  for (const s of arr) {
    if (!isSubSession(s)) continue;
    const parent = typeof s.parentID === "string" ? s.parentID : typeof s.parent_id === "string" ? s.parent_id : void 0;
    if (parent !== mainID) continue;
    const score = sessionTimeScore(s);
    if (score && score.t < cutoff) continue;
    const id = typeof s.id === "string" ? s.id : void 0;
    if (!id) continue;
    out.set(id, score?.t ?? 0);
  }
  return [...out.entries()].map(([id, updated]) => ({ id, updated })).sort((a, b) => b.updated - a.updated);
}
function pickMostViewedSession(list) {
  const best = rankSessions(list)[0];
  if (!best) return void 0;
  const id = typeof best.s.id === "string" ? best.s.id : void 0;
  const rankBy = best.tier === 1 ? `viewed(${best.by})` : `\u515C\u5E95(${best.by})`;
  return { session: best.s, id, rankBy };
}
var KEY_LIST_MAX = 12;
function keyList(v) {
  const r = rec(v);
  if (!r) return typeof v;
  const keys = Object.keys(r);
  const head = keys.slice(0, KEY_LIST_MAX).join(",");
  return keys.length > KEY_LIST_MAX ? `${head} \u2026(+${keys.length - KEY_LIST_MAX})` : head;
}
function pickProviderIDFromModelLike(m, known) {
  if (typeof m === "string") return providerIDFromModelString(m, known);
  const r = rec(m);
  if (!r) return void 0;
  for (const key of ["providerID", "providerId", "provider_id"]) {
    const v = r[key];
    if (typeof v === "string" && v !== "") return v;
  }
  for (const key of ["info", "model"]) {
    const sub = rec(r[key]);
    if (!sub) continue;
    const v = pickProviderIDFromModelLike(sub, known);
    if (v) return v;
  }
  for (const key of ["modelID", "modelId", "id", "name", "label"]) {
    const v = r[key];
    if (typeof v === "string" && v !== "") {
      const fromString = providerIDFromModelString(v, known);
      if (fromString) return fromString;
    }
  }
  return void 0;
}
function providerIDFromModelString(s, known) {
  const t = s.trim();
  if (!looksLikeProviderID(t)) return void 0;
  const slash = t.indexOf("/");
  if (slash > 0) return t.slice(0, slash);
  if (known?.includes(t)) return t;
  return void 0;
}
function looksLikeProviderID(s) {
  if (s === "" || s.length > 80) return false;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*(\/[a-zA-Z0-9._-]+)*$/.test(s)) return false;
  for (const p of ["ses_", "msg_", "prt_", "per_", "cmt_"]) if (s.startsWith(p)) return false;
  return true;
}
function providerIDFromMessages(payload, known) {
  const messages = Array.isArray(payload) ? payload : rec(payload)?.data;
  if (!Array.isArray(messages)) return void 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const r = rec(messages[i]);
    if (!r) continue;
    const info = rec(r.info) ?? r;
    for (const key of ["providerID", "providerId"]) {
      const v = info[key];
      if (typeof v === "string" && v !== "") return v;
    }
    const modelStr = info.modelID ?? info.modelId;
    if (typeof modelStr === "string") {
      const fromString = providerIDFromModelString(modelStr, known);
      if (fromString) return fromString;
    }
  }
  return void 0;
}
function errText(e) {
  return e instanceof Error ? e.message.split("\n")[0] : "?";
}
function isThenable(v) {
  return typeof v === "object" && v !== null && typeof v.then === "function";
}
var SESSION_WRITE_PREFIXES = [
  "set",
  "update",
  "delete",
  "remove",
  "abort",
  "cancel",
  "write",
  "create",
  "move",
  "rename",
  "archive",
  "restore",
  "revert",
  "clear",
  "reset",
  "start",
  "stop",
  "run",
  "execute",
  "submit"
];
function isWriteLikeKey(key) {
  const k = key.toLowerCase();
  return SESSION_WRITE_PREFIXES.some((p) => k.startsWith(p));
}
async function detectActiveProvider(api, opts = {}) {
  const notes = [];
  const known = opts.known ?? [];
  const a = rec(api) ?? {};
  const ui = rec(a.ui) ?? {};
  const client = rec(a.client) ?? {};
  const wantID = typeof opts.sessionID === "string" ? opts.sessionID.trim() : "";
  const SESSION_LIST_LIMIT = 200;
  let listPromise;
  const fetchSessionList = () => {
    if (listPromise) return listPromise;
    listPromise = (async () => {
      const sessionNS = rec(client.session) ?? {};
      const listFn = sessionNS.list;
      if (typeof listFn !== "function") return void 0;
      const shape = (res) => {
        if (Array.isArray(res)) return res;
        const data = rec(res)?.data;
        return Array.isArray(data) ? data : void 0;
      };
      try {
        const res = await listFn.call(sessionNS, { limit: SESSION_LIST_LIMIT });
        const arr2 = shape(res);
        if (arr2 && arr2.length > 0) {
          notes.push(`\u4F1A\u8BDD\u5217\u8868\uFF1Aclient.session.list(limit=${SESSION_LIST_LIMIT}) \u2192 ${arr2.length} \u6761`);
          return arr2;
        }
        notes.push(
          arr2 ? `\u4F1A\u8BDD\u5217\u8868\uFF1Aclient.session.list(limit=${SESSION_LIST_LIMIT}) \u8FD4\u56DE\u7A7A\uFF0C\u518D\u8BD5\u65E0\u53C2\u8C03\u7528` : "\u4F1A\u8BDD\u5217\u8868\uFF1A\u5E26 limit \u8C03\u7528\u8FD4\u56DE\u5F62\u72B6\u5F02\u5E38\uFF0C\u518D\u8BD5\u65E0\u53C2\u8C03\u7528"
        );
      } catch (e) {
        notes.push(`\u4F1A\u8BDD\u5217\u8868\uFF1A\u5E26 limit \u8C03\u7528\u629B\u5F02\u5E38\uFF08${errText(e)}\uFF09\uFF0C\u9000\u56DE\u65E0\u53C2\u8C03\u7528`);
      }
      try {
        const res = await listFn.call(sessionNS);
        const arr2 = shape(res);
        if (arr2) {
          notes.push(`\u4F1A\u8BDD\u5217\u8868\uFF1Aclient.session.list \u65E0\u53C2\u515C\u5E95 \u2192 ${arr2.length} \u6761`);
          return arr2;
        }
        notes.push("\u4F1A\u8BDD\u5217\u8868\uFF1A\u65E0\u53C2\u8C03\u7528\u8FD4\u56DE\u5F62\u72B6\u5F02\u5E38");
      } catch (e) {
        notes.push(`client.session.list \u629B\u5F02\u5E38: ${errText(e)}`);
      }
      return void 0;
    })();
    return listPromise;
  };
  const uiModel = rec(ui.model) ?? {};
  for (const key of ["current", "selected", "active", "value"]) {
    const v = uiModel[key];
    if (v === void 0) continue;
    const isFn = typeof v === "function";
    let r = v;
    if (isFn) {
      try {
        r = v.call(uiModel);
      } catch {
        continue;
      }
      if (isThenable(r)) continue;
    }
    const id = pickProviderIDFromModelLike(r, known);
    if (id) {
      const rr = rec(r);
      let mid;
      for (const mk of ["modelID", "modelId"]) {
        const v2 = rr?.[mk];
        if (typeof v2 === "string" && v2 !== "") {
          mid = v2;
          break;
        }
      }
      if (!mid) {
        const sub = rec(rr?.["info"]) ?? rec(rr?.["model"]);
        for (const mk of ["modelID", "modelId"]) {
          const v2 = sub?.[mk];
          if (typeof v2 === "string" && v2 !== "") {
            mid = v2;
            break;
          }
        }
      }
      notes.push(isFn ? `api.ui.model.${key}() \u2192 ${id}` : `api.ui.model.${key} \u2192 ${id}`);
      let subModels;
      if (id === "magpie") {
        try {
          const arr2 = await fetchSessionList();
          if (arr2) {
            const mainID = wantID !== "" ? wantID : void 0;
            if (mainID) subModels = collectChildSessions(arr2, mainID, Date.now());
          }
        } catch {
        }
      }
      if (subModels !== void 0) {
        return mid ? { providerID: id, modelID: mid, mainSessionID: wantID || void 0, subModels, notes } : { providerID: id, notes };
      }
      if (mid) return { providerID: id, modelID: mid, mainSessionID: wantID || void 0, notes };
      return { providerID: id, notes };
    }
  }
  if (wantID !== "") {
    const arr2 = await fetchSessionList();
    if (!arr2) {
      notes.push("\u7CBE\u786E\u5339\u914D\u672A\u547D\u4E2D\uFF1Asession.list() \u53D6\u4E0D\u5230\u4F1A\u8BDD\u5217\u8868");
    } else {
      let hit;
      for (const item of arr2) {
        const s = rec(item);
        if (!s) continue;
        const sid = s.id;
        if (sid === void 0 || sid === null) continue;
        if (String(sid) === wantID) {
          hit = s;
          break;
        }
      }
      if (!hit) {
        notes.push(`\u7CBE\u786E\u5339\u914D\u672A\u547D\u4E2D\uFF1Asession.list() \u91CC\u6CA1\u6709\u8BE5 session\uFF08\u2026${wantID.slice(-6)}\uFF09`);
      } else {
        const id = pickProviderIDFromModelLike(hit, known);
        if (id) {
          notes.push(`client.session.list() \u7CBE\u786E\u5339\u914D session=\u2026${wantID.slice(-6)} \u2192 ${id}`);
          const subs = id === "magpie" && arr2 ? collectChildSessions(arr2, wantID, Date.now()) : void 0;
          return subs !== void 0 ? { providerID: id, mainSessionID: wantID, subModels: subs, notes } : { providerID: id, notes };
        }
        notes.push(
          `\u7CBE\u786E\u5339\u914D\u547D\u4E2D\u4F46\u6CA1\u6709 model \u5B57\u6BB5\uFF08session=\u2026${wantID.slice(-6)}\uFF0Ckeys=${keyList(hit)}\uFF09`
        );
      }
    }
  }
  const arr = await fetchSessionList();
  if (arr) {
    const best = pickMostViewedSession(arr);
    const id = pickProviderIDFromModelLike(best?.session, known);
    if (id) {
      const top = rankSessions(arr).slice(0, 3).map((x) => `${String(x.s.id ?? "?").slice(-6)}:${x.tier === 1 ? "" : "\u515C\u5E95:"}${x.by}=${x.t}`).join(" ");
      notes.push(
        `client.session.list() ${arr.length} \u6761 \u2192 \u5F53\u524D\u4F1A\u8BDD \u2026${best?.id?.slice(-6)} (${best?.rankBy}) \u2192 ${id} | top3 ${top}`
      );
      const mainID = typeof best?.id === "string" ? best.id : void 0;
      const subs = id === "magpie" && arr && mainID ? collectChildSessions(arr, mainID, Date.now()) : void 0;
      return subs !== void 0 ? { providerID: id, mainSessionID: mainID, subModels: subs, notes } : { providerID: id, notes };
    }
    notes.push(`client.session.list() ${arr.length} \u6761\u91CC\u6CA1\u6709 model \u5B57\u6BB5\uFF08keys=${keyList(best?.session)}\uFF09`);
  }
  try {
    const dataSession = rec(rec(a.data)?.session) ?? {};
    for (const key of Object.keys(dataSession)) {
      const v = dataSession[key];
      if (typeof v !== "function" || key === "get" || key === "select") continue;
      if (isWriteLikeKey(key)) continue;
      let r;
      try {
        r = await v.call(dataSession);
      } catch {
        continue;
      }
      const id = pickProviderIDFromModelLike(r, known) ?? providerIDFromMessages(r, known);
      if (id) {
        notes.push(`api.data.session.${key}() \u2192 ${id}`);
        return { providerID: id, notes };
      }
    }
    notes.push(`api.data.session \u6210\u5458=[${Object.keys(dataSession).join(",")}] \u672A\u547D\u4E2D`);
  } catch (e) {
    notes.push(`api.data.session \u629B\u5F02\u5E38: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    const modelNS = rec(client.model) ?? {};
    const listFn = modelNS.list ?? modelNS.available;
    if (typeof listFn === "function") {
      const list = await listFn.call(modelNS);
      const arr2 = Array.isArray(list) ? list : [];
      const ids = /* @__PURE__ */ new Set();
      for (const m of arr2) {
        const id = pickProviderIDFromModelLike(m, known);
        if (id) ids.add(id);
      }
      notes.push(`api.client.model \u5217\u8868\u91CC\u51FA\u73B0\u7684 providerID=[${[...ids].join(",")}]\uFF08\u65E0\u300C\u5F53\u524D\u300D\u8BED\u4E49\uFF0C\u4EC5\u4F9B\u5BF9\u7167\uFF09`);
    }
  } catch (e) {
    notes.push(`api.client.model \u629B\u5F02\u5E38: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { notes };
}

// src/authfile.ts
import fs2 from "node:fs";
import os2 from "node:os";
import path2 from "node:path";

// src/dbcredential.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
var NODE_SPEC = "node:sqlite";
var BUN_SPEC = "bun:sqlite";
var SQL = "SELECT `integration_id`, `value`, `active`, `time_updated` FROM `credential`";
var TTL_MS = 3e4;
function candidateDbPaths() {
  const paths = [
    path.join(os.homedir(), ".local", "share", "opencode", "opencode.db"),
    path.join(os.homedir(), ".config", "opencode", "opencode.db")
  ];
  const xdg = process.env.XDG_DATA_HOME;
  if (xdg) paths.push(path.join(xdg, "opencode", "opencode.db"));
  return paths;
}
function ctorOf(mod, name) {
  if (mod === null || typeof mod !== "object") return null;
  const ctor = mod[name];
  return typeof ctor === "function" ? ctor : null;
}
function nodeDriver(mod) {
  const Ctor = ctorOf(mod, "DatabaseSync");
  if (!Ctor) return null;
  return {
    name: NODE_SPEC,
    // readOnly:true —— 硬件级只读：连「打开时建 WAL / 建 journal」都不会发生
    open: (file) => new Ctor(file, { readOnly: true })
  };
}
function bunDriver(mod) {
  const Ctor = ctorOf(mod, "Database");
  if (!Ctor) return null;
  return {
    name: BUN_SPEC,
    // bun 的开关拼作 readonly（比 node 少个 R）；create:false 再兜一层「文件不存在就别建」
    open: (file) => new Ctor(file, { readonly: true, create: false })
  };
}
function probeSync() {
  try {
    const req = createRequire(import.meta.url);
    for (const [spec, build] of [
      [NODE_SPEC, nodeDriver],
      [BUN_SPEC, bunDriver]
    ]) {
      let mod;
      try {
        mod = req(spec);
      } catch {
        continue;
      }
      const driver = build(mod);
      if (driver) return driver;
    }
    return null;
  } catch {
    return null;
  }
}
async function probeAsync() {
  for (const [spec, build] of [
    [NODE_SPEC, nodeDriver],
    [BUN_SPEC, bunDriver]
  ]) {
    try {
      const driver = build(await import(spec));
      if (driver) return driver;
    } catch {
    }
  }
  return null;
}
var driverSync;
var driverAsync;
function activeDriver() {
  if (driverSync === void 0) {
    driverSync = probeSync();
    if (driverSync === null) armAsyncProbe();
  }
  return driverSync ?? driverAsync ?? null;
}
function armAsyncProbe() {
  if (driverAsync !== void 0) return;
  void probeAsync().then((d) => {
    driverAsync = d;
    if (d) cache = null;
  }).catch(() => {
    driverAsync = null;
  });
}
function normalizeActive(v) {
  if (v === null || v === void 0) return null;
  if (v === 1 || v === "1") return 1;
  if (v === 0 || v === "0") return 0;
  return null;
}
function parseKey(value) {
  if (typeof value !== "string") return void 0;
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    return void 0;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return void 0;
  const rec2 = parsed;
  if (rec2.type !== "key") return void 0;
  const key = rec2.key;
  if (typeof key !== "string" || key.trim() === "") return void 0;
  return key;
}
function selectRows(rows) {
  const best = /* @__PURE__ */ new Map();
  for (const raw of rows) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
    const row = raw;
    const active = normalizeActive(row.active);
    if (active === 0) continue;
    const id = typeof row.integration_id === "string" ? row.integration_id.trim() : "";
    if (id === "") continue;
    const key = parseKey(row.value);
    if (key === void 0) continue;
    const rank = active === 1 ? 0 : 1;
    const updated = typeof row.time_updated === "number" ? row.time_updated : 0;
    const prev = best.get(id);
    if (!prev || rank < prev.rank || rank === prev.rank && updated > prev.updated) {
      best.set(id, { rank, updated, entry: { id, apiKey: key } });
    }
  }
  return [...best.values()].map((v) => v.entry);
}
function queryAll(handle) {
  try {
    const stmt = handle.prepare?.(SQL) ?? handle.query?.(SQL);
    if (!stmt || typeof stmt.all !== "function") return void 0;
    const rows = stmt.all();
    return Array.isArray(rows) ? rows : void 0;
  } catch {
    return void 0;
  }
}
var openFn;
function defaultOpener() {
  if (openFn) return openFn;
  return activeDriver()?.open;
}
function fileExists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}
function load() {
  const opener = defaultOpener();
  if (!opener) return { list: [], from: "(\u65E0\u53EF\u7528 SQLite runtime)", runtime: "none" };
  const file = candidateDbPaths().find(fileExists);
  if (file === void 0) return { list: [], from: "(\u672A\u627E\u5230 opencode.db)", runtime: runtimeName() };
  let handle;
  try {
    handle = opener(file);
  } catch {
    return { list: [], from: "opencode.db(\u6253\u5F00\u5931\u8D25)", runtime: runtimeName() };
  }
  try {
    const rows = queryAll(handle);
    if (rows === void 0) return { list: [], from: "opencode.db(\u65E0 credential \u8868)", runtime: runtimeName() };
    return { list: selectRows(rows), from: "opencode.db", runtime: runtimeName() };
  } catch {
    return { list: [], from: "opencode.db(\u8BFB\u53D6\u5931\u8D25)", runtime: runtimeName() };
  } finally {
    try {
      handle.close();
    } catch {
    }
  }
}
function runtimeName() {
  return openFn ? "test" : activeDriver()?.name ?? "none";
}
var cache = null;
function readDb() {
  const now = Date.now();
  if (cache && now - cache.at < TTL_MS) return cache;
  const result = load();
  cache = { at: now, ...result };
  return result;
}
function dbCredentialProviders() {
  return readDb().list;
}
function dbCredentialTrace() {
  const { list, from, runtime } = readDb();
  return `${from}(${runtime}) [${list.map((p) => p.id ?? "?").join(",")}]`;
}

// src/authfile.ts
function candidatePaths() {
  const paths = [
    path2.join(os2.homedir(), ".local", "share", "opencode", "auth.json"),
    path2.join(os2.homedir(), ".config", "opencode", "auth.json")
  ];
  const xdg = process.env.XDG_DATA_HOME;
  if (xdg) paths.push(path2.join(xdg, "opencode", "auth.json"));
  return paths;
}
var cache2 = null;
var TTL_MS2 = 3e4;
function readAuthFile() {
  const now = Date.now();
  if (cache2 && now - cache2.at < TTL_MS2) return cache2;
  let result = { list: [], from: "(\u672A\u627E\u5230 auth.json)" };
  for (const p of candidatePaths()) {
    try {
      if (!fs2.existsSync(p)) continue;
      const raw = JSON.parse(fs2.readFileSync(p, "utf8"));
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
      const list = [];
      for (const [id, value] of Object.entries(raw)) {
        const entry = value;
        if (entry === null || typeof entry !== "object") continue;
        if (entry.type !== void 0 && entry.type !== "api") continue;
        if (typeof entry.key !== "string" || entry.key.trim() === "") continue;
        list.push({ id, apiKey: entry.key });
      }
      if (list.length > 0) {
        result = { list, from: p };
        break;
      }
    } catch {
    }
  }
  cache2 = { at: now, ...result };
  return result;
}
function mergedProviders() {
  const merged = [...dbCredentialProviders()];
  const seen = new Set(merged.map((p) => p.id));
  for (const entry of readAuthFile().list) {
    if (entry.id !== void 0) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
    }
    merged.push(entry);
  }
  return merged;
}
function authFileProviders() {
  return mergedProviders();
}
function authFileTrace() {
  const { list, from } = readAuthFile();
  const merged = mergedProviders();
  return `${dbCredentialTrace()} | ${path2.basename(from)} [${list.map((p) => p.id).join(",")}] \u2192 [${merged.map((p) => p.id).join(",") || "(\u7A7A)"}]`;
}

// src/opencode-config.ts
import fs3 from "node:fs";
import os3 from "node:os";
import path3 from "node:path";
var modelsCache = { map: {} };
function configDir() {
  const env = process.env.OPENCODE_CONFIG_DIR;
  if (env && env.trim() !== "") return env;
  return path3.join(os3.homedir(), ".config", "opencode");
}
function stripJsonComments(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  let inStr = false;
  let esc = false;
  const isTrailingComma = () => {
    let k = i + 1;
    while (k < n) {
      if (src[k] === "/" && src[k + 1] === "/") {
        while (k < n && src[k] !== "\n") k += 1;
        continue;
      }
      if (src[k] === "/" && src[k + 1] === "*") {
        k += 2;
        while (k < n && !(src[k] === "*" && src[k + 1] === "/")) k += 1;
        k += 2;
        continue;
      }
      if (src[k] === " " || src[k] === "	" || src[k] === "\n" || src[k] === "\r") {
        k += 1;
        continue;
      }
      return src[k] === "}" || src[k] === "]";
    }
    return false;
  };
  while (i < n) {
    const c = src[i];
    if (inStr) {
      out += c;
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      i += 1;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
      i += 1;
      continue;
    }
    if (c === "," && isTrailingComma()) {
      i += 1;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      while (i < n && src[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}
function parseConfigFile(raw) {
  const tryParse = (s) => {
    try {
      const v = JSON.parse(s);
      return v !== null && typeof v === "object" && !Array.isArray(v) ? v : void 0;
    } catch {
      return void 0;
    }
  };
  return tryParse(raw) ?? tryParse(stripJsonComments(raw));
}
function resolveApiKey(v) {
  if (typeof v !== "string") return { ok: true, value: void 0 };
  const t = v.trim();
  if (t === "") return { ok: true, value: void 0 };
  const envM = /^\{env:([^}]+)\}$/.exec(t);
  if (envM) {
    const val = process.env[envM[1]];
    return { ok: true, value: val && val.trim() !== "" ? val : void 0 };
  }
  if (/^\{file:/.test(t)) {
    return { ok: false, reason: `apiKey \u4F7F\u7528\u4E86 {file:} \u5360\u4F4D\uFF0C\u672C\u63D2\u4EF6\u4E0D\u652F\u6301\uFF08\u8BF7\u6539\u7528\u660E\u6587\u6216 {env:VAR}\uFF09` };
  }
  return { ok: true, value: t };
}
function collectProviders(root) {
  const out = [];
  const sections = [root["providers"], root["provider"]];
  for (const section of sections) {
    const rec2 = section !== null && typeof section === "object" && !Array.isArray(section) ? section : void 0;
    if (!rec2) continue;
    for (const [id, value] of Object.entries(rec2)) {
      const entry = value !== null && typeof value === "object" ? value : void 0;
      if (!entry) continue;
      const settings = (entry.settings !== null && typeof entry.settings === "object" ? entry.settings : void 0) ?? (entry.options !== null && typeof entry.options === "object" ? entry.options : void 0);
      if (!settings) continue;
      const baseURL = typeof settings.baseURL === "string" && settings.baseURL.trim() !== "" ? settings.baseURL : void 0;
      const keyRes = resolveApiKey(settings.apiKey);
      const apiKey = keyRes.ok ? keyRes.value : void 0;
      const name = typeof entry.name === "string" ? entry.name : void 0;
      const models = {};
      const modelsRaw = entry.models;
      if (modelsRaw !== null && typeof modelsRaw === "object") {
        for (const [key, mv] of Object.entries(modelsRaw)) {
          const mr = mv !== null && typeof mv === "object" ? mv : void 0;
          const mid = typeof mr?.modelID === "string" ? mr.modelID : typeof mr?.id === "string" ? mr.id : void 0;
          if (mid) models[key] = mid;
        }
      }
      out.push({ id, name, baseURL, apiKey, models: Object.keys(models).length > 0 ? models : void 0 });
    }
  }
  return out;
}
var cache3 = null;
var TTL_MS3 = 3e4;
function configProviders() {
  const now = Date.now();
  if (cache3 && now - cache3.at < TTL_MS3) return cache3.list;
  const dir = configDir();
  const list = [];
  const seen = /* @__PURE__ */ new Set();
  for (const fname of ["opencode.json", "opencode.jsonc"]) {
    const p = path3.join(dir, fname);
    try {
      if (!fs3.existsSync(p)) continue;
      const root = parseConfigFile(fs3.readFileSync(p, "utf8"));
      if (!root) continue;
      const entries = collectProviders(root);
      for (const entry of entries) {
        if (entry.id !== void 0 && seen.has(entry.id)) continue;
        if (entry.id !== void 0) seen.add(entry.id);
        list.push(entry);
      }
    } catch {
    }
  }
  const map = {};
  for (const p of list) Object.assign(map, p.models ?? {});
  modelsCache.map = map;
  cache3 = { at: now, list };
  return list;
}
function configModelID(modelKey) {
  return modelsCache.map[modelKey];
}
function configTrace() {
  return `opencode.json(c) [${configProviders().map((p) => p.id).join(",") || "(\u7A7A)"}]`;
}

// src/http.ts
function matchesAny(haystack, needles) {
  const s = haystack.toLowerCase();
  return needles.some((n) => s.includes(n));
}
function hostOf(baseURL) {
  try {
    const u = new URL(baseURL);
    return `${u.protocol}//${u.host}`;
  } catch {
    return baseURL.toLowerCase().split("/api/")[0] ?? baseURL;
  }
}
function trimSlashes(s) {
  let end = s.length;
  while (end > 0 && s[end - 1] === "/") end -= 1;
  return s.slice(0, end);
}
function pickProvider(list, match, prefer) {
  const hit = list.filter(match);
  if (!hit.length) return void 0;
  const preferred = prefer ? hit.find(prefer) : void 0;
  return preferred ?? hit[0];
}
var REQUEST_TIMEOUT_MS = 8e3;
async function getJson(url, headers) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { method: "GET", headers, signal: controller.signal });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`\u54CD\u5E94\u4E0D\u662F JSON\uFF1A${text.slice(0, 120)}`);
    }
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      throw new Error(`\u8BF7\u6C42\u8D85\u65F6\uFF08${REQUEST_TIMEOUT_MS / 1e3}s\uFF09\uFF0C\u68C0\u67E5\u7F51\u7EDC\u6216\u4EE3\u7406`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
function parseBody(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
async function getJsonRaw(url, headers) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { method: "GET", headers, signal: controller.signal });
    const text = await res.text();
    return { status: res.status, body: parseBody(text) };
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      throw new Error(`\u8BF7\u6C42\u8D85\u65F6\uFF08${REQUEST_TIMEOUT_MS / 1e3}s\uFF09\uFF0C\u68C0\u67E5\u7F51\u7EDC\u6216\u4EE3\u7406`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// src/parsers/common.ts
function asRecord(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? v : void 0;
}
function toNum(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const t = v.trim();
    if (t === "") return void 0;
    const n = Number(t);
    if (Number.isFinite(n)) return n;
  }
  return void 0;
}
function strField(obj, key) {
  const v = obj?.[key];
  return typeof v === "string" ? v : void 0;
}
function limitsOf(data) {
  const raw = data.limits;
  if (!Array.isArray(raw)) return [];
  return raw.map(asRecord);
}
function pctOf(used, limit) {
  if (used == null || limit == null || limit <= 0) return void 0;
  return Math.max(0, Math.min(100, used / limit * 100));
}
function normalizeEpoch(n) {
  if (n > 1e12) return n;
  if (n > 1e9) return n * 1e3;
  return n;
}
function stringToMs(s) {
  const t = s.trim();
  if (t === "") return void 0;
  const n = Number(t);
  if (Number.isFinite(n) && n > 1e9) return normalizeEpoch(n);
  const parsed = Date.parse(t);
  return Number.isNaN(parsed) ? void 0 : parsed;
}
function timeToMs(v) {
  if (typeof v === "number") return normalizeEpoch(v);
  if (typeof v === "string") return stringToMs(v);
  return void 0;
}
function formatResetLabel(d) {
  const now = /* @__PURE__ */ new Date();
  const pad = (x) => String(x).padStart(2, "0");
  if (d.toDateString() === now.toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function formatReset(v) {
  const ms = timeToMs(v);
  if (ms == null) return void 0;
  return formatResetLabel(new Date(ms));
}
function windowRank(label) {
  if (label === "5h") return 0;
  if (label === "\u5468") return 1;
  return 2;
}
function sortByDisplayOrder(windows) {
  return windows.sort((a, b) => windowRank(a.label) - windowRank(b.label));
}

// src/parsers/deepseek.ts
function currencyPrefix(currency) {
  if (currency === "CNY") return "\xA5";
  const c = typeof currency === "string" ? currency : "";
  return c === "" ? "" : `${c} `;
}
function balanceText(currency, balance) {
  if (typeof balance === "number") return `${currencyPrefix(currency)}${String(balance)}`;
  if (typeof balance === "string") return `${currencyPrefix(currency)}${balance}`;
  throw new Error("balance_infos.total_balance \u7C7B\u578B\u5F02\u5E38\uFF08\u975E string/number\uFF09");
}
function parseDeepSeekBalance(json) {
  const root = asRecord(json);
  if (!root) throw new Error("\u54CD\u5E94\u4E0D\u662F JSON \u5BF9\u8C61");
  if (root.is_available === false) throw new Error("\u8D26\u53F7\u4E0D\u53EF\u7528");
  const infos = Array.isArray(root.balance_infos) ? root.balance_infos.map(asRecord).filter((r) => r != null) : [];
  const cny = infos.find((i) => i?.currency === "CNY") ?? infos[0];
  if (!cny) throw new Error("\u54CD\u5E94\u4E2D\u65E0 balance_infos");
  return { windows: [], extras: [{ label: "\u4F59\u989D", value: balanceText(cny.currency, cny.total_balance) }] };
}

// src/providers/deepseek.ts
var isDeepSeek = (p) => matchesAny(p.baseURL ?? "", ["api.deepseek.com"]) || p.id === "deepseek";
async function fetchDeepSeek(p) {
  if (!p.apiKey) throw new Error("DeepSeek provider \u7F3A\u5C11 apiKey");
  const origin = p.baseURL ? hostOf(p.baseURL) : "https://api.deepseek.com";
  const json = await getJson(`${origin}/user/balance`, { Authorization: `Bearer ${p.apiKey}`, Accept: "application/json" });
  return parseDeepSeekBalance(json);
}
var deepseekAdapter = {
  id: "deepseek",
  label: "DeepSeek",
  match: isDeepSeek,
  fetch: fetchDeepSeek
};

// src/parsers/glm.ts
function glmWindowRow(l, label) {
  const total = toNum(l?.usage);
  const used = toNum(l?.currentValue);
  const rawPct = toNum(l?.percentage);
  return {
    label,
    usedPct: rawPct == null ? pctOf(used, total) : Math.max(0, Math.min(100, rawPct)),
    used,
    limit: total,
    resetLabel: formatReset(l?.nextResetTime)
  };
}
function glmLegacyLabel(count, index) {
  if (count <= 1) return "\u989D\u5EA6";
  if (index === 0) return "5h";
  return "\u5468";
}
function glmCreditLabel(l, fallback) {
  const unit = toNum(l?.unit);
  const number = toNum(l?.number);
  if (unit === 3 && number === 5) return "5h";
  if (unit === 6 && number === 1) return "\u5468";
  if (number != null) return `\u7A97\u53E3${number}`;
  return fallback;
}
function dedupeLabels(windows) {
  const seen = /* @__PURE__ */ new Set();
  const suffixed = (base, n) => /\d$/.test(base) ? `${base}#${n}` : `${base}${n}`;
  for (const w of windows) {
    if (!seen.has(w.label)) {
      seen.add(w.label);
      continue;
    }
    let n = 2;
    while (seen.has(suffixed(w.label, n))) n++;
    w.label = suffixed(w.label, n);
    seen.add(w.label);
  }
  return windows;
}
function glmWindows(data) {
  const rawLimits = limitsOf(data);
  const windows = [];
  const tokenLike = rawLimits.filter((l) => l?.type === "TOKENS_LIMIT" || l?.type === "CREDIT_LIMIT");
  const sorted = [...tokenLike].sort(
    (a, b) => (timeToMs(a?.nextResetTime) ?? Number.MAX_SAFE_INTEGER) - (timeToMs(b?.nextResetTime) ?? Number.MAX_SAFE_INTEGER)
  );
  sorted.forEach((l, i) => {
    windows.push(glmWindowRow(l, glmCreditLabel(l, glmLegacyLabel(sorted.length, i))));
  });
  const mcp = rawLimits.find((l) => l?.type === "TIME_LIMIT");
  if (mcp) windows.push(glmWindowRow(mcp, "MCP"));
  return dedupeLabels(sortByDisplayOrder(windows));
}
function parseGlmQuota(json) {
  const root = asRecord(json);
  if (!root) throw new Error("\u54CD\u5E94\u4E0D\u662F JSON \u5BF9\u8C61");
  if (root.success === false) throw new Error(strField(root, "msg") ?? "\u63A5\u53E3\u8FD4\u56DE\u5931\u8D25");
  const data = asRecord(root.data) ?? root;
  const windows = glmWindows(data);
  if (!windows.length) throw new Error("\u54CD\u5E94\u4E2D\u65E0 TOKENS_LIMIT/CREDIT_LIMIT \u7A97\u53E3");
  return { level: strField(data, "level"), windows, extras: [] };
}

// src/providers/glm.ts
var isGlm = (p) => matchesAny(p.baseURL ?? "", ["open.bigmodel.cn", "api.z.ai"]) || matchesAny(`${p.id ?? ""} ${p.name ?? ""}`, ["zhipu", "bigmodel", "z.ai"]);
var isGlmCoding = (p) => (p.baseURL ?? "").includes("/coding/");
var GLM_DEFAULT_ORIGIN = "https://open.bigmodel.cn";
async function fetchGlm(p) {
  if (!p.apiKey) throw new Error("GLM provider \u7F3A\u5C11 apiKey");
  const origin = p.baseURL ? hostOf(p.baseURL) : GLM_DEFAULT_ORIGIN;
  const json = await getJson(`${origin}/api/monitor/usage/quota/limit`, {
    Authorization: p.apiKey,
    // 实测：智谱监控接口为裸 key，不带 Bearer 前缀
    "Content-Type": "application/json",
    "Accept-Language": "en-US,en"
  });
  return parseGlmQuota(json);
}
var glmAdapter = {
  id: "glm",
  label: "GLM",
  match: isGlm,
  prefer: isGlmCoding,
  fetch: fetchGlm
};

// src/parsers/kimi.ts
function kimiWindowLabel(win) {
  const dur = toNum(win?.duration);
  const unit = strField(win, "timeUnit") ?? "";
  if (unit.includes("MINUTE") && dur === 300) return "5h";
  if (dur == null) return "\u7A97\u53E3";
  if (unit.includes("MINUTE")) return `${dur}m`;
  if (unit.includes("HOUR")) return `${dur}h`;
  if (unit.includes("DAY")) return `${dur}d`;
  return `${dur}`;
}
function kimiUsed(detail, limit) {
  const used = toNum(detail?.used);
  if (used != null) return used;
  const remaining = toNum(detail?.remaining);
  if (remaining != null && limit != null) return Math.min(limit, Math.max(0, limit - remaining));
  return void 0;
}
function kimiWindows(root) {
  const windows = [];
  const usage = asRecord(root.usage);
  if (usage) {
    const limit = toNum(usage.limit);
    const used = kimiUsed(usage, limit);
    windows.push({
      label: "\u5468",
      usedPct: pctOf(used, limit),
      used,
      limit,
      resetLabel: formatReset(usage.resetTime ?? usage.reset_at)
    });
  }
  for (const item of limitsOf(root)) {
    const detail = asRecord(item?.detail) ?? item;
    const limit = toNum(detail?.limit);
    const used = kimiUsed(detail, limit);
    windows.push({
      label: kimiWindowLabel(asRecord(item?.window)),
      usedPct: pctOf(used, limit),
      used,
      limit,
      resetLabel: formatReset(detail?.resetTime ?? detail?.reset_at)
    });
  }
  return windows;
}
function kimiExtras(root) {
  const cents = toNum(asRecord(asRecord(root.boosterWallet)?.monthlyUsed)?.priceInCents);
  if (cents == null) return [];
  return [{ label: "\u6708\u6D88", value: `\xA5${(cents / 100).toFixed(2)}` }];
}
function stripLevelPrefix(level) {
  if (level == null) return void 0;
  return level.startsWith("LEVEL_") ? level.slice("LEVEL_".length) : level;
}
function parseKimiQuota(json) {
  const root = asRecord(json);
  if (!root) throw new Error("\u54CD\u5E94\u4E0D\u662F JSON \u5BF9\u8C61");
  const windows = kimiWindows(root);
  if (!windows.length) throw new Error("\u54CD\u5E94\u4E2D\u65E0 usage/limits \u7A97\u53E3");
  sortByDisplayOrder(windows);
  const level = strField(asRecord(asRecord(root.user)?.membership), "level");
  return { level: stripLevelPrefix(level), windows, extras: kimiExtras(root) };
}

// src/providers/kimi.ts
var isKimi = (p) => matchesAny(p.baseURL ?? "", ["api.kimi.com/coding"]) || matchesAny(`${p.id ?? ""} ${p.name ?? ""}`, ["kimi-for-coding", "kimi", "moonshot"]);
var KIMI_DEFAULT_BASE = "https://api.kimi.com/coding/v1";
async function fetchKimi(p) {
  if (!p.apiKey) throw new Error("Kimi provider \u7F3A\u5C11 apiKey");
  const base = p.baseURL ? trimSlashes(p.baseURL) : KIMI_DEFAULT_BASE;
  const json = await getJson(`${base}/usages`, { Authorization: `Bearer ${p.apiKey}`, Accept: "application/json" });
  return parseKimiQuota(json);
}
var kimiAdapter = {
  id: "kimi",
  label: "Kimi",
  match: isKimi,
  fetch: fetchKimi
};

// src/parsers/magpie.ts
var PROVIDER_SHORT = {
  zcode: "ZCode",
  workbuddy: "WBuddy",
  "workbuddy-ai": "WBuddyAI",
  minimaxcn: "MM-CN",
  "minimax-cn": "MM-CN",
  "minimax-code": "MM-Code",
  "opencode-zen-free": "ZenFree",
  raccoon: "\u5C0F\u6D63\u718A",
  "trae-cn": "Trae",
  doubaowork: "\u8C46\u5305",
  codearts: "CArts",
  "cloudflare-workers-ai": "CF",
  marvis: "Marvis",
  "autoclaw-cn": "AutoClaw",
  "agnes-code": "Agnes",
  qwenwork: "Qwen",
  zhipu: "Zhipu"
};
var WINDOW_SHORT = [
  // 周期直出（designer 定稿 §三：cycle 与短名同处赋值；短名硬上限 4 列）
  [/^5\s*hours?$/i, "5h", "short"],
  [/^4\s*hours?$/i, "4h", "short"],
  [/^1\s*hours?$/i, "1h", "short"],
  [/^\d+\s*hours?$/i, "\u5C0F\u65F6", "short"],
  [/^weekly$/i, "\u5468", "short"],
  [/^7\s*days?$/i, "7d", "short"],
  [/^daily\s*pool$/i, "\u65E5\u6C60", "short"],
  // 类型词（积分池）
  [/^credits?$/i, "\u79EF\u5206", "pool"],
  [/^total\s*credits?$/i, "\u5408\u8BA1", "pool"],
  [/^总积分$/, "\u5408\u8BA1", "pool"],
  [/^extra\s*credits?$/i, "\u8D60\u989D", "pool"],
  [/^额度/, "\u989D\u5EA6", "pool"],
  [/^积分/, "\u79EF\u5206", "pool"],
  [/^视频/i, "\u89C6\u9891", "pool"],
  [/令牌/, "\u4EE4\u724C", "pool"],
  // 长周期窗口（真机截图 2026-11-28：GLM Trial 月窗 → 试用；MCP 月窗 → MCP）
  [/^GLM-.*Trial/i, "\u8BD5\u7528", "long"],
  [/^MCP/i, "MCP", "long"],
  [/^Neurons?/i, "\u4EE4\u724C", "pool"],
  [/^Token/i, "\u4EE4\u724C", "pool"]
];
function magpieProviderShort(provider) {
  return PROVIDER_SHORT[provider] ?? provider;
}
function magpieWindowInfo(name) {
  const t = name.trim();
  for (const [re, label, cycle] of WINDOW_SHORT) if (re.test(t)) return { label, cycle };
  if (/月/i.test(t)) return { label: "\u6708\u7A97", cycle: "long" };
  if (/周|week/i.test(t)) return { label: "\u5468", cycle: "short" };
  if (/日|day/i.test(t)) return { label: "\u65E5\u6C60", cycle: "short" };
  if (/时|hour/i.test(t)) return { label: "\u5C0F\u65F6", cycle: "short" };
  return { label: "\u989D\u5EA6", cycle: "pool" };
}
function isQuotaWindow(w) {
  if (w["text"] === true) return false;
  const balance = toNum(w["balance"]);
  const limit = toNum(w["limit"]);
  if (balance !== void 0 && limit === void 0) return false;
  if (timeToMs(w["resetsAt"]) === void 0 && timeToMs(w["runsOutAt"]) === void 0) return false;
  return true;
}
function parseMagpieWindow(raw) {
  if (!isQuotaWindow(raw)) return void 0;
  const remaining = toNum(raw["remaining"]);
  const used = toNum(raw["used"]);
  let usedPct;
  if (remaining !== void 0) usedPct = 100 - remaining;
  else if (used !== void 0) usedPct = used;
  else return void 0;
  usedPct = Math.max(0, Math.min(100, usedPct));
  const resetMs = timeToMs(raw["resetsAt"]);
  const runsOutMs = timeToMs(raw["runsOutAt"]);
  const resetKind = resetMs !== void 0 ? "window" : runsOutMs !== void 0 ? "credits-forever" : "unknown";
  const winName = typeof raw["name"] === "string" ? raw["name"] : "?";
  const { label, cycle } = magpieWindowInfo(winName);
  const resetMs0 = timeToMs(raw["resetsAt"]);
  const effCycle = label === "\u79EF\u5206" && resetMs0 !== void 0 ? "short" : cycle;
  const isTotal = /^total\s+credits?$/i.test(winName) || winName.trim() === "\u603B\u79EF\u5206";
  return {
    name: winName,
    label,
    cycle: effCycle,
    ...isTotal ? { total: true } : {},
    usedNum: toNum(raw["amount"]),
    limitNum: toNum(raw["limit"]),
    usedPct,
    resetAt: resetMs ?? runsOutMs,
    resetKind
  };
}
function magpiePrimaryWindow(a) {
  const total = a.windows.find((w) => w.total === true);
  return total ?? tightestWindow(a.windows);
}
function magpieWindowFamilies(accounts) {
  const fams = /* @__PURE__ */ new Map();
  for (const a of accounts) {
    for (const w of a.windows) {
      const key = w.name;
      let f = fams.get(key);
      if (!f) {
        f = {
          name: w.name,
          label: w.label,
          cycle: w.cycle,
          total: w.total,
          n: 0,
          usedNum: 0,
          limitNum: 0,
          remainingNum: 0,
          pctSum: 0,
          pctN: 0,
          resets: /* @__PURE__ */ new Set(),
          resetKind: w.resetKind
        };
        fams.set(key, f);
      }
      if (w.usedNum !== void 0 && w.limitNum !== void 0 && w.limitNum > 0) {
        f.n += 1;
        f.usedNum += w.usedNum;
        f.limitNum += w.limitNum;
        f.remainingNum += Math.max(0, w.limitNum - w.usedNum);
      }
      f.pctSum += w.usedPct;
      f.pctN += 1;
      if (w.resetAt !== void 0) f.resets.add(w.resetAt);
    }
  }
  return [...fams.values()].map((f) => ({
    name: f.name,
    label: f.label,
    counted: f.n,
    usedNum: f.n > 0 ? f.usedNum : void 0,
    limitNum: f.n > 0 ? f.limitNum : void 0,
    remainingNum: f.n > 0 ? f.remainingNum : void 0,
    usedPct: f.n > 0 && f.limitNum > 0 ? Math.max(0, Math.min(100, f.usedNum / f.limitNum * 100)) : f.pctN > 0 ? f.pctSum / f.pctN : 0,
    resetAt: f.resets.size === 1 ? [...f.resets][0] : void 0,
    sameReset: f.resets.size <= 1,
    resetKind: f.resetKind,
    cycle: f.cycle,
    ...f.total ? { total: true } : {}
  }));
}
function tightestWindow(windows) {
  if (windows.length === 0) return void 0;
  return [...windows].sort((a, b) => {
    if (b.usedPct !== a.usedPct) return b.usedPct - a.usedPct;
    const ra = a.resetAt ?? Number.POSITIVE_INFINITY;
    const rb = b.resetAt ?? Number.POSITIVE_INFINITY;
    return rb - ra;
  })[0];
}
function parseQuotas(payload) {
  const root = asRecord(payload);
  const data = root?.["data"];
  const accounts = [];
  const noWindow = [];
  if (!Array.isArray(data)) return { accounts, noWindow };
  const seqByProvider = /* @__PURE__ */ new Map();
  const entries = [];
  for (const item of data) {
    const rec2 = asRecord(item);
    if (!rec2) continue;
    const provider = typeof rec2["provider"] === "string" ? rec2["provider"] : "?";
    const user = typeof rec2["user"] === "string" ? rec2["user"] : "";
    entries.push({ rec: rec2, provider, user });
  }
  entries.sort((a, b) => a.provider.localeCompare(b.provider) || a.user.localeCompare(b.user));
  for (const { rec: rec2, provider } of entries) {
    const plan = typeof rec2["plan"] === "string" && rec2["plan"].trim() !== "" ? rec2["plan"] : void 0;
    const rawWindows = Array.isArray(rec2["windows"]) ? rec2["windows"] : [];
    const windows = [];
    for (const w of rawWindows) {
      const wr = asRecord(w);
      if (!wr) continue;
      const parsed = parseMagpieWindow(wr);
      if (parsed) windows.push(parsed);
    }
    const short = magpieProviderShort(provider);
    const count = seqByProvider.get(provider) ?? 0;
    seqByProvider.set(provider, count + 1);
    const n = count + 1;
    const total = entries.filter((e) => e.provider === provider).length;
    const label = total > 1 ? `${short}#${n}` : short;
    if (windows.length === 0) {
      noWindow.push({ provider, label: short });
      continue;
    }
    accounts.push({ key: `${provider}#${n}`, provider, label, plan, windows });
  }
  return { accounts, noWindow };
}
function parseRoute(concurrencyPayload, modelID, routePayload) {
  const root = asRecord(concurrencyPayload);
  const active = root && Array.isArray(root["active"]) ? root["active"] : [];
  const activeGroups = [];
  const activeSessions = [];
  for (const item of active) {
    const rec2 = asRecord(item);
    if (!rec2) continue;
    const m = typeof rec2["model"] === "string" ? rec2["model"] : "";
    const p = typeof rec2["provider"] === "string" ? rec2["provider"] : void 0;
    const sid = typeof rec2["session"] === "string" ? rec2["session"] : void 0;
    if (m === "" || !p) continue;
    if (!activeGroups.some((g) => g.group === m && g.provider === p)) activeGroups.push({ group: m, provider: p });
    if (sid) activeSessions.push({ session: sid, model: m, provider: p });
  }
  const candidates = modelID ? /* @__PURE__ */ new Set([`group/${modelID}`, modelID]) : void 0;
  const routeRec = asRecord(asRecord(routePayload)?.["route"]);
  if (routeRec) {
    const asked = typeof routeRec["asked"] === "string" ? routeRec["asked"] : void 0;
    const model = typeof routeRec["model"] === "string" ? routeRec["model"] : void 0;
    const done = routeRec["done"] === true;
    const isMine = asked !== void 0 && (!candidates || candidates.has(asked));
    if (isMine && model !== void 0 && model !== "") {
      const slash = model.indexOf("/");
      return {
        provider: slash > 0 ? model.slice(0, slash) : void 0,
        group: asked,
        activeNow: !done,
        activeGroups,
        activeSessions,
        servedModel: model
      };
    }
  }
  if (!modelID || !candidates) return { activeNow: false, activeGroups, activeSessions };
  const mine = activeGroups.find((g) => candidates.has(g.group));
  return {
    provider: mine?.provider,
    group: mine?.group ?? [...candidates].find((c) => activeGroups.some((g) => g.group === c)),
    activeNow: mine !== void 0,
    activeGroups,
    activeSessions
  };
}
function parseQuotasHistory(payload, providerWanted) {
  const root = asRecord(payload);
  const data = root && Array.isArray(root["data"]) ? root["data"] : [];
  const entry = data.map(asRecord).find((r) => r && (providerWanted === void 0 || r["provider"] === providerWanted));
  if (!entry) return { provider: void 0, windows: [] };
  const provider = typeof entry["provider"] === "string" ? entry["provider"] : void 0;
  const lines = Array.isArray(entry["lines"]) ? entry["lines"] : [];
  const windows = [];
  for (const line of lines) {
    const rec2 = asRecord(line);
    if (!rec2) continue;
    const name = typeof rec2["name"] === "string" ? rec2["name"] : "?";
    const last = asRecord(rec2["last"]) ?? (() => {
      const pts = Array.isArray(rec2["points"]) ? rec2["points"] : [];
      const lastPt = pts.length > 0 ? asRecord(pts[pts.length - 1]) : void 0;
      return lastPt;
    })();
    if (!last) continue;
    const left = toNum(last["left"]);
    if (left === void 0) continue;
    const usedPct = Math.max(0, Math.min(100, 100 - left));
    const resetAt = timeToMs(last["resetsAt"]);
    const { label, cycle } = magpieWindowInfo(name);
    windows.push({
      name,
      label,
      usedPct,
      resetAt,
      resetKind: resetAt !== void 0 ? "window" : "unknown",
      cycle
    });
  }
  return { provider, windows };
}
function parseMagpieSnapshot(input) {
  const { accounts, noWindow } = parseQuotas(input.quotas);
  const modelID = input.modelID;
  const route = parseRoute(input.concurrency, modelID, input.routePayload);
  const observedAt = route.activeNow ? input.readAt : 0;
  if (route.provider !== void 0) {
    for (const a of accounts) {
      if (a.provider === route.provider) a.active = true;
    }
  }
  if (input.historyProvider !== void 0 && !accounts.some((a) => a.provider === input.historyProvider)) {
    const h = parseQuotasHistory(input.history, input.historyProvider);
    if (h.provider === input.historyProvider && h.windows.length > 0) {
      accounts.push({
        key: `${h.provider}#history`,
        provider: h.provider,
        label: magpieProviderShort(h.provider),
        windows: h.windows,
        source: "history",
        sampledAt: input.readAt
      });
    }
  }
  const limitRec = asRecord(input.limit);
  const keyLimit = limitRec && typeof limitRec["key"] === "string" ? { key: limitRec["key"], limited: limitRec["limited"] === true } : void 0;
  let exhausted = 0;
  for (const a of accounts) {
    const t = magpiePrimaryWindow(a);
    if (t && t.usedPct >= 100) exhausted += 1;
  }
  const pool = { usable: accounts.length - exhausted, total: accounts.length, exhausted };
  return {
    accounts,
    noWindowAccounts: noWindow.map((n) => n.label),
    noWindowProviders: noWindow.map((n) => n.provider),
    pool,
    route: { provider: route.provider, group: route.group, activeNow: route.activeNow, observedAt },
    activeGroups: route.activeGroups,
    activeSessions: route.activeSessions,
    servedModel: route.servedModel,
    keyLimit,
    readAt: input.readAt
  };
}

// src/providers/magpie.ts
var LOCAL_DEFAULT = "http://127.0.0.1:3425";
var isMagpie = (p) => matchesAny(`${p.id ?? ""} ${p.name ?? ""}`, ["magpie"]) || matchesAny(p.baseURL ?? "", ["magpie"]) || (p.baseURL ?? "").includes(":3425");
var preferWithBaseURL = (p) => typeof p.baseURL === "string" && p.baseURL !== "";
function magpieStatsBase(baseURL) {
  const raw = baseURL.trim();
  if (raw === "") return `${LOCAL_DEFAULT}/v1`;
  let s = raw.replace(/\/+$/, "");
  s = s.replace(/^http:\/\/localhost(:\d+)?/i, (m) => m.replace(/localhost/i, "127.0.0.1"));
  if (/\/v\d+$/.test(s)) return s;
  return `${s}/v1`;
}
async function getMagpieJson(url, apiKey) {
  return getJson(url, {
    Authorization: `Bearer ${apiKey}`,
    Accept: "application/json"
  });
}
function mapStatusError(e) {
  const msg = e instanceof Error ? e.message : String(e);
  const m = /^HTTP (\d+)$/.exec(msg);
  if (m) {
    const code = Number(m[1]);
    if (code === 401) return new Error("magpie \u7F51\u5173\u5BC6\u94A5\u65E0\u6548\u6216\u5DF2\u505C\u7528\uFF08HTTP 401\uFF09");
    if (code === 403) return new Error("magpie \u5BC6\u94A5\u65E0\u6743\u8BFB\u53D6\u989D\u5EA6\uFF1Amagpie gateway-key quotas <id> on\uFF08HTTP 403\uFF09");
    if (code === 404) return new Error("\u8BE5\u5730\u5740\u4E0D\u662F magpie \u7F51\u5173\uFF08HTTP 404\uFF09");
  }
  if (/fetch failed|ECONNREFUSED|ConnectionRefused/i.test(msg)) {
    try {
      return new Error(`\u672C\u673A magpie \u672A\u8FD0\u884C\uFF08${LOCAL_DEFAULT.replace("http://", "")}\uFF09\u6216\u7F51\u5173\u4E0D\u53EF\u8FBE`);
    } catch {
      return e instanceof Error ? e : new Error(msg);
    }
  }
  return e instanceof Error ? e : new Error(msg);
}
async function fetchMagpie(p, ctx) {
  if (!p.apiKey) throw new Error("magpie provider \u7F3A\u5C11 apiKey\uFF08\u672C\u5730\u7F51\u5173\u53EF\u5728\u914D\u7F6E\u91CC\u628A key \u586B\u6210 magpie\uFF09");
  const statsBase = magpieStatsBase(p.baseURL ?? LOCAL_DEFAULT);
  const readAt = Date.now();
  const group = ctx?.modelID ? configModelID(ctx.modelID) ?? ctx.modelID : void 0;
  const routeUrl = ctx?.sessionID ? `${statsBase}/magpie/route?session=${encodeURIComponent(ctx.sessionID)}` : void 0;
  const settled = await Promise.allSettled([
    getMagpieJson(`${statsBase}/magpie/quotas?kept=1`, p.apiKey),
    getMagpieJson(`${statsBase}/magpie/concurrency`, p.apiKey),
    getMagpieJson(`${statsBase}/magpie/limit`, p.apiKey),
    routeUrl ? getMagpieJson(routeUrl, p.apiKey) : Promise.resolve(void 0)
  ]);
  if (settled[0].status !== "fulfilled") throw mapStatusError(settled[0].reason);
  const quotas = settled[0].value;
  const concurrency = settled[1].status === "fulfilled" ? settled[1].value : void 0;
  const limit = settled[2].status === "fulfilled" ? settled[2].value : void 0;
  const routePayload = settled[3].status === "fulfilled" ? settled[3].value : void 0;
  const snap0 = parseMagpieSnapshot({ quotas, concurrency, routePayload, limit, modelID: group, readAt });
  const effective = snap0.route.provider ?? ctx?.hintProvider;
  let history;
  if (effective !== void 0 && !snap0.accounts.some((a) => a.provider === effective)) {
    try {
      history = await getMagpieJson(
        `${statsBase}/magpie/quotas/history?kept=1&provider=${encodeURIComponent(effective)}`,
        p.apiKey
      );
    } catch {
    }
  }
  const snap = parseMagpieSnapshot({
    quotas,
    concurrency,
    routePayload,
    limit,
    modelID: group,
    history,
    historyProvider: effective,
    readAt
  });
  return {
    magpie: snap,
    windows: [],
    extras: []
  };
}
var magpieAdapter = {
  id: "magpie",
  label: "Magpie",
  match: isMagpie,
  prefer: preferWithBaseURL,
  fetch: fetchMagpie
};

// src/parsers/minimax.ts
function pickEntry(entries) {
  const byName = (pred) => entries.find((e) => pred(strField(e, "model_name") ?? ""));
  return byName((n) => /^minimax-m/i.test(n)) ?? byName((n) => n === "general") ?? byName((n) => n === "chat" || n === "text");
}
function minmaxWindow(entry, prefix, label) {
  if (toNum(entry[`current_${prefix}_status`]) === 3) {
    return { label, unlimited: true };
  }
  const remaining = toNum(entry[`current_${prefix}_remaining_percent`]);
  const usedPct = remaining == null ? void 0 : Math.max(0, Math.min(100, 100 - remaining));
  return {
    label,
    usedPct,
    // 陷阱 3：老套餐 total 恒为 0，used/limit 一律留空，交由 UI 渲染纯百分比行
    resetLabel: formatReset(prefix === "interval" ? entry.end_time : entry.weekly_end_time)
  };
}
function minmaxLevel(entry) {
  const name = strField(entry, "model_name");
  if (name == null || !/^minimax-m/i.test(name)) return void 0;
  return name;
}
function parseMinimaxQuota(json) {
  const root = asRecord(json);
  if (!root) throw new Error("\u54CD\u5E94\u4E0D\u662F JSON \u5BF9\u8C61");
  const baseResp = asRecord(root.base_resp);
  const code = toNum(baseResp?.status_code);
  if (code != null && code !== 0) {
    throw new Error(strField(baseResp, "status_msg") ?? `\u63A5\u53E3\u8FD4\u56DE\u5931\u8D25\uFF08status_code=${code}\uFF09`);
  }
  const raw = root.model_remains;
  const entries = Array.isArray(raw) ? raw.map(asRecord).filter((e) => e != null) : [];
  const entry = pickEntry(entries);
  if (!entry) throw new Error("\u54CD\u5E94\u4E2D\u65E0\u53EF\u7528\u989D\u5EA6\u6761\u76EE\uFF08model_remains \u4E3A\u7A7A\u6216 model_name \u4E0D\u53EF\u8BC6\u522B\uFF09");
  const windows = [minmaxWindow(entry, "interval", "5h"), minmaxWindow(entry, "weekly", "\u5468")];
  return { level: minmaxLevel(entry), windows: sortByDisplayOrder(windows), extras: [] };
}

// src/providers/minimax.ts
var MINIMAX_HOSTS = ["api.minimaxi.com", "www.minimaxi.com", "api.minimax.io", "api.minimax.cn"];
var isMinimax = (p) => matchesAny(p.baseURL ?? "", MINIMAX_HOSTS) || // 用户真实 provider id 形如 minimax-cn-coding-plan，只看 id/name 也要能命中
matchesAny(`${p.id ?? ""} ${p.name ?? ""}`, ["minimax"]);
var MINIMAX_DEFAULT_ORIGIN = "https://api.minimaxi.com";
async function fetchMinimax(p) {
  if (!p.apiKey) throw new Error("MiniMax provider \u7F3A\u5C11 apiKey");
  const origin = p.baseURL ? hostOf(p.baseURL) : MINIMAX_DEFAULT_ORIGIN;
  const json = await getJson(`${origin}/v1/token_plan/remains`, {
    Authorization: `Bearer ${p.apiKey}`,
    Accept: "application/json"
  });
  return parseMinimaxQuota(json);
}
var minimaxAdapter = {
  id: "minimax",
  label: "MiniMax",
  match: isMinimax,
  fetch: fetchMinimax
};

// src/parsers/opencode-go.ts
var WINDOW_LABELS = { rolling: "5h", weekly: "\u5468", monthly: "\u6708" };
function isRateLimited(entry) {
  return entry.status === "rate-limited";
}
function clampPercent(pct) {
  if (pct == null) return void 0;
  return Math.max(0, Math.min(100, pct));
}
function goWindow(entry, label) {
  const usedPct = isRateLimited(entry) ? 100 : clampPercent(toNum(entry.percent));
  return { label, usedPct, resetLabel: formatReset(entry.resetsAt) };
}
function goWindows(usage) {
  const windows = [];
  for (const [key, label] of Object.entries(WINDOW_LABELS)) {
    const entry = asRecord(usage[key]);
    if (entry) windows.push(goWindow(entry, label));
  }
  return windows;
}
function parseOpenCodeGoQuota(json) {
  const root = asRecord(json);
  if (!root) throw new Error("\u54CD\u5E94\u4E0D\u662F JSON \u5BF9\u8C61");
  const usage = asRecord(root.usage);
  if (!usage) throw new Error("\u54CD\u5E94\u4E2D\u65E0 usage \u5B57\u6BB5");
  const windows = goWindows(usage);
  if (!windows.length) throw new Error("\u54CD\u5E94\u4E2D\u65E0 rolling/weekly/monthly \u7A97\u53E3");
  return { windows: sortByDisplayOrder(windows), extras: [] };
}

// src/providers/opencode-go.ts
var isOpenCodeGo = (p) => matchesAny(p.baseURL ?? "", ["zen/go"]) || matchesAny(`${p.id ?? ""} ${p.name ?? ""}`, ["opencode-go"]);
var GO_USAGE_URL = "https://opencode.ai/zen/go/v1/usage";
function bodyText(body) {
  if (typeof body === "string") return body;
  try {
    return JSON.stringify(body) ?? "";
  } catch {
    return "";
  }
}
function errorMessageOf(body) {
  const root = asRecord(body);
  if (!root || root.type !== "error") return void 0;
  return strField(asRecord(root.error), "message") ?? "OpenCode Go \u63A5\u53E3\u8FD4\u56DE\u9519\u8BEF";
}
function deniedMessage(body) {
  if (bodyText(body).includes("EntitlementError")) return "OpenCode Go \u672A\u8BA2\u9605";
  return "OpenCode Go \u8BBF\u95EE\u88AB\u62D2\uFF08HTTP 403\uFF09";
}
async function fetchOpenCodeGo(p) {
  if (!p.apiKey) throw new Error("OpenCode Go provider \u7F3A\u5C11 apiKey");
  const { status, body } = await getJsonRaw(GO_USAGE_URL, {
    Authorization: `Bearer ${p.apiKey}`,
    Accept: "application/json"
  });
  if (status === 200) {
    const message = errorMessageOf(body);
    if (message != null) throw new Error(message);
    return parseOpenCodeGoQuota(body);
  }
  if (status === 401) throw new Error("OpenCode Go \u9274\u6743\u5931\u8D25\uFF08\u68C0\u67E5 auth.json \u91CC\u7684 key\uFF09");
  if (status === 403) throw new Error(deniedMessage(body));
  throw new Error(`HTTP ${status}`);
}
var openCodeGoAdapter = {
  id: "opencode-go",
  label: "OpenCode Go",
  match: isOpenCodeGo,
  fetch: fetchOpenCodeGo
};

// src/providers/index.ts
var PROVIDERS = [
  glmAdapter,
  minimaxAdapter,
  kimiAdapter,
  deepseekAdapter,
  openCodeGoAdapter,
  magpieAdapter
];
function nonEmpty(s) {
  return s != null && s.trim() !== "";
}
function adapterForProviderId(providerId) {
  return PROVIDERS.find((a) => a.match({ id: providerId }));
}
function isSupportedProviderID(providerID) {
  return adapterForProviderId(providerID) !== void 0;
}
function isMagpieEntry(p) {
  return magpieAdapter.match(p);
}
function fetchQuota(adapter, providers, ctx) {
  const pool = adapter.id === "magpie" ? providers : providers.filter((p2) => !magpieAdapter.match(p2));
  const p = pickProvider(pool, adapter.match, adapter.prefer);
  if (!p) throw new Error(`\u672A\u627E\u5230 ${adapter.label} \u7684 provider \u914D\u7F6E\uFF08host provider \u5217\u8868\u91CC\u6CA1\u6709\u53EF\u5339\u914D\u6761\u76EE\uFF09`);
  return adapter.fetch(p, ctx);
}
function usableEntry(adapter, p) {
  void adapter;
  return nonEmpty(p?.apiKey);
}
function availableAdapters(providers) {
  return PROVIDERS.filter((a) => usableEntry(a, pickProvider(providers, a.match, a.prefer)));
}

// src/ui/panel.tsx
import { use as _$use } from "@opentui/solid";
import { spread as _$spread } from "@opentui/solid";
import { mergeProps as _$mergeProps } from "@opentui/solid";
import { createTextNode as _$createTextNode } from "@opentui/solid";
import { memo as _$memo } from "@opentui/solid";
import { insertNode as _$insertNode } from "@opentui/solid";
import { createComponent as _$createComponent } from "@opentui/solid";
import { setProp as _$setProp } from "@opentui/solid";
import { effect as _$effect } from "@opentui/solid";
import { insert as _$insert } from "@opentui/solid";
import { createElement as _$createElement } from "@opentui/solid";
import { Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";

// src/ui/format.ts
function formatNumber(n) {
  if (!Number.isFinite(n)) return "\u2014";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e4) return (n / 1e3).toFixed(1) + "K";
  return n.toLocaleString("en-US");
}
function formatPercentage(n) {
  const rounded = Math.floor(n * 10) / 10;
  if (Number.isInteger(rounded)) return rounded + "%";
  return rounded.toFixed(1) + "%";
}
var DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function formatResetCountdown(resetTime, now = Date.now()) {
  if (resetTime === null) return "\u2014";
  const diffMs = resetTime - now;
  if (diffMs <= 0) return "\u2014";
  const totalMinutes = Math.floor(diffMs / (1e3 * 60));
  if (totalMinutes >= 24 * 60) {
    const totalHours = Math.floor(totalMinutes / 60);
    const days = Math.floor(totalHours / 24);
    const hours2 = totalHours % 24;
    return `${days}d ${hours2}h`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${minutes}m`;
}
function formatResetClock(resetTime, now = Date.now()) {
  if (resetTime === null) return "";
  const diffMs = resetTime - now;
  if (diffMs <= 0) return "";
  const totalMinutes = Math.floor(diffMs / (1e3 * 60));
  const resetDate = new Date(resetTime);
  const hh = String(resetDate.getHours()).padStart(2, "0");
  const mm = String(resetDate.getMinutes()).padStart(2, "0");
  if (totalMinutes >= 24 * 60) {
    return `${DAY_NAMES[resetDate.getDay()]} ${hh}:${mm}`;
  }
  return `${hh}:${mm}`;
}
function formatClockShort(date) {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}
var TIME_RE = /^(\d{1,2}):(\d{2})$/;
var DATE_RE = /^(\d{1,2})-(\d{1,2})$/;
var DATE_TIME_RE = /^(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})$/;
function resolveResetAt(resetLabel, now) {
  if (!resetLabel) return null;
  const label = resetLabel.trim();
  const dateTime = DATE_TIME_RE.exec(label);
  if (dateTime) {
    const at = buildLocal(now, +dateTime[1], +dateTime[2], +dateTime[3], +dateTime[4]);
    if (at !== null && at > now) return { at, hasClock: true };
  }
  const time = TIME_RE.exec(label);
  if (time) {
    const at = buildLocal(now, nowMonth(now), nowDay(now), +time[1], +time[2]);
    if (at !== null && at <= now) {
      const next = new Date(at);
      next.setDate(next.getDate() + 1);
      return { at: next.getTime(), hasClock: true };
    }
    if (at !== null) return { at, hasClock: true };
  }
  const date = DATE_RE.exec(label);
  if (date) {
    let at = buildLocal(now, +date[1], +date[2], 0, 0);
    if (at === null) return null;
    if (at <= now) at = new Date(new Date(at).setFullYear(new Date(at).getFullYear() + 1)).getTime();
    return { at, hasClock: false };
  }
  return null;
}
function nowMonth(now) {
  return new Date(now).getMonth() + 1;
}
function nowDay(now) {
  return new Date(now).getDate();
}
function buildLocal(now, month, day, hour, minute) {
  if (month < 1 || month > 12) return null;
  if (hour < 0 || hour > 23) return null;
  if (minute < 0 || minute > 59) return null;
  const base = new Date(now);
  const d = new Date(base.getFullYear(), month - 1, day, hour, minute, 0, 0);
  if (d.getMonth() !== month - 1) return null;
  if (d.getDate() !== day) return null;
  return d.getTime();
}

// src/ui/theme.ts
function rgb(raw) {
  if (typeof raw === "string" && raw.startsWith("#")) {
    const h = raw.slice(1);
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16)
    };
  }
  if (raw && typeof raw === "object") {
    const o = raw;
    if (typeof o.r === "number" && typeof o.g === "number" && typeof o.b === "number") {
      const scale = o.r > 1 || o.g > 1 || o.b > 1 ? 1 : 255;
      return {
        r: Math.round(o.r * scale),
        g: Math.round(o.g * scale),
        b: Math.round(o.b * scale)
      };
    }
  }
  return null;
}
function saturation(r, g, b) {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const delta = max - min;
  if (delta === 0) return 0;
  const L = (max + min) / 2;
  return L <= 0.5 ? delta / (max + min) : delta / (2 - max - min);
}
function desaturateTo(raw, maxSat, fallback) {
  const c = rgb(raw);
  if (!c) return fallback;
  const sat = saturation(c.r, c.g, c.b);
  if (sat <= maxSat) {
    return "#" + [c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, "0")).join("");
  }
  const luma = c.r * 0.299 + c.g * 0.587 + c.b * 0.114;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    const nr2 = Math.round(c.r + (luma - c.r) * mid);
    const ng2 = Math.round(c.g + (luma - c.g) * mid);
    const nb2 = Math.round(c.b + (luma - c.b) * mid);
    if (saturation(nr2, ng2, nb2) > maxSat) lo = mid;
    else hi = mid;
  }
  const nr = Math.round(c.r + (luma - c.r) * hi);
  const ng = Math.round(c.g + (luma - c.g) * hi);
  const nb = Math.round(c.b + (luma - c.b) * hi);
  return "#" + [nr, ng, nb].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0")).join("");
}
function dimColor(hex, factor = 0.5) {
  const c = rgb(hex);
  if (!c) return hex;
  const r = Math.round(c.r * factor);
  const g = Math.round(c.g * factor);
  const b = Math.round(c.b * factor);
  return "#" + [r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0")).join("");
}
var FALLBACK = {
  primary: "#8B9DAF",
  text: "#C5C5BB",
  muted: "#7A7A72",
  accent: "#C9A0DC",
  info: "#8DA9B8",
  success: "#9CAF8B",
  warning: "#C5B88D",
  error: "#B08A8A",
  border: "#6B6B63"
};
var MAX_SAT = 0.28;
var SOURCES = {
  primary: "primary",
  text: "text",
  muted: "textMuted",
  accent: "accent",
  info: "info",
  success: "success",
  warning: "warning",
  error: "error",
  border: "border"
};
function buildPalette(theme) {
  const pick = (slot) => desaturateTo(theme?.[SOURCES[slot]], MAX_SAT, null);
  const primary = pick("primary");
  const text = pick("text");
  const muted = pick("muted");
  const success = pick("success");
  const warning = pick("warning");
  const error = pick("error");
  const border = pick("border") ?? desaturateTo(theme?.borderSubtle, MAX_SAT, null) ?? muted;
  const secondary = desaturateTo(theme?.secondary, MAX_SAT, null);
  const accent = pick("accent") ?? primary ?? text;
  const info = pick("info") ?? secondary ?? muted ?? text;
  return {
    primary: primary ?? FALLBACK.primary,
    text: text ?? FALLBACK.text,
    muted: muted ?? FALLBACK.muted,
    accent: accent ?? FALLBACK.accent,
    info: info ?? FALLBACK.info,
    success: success ?? FALLBACK.success,
    warning: warning ?? FALLBACK.warning,
    error: error ?? FALLBACK.error,
    border: border ?? FALLBACK.border
  };
}
function quotaColor(percentage, pal) {
  if (percentage >= 90) return pal.error;
  if (percentage >= 70) return pal.warning;
  return pal.success;
}

// src/ui/widgets.ts
function charColumns(c) {
  const code = c.codePointAt(0) ?? 0;
  if (code < 32) return 0;
  if (code < 127) return 1;
  if (code < 160) return 0;
  if (code === 9654 || // ▶（历史 FOLD_SHUT，已换 ▸，这里保守兜住）
  code >= 9728 && code <= 10175 || // Misc Symbols / Dingbats（⚠✓✔✗…）
  code >= 65024 && code <= 65039 || // Variation Selectors
  code >= 127744 && code <= 129791 || // Emoji pictographs 扩充
  code === 8205)
    return 2;
  if (code >= 4352 && code <= 4447 || // Hangul Jamo
  code >= 11904 && code <= 42191 || // CJK Radicals … Yi
  code >= 44032 && code <= 55203 || // Hangul
  code >= 63744 && code <= 64255 || // CJK Compat
  code >= 65040 && code <= 65135 || // Vertical / Compat
  code >= 65281 && code <= 65376 || // Fullwidth
  code >= 65504 && code <= 65510 || // Fullwidth signs
  code >= 127744 && code <= 128591 || // Misc Symbols (emoji)
  code >= 131072 && code <= 262141)
    return 2;
  return 1;
}
function visualWidth(s) {
  let w = 0;
  for (const c of s) w += charColumns(c);
  return w;
}
function truncateVisual(s, maxCols) {
  if (visualWidth(s) <= maxCols) return s;
  let result = "";
  let w = 0;
  for (const c of s) {
    const cw = charColumns(c);
    if (w + cw > maxCols - 1) {
      result += "\u2026";
      break;
    }
    result += c;
    w += cw;
  }
  return result;
}
function progressBar(percent, width) {
  const clamped = Math.max(0, Math.min(100, percent));
  const exactFilled = clamped / 100 * width;
  const filled = Math.floor(exactFilled);
  if (filled >= width) {
    return "\u2588".repeat(width);
  }
  const fraction = exactFilled - filled;
  let transition = "";
  let empty = Math.max(0, width - filled);
  if (fraction >= 2 / 3) {
    transition = "\u2593";
    empty -= 1;
  } else if (fraction >= 1 / 3) {
    transition = "\u2592";
    empty -= 1;
  }
  return "\u2588".repeat(filled) + transition + "\u2591".repeat(empty);
}
var MIN_PANEL_WIDTH = 20;
var DEFAULT_PANEL_WIDTH = 30;
var BAR_BRACKETS = 2;
var BAR_GAP = 1;
var PCT_WIDTH = 4;
var HEADER_PREFIX = 2;
var UNLIMITED_GLYPH = "\u221E";

// src/ui/panel.tsx
var KV_NAMESPACE = "quota_switch";
var FOLD_OPEN = "\u25BC ";
var FOLD_SHUT = "\u25B8 ";
var FOLD_SUB_OPEN = "\u25BE ";
var FOLD_SUB_SHUT = "\u25B8 ";
var SEP = "\u2500";
function QuotaPanel(props) {
  const [panelWidth, setPanelWidth] = createSignal(DEFAULT_PANEL_WIDTH);
  const [open, setOpen] = createSignal(true);
  const [l3Open, setL3Open] = createSignal(false);
  const [borderVisible, setBorderVisible] = createSignal(true);
  const [now, setNow] = createSignal(Date.now());
  let boxEl;
  let tickTimer;
  let kvPollTimer;
  const themeReady = () => props.theme.ready && !!props.theme.current;
  const pal = createMemo(() => {
    void props.theme.selected;
    return buildPalette(themeReady() ? props.theme.current : void 0);
  });
  const persist = (key, value) => {
    try {
      props.kv.set(`${KV_NAMESPACE}.${key}`, value);
    } catch {
    }
  };
  const applyStoredConfig = () => {
    try {
      setOpen(props.kv.get(`${KV_NAMESPACE}.open`, true) !== false);
      setBorderVisible(props.kv.get(`${KV_NAMESPACE}.border`, true) !== false);
      setL3Open(props.kv.get(`${KV_NAMESPACE}.magpie_l3`, false) === true);
    } catch {
    }
  };
  const restoreConfig = () => {
    try {
      if (props.kv.ready) {
        applyStoredConfig();
        return;
      }
      let tries = 0;
      const poll = () => {
        if (props.kv.ready || ++tries > 100) {
          applyStoredConfig();
          return;
        }
        kvPollTimer = setTimeout(poll, 10);
      };
      poll();
    } catch {
    }
  };
  onMount(() => {
    tickTimer = setInterval(() => setNow(Date.now()), 1e3);
    restoreConfig();
  });
  onCleanup(() => {
    if (tickTimer !== void 0) clearInterval(tickTimer);
    if (kvPollTimer !== void 0) clearTimeout(kvPollTimer);
  });
  const gutter = createMemo(() => borderVisible() ? 6 : 0);
  const gauge = createMemo(() => panelWidth() - gutter());
  const sep = createMemo(() => SEP.repeat(Math.max(1, gauge())));
  const measure = () => {
    const raw = boxEl && typeof boxEl.width === "number" && boxEl.width > 0 ? boxEl.width : DEFAULT_PANEL_WIDTH;
    const w = Math.max(MIN_PANEL_WIDTH, raw);
    setPanelWidth((prev) => prev === w ? prev : w);
  };
  createEffect(() => {
    borderVisible();
    measure();
  });
  const borderProps = () => borderVisible() ? {
    border: true,
    borderColor: pal().border
  } : {
    border: false
  };
  const snap = () => props.snapshot();
  const quota = () => snap()?.quota;
  const headPct = () => {
    const m = magpieSnap();
    if (m) {
      const winRows = magpieDefaultRows(m);
      if (winRows.length === 0) return 0;
      return winRows.reduce((b, r) => r.fam.usedPct > b ? r.fam.usedPct : b, 0);
    }
    for (const w of quota()?.windows ?? []) {
      if (w.usedPct !== void 0) return w.usedPct;
    }
    return void 0;
  };
  const spaces = (n) => n >= 1 ? " ".repeat(n) : "";
  const padTo = (head, tail, width) => spaces(width - visualWidth(head) - visualWidth(tail));
  const LabeledValue = (p) => {
    const pad = createMemo(() => padTo(p.label, p.value, gauge()));
    const tight = createMemo(() => " " + truncateVisual(p.value, Math.max(1, gauge() - visualWidth(p.label) - 1)));
    return (() => {
      var _el$ = _$createElement("text"), _el$2 = _$createElement("span");
      _$insertNode(_el$, _el$2);
      _$insert(_el$2, () => p.label);
      _$insert(_el$, _$createComponent(Show, {
        get when() {
          return pad();
        },
        get children() {
          var _el$3 = _$createElement("span");
          _$insert(_el$3, () => pad() + p.value);
          _$effect((_$p) => _$setProp(_el$3, "style", {
            fg: pal().accent
          }, _$p));
          return _el$3;
        }
      }), null);
      _$insert(_el$, _$createComponent(Show, {
        get when() {
          return !pad();
        },
        get children() {
          var _el$4 = _$createElement("span");
          _$insert(_el$4, tight);
          _$effect((_$p) => _$setProp(_el$4, "style", {
            fg: pal().accent
          }, _$p));
          return _el$4;
        }
      }), null);
      _$effect((_$p) => _$setProp(_el$2, "style", {
        fg: pal().info
      }, _$p));
      return _el$;
    })();
  };
  const QuotaBlock = (p) => {
    const win = () => p.win;
    const isUnlimited = () => win().unlimited === true;
    const hasPct = () => win().usedPct !== void 0;
    const pct = () => win().usedPct ?? 0;
    const usedTotal = () => {
      const u = win().used;
      const l = win().limit;
      return u !== void 0 && l !== void 0 ? `${formatNumber(u)}/${formatNumber(l)}` : "";
    };
    const label = () => truncateVisual(win().label, Math.max(1, gauge()));
    const labelPad = () => padTo(label(), usedTotal(), gauge());
    const labelTight = () => " " + truncateVisual(usedTotal(), Math.max(1, gauge() - visualWidth(label()) - 1));
    const pctText = () => formatPercentage(pct());
    const pctPad = () => " ".repeat(Math.max(BAR_GAP, PCT_WIDTH - visualWidth(pctText())));
    const barWidth = () => Math.max(1, gauge() - BAR_BRACKETS - visualWidth(pctPad()) - visualWidth(pctText()));
    const barFits = () => gauge() - BAR_BRACKETS - visualWidth(pctPad()) - visualWidth(pctText()) >= 1;
    const reset = () => resolveResetAt(win().resetLabel, now());
    const resetClock = () => {
      const r = reset();
      if (!r) return "";
      return r.hasClock ? formatResetClock(r.at, now()) : truncateVisual(win().resetLabel ?? "", 8);
    };
    const resetHead = () => truncateVisual("\u91CD\u7F6E: " + formatResetCountdown(reset().at, now()), gauge());
    const resetTailPad = () => padTo(resetHead(), resetClock(), gauge());
    return [
      (() => {
        var _el$5 = _$createElement("text"), _el$6 = _$createElement("span");
        _$insertNode(_el$5, _el$6);
        _$insert(_el$6, label);
        _$insert(_el$5, _$createComponent(Show, {
          get when() {
            return _$memo(() => !!usedTotal())() && labelPad();
          },
          get children() {
            var _el$7 = _$createElement("span");
            _$insert(_el$7, () => labelPad() + usedTotal());
            _$effect((_$p) => _$setProp(_el$7, "style", {
              fg: pal().accent
            }, _$p));
            return _el$7;
          }
        }), null);
        _$insert(_el$5, _$createComponent(Show, {
          get when() {
            return _$memo(() => !!usedTotal())() && !labelPad();
          },
          get children() {
            var _el$8 = _$createElement("span");
            _$insert(_el$8, labelTight);
            _$effect((_$p) => _$setProp(_el$8, "style", {
              fg: pal().accent
            }, _$p));
            return _el$8;
          }
        }), null);
        _$effect((_$p) => _$setProp(_el$6, "style", {
          fg: pal().info
        }, _$p));
        return _el$5;
      })(),
      // 无限量窗口：只画一个 ∞，不画条、不画百分比（hasPct 为 false 时下面的条形行自动跳过）
      _$createComponent(Show, {
        get when() {
          return isUnlimited();
        },
        get children() {
          var _el$9 = _$createElement("text"), _el$0 = _$createElement("span");
          _$insertNode(_el$9, _el$0);
          _$insert(_el$0, " " + UNLIMITED_GLYPH);
          _$effect((_$p) => _$setProp(_el$0, "style", {
            fg: pal().info
          }, _$p));
          return _el$9;
        }
      }),
      // 已知 bug 修复 #3：没有百分比语义就整行不画 —— 既不画一条假的 0% 空条，
      // 也不把整个窗口藏起来。标签行右边的 used/limit 照常显示。
      _$createComponent(Show, {
        get when() {
          return hasPct();
        },
        get children() {
          return _$createComponent(Show, {
            get when() {
              return barFits();
            },
            get fallback() {
              return (() => {
                var _el$14 = _$createElement("text"), _el$15 = _$createElement("span");
                _$insertNode(_el$14, _el$15);
                _$insert(_el$15, () => pctPad() + pctText());
                _$effect((_$p) => _$setProp(_el$15, "style", {
                  fg: quotaColor(pct(), pal())
                }, _$p));
                return _el$14;
              })();
            },
            get children() {
              var _el$1 = _$createElement("text"), _el$10 = _$createElement("span"), _el$11 = _$createTextNode(`[`), _el$12 = _$createTextNode(`]`), _el$13 = _$createElement("span");
              _$insertNode(_el$1, _el$10);
              _$insertNode(_el$1, _el$13);
              _$insertNode(_el$10, _el$11);
              _$insertNode(_el$10, _el$12);
              _$insert(_el$10, () => progressBar(pct(), barWidth()), _el$12);
              _$insert(_el$13, () => pctPad() + pctText());
              _$effect((_p$) => {
                var _v$ = {
                  fg: quotaColor(pct(), pal())
                }, _v$2 = {
                  fg: pal().accent
                };
                _v$ !== _p$.e && (_p$.e = _$setProp(_el$10, "style", _v$, _p$.e));
                _v$2 !== _p$.t && (_p$.t = _$setProp(_el$13, "style", _v$2, _p$.t));
                return _p$;
              }, {
                e: void 0,
                t: void 0
              });
              return _el$1;
            }
          });
        }
      }),
      _$createComponent(Show, {
        get when() {
          return reset();
        },
        get children() {
          var _el$16 = _$createElement("text"), _el$17 = _$createElement("span");
          _$insertNode(_el$16, _el$17);
          _$insert(_el$17, resetHead);
          _$insert(_el$16, _$createComponent(Show, {
            get when() {
              return _$memo(() => !!resetClock())() && resetTailPad();
            },
            get children() {
              var _el$18 = _$createElement("span");
              _$insert(_el$18, () => " (" + resetClock() + ")");
              _$effect((_$p) => _$setProp(_el$18, "style", {
                fg: dimColor(pal().muted, 0.75)
              }, _$p));
              return _el$18;
            }
          }), null);
          _$effect((_$p) => _$setProp(_el$17, "style", {
            fg: pal().muted
          }, _$p));
          return _el$16;
        }
      })
    ];
  };
  const Notice = (p) => (() => {
    var _el$19 = _$createElement("text"), _el$20 = _$createElement("span"), _el$21 = _$createElement("span");
    _$insertNode(_el$19, _el$20);
    _$insertNode(_el$19, _el$21);
    _$insert(_el$20, () => p.icon + " ");
    _$insert(_el$21, () => truncateVisual(p.text, Math.max(1, gauge() - 2)));
    _$effect((_p$) => {
      var _v$3 = {
        fg: p.fg
      }, _v$4 = {
        fg: p.fg
      };
      _v$3 !== _p$.e && (_p$.e = _$setProp(_el$20, "style", _v$3, _p$.e));
      _v$4 !== _p$.t && (_p$.t = _$setProp(_el$21, "style", _v$4, _p$.t));
      return _p$;
    }, {
      e: void 0,
      t: void 0
    });
    return _el$19;
  })();
  const headMeta = () => {
    const tag = props.version ? ` v${props.version}` : "";
    const room = gauge() - HEADER_PREFIX - 6;
    return visualWidth(props.title()) + visualWidth(tag) <= room ? tag : "";
  };
  const headTitle = () => truncateVisual(props.title(), Math.max(1, gauge() - HEADER_PREFIX - visualWidth(headMeta())));
  const headClock = () => {
    const s = snap();
    return s ? formatClockShort(new Date(s.fetchedAt)) : "";
  };
  const headPrefixW = () => HEADER_PREFIX + visualWidth(headTitle()) + visualWidth(headMeta());
  const foldedPct = () => {
    const v = headPct();
    return v === void 0 ? "" : formatPercentage(v);
  };
  const headPad = () => spaces(gauge() - headPrefixW() - visualWidth(headClock()));
  const foldedPad = () => spaces(gauge() - headPrefixW() - visualWidth(foldedPct()));
  const magpieSnap = () => {
    const q = snap()?.quota;
    if (!q) return void 0;
    const m = q.magpie;
    if (m === void 0 || m === null || typeof m !== "object") return void 0;
    const cand = m;
    return Array.isArray(cand.accounts) && Array.isArray(cand.noWindowAccounts) ? cand : void 0;
  };
  const shortCountdown = (w) => {
    if (w.resetAt === void 0) return "";
    const diff = w.resetAt - now();
    if (diff <= 0) return "";
    const totalMin = Math.floor(diff / 6e4);
    if (totalMin >= 1440) {
      const d = Math.floor(totalMin / 1440);
      const h2 = Math.floor(totalMin % 1440 / 60);
      return h2 > 0 ? `${d}d${h2}h` : `${d}d`;
    }
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return h > 0 ? `${h}h${m.toString().padStart(2, "0")}m` : `${m}m`;
  };
  const magpieSorted = (m) => {
    const quant = (a) => Math.floor((magpiePrimaryWindow(a)?.usedPct ?? 0) / 5) * 5;
    return [...m.accounts].sort((a, b) => {
      const d = quant(b) - quant(a);
      return d !== 0 ? d : a.label.localeCompare(b.label);
    });
  };
  const magpieDefaultRows = (m, providerOverride) => {
    const effective = m.route.provider ?? providerOverride;
    const routed = m.accounts.filter((a) => a.provider === effective);
    const fams = magpieWindowFamilies(routed);
    const rows = [];
    const total = fams.find((f) => f.total === true);
    if (total) {
      rows.push({
        kind: total.limitNum !== void 0 ? "amount" : "pct",
        fam: total
      });
      return rows;
    }
    const short = fams.filter((f) => f.cycle === "short").sort((a, b) => (a.resetAt ?? Infinity) - (b.resetAt ?? Infinity)).slice(0, 2);
    rows.push(...short.map((f) => ({
      kind: f.limitNum !== void 0 ? "amount" : "pct",
      fam: f
    })));
    if (rows.length < 2) {
      const pool = fams.filter((f) => f.cycle === "pool" && !rows.some((r) => r.fam.name === f.name)).sort((a, b) => a.usedPct - b.usedPct);
      for (const f of pool) {
        if (rows.length >= 2) break;
        rows.push({
          kind: f.limitNum !== void 0 ? "amount" : "pct",
          fam: f
        });
      }
    }
    return rows;
  };
  const magpieL3Rows = (m) => {
    const routed = m.route.provider;
    const items = magpieSorted(m).map((a) => {
      const t = magpiePrimaryWindow(a);
      const pct = t ? Math.round(t.usedPct) : 0;
      const wl = t ? t.label : "\u989D\u5EA6";
      return {
        label: a.label,
        pct,
        wl,
        routed: a.provider === routed,
        dead: pct >= 100
      };
    });
    const rows = [];
    const deadFamily = /* @__PURE__ */ new Map();
    for (const it of items) {
      if (!it.dead) continue;
      const family = it.label.replace(/#\d+$/, "");
      const key = `${family}|${it.wl}`;
      const acc = deadFamily.get(key);
      if (acc) acc.n += 1;
      else deadFamily.set(key, {
        pct: it.pct,
        wl: it.wl,
        n: 1,
        routed: it.routed
      });
    }
    const mergedKeys = new Set([...deadFamily.entries()].filter(([, v]) => v.n >= 2).map(([k]) => k));
    for (const it of items) {
      if (it.dead) {
        const family = it.label.replace(/#\d+$/, "");
        const key = `${family}|${it.wl}`;
        if (mergedKeys.has(key)) {
          const acc = deadFamily.get(key);
          if (!it.label.endsWith(`#${acc.n}`)) continue;
          rows.push({
            text: `${family}*${acc.n}  ${acc.wl}  ${acc.pct}%`,
            muted: true,
            routed: false
          });
          continue;
        }
      }
      const mark = it.routed ? "\u25CF" : " ";
      const name = it.label.length > 8 ? it.label.slice(0, it.label.startsWith("\u5C0F\u6D63\u718A") ? 5 : 7) + (it.label.includes("#") ? it.label.slice(-2) : "") : it.label;
      rows.push({
        text: `${mark}${name}  ${it.wl}  ${it.pct}%`,
        muted: it.dead,
        routed: it.routed
      });
    }
    return rows;
  };
  const magpieL3Footers = (m, shownCount) => {
    const footers = [];
    const hidden = m.accounts.length - shownCount;
    if (hidden > 0) footers.push(`\u53E6 ${hidden} \u4E2A\u672A\u5217\u51FA`);
    if (m.noWindowAccounts.length > 0) footers.push(`\u53E6 ${m.noWindowAccounts.length} \u4E2A\u65E0\u989D\u5EA6\u7A97\u53E3`);
    return footers;
  };
  const magpieBody = (m) => {
    const rows = [];
    if (m.keyLimit?.limited === true) {
      rows.push(_$createComponent(Notice, {
        icon: "!",
        get text() {
          return `\u5BC6\u94A5 ${m.keyLimit.key} \u53D7\u9650`;
        },
        get fg() {
          return pal().error;
        }
      }));
    }
    const hint = props.routeHint?.();
    const acctRaw = m.route.provider ?? hint?.provider;
    const acctLabel = acctRaw ? magpieProviderShort(acctRaw) : void 0;
    const served = m.servedModel?.includes("/") ? m.servedModel.slice(m.servedModel.indexOf("/") + 1) : m.servedModel;
    const modelLabel = served ?? magpieRouteModelLabel();
    const children = props.subModels?.() ?? [];
    const childIds = new Set(children.map((c) => c.id));
    const mainGroup = m.route.group;
    const subGroups = /* @__PURE__ */ new Set();
    for (const a of m.activeSessions ?? []) {
      if (!childIds.has(a.session)) continue;
      if (a.model === mainGroup) continue;
      subGroups.add(a.model);
    }
    const subCount = subGroups.size;
    const subSuffix = subCount > 0 ? ` +${subCount}` : "";
    const routeBase = acctLabel ? `${acctLabel} \xB7 ${modelLabel}` : modelLabel;
    rows.push((() => {
      var _el$22 = _$createElement("text"), _el$23 = _$createElement("span");
      _$insertNode(_el$22, _el$23);
      _$insert(_el$23, () => truncateVisual(routeBase + subSuffix, gauge() - (m.route.activeNow ? 2 : 0) - (acctLabel ? 0 : 10)));
      _$insert(_el$22, _$createComponent(Show, {
        get when() {
          return m.route.activeNow;
        },
        get children() {
          var _el$24 = _$createElement("span");
          _$insertNode(_el$24, _$createTextNode(` \u25CF`));
          _$effect((_$p) => _$setProp(_el$24, "style", {
            fg: pal().accent
          }, _$p));
          return _el$24;
        }
      }), null);
      _$insert(_el$22, _$createComponent(Show, {
        when: !acctLabel,
        get children() {
          var _el$26 = _$createElement("span");
          _$insertNode(_el$26, _$createTextNode(` \xB7 \u8DEF\u7531\u5F85\u89C2\u6D4B`));
          _$effect((_$p) => _$setProp(_el$26, "style", {
            fg: pal().muted
          }, _$p));
          return _el$26;
        }
      }), null);
      _$effect((_$p) => _$setProp(_el$23, "style", {
        fg: pal().info
      }, _$p));
      return _el$22;
    })());
    const winRows = magpieDefaultRows(m, acctRaw);
    for (const {
      kind,
      fam
    } of winRows) {
      const cd = fam.sameReset && fam.resetAt !== void 0 ? shortCountdown({
        resetAt: fam.resetAt
      }) : "";
      if (kind === "amount") {
        const rem = formatNumber(fam.remainingNum ?? 0);
        const lim = formatNumber(fam.limitNum ?? 0);
        const frac = `\u5269${rem}/${lim}`;
        const pctText2 = `${Math.round(fam.usedPct)}%`;
        const star2 = fam.counted > 1 ? `*${fam.counted}` : "";
        let label = fam.label + star2;
        let line = `${label} ${frac} ${pctText2}`;
        if (visualWidth(line) + (cd ? 1 + visualWidth(cd) : 0) <= gauge()) line += cd ? " " + cd : "";
        else if (star2 && visualWidth(`${fam.label} ${frac} ${pctText2}`) + (cd ? 1 + visualWidth(cd) : 0) <= gauge()) {
          label = fam.label;
          line = `${label} ${frac} ${pctText2}` + (cd ? " " + cd : "");
        } else if (visualWidth(`${label} ${frac}`) + 1 + 4 <= gauge()) {
          line = `${label} ${frac} ${pctText2}`;
        } else {
          line = `${label} ${frac}`;
        }
        rows.push((() => {
          var _el$28 = _$createElement("text"), _el$29 = _$createElement("span"), _el$30 = _$createElement("span"), _el$31 = _$createElement("span");
          _$insertNode(_el$28, _el$29);
          _$insertNode(_el$28, _el$30);
          _$insertNode(_el$28, _el$31);
          _$insert(_el$29, () => truncateVisual(label, 6));
          _$insert(_el$30, " " + frac);
          _$insert(_el$31, " " + pctText2);
          _$insert(_el$28, _$createComponent(Show, {
            get when() {
              return line.endsWith(cd) && cd !== "";
            },
            get children() {
              var _el$32 = _$createElement("span");
              _$insert(_el$32, cd);
              _$effect((_$p) => _$setProp(_el$32, "style", {
                fg: pal().muted
              }, _$p));
              return _el$32;
            }
          }), null);
          _$effect((_p$) => {
            var _v$5 = {
              fg: pal().muted
            }, _v$6 = {
              fg: quotaColor(fam.usedPct, pal())
            }, _v$7 = {
              fg: pal().muted
            };
            _v$5 !== _p$.e && (_p$.e = _$setProp(_el$29, "style", _v$5, _p$.e));
            _v$6 !== _p$.t && (_p$.t = _$setProp(_el$30, "style", _v$6, _p$.t));
            _v$7 !== _p$.a && (_p$.a = _$setProp(_el$31, "style", _v$7, _p$.a));
            return _p$;
          }, {
            e: void 0,
            t: void 0,
            a: void 0
          });
          return _el$28;
        })());
        continue;
      }
      const star = fam.counted > 1 ? `*${fam.counted}` : "";
      const pctText = `${Math.round(fam.usedPct)}%`.padStart(4);
      const barWidth = Math.max(1, Math.min(8, gauge() - 4 - 2 - 4 - 2 - 5 - visualWidth(star)));
      const bar = progressBar(fam.usedPct, barWidth);
      const cdText = cd === "" ? "" : " ".repeat(Math.max(1, gauge() - 4 - visualWidth(star) - 1 - barWidth - 1 - 4 - 1 - visualWidth(cd))) + cd;
      rows.push((() => {
        var _el$33 = _$createElement("text"), _el$34 = _$createElement("span"), _el$35 = _$createElement("span"), _el$36 = _$createElement("span");
        _$insertNode(_el$33, _el$34);
        _$insertNode(_el$33, _el$35);
        _$insertNode(_el$33, _el$36);
        _$insert(_el$34, () => truncateVisual(fam.label + star, 6));
        _$insert(_el$35, " " + bar);
        _$insert(_el$36, " " + pctText);
        _$insert(_el$33, _$createComponent(Show, {
          when: cdText,
          get children() {
            var _el$37 = _$createElement("span");
            _$insert(_el$37, cdText);
            _$effect((_$p) => _$setProp(_el$37, "style", {
              fg: pal().muted
            }, _$p));
            return _el$37;
          }
        }), null);
        _$effect((_p$) => {
          var _v$8 = {
            fg: pal().muted
          }, _v$9 = {
            fg: pal().text
          }, _v$0 = {
            fg: quotaColor(fam.usedPct, pal())
          };
          _v$8 !== _p$.e && (_p$.e = _$setProp(_el$34, "style", _v$8, _p$.e));
          _v$9 !== _p$.t && (_p$.t = _$setProp(_el$35, "style", _v$9, _p$.t));
          _v$0 !== _p$.a && (_p$.a = _$setProp(_el$36, "style", _v$0, _p$.a));
          return _p$;
        }, {
          e: void 0,
          t: void 0,
          a: void 0
        });
        return _el$33;
      })());
    }
    if (acctRaw !== void 0 && winRows.length === 0) {
      rows.push(_$createComponent(Notice, {
        icon: ">",
        text: "\u8BE5\u8D26\u53F7\u65E0\u989D\u5EA6\u7A97\u53E3\uFF08\u6309\u91CF\u8BA1\u8D39\uFF1F\uFF09",
        get fg() {
          return pal().muted;
        }
      }));
    }
    const poolLine = `\u8D26\u53F7\u6C60 ${m.pool.usable}/${m.pool.total} \u53EF\u7528`;
    rows.push((() => {
      var _el$38 = _$createElement("text"), _el$39 = _$createElement("span"), _el$40 = _$createElement("span");
      _$insertNode(_el$38, _el$39);
      _$insertNode(_el$38, _el$40);
      _$setProp(_el$38, "onMouseUp", toggleL3);
      _$insert(_el$39, () => l3Open() ? FOLD_SUB_OPEN : FOLD_SUB_SHUT);
      _$insert(_el$40, () => truncateVisual(poolLine, gauge() - 2));
      _$effect((_p$) => {
        var _v$1 = {
          fg: pal().muted
        }, _v$10 = {
          fg: m.pool.usable < m.pool.total ? pal().warning : pal().success
        };
        _v$1 !== _p$.e && (_p$.e = _$setProp(_el$39, "style", _v$1, _p$.e));
        _v$10 !== _p$.t && (_p$.t = _$setProp(_el$40, "style", _v$10, _p$.t));
        return _p$;
      }, {
        e: void 0,
        t: void 0
      });
      return _el$38;
    })());
    if (l3Open()) {
      const l3rows = magpieL3Rows(m);
      const MAX = 12;
      const shown = l3rows.slice(0, MAX);
      for (const r of shown) {
        rows.push((() => {
          var _el$41 = _$createElement("text"), _el$42 = _$createElement("span");
          _$insertNode(_el$41, _el$42);
          _$insert(_el$42, () => truncateVisual(r.text, gauge()));
          _$effect((_$p) => _$setProp(_el$42, "style", {
            fg: r.muted ? pal().muted : r.routed ? pal().accent : pal().info
          }, _$p));
          return _el$41;
        })());
      }
      for (const g of [...subGroups].slice(0, 2)) {
        const shortModel = g.startsWith("group/") ? g.slice(6) : g;
        rows.push((() => {
          var _el$43 = _$createElement("text"), _el$44 = _$createElement("span");
          _$insertNode(_el$43, _el$44);
          _$insert(_el$44, () => truncateVisual(` \u5B50\u4EE3\u7406 \u2192 ${shortModel}`, gauge()));
          _$effect((_$p) => _$setProp(_el$44, "style", {
            fg: pal().muted
          }, _$p));
          return _el$43;
        })());
      }
      if (subGroups.size > 2) {
        rows.push((() => {
          var _el$45 = _$createElement("text"), _el$46 = _$createElement("span");
          _$insertNode(_el$45, _el$46);
          _$insert(_el$46, () => ` \u53E6 ${subGroups.size - 2} \u4E2A\u5B50\u6A21\u578B`);
          _$effect((_$p) => _$setProp(_el$46, "style", {
            fg: pal().muted
          }, _$p));
          return _el$45;
        })());
      }
      for (const f of magpieL3Footers(m, shown.length)) {
        rows.push((() => {
          var _el$47 = _$createElement("text"), _el$48 = _$createElement("span");
          _$insertNode(_el$47, _el$48);
          _$insert(_el$48, () => truncateVisual(f, gauge()));
          _$effect((_$p) => _$setProp(_el$48, "style", {
            fg: pal().muted
          }, _$p));
          return _el$47;
        })());
      }
    }
    return rows;
  };
  const magpieRouteModelLabel = () => props.routeModelID?.() ?? "magpie";
  function toggleL3() {
    setL3Open((prev) => {
      const next = !prev;
      persist("magpie_l3", next);
      return next;
    });
  }
  const body = () => {
    const s = snap();
    if (!s) return _$createComponent(Notice, {
      icon: ">",
      text: "\u52A0\u8F7D\u4E2D\u2026",
      get fg() {
        return pal().muted;
      }
    });
    const m = magpieSnap();
    if (m && s.ok) {
      const rows2 = [];
      if (s.stale === true && s.error) rows2.push(_$createComponent(Notice, {
        icon: "!",
        get text() {
          return truncateVisual(s.error, gauge() - 2);
        },
        get fg() {
          return pal().warning;
        }
      }));
      const magRows = magpieBody(m);
      return [rows2, magRows];
    }
    if (s.detecting) return _$createComponent(Notice, {
      icon: ">",
      text: "\u63A2\u6D4B\u5F53\u524D provider\u2026",
      get fg() {
        return pal().muted;
      }
    });
    if (s.unsupported) return _$createComponent(Notice, {
      icon: ">",
      get text() {
        return `\u5F53\u524D\u6A21\u578B ${s.unsupported} \u4E0D\u5728\u672C\u63D2\u4EF6\u652F\u6301\u8303\u56F4`;
      },
      get fg() {
        return pal().muted;
      }
    });
    if (!s.ok) return _$createComponent(Notice, {
      icon: "\u26A0",
      get text() {
        return s.error ?? "\u67E5\u8BE2\u5931\u8D25";
      },
      get fg() {
        return pal().error;
      }
    });
    const q = s.quota;
    if (!q) return _$createComponent(Notice, {
      icon: ">",
      text: "\u6682\u65E0\u6570\u636E",
      get fg() {
        return pal().muted;
      }
    });
    const rows = [];
    if (s.provider) rows.push(_$createComponent(LabeledValue, {
      label: "\u5E73\u53F0:",
      get value() {
        return s.provider;
      }
    }));
    if (q.level) rows.push(_$createComponent(LabeledValue, {
      label: "\u5957\u9910:",
      get value() {
        return q.level;
      }
    }));
    for (const w of q.windows) rows.push(_$createComponent(QuotaBlock, {
      win: w
    }));
    for (const e of q.extras) rows.push(_$createComponent(LabeledValue, {
      get label() {
        return e.label;
      },
      get value() {
        return e.value;
      }
    }));
    if (rows.length === 0) rows.push(_$createComponent(Notice, {
      icon: ">",
      text: "\u6682\u65E0\u6570\u636E",
      get fg() {
        return pal().muted;
      }
    }));
    return rows;
  };
  return (() => {
    var _el$49 = _$createElement("box"), _el$50 = _$createElement("text"), _el$51 = _$createElement("span"), _el$52 = _$createElement("span");
    _$insertNode(_el$49, _el$50);
    var _ref$ = boxEl;
    typeof _ref$ === "function" ? _$use(_ref$, _el$49) : boxEl = _el$49;
    _$spread(_el$49, _$mergeProps(borderProps, {
      "paddingTop": 0,
      "paddingBottom": 0,
      get paddingLeft() {
        return borderVisible() ? 2 : 0;
      },
      get paddingRight() {
        return borderVisible() ? 2 : 0;
      },
      "flexDirection": "column",
      "gap": 0,
      "onSizeChange": measure
    }), true);
    _$insertNode(_el$50, _el$51);
    _$insertNode(_el$50, _el$52);
    _$setProp(_el$50, "onMouseUp", toggle);
    _$insert(_el$51, () => open() ? FOLD_OPEN : FOLD_SHUT);
    _$insert(_el$52, headTitle);
    _$insert(_el$50, _$createComponent(Show, {
      get when() {
        return headMeta();
      },
      get children() {
        var _el$53 = _$createElement("span");
        _$insert(_el$53, headMeta);
        _$effect((_$p) => _$setProp(_el$53, "style", {
          fg: dimColor(pal().muted, 0.6)
        }, _$p));
        return _el$53;
      }
    }), null);
    _$insert(_el$50, _$createComponent(Show, {
      get when() {
        return _$memo(() => !!(open() && headClock()))() && headPad();
      },
      get children() {
        var _el$54 = _$createElement("span");
        _$insert(_el$54, () => headPad() + headClock());
        _$effect((_$p) => _$setProp(_el$54, "style", {
          fg: snap()?.stale === true ? pal().warning : dimColor(pal().muted, 0.7)
        }, _$p));
        return _el$54;
      }
    }), null);
    _$insert(_el$50, _$createComponent(Show, {
      get when() {
        return _$memo(() => !!(!open() && foldedPct()))() && foldedPad();
      },
      get children() {
        var _el$55 = _$createElement("span");
        _$insert(_el$55, () => foldedPad() + foldedPct());
        _$effect((_$p) => _$setProp(_el$55, "style", {
          fg: quotaColor(headPct() ?? 0, pal())
        }, _$p));
        return _el$55;
      }
    }), null);
    _$insert(_el$49, _$createComponent(Show, {
      get when() {
        return open();
      },
      get children() {
        return [(() => {
          var _el$56 = _$createElement("text");
          _$insert(_el$56, sep);
          _$effect((_$p) => _$setProp(_el$56, "fg", pal().muted, _$p));
          return _el$56;
        })(), _$memo(() => body())];
      }
    }), null);
    _$effect((_p$) => {
      var _v$11 = {
        fg: pal().muted
      }, _v$12 = {
        fg: pal().primary
      };
      _v$11 !== _p$.e && (_p$.e = _$setProp(_el$51, "style", _v$11, _p$.e));
      _v$12 !== _p$.t && (_p$.t = _$setProp(_el$52, "style", _v$12, _p$.t));
      return _p$;
    }, {
      e: void 0,
      t: void 0
    });
    return _el$49;
  })();
  function toggle() {
    setOpen((prev) => {
      const next = !prev;
      persist("open", next);
      return next;
    });
  }
}

// src/kv-adapter.ts
function isTuiKV(v) {
  if (v === null || typeof v !== "object") return false;
  const r = v;
  return typeof r.get === "function" && typeof r.set === "function";
}
function asStorageFn(v) {
  return typeof v === "function" ? v : void 0;
}
function memoryKV() {
  const m = /* @__PURE__ */ new Map();
  return {
    get: (key, fallback) => m.has(key) ? m.get(key) : fallback,
    set: (key, value) => {
      m.set(key, value);
    },
    ready: true
  };
}
function resolveKV(api) {
  const r = api ?? {};
  if (isTuiKV(r.kv)) return r.kv;
  const storage = r.storage ?? {};
  const backend = asStorageFn(storage.store) ?? asStorageFn(storage.memory);
  if (backend) {
    return {
      get: (key, fallback) => {
        try {
          const v = backend(key);
          return v === void 0 ? fallback : v;
        } catch {
          return fallback;
        }
      },
      set: (key, value) => {
        try {
          backend(key, value);
        } catch {
        }
      },
      ready: true
    };
  }
  return memoryKV();
}

// main.ts
var TRACE_ENABLED = process.env.OPENCODE_QUOTA_SWITCH_TRACE !== void 0 && process.env.OPENCODE_QUOTA_SWITCH_TRACE !== "";
var TRACE_MAX_BYTES = 512 * 1024;
var TRACE_FILE = path4.join(os4.homedir(), ".local", "state", "opencode", "quota-switch.log");
function redactHome(s) {
  const home = os4.homedir();
  return home ? s.split(home).join("~") : s;
}
function trace(msg) {
  if (!TRACE_ENABLED) return;
  try {
    fs4.mkdirSync(path4.dirname(TRACE_FILE), { recursive: true });
    try {
      fs4.chmodSync(TRACE_FILE, 384);
    } catch {
    }
    const fd = fs4.openSync(TRACE_FILE, "a", 384);
    try {
      if (fs4.fstatSync(fd).size > TRACE_MAX_BYTES) {
        fs4.ftruncateSync(fd, 0);
        fs4.writeSync(fd, `[${(/* @__PURE__ */ new Date()).toISOString()}] (\u8D85\u8FC7 ${TRACE_MAX_BYTES}B\uFF0C\u65E5\u5FD7\u5DF2\u6E05\u7A7A)
`);
        return;
      }
      fs4.writeSync(fd, `[${(/* @__PURE__ */ new Date()).toISOString()}] ${redactHome(msg)}
`);
    } finally {
      fs4.closeSync(fd);
    }
  } catch {
  }
}
trace(`=== \u6A21\u5757\u52A0\u8F7D (pid=${process.pid}) ===`);
function authFileTraceSafe() {
  const raw = authFileTrace();
  const i = raw.indexOf("\u2192");
  if (i < 0) return path4.basename(raw);
  return `${path4.basename(raw.slice(0, i).trim())} ${raw.slice(i)}`;
}
function readOptions(raw) {
  const num = (v) => typeof v === "number" && Number.isFinite(v) ? v : void 0;
  const str = (v) => typeof v === "string" ? v : void 0;
  const list = (v) => Array.isArray(v) ? v.filter((x) => typeof x === "string") : void 0;
  return { providers: list(raw?.providers), intervalMs: num(raw?.intervalMs), title: str(raw?.title) };
}
function asRecord2(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? v : void 0;
}
function hostProviders(api) {
  return () => {
    const list = api.state?.provider;
    const fromHost = Array.isArray(list) ? list.map((p) => {
      const rec2 = asRecord2(p);
      const options = asRecord2(rec2?.options);
      const id = rec2?.id;
      const name = rec2?.name;
      const baseURL = options?.baseURL;
      const apiKey = options?.apiKey;
      return {
        id: typeof id === "string" ? id : void 0,
        name: typeof name === "string" ? name : void 0,
        baseURL: typeof baseURL === "string" ? baseURL : void 0,
        apiKey: typeof apiKey === "string" ? apiKey : void 0
      };
    }) : [];
    const merged = [...fromHost];
    for (const entry of authFileProviders()) {
      const existing = merged.find((p) => p.id === entry.id);
      if (!existing) merged.push(entry);
      else if (!existing.apiKey) existing.apiKey = entry.apiKey;
    }
    for (const entry of configProviders()) {
      if (!isMagpieEntry(entry)) continue;
      const { models: _models, ...like } = entry;
      void _models;
      const existing = merged.find((p) => p.id === like.id);
      if (!existing) merged.push(like);
      else {
        if (!existing.apiKey && like.apiKey) existing.apiKey = like.apiKey;
        if (!existing.baseURL && like.baseURL) existing.baseURL = like.baseURL;
      }
    }
    return merged;
  };
}
function registerSidebarSlot(api, render) {
  try {
    const modern = api.ui?.slot;
    if (typeof modern === "function") {
      trace("\u6CE8\u518C\uFF1A\u8D70\u65B0\u4EE3 api.ui.slot\uFF0C\u69FD\u540D sidebar.content");
      const off = modern.call(api.ui, { prepend: "sidebar.content", render });
      return { ok: true, dispose: typeof off === "function" ? off : void 0 };
    }
    trace(`\u6CE8\u518C\uFF1A\u65B0\u4EE3 api.ui.slot \u4E0D\u5B58\u5728\uFF08api.ui=${api.ui === void 0 ? "undefined" : typeof api.ui}\uFF09`);
    const register = api.slots?.register;
    if (typeof register !== "function") {
      trace("\u6CE8\u518C\u5931\u8D25\uFF1Aapi.ui.slot \u4E0E api.slots.register \u90FD\u4E0D\u5B58\u5728");
      return { ok: false };
    }
    trace("\u6CE8\u518C\uFF1A\u8D70\u65E7\u4EE3 api.slots.register\uFF0C\u69FD\u540D sidebar_content");
    register.call(api.slots, {
      order: 40,
      slots: { sidebar_content: render }
    });
    return { ok: true };
  } catch (e) {
    trace(`\u6CE8\u518C\u629B\u5F02\u5E38: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    return { ok: false };
  }
}
function registerRefreshCommand(api, refresh) {
  const layer = api.keymap.layer;
  if (typeof layer === "function") {
    try {
      const off = layer.call(api.keymap, () => ({
        mode: "global",
        commands: [
          {
            id: "quota-switch.refresh",
            title: "Quota: \u7ACB\u5373\u5237\u65B0",
            description: "\u7ACB\u5373\u91CD\u65B0\u62C9\u53D6\u5F53\u524D provider \u7684\u5957\u9910\u7528\u91CF",
            group: "Quota",
            palette: true,
            slash: { name: "quota-refresh" },
            run: refresh
          }
        ]
      }));
      trace("\u547D\u4EE4\u6CE8\u518C\u6210\u529F\uFF1A/quota-refresh");
      return typeof off === "function" ? off : () => {
      };
    } catch (e) {
      trace(`keymap.layer \u629B\u5F02\u5E38\uFF0C\u964D\u7EA7\uFF08\u4E0D\u5F71\u54CD\u81EA\u52A8\u5237\u65B0\uFF09: ${e instanceof Error ? e.message : String(e)}`);
      return () => {
      };
    }
  }
  const register = api.command?.register;
  if (typeof register !== "function") return () => {
  };
  try {
    return register.call(api.command, () => [
      {
        title: "\u7ACB\u5373\u5237\u65B0\u5957\u9910\u7528\u91CF",
        value: "quota-refresh",
        description: "\u7ACB\u5373\u91CD\u65B0\u62C9\u53D6\u5F53\u524D provider \u7684\u5957\u9910\u7528\u91CF",
        category: "Quota",
        slash: { name: "quota-refresh" },
        onSelect: refresh
      }
    ]);
  } catch (e) {
    trace(`command.register \u629B\u5F02\u5E38\uFF0C\u964D\u7EA7: ${e instanceof Error ? e.message : String(e)}`);
    return () => {
    };
  }
}
function whenRendererReady(api, run) {
  if (api.renderer?.isRunning) {
    run();
    return () => {
    };
  }
  const poll = setInterval(() => {
    if (api.renderer?.isRunning) {
      clearInterval(poll);
      clearTimeout(fallback);
      run();
    }
  }, 50);
  const fallback = setTimeout(() => {
    clearInterval(poll);
    run();
  }, 1500);
  return () => {
    clearInterval(poll);
    clearTimeout(fallback);
  };
}
var tui = async (api, options) => {
  try {
    let magpieHintProvider2 = function() {
      if (!detectedModelID) return void 0;
      const group = detectedModelID.startsWith("group/") ? detectedModelID : `group/${detectedModelID}`;
      return magpieGroupSeen.get(group)?.provider ?? magpieGroupSeen.get(detectedModelID)?.provider;
    }, persistMagpieSeen2 = function() {
      magpieSeenDirty = true;
    }, flushMagpieSeen2 = function() {
      if (!magpieSeenDirty) return;
      try {
        fs4.mkdirSync(path4.dirname(MAGPIE_SEEN_FILE), { recursive: true });
        try {
          fs4.chmodSync(MAGPIE_SEEN_FILE, 384);
        } catch {
        }
        const obj = {};
        for (const [group, v] of magpieGroupSeen) obj[group] = v;
        const tmp = `${MAGPIE_SEEN_FILE}.tmp`;
        fs4.writeFileSync(tmp, JSON.stringify(obj), { mode: 384 });
        fs4.renameSync(tmp, MAGPIE_SEEN_FILE);
        magpieSeenDirty = false;
      } catch {
      }
    }, loadMagpieSeen2 = function() {
      try {
        if (!fs4.existsSync(MAGPIE_SEEN_FILE)) return;
        const raw = JSON.parse(fs4.readFileSync(MAGPIE_SEEN_FILE, "utf8"));
        const cutoff = Date.now() - 7 * 864e5;
        for (const [group, v] of Object.entries(raw ?? {})) {
          if (v && typeof v.provider === "string" && typeof v.lastSeen === "number" && v.lastSeen > cutoff) {
            magpieGroupSeen.set(group, v);
          }
        }
        trace(`magpie \u8DEF\u7531\u89C2\u6D4B(\u6587\u4EF6\u6062\u590D): ${[...magpieGroupSeen.keys()].join(",") || "(\u65E0)"}`);
      } catch {
      }
    }, activeAdapter2 = function() {
      const list = candidates();
      const byId = detectedProviderID ? adapterForProviderId(detectedProviderID) : void 0;
      if (byId && list.includes(byId)) return byId;
      if (byId) return byId;
      return list[0];
    }, panelTitle2 = function() {
      if (!hasDetected) return "\u5957\u9910 Quota";
      return `${activeAdapter2()?.label ?? "\u5957\u9910"} Quota`;
    }, scheduleRetry2 = function() {
      if (stopped) return;
      if (retryCount >= 6) return;
      const delay = Math.min(4e3, 300 * 2 ** retryCount);
      retryCount += 1;
      if (retryTimer !== void 0) clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        retryTimer = void 0;
        if (stopped) return;
        void load2(true);
      }, delay);
    };
    var magpieHintProvider = magpieHintProvider2, persistMagpieSeen = persistMagpieSeen2, flushMagpieSeen = flushMagpieSeen2, loadMagpieSeen = loadMagpieSeen2, activeAdapter = activeAdapter2, panelTitle = panelTitle2, scheduleRetry = scheduleRetry2;
    trace(`setup \u5F00\u59CB renderer=${String(api.renderer?.isRunning)}`);
    trace(`api \u6210\u5458: ${Object.keys(api).join(",")}`);
    trace(
      `api \u5B50\u6210\u5458: ui=[${Object.keys(api.ui ?? {}).join(",")}] slots=[${Object.keys(api.slots ?? {}).join(",")}]`
    );
    for (const key of ["data", "options", "keymap", "client", "storage", "model"]) {
      const v = api[key];
      const kind = v === null ? "null" : Array.isArray(v) ? `array(${v.length})` : typeof v;
      const sub = v !== null && typeof v === "object" ? `[${Object.keys(v).slice(0, 20).join(",")}]` : "";
      trace(`  api.${key} = ${kind}${sub}`);
    }
    const opts = readOptions(options);
    const intervalMs = Math.max(15e3, opts.intervalMs ?? 6e4);
    const getProviders = hostProviders(api);
    const allowed = opts.providers;
    const candidates = () => availableAdapters(getProviders()).filter(
      (a) => !allowed || allowed.length === 0 || allowed.some((n) => n === a.id || n === a.label)
    );
    const [snapshot, setSnapshot] = createSignal2(null);
    const [title, setTitle] = createSignal2(opts.title ?? "\u5957\u9910\u7528\u91CF");
    let detectedProviderID;
    let detectedModelID;
    let detectedSubModels = [];
    const magpieGroupSeen = /* @__PURE__ */ new Map();
    const MAGPIE_SEEN_FILE = path4.join(os4.homedir(), ".local", "state", "opencode", "quota-switch-magpie.json");
    let magpieSeenDirty = false;
    loadMagpieSeen2();
    let unsupportedProviderID;
    let currentSessionID;
    let hasDetected = false;
    let probeInFlight = false;
    async function refreshActiveProvider() {
      if (probeInFlight) return;
      probeInFlight = true;
      try {
        const known = getProviders().map((p) => p.id).filter((x) => typeof x === "string" && x !== "");
        const r = await detectActiveProvider(api, { sessionID: currentSessionID, known });
        r.notes.forEach((n) => trace(`  \u63A2\u6D4B: ${n}`));
        if (r.modelID !== void 0 && !unsupportedProviderID) detectedModelID = r.modelID;
        if (r.subModels !== void 0 && !unsupportedProviderID) detectedSubModels = r.subModels;
        if (r.providerID === void 0) {
          trace(`\u63A2\u6D4B\u672A\u547D\u4E2D\uFF0C\u6CBF\u7528\u4E0A\u6B21\u7ED3\u679C ${detectedProviderID ?? "(\u65E0\uFF0C\u4ECD\u663E\u793A\u9ED8\u8BA4)"}`);
          return;
        }
        const adapter = adapterForProviderId(r.providerID);
        const excludedByWhitelist = adapter !== void 0 && allowed !== void 0 && allowed.length > 0 && !allowed.some((n) => n === adapter.id || n === adapter.label);
        if (!isSupportedProviderID(r.providerID) || excludedByWhitelist) {
          const why = adapter === void 0 ? "\u672C\u63D2\u4EF6\u4E0D\u652F\u6301" : "\u88AB providers \u767D\u540D\u5355\u6392\u9664";
          if (unsupportedProviderID !== r.providerID) {
            trace(`\u63A2\u6D4B\u5230${why}\u7684 provider ${r.providerID}\uFF0C\u4FDD\u6301\u4E0A\u6B21\u7ED3\u679C ${detectedProviderID ?? "(\u65E0)"}`);
          }
          unsupportedProviderID = r.providerID;
          return;
        }
        unsupportedProviderID = void 0;
        if (r.providerID !== detectedProviderID) {
          trace(`\u6D3B\u8DC3 provider: ${detectedProviderID ?? "(\u65E0)"} \u2192 ${r.providerID}`);
          detectedProviderID = r.providerID;
          hasDetected = true;
        }
      } catch (e) {
        trace(`\u63A2\u6D4B\u6D3B\u8DC3 provider \u629B\u5F02\u5E38: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
      } finally {
        probeInFlight = false;
      }
    }
    let lastFetch = 0;
    let inFlight = false;
    let retryCount = 0;
    let fetchSeq = 0;
    let stopped = false;
    let retryTimer;
    async function load2(force, probed) {
      const now = Date.now();
      if (!force && now - lastFetch < intervalMs - 1e3) return false;
      if (inFlight) {
        trace("load\uFF1A\u5DF2\u6709\u8BF7\u6C42\u5728\u98DE\uFF0C\u672C\u6B21\u8DF3\u8FC7");
        return false;
      }
      inFlight = true;
      try {
        if (probed) {
          trace(`load\uFF1A\u590D\u7528\u8C03\u7528\u65B9\u5DF2\u63A2\u7ED3\u679C provider=${probed.providerID ?? "(\u672A\u547D\u4E2D)"}`);
        } else {
          await refreshActiveProvider();
        }
        if (unsupportedProviderID) {
          if (hasDetected) {
            trace(
              `load\uFF1A\u5F53\u524D\u6A21\u578B ${unsupportedProviderID} \u4E0D\u652F\u6301\uFF0C\u4FDD\u6301\u4E0A\u6B21\u7684 provider \u6570\u636E\u4E0D\u52A8\uFF08\u4E0D\u53D1\u5382\u5546\u8BF7\u6C42\uFF09`
            );
            return true;
          }
          trace(`load\uFF1A\u5F53\u524D\u6A21\u578B ${unsupportedProviderID} \u4E0D\u652F\u6301\uFF0C\u663E\u793A\u4E2D\u6027\u63D0\u793A`);
          setSnapshot({
            provider: unsupportedProviderID,
            ok: false,
            error: "",
            unsupported: unsupportedProviderID,
            fetchedAt: now
          });
          scheduleRetry2();
          return true;
        }
        if (!hasDetected) {
          trace("load\uFF1A\u6D3B\u8DC3 provider \u5C1A\u672A\u63A2\u6D4B\u5230\uFF0C\u663E\u793A\u63A2\u6D4B\u4E2D");
          setSnapshot({ provider: "", ok: false, error: "", detecting: true, fetchedAt: now });
          scheduleRetry2();
          return true;
        }
        const adapter = activeAdapter2();
        if (!adapter) {
          trace(`load\uFF1A\u672A\u627E\u5230\u53EF\u7528 adapter\uFF08\u7B2C ${retryCount} \u6B21\uFF0C\u5C06\u91CD\u8BD5\uFF09`);
          setSnapshot({ provider: "\u2014", ok: false, error: "\u672A\u627E\u5230\u53EF\u7528\u7684\u5957\u9910 provider", fetchedAt: now });
          scheduleRetry2();
          return true;
        }
        retryCount = 0;
        lastFetch = now;
        const mySeq = ++fetchSeq;
        try {
          const quota = await fetchQuota(adapter, getProviders(), { modelID: detectedModelID, sessionID: currentSessionID, hintProvider: magpieHintProvider2() });
          if (mySeq !== fetchSeq) {
            trace(`\u4E22\u5F03\u8FC7\u671F\u54CD\u5E94 provider=${adapter.label} seq=${mySeq}/${fetchSeq}`);
            return true;
          }
          trace(`load \u6210\u529F provider=${adapter.label} windows=${quota.windows.length} extras=${quota.extras.length}`);
          setTitle(panelTitle2());
          setSnapshot({ provider: adapter.label, ok: true, quota, fetchedAt: now });
          const mag = quota.magpie;
          if (mag) {
            for (const g of mag.activeGroups) magpieGroupSeen.set(g.group, { provider: g.provider, lastSeen: Date.now() });
            persistMagpieSeen2();
          }
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (mySeq !== fetchSeq) {
            trace(`\u4E22\u5F03\u8FC7\u671F\u5931\u8D25 provider=${adapter.label} seq=${mySeq}/${fetchSeq} err=${msg}`);
            return true;
          }
          const lastQuota = snapshot()?.quota;
          const lastMagpie = lastQuota;
          if (adapter.id === "magpie" && lastQuota && lastMagpie?.magpie) {
            trace(`load \u5931\u8D25(\u4FDD\u7559\u4E0A\u6B21 magpie \u5FEB\u7167) provider=${adapter.label} err=${msg}`);
            setSnapshot({ provider: adapter.label, ok: true, quota: lastQuota, fetchedAt: now, stale: true, error: msg });
            return true;
          }
          trace(`load \u5931\u8D25 provider=${adapter.label} err=${msg}`);
          setSnapshot({
            provider: adapter.label,
            ok: false,
            error: msg,
            fetchedAt: now
          });
        }
        return true;
      } finally {
        inFlight = false;
      }
    }
    const kv = resolveKV(api);
    let renderCount = 0;
    const render = (slotProps) => {
      renderCount += 1;
      const props = asRecord2(slotProps);
      const next = typeof props?.sessionID === "string" ? props.sessionID : typeof props?.session_id === "string" ? props.session_id : currentSessionID;
      trace(`render #${renderCount} session=${next ?? "(none)"}`);
      if (next !== currentSessionID) {
        currentSessionID = next;
        setTitle(panelTitle2());
        void load2(true);
      }
      try {
        return createComponent(QuotaPanel, {
          snapshot,
          title,
          theme: api.theme,
          kv,
          routeModelID: () => detectedModelID,
          subModels: () => detectedSubModels,
          routeHint: () => {
            if (!detectedModelID) return void 0;
            const group = detectedModelID.startsWith("group/") ? detectedModelID : `group/${detectedModelID}`;
            const hit = magpieGroupSeen.get(group) ?? magpieGroupSeen.get(detectedModelID);
            return hit ? { provider: hit.provider, lastSeen: hit.lastSeen } : void 0;
          }
        });
      } catch (err) {
        trace(`render #${renderCount} THREW: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
        throw err;
      }
    };
    const stopReady = whenRendererReady(api, () => {
      const { ok, dispose: dispose2 } = registerSidebarSlot(api, render);
      if (!ok) {
        guard("toast", () => api.ui.toast({ variant: "error", message: "quota-switch: \u672A\u80FD\u6CE8\u518C sidebar \u63D2\u69FD" }));
      } else if (dispose2) {
        guard("onDispose(dispose)", () => api.lifecycle.onDispose(dispose2));
      }
      guard("setTitle", () => setTitle(panelTitle2()));
      void load2(true);
    });
    const offRefresh = registerRefreshCommand(api, () => {
      void load2(true);
    });
    trace(`\u51C6\u5907\u6CE8\u518C\uFF0Ccandidates=${candidates().map((c) => c.id).join(",") || "(\u65E0)"}`);
    trace(`\u51ED\u8BC1\u6765\u6E90 ${authFileTraceSafe()} | ${configTrace()}`);
    trace(`\u5408\u5E76\u540E provider \u6761\u76EE: ${getProviders().map((p) => `${p.id}${p.baseURL ? "(\u6709baseURL)" : ""}`).join(",") || "(\u65E0)"}`);
    const dataNS = asRecord2(asRecord2(api)?.data);
    const dataOn = dataNS?.on;
    let lastConcurrencyProbe = 0;
    const probeConcurrency = () => {
      const nowMs = Date.now();
      if (nowMs - lastConcurrencyProbe < 5e3) return;
      if (detectedProviderID !== "magpie") return;
      lastConcurrencyProbe = nowMs;
      void (async () => {
        try {
          const adapter = adapterForProviderId("magpie");
          if (!adapter) return;
          const q = await fetchQuota(adapter, getProviders(), { modelID: detectedModelID, sessionID: currentSessionID, hintProvider: magpieHintProvider2() });
          const mag = q.magpie;
          if (!mag) return;
          for (const g of mag.activeGroups ?? []) {
            magpieGroupSeen.set(g.group, { provider: g.provider, lastSeen: Date.now() });
            persistMagpieSeen2();
          }
          const cur = snapshot();
          const quota = cur?.quota;
          if (quota?.magpie && cur) {
            const m = quota.magpie;
            m.route = { provider: mag.route?.provider, activeNow: mag.route?.activeNow === true, observedAt: mag.route?.activeNow === true ? Date.now() : m.route?.observedAt ?? 0 };
            m.activeGroups = mag.activeGroups ?? [];
            setSnapshot({ ...cur, fetchedAt: cur.fetchedAt });
          }
        } catch {
        }
      })();
    };
    const offs = (guard(
      "data.on",
      () => typeof dataOn === "function" ? [
        dataOn.call(dataNS, "message.updated", () => {
          probeConcurrency();
          void load2(false);
        }),
        dataOn.call(dataNS, "session.updated", () => void load2(false)),
        dataOn.call(dataNS, "session.idle", () => void load2(true))
      ] : []
    ) ?? []).filter((off) => typeof off === "function");
    const timer = setInterval(() => void load2(false), intervalMs);
    const watchTimer = setInterval(() => {
      flushMagpieSeen2();
      void (async () => {
        if (stopped) return;
        const before = detectedProviderID;
        const beforeModel = detectedModelID;
        const wasUnsupported = unsupportedProviderID !== void 0;
        await refreshActiveProvider();
        if (stopped) return;
        const modelChanged = detectedModelID !== void 0 && detectedModelID !== beforeModel;
        if (detectedProviderID !== before || modelChanged || wasUnsupported && !unsupportedProviderID) {
          setTitle(panelTitle2());
          if (modelChanged) fetchSeq += 1;
          if (!load2(true, { providerID: detectedProviderID })) {
            trace("watchTimer\uFF1A\u672C\u6B21 load \u88AB\u8DF3\u8FC7\uFF0C\u6392\u4E00\u8F6E\u91CD\u8BD5");
            scheduleRetry2();
          }
        }
      })();
    }, 3e3);
    const dispose = () => {
      stopped = true;
      if (retryTimer !== void 0) clearTimeout(retryTimer);
      clearInterval(timer);
      clearInterval(watchTimer);
      stopReady();
      offRefresh();
      offs.forEach((off) => off());
    };
    for (const [obj, path5] of [
      [api, "api.lifecycle.onDispose"],
      [asRecord2(api)?.app, "api.app.onDispose"],
      [asRecord2(api)?.renderer, "api.renderer.onDispose"]
    ]) {
      const fn = obj?.onDispose;
      if (typeof fn === "function") {
        guard(path5, () => fn.call(obj, dispose));
        break;
      }
    }
    trace(`setup \u8D70\u5B8C\uFF0C\u672A\u629B\u5F02\u5E38\uFF08offs=${offs.length} timer=${intervalMs}ms watch=3000ms\uFF09`);
  } catch (e) {
    trace(`setup \u629B\u5F02\u5E38\uFF08\u5DF2\u541E\u6389\uFF0C\u4E0D\u5F71\u54CD\u5DF2\u6CE8\u518C\u7684\u69FD\u4F4D\uFF09: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
  }
};
function guard(label, fn) {
  try {
    return fn();
  } catch (e) {
    trace(`${label} \u629B\u5F02\u5E38\uFF0C\u5DF2\u8DF3\u8FC7: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    return void 0;
  }
}
var main_default = { id: "quota-switch", tui, setup: tui };
export {
  main_default as default
};
