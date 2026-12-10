// 棋谱服务：http://127.0.0.1:4320
import express from "express";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getMeta, openDatabase, setMeta, upsertAssetPrices, upsertBinanceIncome, upsertBinanceTrades, upsertGalaxy, upsertGate } from "./db.mjs";
import { createBinanceClient, loadBinanceKeys, syncBinance } from "./binance-sync.mjs";
import { CATEGORIES, SETUPS, TAGS } from "./domain/taxonomy.mjs";
import { detectGalaxyTable, parseGalaxyTable } from "./importers/galaxy.mjs";
import { cnCode, createCandleStore, fetchText } from "./market/candles.mjs";
import { createAutoTrader } from "./auto/engine.mjs";
import { binanceBlockedUntil } from "./market/binance-gate.mjs";
import { createPipeline } from "./pipeline.mjs";
import { createGate } from "./gate.mjs";
import { WINDOWS, createSecretBox } from "./secrets.mjs";
import { seedRunner } from "./auto/runner.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.TD_PORT || 4320);
const DB_FILE = process.env.TD_DB || path.join(ROOT, "data", "trade-desk.db");
// 交易教练（trading-coach）：首次启动从它已同步的数据导入历史；它的 .env 里有币安只读 Key
const COACH_DIR = process.env.TD_COACH_DIR || path.join(ROOT, "..", "trading-coach");
// 旧看盘工具里归档的银河成交与交割单
const LEGACY_GALAXY = process.env.TD_GALAXY_ARCHIVE || path.join(ROOT, "data", "galaxy-import-archive.json");
const KEY_FILES = [path.join(ROOT, ".env"), path.join(COACH_DIR, ".env")];
// 跑在云服务器上（QIPU_CLOUD=1）：模拟盘策略由这里直接跑（按 runner.mjs 里的清单建），不再从别处拉「云端」状态；
// 页面只在服务器本机 127.0.0.1 上开，本机浏览器通过 SSH 隧道打开
const CLOUD = process.env.QIPU_CLOUD === "1";

const db = openDatabase(DB_FILE);
const candles = createCandleStore(db);

// ── 汇率：每天更新一次，取不到就用上次的或兜底值
let fx = getMeta(db, "fx", { rate: 7.15, at: 0, source: "默认值" });
const refreshFx = async () => {
  if (Date.now() - fx.at < 12 * 3600_000) return;
  try {
    const data = JSON.parse(await fetchText("https://open.er-api.com/v6/latest/USD"));
    if (Number(data?.rates?.CNY) > 0) {
      fx = { rate: Number(data.rates.CNY), at: Date.now(), source: "open.er-api.com" };
      setMeta(db, "fx", fx);
    }
  } catch { /* 保留旧汇率 */ }
};
// Gate 合约：只读查成交和手续费，可以存多个账号；Key 用 Windows DPAPI 加密存在 data/gate-key*.dpapi
const gate = createGate({ dir: path.dirname(DB_FILE) });
const pipeline = createPipeline(db, candles, { fxRate: () => fx.rate, gateAccounts: () => gate.allAccounts() });

// ── 首次启动导入历史
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const importLegacy = () => {
  const result = {};
  const coachData = path.join(COACH_DIR, "data");
  if (existsSync(path.join(coachData, "trade-archive.json"))) {
    result.binanceTrades = upsertBinanceTrades(db, readJson(path.join(coachData, "trade-archive.json")).records || []);
    result.binanceIncome = upsertBinanceIncome(db, readJson(path.join(coachData, "income-archive.json")).records || []);
    const series = readJson(path.join(coachData, "price-series-cache.json")).series || {};
    for (const [asset, points] of Object.entries(series)) upsertAssetPrices(db, asset, points);
  }
  if (existsSync(LEGACY_GALAXY)) {
    const archive = readJson(LEGACY_GALAXY);
    Object.assign(result, upsertGalaxy(db, { trades: archive.trades || [], settlementRows: archive.settlementRows || [] }));
  }
  setMeta(db, "legacyImportedAt", Date.now());
  return result;
};
if (!getMeta(db, "legacyImportedAt")) {
  try { console.log("导入历史数据：", importLegacy()); } catch (error) { console.error("导入历史数据失败：", error.message); }
}

// ── 币安同步
const sync = { running: false, last: getMeta(db, "binance.lastSync"), error: null };
// 币安 Key：云服务器上在「数据」页里填，加密存在数据目录（binance-key.key）；本机沿用 .env
const secretBox = createSecretBox({ dir: path.dirname(DB_FILE) });
const BINANCE_KEY_FILE = path.join(path.dirname(DB_FILE), "binance-key.key");
const keys = () => {
  if (!WINDOWS && existsSync(BINANCE_KEY_FILE)) {
    try {
      const saved = JSON.parse(secretBox.unprotectSync(readFileSync(BINANCE_KEY_FILE, "utf8")));
      return { apiKey: saved.apiKey, apiSecret: saved.apiSecret, source: "数据页里填的 Key（加密存在服务器上）" };
    } catch { return null; }
  }
  return loadBinanceKeys(KEY_FILES);
};
const saveBinanceKey = async ({ apiKey, apiSecret }) => {
  if (WINDOWS) throw new Error("本机请把 Key 放在 .env 里");
  apiKey = String(apiKey || "").trim();
  apiSecret = String(apiSecret || "").trim();
  if (!/^[0-9a-zA-Z]{32,128}$/.test(apiKey) || !/^[0-9a-zA-Z]{32,128}$/.test(apiSecret)) throw new Error("Key 或 Secret 格式不对（应该是一串字母和数字）");
  // 先读一次合约账户，读得通才存
  await createBinanceClient({ apiKey, apiSecret }).account();
  writeFileSync(BINANCE_KEY_FILE, secretBox.protectSync(JSON.stringify({ apiKey, apiSecret })), { encoding: "utf8", mode: 0o600 });
  void cycle();
};
const runBinanceSync = async () => {
  const found = keys();
  if (!found || sync.running) return;
  sync.running = true;
  try {
    const result = await syncBinance(db, createBinanceClient(found));
    sync.last = { at: Date.now(), ...result };
    sync.error = null;
    setMeta(db, "binance.lastSync", sync.last);
    pipeline.rebuild();
  } catch (error) {
    sync.error = String(error.message || error);
  } finally {
    sync.running = false;
  }
};
// ── Gate 同步：每个存了 Key 的号，从上次同步往前 2 天拉到现在（第一次拉 90 天），存进本地库后进总览
const gateSync = { running: false, last: getMeta(db, "gate.lastSync"), error: null };
const runGateSync = async () => {
  const accounts = gate.status().accounts;
  if (!accounts.length || gateSync.running) return;
  gateSync.running = true;
  const errors = [];
  const now = Math.floor(Date.now() / 1000);
  const last = gateSync.last?.byAccount || {};
  const byAccount = { ...last };
  let added = { trades: 0, incomes: 0 };
  try {
    for (const account of accounts) {
      try {
        const from = last[account.id] ? Math.floor(last[account.id] / 1000) - 2 * 86400 : now - 90 * 86400;
        const result = upsertGate(db, await gate.history({ account: account.id, from, to: now }));
        added = { trades: added.trades + result.addedTrades, incomes: added.incomes + result.addedIncome };
        byAccount[account.id] = now * 1000;
      } catch (error) {
        errors.push(`${account.name}：${error.message || error}`);
      }
    }
    gateSync.last = { at: Date.now(), byAccount, added };
    gateSync.error = errors.join("；") || null;
    setMeta(db, "gate.lastSync", gateSync.last);
    pipeline.rebuild();
  } finally {
    gateSync.running = false;
  }
};
const analysisProgress = { done: 0, total: 0 };
const runAnalysis = () => pipeline.analyzePending({ onProgress: (done, total) => Object.assign(analysisProgress, { done, total }) }).catch(() => {});
const backgroundCycle = async () => {
  await refreshFx();
  await runBinanceSync();
  await runGateSync().catch(() => {});
  await runAnalysis();
};
// 有人看页面才勤快：页面开着时前端每 30 秒会来一次 /api，拿这个当「有人在看」。
// 有人看：账户同步照旧每 5 分钟；没人看：拉长到 TD_SYNC_IDLE_MIN 分钟（默认 30，最少 5）
const minutesEnv = (name, fallback) => { const value = Number(process.env[name]); return Number.isFinite(value) && value >= 0 ? value : fallback; };
const SYNC_ACTIVE_MS = 5 * 60_000;
const SYNC_IDLE_MS = Math.max(5, minutesEnv("TD_SYNC_IDLE_MIN", 30)) * 60_000;
const VIEW_FRESH_MS = 2 * 60_000;
let lastSeen = 0;
const viewing = () => Date.now() - lastSeen < VIEW_FRESH_MS;
let lastCycle = 0;
let cycling = null;
const cycle = () => (cycling ||= (async () => {
  lastCycle = Date.now();
  try { await backgroundCycle(); } catch { /* 各步自己记错误，下一轮再来 */ } finally { cycling = null; }
})());
setTimeout(cycle, 500);
setInterval(() => { if (Date.now() - lastCycle >= (viewing() ? SYNC_ACTIVE_MS : SYNC_IDLE_MS)) void cycle(); }, 60_000).unref();

// ── 半自动交易（目前只有模拟盘）：每 20 秒看一眼，打开了自动的标的有新 K 线收盘才会真正去算
const readAccount = () => { const found = keys(); return found ? createBinanceClient(found).account() : Promise.reject(new Error("没有配置 API Key")); };
// 回测放进有内存上限的子线程（云服务器只有 1GB）：TD_BACKTEST_HEAP_MB 子线程堆上限，TD_BACKTEST_MAX_BARS 一次最多装多少根K
const envNumber = (name, fallback) => { const value = Number(process.env[name]); return Number.isFinite(value) && value > 0 ? value : fallback; };
const backtestWorker = { file: new URL("./auto/backtest-worker.mjs", import.meta.url), dbFile: DB_FILE, heapMb: envNumber("TD_BACKTEST_HEAP_MB", CLOUD ? 320 : 2048), maxBars: envNumber("TD_BACKTEST_MAX_BARS", CLOUD ? 1_600_000 : Infinity) };
const auto = createAutoTrader(db, candles, { account: readAccount, backtestWorker });
if (CLOUD) seedRunner(db, auto);
let ticking = null;
const autoTick = () => (ticking ||= auto.tick().catch((error) => console.error("引擎这一轮出错：", error?.message || error)).finally(() => { ticking = null; }));
const tickTimer = setInterval(() => { void autoTick(); }, 20_000);

// ── API
const app = express();
app.use(express.json({ limit: "30mb" }));
// 心跳：没人看了一阵、现在又打开页面，数据又旧了，就马上补一轮同步
app.use("/api", (_req, _res, next) => {
  const wasIdle = !viewing();
  lastSeen = Date.now();
  if (wasIdle && Date.now() - lastCycle >= SYNC_ACTIVE_MS) void cycle();
  next();
});
const handle = (work) => async (req, res) => {
  try { res.json(await work(req, res)); }
  catch (error) { res.status(500).json({ error: String(error.message || error) }); }
};

app.get("/api/taxonomy", handle(() => ({ categories: CATEGORIES, tags: TAGS, setups: SETUPS })));
app.get("/api/overview", handle((req) => pipeline.overview(req.query)));
app.get("/api/patterns", handle((req) => pipeline.patterns(req.query)));
app.get("/api/positions", handle(() => pipeline.positions()));
app.get("/api/playbook", handle((req) => pipeline.playbook(req.query)));
app.get("/api/auto", handle(async () => { await auto.refresh(); return { ...auto.status(), host: CLOUD ? "cloud" : "local" }; }));
// 总开关（所有策略一起暂停 / 继续）
app.put("/api/auto/enabled", handle((req) => { auto.setEnabled(req.body?.on !== false); return auto.status(); }));
// 策略：新建（按预设，或复制一个已有的再改参数）、改名 / 开关 / 换标的、删除（收起来，记录保留）、熔断后恢复
app.post("/api/auto/strategies", handle((req) => { const id = auto.createStrategy(req.body || {}); return { id, status: auto.status() }; }));
app.put("/api/auto/strategies/:id", handle((req) => { auto.updateStrategy(req.params.id, req.body || {}); return auto.status(); }));
app.delete("/api/auto/strategies/:id", handle((req) => { auto.archiveStrategy(req.params.id); return auto.status(); }));
app.post("/api/auto/strategies/:id/resume", handle((req) => { auto.resume(req.params.id); return auto.status(); }));
// 组合账户：几个策略共用一份模拟余额。新建（连成员一起建）、改名 / 开关、熔断后恢复
app.post("/api/auto/groups", handle((req) => { const id = auto.createGroup(req.body || {}); return { id, status: auto.status() }; }));
app.put("/api/auto/groups/:id", handle((req) => { auto.updateGroup(req.params.id, req.body || {}); return auto.status(); }));
app.post("/api/auto/groups/:id/resume", handle((req) => { auto.resumeGroup(req.params.id); return auto.status(); }));
app.delete("/api/auto/groups/:id", handle((req) => { auto.archiveGroup(req.params.id); return auto.status(); }));
// 回测：某个策略或组合，或者全部（id = all）按顺序跑；结果分开存
app.post("/api/auto/backtest", handle((req) => { void auto.backtest(req.body?.id && req.body.id !== "all" ? [String(req.body.id)] : null, Number(req.body?.days) || null); return auto.status().job; }));
app.get("/api/auto/strategies/:id/backtest", handle((req) => auto.backtestResult(req.params.id)));
// 逐笔看回测：某个标的某段时间的 K 线（回测时已经存在本地，一般不用再拉）
app.get("/api/auto/chart", handle(async (req) => {
  const { symbol, interval } = req.query;
  const from = Number(req.query.from);
  const to = Math.min(Number(req.query.to), Math.floor(Date.now() / 1000));
  if (!symbol || !interval || !(from < to)) throw new Error("参数不对");
  const bars = await candles.ensure("binance", String(symbol), String(interval), from, to);
  return { bars: bars.filter((bar) => bar.end * 1000 <= Date.now()) };
}));
// 标的库（所有策略共用的候选清单）：搜索合约、加进来（任意合约）、按成交额筛非加密合约、移出
app.get("/api/auto/search", handle((req) => auto.search(req.query.q)));
app.post("/api/auto/list", handle(async (req) => { await auto.addSymbols(Array.isArray(req.body?.symbols) ? req.body.symbols : []); return auto.status(); }));
app.get("/api/auto/screen", handle(async (req) => auto.screen({ force: req.query.force === "1" })));
app.delete("/api/auto/pool/:symbol", handle((req) => { auto.removeFromPool(req.params.symbol); return auto.status(); }));
app.get("/api/gate", handle(() => ({ ...gate.status(), sync: { running: gateSync.running, last: gateSync.last, error: gateSync.error, unmatchedRebate: pipeline.state().gateUnmatchedRebate || 0 } })));
app.post("/api/sync/gate", handle(async () => {
  await runGateSync();
  runAnalysis();
  return { ...gate.status(), sync: { running: gateSync.running, last: gateSync.last, error: gateSync.error, unmatchedRebate: pipeline.state().gateUnmatchedRebate || 0 } };
}));
app.put("/api/gate/key", handle((req) => gate.save(req.body || {})));
app.delete("/api/gate/key/:id", handle((req) => gate.remove(req.params.id)));
app.get("/api/gate/fills", handle((req) => gate.fills(req.query)));
app.get("/api/rules", handle(() => pipeline.rules()));
app.post("/api/rules", handle((req) => pipeline.saveRule(null, req.body || {})));
app.put("/api/rules/:id", handle((req) => pipeline.saveRule(req.params.id, req.body || {})));
app.get("/api/rounds", handle((req) => pipeline.list(req.query)));
app.get("/api/rounds/:id", handle((req, res) => {
  const detail = pipeline.detail(req.params.id);
  if (!detail) res.status(404);
  return detail || { error: "找不到这笔交易" };
}));
app.put("/api/rounds/:id/review", handle((req) => {
  pipeline.saveReview(req.params.id, req.body || {});
  return pipeline.detail(req.params.id);
}));

app.get("/api/candles", handle(async (req) => {
  const market = req.query.market === "binance" || req.query.market === "gate" ? String(req.query.market) : "cn";
  const symbol = String(req.query.symbol || "");
  const interval = String(req.query.interval || "15m");
  const bars = await candles.latest(market, symbol, interval, Number(req.query.limit) || 1500);
  const from = bars.length ? bars[0].start * 1000 : 0;
  return { bars, fills: pipeline.fillsFor(market, symbol, from, Date.now()) };
}));
// 单笔复盘的 K 线：以这笔交易为中心，前后各留一段
app.get("/api/rounds/:id/candles", handle(async (req) => {
  const round = pipeline.detail(req.params.id);
  if (!round) return { bars: [] };
  const interval = String(req.query.interval || round.analysis?.execInterval || "5m");
  const step = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "1D": 86400 }[interval] || 300;
  const entry = Math.floor(round.entryTime / 1000);
  const exit = Math.ceil(round.exitTime / 1000);
  const from = entry - 150 * step;
  const to = exit + 80 * step;
  let bars = await candles.ensure(round.market, round.symbol, interval, from, to);
  // A 股较早的交易拿不到细周期，退到粗一点的周期
  if (!bars.length && round.market === "cn") bars = await candles.ensure(round.market, round.symbol, "1D", entry - 200 * 86400, exit + 60 * 86400);
  return { interval, bars, fills: round.fills };
}));

app.get("/api/search", handle(async (req) => {
  const q = String(req.query.q || "").trim();
  if (!q) return [];
  const results = [];
  if (/^[A-Za-z]{2,}$/.test(q)) results.push({ market: "binance", symbol: `${q.toUpperCase().replace(/USDT$/, "")}USDT`, name: `${q.toUpperCase().replace(/USDT$/, "")} 永续` });
  try {
    const data = JSON.parse(await fetchText(`https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(q)}&type=14&count=8`));
    for (const item of data?.QuotationCodeTable?.Data || []) {
      if (/^\d{6}$/.test(item.Code) && ["1", "0"].includes(String(item.MktNum))) results.push({ market: "cn", symbol: item.Code, name: item.Name });
    }
  } catch { /* 搜索源不可用时只给合约候选 */ }
  if (/^\d{6}$/.test(q) && !results.some((item) => item.symbol === q)) results.push({ market: "cn", symbol: q, name: q });
  return results.slice(0, 10);
}));
app.get("/api/quotes", handle(async (req) => {
  const items = String(req.query.items || "").split(",").filter(Boolean).map((id) => { const [market, symbol] = id.split(":"); return { market, symbol }; });
  const quotes = {};
  const cn = items.filter((item) => item.market === "cn");
  if (cn.length) {
    try {
      const text = await fetchText(`https://qt.gtimg.cn/q=${cn.map((item) => cnCode(item.symbol)).join(",")}`, { encoding: "gbk" });
      for (const line of text.split(";")) {
        const fields = line.match(/="([^"]*)"/)?.[1]?.split("~");
        if (fields && Number(fields[3]) > 0) quotes[`cn:${fields[2]}`] = { price: Number(fields[3]), percent: Number(fields[32]), name: fields[1] };
      }
    } catch { /* 下次再取 */ }
  }
  await Promise.all(items.filter((item) => item.market === "binance").map(async (item) => {
    try {
      const data = JSON.parse(await fetchText(`https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=${encodeURIComponent(item.symbol)}`));
      quotes[`binance:${item.symbol}`] = { price: Number(data.lastPrice), percent: Number(data.priceChangePercent) };
    } catch { /* 下次再取 */ }
  }));
  return quotes;
}));
app.get("/api/watchlist", handle(() => {
  let rows = db.prepare("select market, symbol, name from watchlist order by added_at").all();
  // 第一次打开：用最近交易过的标的打底
  if (!rows.length && !getMeta(db, "watchlistSeeded")) {
    const recent = [...new Map(pipeline.state().rounds.slice(-200).reverse().map((round) => [`${round.market}:${round.symbol}`, round])).values()].slice(0, 12);
    const insert = db.prepare("insert or ignore into watchlist (market, symbol, name, added_at) values (?, ?, ?, ?)");
    recent.forEach((round, index) => insert.run(round.market, round.symbol, round.name, Date.now() + index));
    setMeta(db, "watchlistSeeded", true);
    rows = db.prepare("select market, symbol, name from watchlist order by added_at").all();
  }
  return rows;
}));
app.post("/api/watchlist", handle((req) => {
  const { market, symbol, name } = req.body || {};
  db.prepare("insert or ignore into watchlist (market, symbol, name, added_at) values (?, ?, ?, ?)").run(market, symbol, name || symbol, Date.now());
  return db.prepare("select market, symbol, name from watchlist order by added_at").all();
}));
app.delete("/api/watchlist/:market/:symbol", handle((req) => {
  db.prepare("delete from watchlist where market = ? and symbol = ?").run(req.params.market, req.params.symbol);
  return db.prepare("select market, symbol, name from watchlist order by added_at").all();
}));

app.get("/api/status", handle(() => {
  const found = keys();
  const state = pipeline.state();
  return {
    binance: { configured: Boolean(found), canSaveKey: !WINDOWS, keySource: found?.source || null, syncing: sync.running, last: sync.last, error: sync.error, blockedUntil: binanceBlockedUntil() || null },
    counts: {
      binanceTrades: db.prepare("select count(*) as n from binance_trades").get().n,
      binanceIncome: db.prepare("select count(*) as n from binance_income").get().n,
      galaxyTrades: db.prepare("select count(*) as n from galaxy_trades").get().n,
      rounds: state.rounds.length,
      analyzed: Object.keys(state.analyses).length,
      reviewed: db.prepare("select count(*) as n from reviews where reviewed_at is not null").get().n,
      candles: db.prepare("select count(*) as n from candles").get().n,
      unconvertedFees: state.unconverted,
    },
    analysis: { running: pipeline.isAnalyzing(), ...analysisProgress },
    fx,
  };
}));
app.put("/api/binance/key", handle(async (req) => { await saveBinanceKey(req.body || {}); return { ok: true }; }));
app.delete("/api/binance/key", handle(() => { if (existsSync(BINANCE_KEY_FILE)) rmSync(BINANCE_KEY_FILE); return { ok: true }; }));
app.post("/api/sync/binance", handle(async () => {
  await runBinanceSync();
  runAnalysis();
  return { ...sync };
}));
// 银河导出文件（GBK 编码的制表符文本），浏览器解码后把文本发上来
app.post("/api/import/galaxy", handle((req) => {
  const results = [];
  for (const file of req.body?.files || []) {
    const detected = detectGalaxyTable(parseGalaxyTable(file.text || ""));
    if (detected.type === "unknown") { results.push({ name: file.name, type: "unknown" }); continue; }
    results.push({ name: file.name, type: detected.type, ...upsertGalaxy(db, detected) });
  }
  pipeline.rebuild();
  runAnalysis();
  return results;
}));

const dist = path.join(ROOT, "web", "dist");
app.use(express.static(dist));
app.use((_req, res) => res.sendFile(path.join(dist, "index.html")));
const server = app.listen(PORT, "127.0.0.1", () => console.log(`[${new Date().toISOString()}] 棋谱 http://127.0.0.1:${PORT}${CLOUD ? "（云服务器）" : ""}`));
// 停服务（重新部署、systemctl restart）时：等这一轮引擎跑完再关库退出，模拟盘不会停在半截
let stopping = false;
const quit = async (signal) => {
  if (stopping) return;
  stopping = true;
  console.log(`[${new Date().toISOString()}] 收到 ${signal}，等这一轮跑完再退出`);
  clearInterval(tickTimer);
  server.close();
  setTimeout(() => process.exit(1), 30_000).unref();
  await ticking;
  db.close();
  process.exit(0);
};
process.on("SIGTERM", () => void quit("SIGTERM"));
process.on("SIGINT", () => void quit("SIGINT"));
