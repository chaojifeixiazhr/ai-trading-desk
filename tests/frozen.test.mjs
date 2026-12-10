// 2026-11-06 冻结的两条策略：大级别破框、放量大K跟进。逐条对照规则；K 线都是手搓的，数字好对
import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_PARAMS, TREND_PRESETS, createAccount, createState, evaluate } from "../server/auto/strategy.mjs";
import { openDatabase, setMeta } from "../server/db.mjs";
import { createAutoTrader } from "../server/auto/engine.mjs";

const M15 = 900;
const H4 = 14400;
const D1 = 86400;
const T0 = 1_700_000_000 - (1_700_000_000 % H4);
// 不算手续费、滑点、资金费，R 就是价格距离之比
const FREE = { feeTaker: 0, feeMaker: 0, rebate: 0, slipMarket: 0, slipStop: 0, fundingPer8h: 0, slippageReserve: 0, equity: 1000 };
const BOX = { ...DEFAULT_PARAMS, ...TREND_PRESETS.find((x) => x.id === "box-breakout").params, ...FREE };
const STRONG = { ...DEFAULT_PARAMS, ...TREND_PRESETS.find((x) => x.id === "strong-bar-1d").params, ...FREE };

const bar = (start, step, open, high, low, close, volume = 100) => ({ start, end: start + step, open, high, low, close, volume });
// 大周期：框顶 110、框底 90，前 96 根横着走（阳线小实体）。第 n 根收盘时间 = T0 + (n + 1) × 4h
const flatCtx = (n = 120) => {
  const out = [];
  for (let k = 0; k < n; k += 1) out.push(bar(T0 + k * H4, H4, 100, k === 100 ? 110 : 101, k === 110 ? 90 : 99, 100.5));
  return out;
};
const NOW = T0 + 120 * H4; // 这时候 120 根大周期K 都收完了
// 15 分钟K：前 30 根在 99–101 之间，最低价 95（止损就在 95 外 0.1%）
const prior = () => {
  const out = [];
  for (let k = 0; k < 30; k += 1) out.push(bar(NOW + k * M15, M15, 100, 101, k === 10 ? 95 : 99, 100));
  return out;
};
const after = (bars, rows) => rows.forEach(([o, h, l, c]) => bars.push(bar(bars.at(-1).end, M15, o, h, l, c)));
const run = (bars, ctx, p = BOX, state = createState()) => {
  const events = evaluate(bars, ctx, p, state, { equity: p.equity });
  return { events, state, trades: events.filter((e) => e.type === "exit").map((e) => e.trade), of: (type) => events.filter((e) => e.type === type) };
};
const TRIGGER = 110 * 1.001;
const STOP = 95 * 0.999;

test("破框：碰到框外约 0.1% 按触发价进，止损在前 24 根最低价外", () => {
  const bars = prior();
  after(bars, [[100, TRIGGER + 1, 99, 110.5]]);
  const { of, state } = run(bars, flatCtx());
  assert.equal(of("entry").length, 1);
  assert.ok(Math.abs(state.position.entry - TRIGGER) < 1e-9);
  assert.ok(Math.abs(state.position.stop - STOP) < 1e-9);
  assert.equal(state.position.direction, "LONG");
});

test("破框：跳空开在触发价上面，按开盘价成交", () => {
  const bars = prior();
  after(bars, [[112, 113, 111, 112]]);
  assert.equal(run(bars, flatCtx()).state.position.entry, 112);
});

test("破框：没碰到不进；只做多，跌破框底也不进", () => {
  const bars = prior();
  after(bars, [[100, TRIGGER - 0.01, 99, 100], [100, 100, 85, 86]]);
  assert.equal(run(bars, flatCtx()).of("entry").length, 0);
});

test("破框：不偷看未来——这根K 开盘时还没收完的大周期K 不算进框", () => {
  const ctx = flatCtx();
  // 这根大周期K 冲到 200，但它正好在进场那根 15 分钟K 收盘时才收完
  const entryStart = NOW + 30 * M15;
  ctx.push(bar(entryStart + M15 - H4, H4, 100, 200, 99, 100));
  const bars = prior();
  after(bars, [[100, TRIGGER + 1, 99, 110.5]]);
  const { state } = run(bars, ctx);
  assert.ok(Math.abs(state.position.entry - TRIGGER) < 1e-9, "框顶还是 110，不是 200");
});

test("破框：进场那根K 碰到止损，算止损", () => {
  const bars = prior();
  after(bars, [[100, TRIGGER + 1, 90, 100]]);
  const { trades, state } = run(bars, flatCtx());
  assert.equal(trades.length, 1);
  assert.equal(trades[0].exitReason, "止损");
  assert.ok(Math.abs(trades[0].r + 1) < 1e-9);
  assert.equal(state.position, null);
});

test("破框：止损太窄不做，但要记冷却", () => {
  const bars = [];
  for (let k = 0; k < 30; k += 1) bars.push(bar(NOW + k * M15, M15, 109.9, 110, 109.8, 109.9));
  after(bars, [[109.9, TRIGGER + 0.5, 109.8, 110.5]]);
  const { of, state } = run(bars, flatCtx(), { ...BOX, minStopPct: 0.5 });
  assert.equal(of("entry").length, 0);
  assert.equal(of("filtered").length, 1);
  assert.ok(state.boxLastEnd != null);
});

test("破框：浮盈到 1R 保本，下一根才生效，碰到按保本走", () => {
  const bars = prior();
  const risk = TRIGGER - STOP;
  after(bars, [[100, TRIGGER + 0.1, 99, 110.3], [110.3, TRIGGER + risk, 109, 120], [120, 121, TRIGGER - 1, 115]]);
  const { trades, of } = run(bars, flatCtx());
  assert.equal(of("protect").length, 1);
  assert.equal(trades.length, 1);
  assert.equal(trades[0].exitReason, "浮盈过后保本出");
  assert.ok(Math.abs(trades[0].r) < 1e-9);
  assert.equal(trades[0].stop.toFixed(6), STOP.toFixed(6), "R 的分母是初始止损");
});

test("破框：4 小时反向大K收完才挂离场单，只紧不松，碰到才走", () => {
  const ctx = flatCtx(120);
  // 进场后下一根 15 分钟K 收盘时，这根 4 小时K 收成大阴线：实体 20，平时 0.5，最低 104
  const entryAt = NOW + 30 * M15;
  ctx.push(bar(entryAt + 2 * M15 - H4, H4, 124, 125, 104, 104));
  const bars = prior();
  after(bars, [[100, TRIGGER + 1, 99, 111], [111, 112, 108, 111], [111, 112, 106, 111], [111, 112, 103, 110]]);
  const { trades, of } = run(bars, ctx);
  const level = 104 * 0.999;
  assert.equal(of("protect").length, 1);
  assert.equal(trades.length, 1);
  assert.equal(trades[0].exitReason, "反向大K下方走");
  assert.ok(Math.abs(trades[0].exit - level) < 1e-9);
  assert.ok(Math.abs(trades[0].stop - STOP) < 1e-9, "记录里的止损还是初始止损");
});

test("破框：进场那根K 收盘时收完的反向大K 不算（研究里也是从下一根开始看）", () => {
  const ctx = flatCtx(120);
  const entryAt = NOW + 30 * M15;
  ctx.push(bar(entryAt + M15 - H4, H4, 124, 125, 104, 104));
  const bars = prior();
  after(bars, [[100, TRIGGER + 1, 99, 111], [111, 112, 103, 110]]);
  const { trades, state } = run(bars, ctx);
  assert.equal(trades.length, 0);
  assert.ok(Math.abs(state.position.stop - STOP) < 1e-9);
});

test("破框：碰过一次后 12 根大周期K 内不再进", () => {
  const bars = prior();
  after(bars, [[100, TRIGGER + 1, 90, 100], [100, TRIGGER + 1, 99, 100], [100, TRIGGER + 1, 99, 100]]);
  const { trades, of } = run(bars, flatCtx());
  assert.equal(trades.length, 1);
  assert.equal(of("entry").length, 1);
});

test("破框：拿满 96 根大周期K 按收盘走", () => {
  const ctx = flatCtx();
  const bars = prior();
  after(bars, [[100, TRIGGER + 0.1, 99, 110.3]]);
  for (let k = 0; k < 96 * 16; k += 1) bars.push(bar(bars.at(-1).end, M15, 110.3, 110.4, 110.2, 110.3));
  const { trades } = run(bars, ctx);
  assert.equal(trades.length, 1);
  assert.match(trades[0].exitReason, /拿满 96 根/);
  assert.equal(trades[0].exitTime - trades[0].entryTime, 96 * H4);
});

test("破框：分几次喂、状态存取一次，结果和一次跑完一样", () => {
  const ctx = flatCtx();
  const bars = prior();
  const risk = TRIGGER - STOP;
  after(bars, [[100, TRIGGER + 0.1, 99, 110.3], [110.3, TRIGGER + risk, 109, 120], [120, 121, TRIGGER - 1, 115], [100, 101, 99, 100]]);
  const whole = run(bars, ctx);
  const pieces = [];
  let state = createState();
  const account = createAccount(BOX.equity);
  for (let n = 26; n <= bars.length; n += 1) {
    pieces.push(...evaluate(bars.slice(Math.max(0, n - 26), n), ctx, BOX, state, { account }));
    state = JSON.parse(JSON.stringify(state));
  }
  const key = (e) => `${e.type}:${e.time}:${e.entry ?? e.exit ?? ""}`;
  assert.deepEqual(pieces.filter((e) => ["entry", "exit"].includes(e.type)).map(key), whole.events.filter((e) => ["entry", "exit"].includes(e.type)).map(key));
});

test("破框：手续费、滑点、资金费都扣，R 按初始止损算", () => {
  const p = { ...BOX, feeTaker: 0.001, rebate: 0.5, slipMarket: 0.001, slipStop: 0.002, fundingPer8h: 0.001 };
  const bars = prior();
  after(bars, [[100, TRIGGER + 1, 90, 100]]);
  const [trade] = run(bars, flatCtx(), p).trades;
  const notional = trade.qty * trade.entry;
  const exitNotional = trade.qty * STOP;
  assert.ok(Math.abs(trade.fees - (notional + exitNotional) * 0.001 * 0.5) < 1e-9);
  assert.ok(Math.abs(trade.slippage - (notional * 0.001 + exitNotional * 0.002)) < 1e-9);
  assert.equal(trade.funding, 0, "同一根K 进出，没跨过结算");
  assert.ok(trade.r < -1);
});

test("破框：盯着的价位会写进状态，持仓时清掉", () => {
  const bars = prior();
  const flat = run(bars, flatCtx());
  assert.ok(Math.abs(flat.state.watch.trigger - TRIGGER) < 1e-9);
  assert.equal(flat.state.mark.close, 100);
  after(bars, [[100, TRIGGER + 1, 99, 110.5]]);
  assert.equal(run(bars, flatCtx()).state.watch, null);
});

// ── 放量大K
const days = (rows) => rows.map(([o, h, l, c, v], k) => bar(T0 + k * D1, D1, o, h, l, c, v));
const quiet = () => {
  const rows = [];
  let close = 100;
  for (let k = 0; k < 25; k += 1) {
    const next = k % 2 ? close * 1.01 : close * 0.99;
    rows.push([close, Math.max(close, next) + 0.1, Math.min(close, next) - 0.1, next, 100]);
    close = next;
  }
  return rows;
};
const lastClose = (rows) => rows.at(-1)[3];

test("放量大K：涨幅、量、收盘位置都够才进，按收盘价买，止损线是这根K 最低价", () => {
  const rows = quiet();
  const base = lastClose(rows);
  rows.push([base, base * 1.05, base * 0.995, base * 1.04, 300]);
  const { state, of } = run(days(rows), [], STRONG);
  assert.equal(of("entry").length, 1);
  assert.ok(Math.abs(state.position.entry - base * 1.04) < 1e-9);
  assert.ok(Math.abs(state.position.stop - base * 0.995) < 1e-9);
});

test("放量大K：量不够、涨幅不够、收得不够高都不进", () => {
  const cases = [
    (b) => [b, b * 1.05, b * 0.995, b * 1.04, 150],
    (b) => [b, b * 1.02, b * 0.995, b * 1.005, 300],
    (b) => [b, b * 1.1, b * 0.995, b * 1.04, 300],
  ];
  for (const make of cases) {
    const rows = quiet();
    rows.push(make(lastClose(rows)));
    assert.equal(run(days(rows), [], STRONG).of("entry").length, 0);
  }
});

test("放量大K：优先用成交额算量", () => {
  const rows = quiet();
  const base = lastClose(rows);
  rows.push([base, base * 1.05, base * 0.995, base * 1.04, 100]);
  const bars = days(rows).map((item, k) => ({ ...item, quoteVolume: k === rows.length - 1 ? 300 : 100 }));
  assert.equal(run(bars, [], STRONG).of("entry").length, 1);
});

test("放量大K：盘中刺穿不走，收盘跌破才走，按收盘价", () => {
  const rows = quiet();
  const base = lastClose(rows);
  rows.push([base, base * 1.05, base * 0.995, base * 1.04, 300]);
  const stop = base * 0.995;
  const c = base * 1.04;
  rows.push([c, c * 1.01, stop * 0.9, c, 100]);
  rows.push([c, c, stop * 0.98, stop * 0.99, 100]);
  const { trades } = run(days(rows), [], STRONG);
  assert.equal(trades.length, 1);
  assert.match(trades[0].exitReason, /收盘跌破/);
  assert.ok(Math.abs(trades[0].exit - stop * 0.99) < 1e-9);
  assert.ok(trades[0].r < -1);
});

test("放量大K：最多拿 20 根，按收盘走", () => {
  const rows = quiet();
  const base = lastClose(rows);
  rows.push([base, base * 1.05, base * 0.995, base * 1.04, 300]);
  const c = base * 1.04;
  for (let k = 0; k < 22; k += 1) rows.push([c, c * 1.001, c * 0.999, c, 100]);
  const { trades } = run(days(rows), [], STRONG);
  assert.match(trades[0].exitReason, /拿满 20 根/);
  assert.equal(trades[0].exitTime - trades[0].entryTime, 20 * D1);
});

// ── 接进引擎
test("两个预设都能建成策略，参数过得了检查，也不影响原来的策略", () => {
  const db = openDatabase(":memory:");
  setMeta(db, "auto.enabled", false);
  setMeta(db, "auto.strategiesVersion", 1);
  setMeta(db, "auto.listVersion", 1);
  for (const symbol of ["BTCUSDT", "ETHUSDT"]) db.prepare("insert into bot_universe (symbol, name, kind, note, added_at) values (?, ?, ?, ?, ?)").run(symbol, symbol, "加密", "", Date.now());
  const auto = createAutoTrader(db, null, {});
  const a = auto.createStrategy({ kind: "trend", preset: "box-breakout", name: "破框", symbols: ["BTCUSDT", "ETHUSDT"], params: { equity: 1000 } });
  const b = auto.createStrategy({ kind: "trend", preset: "strong-bar-1d", name: "大K", symbols: ["BTCUSDT"], params: { equity: 1000 } });
  const list = auto.status().strategies;
  const byId = (id) => list.find((x) => x.id === id);
  assert.equal(byId(a).params.setup, "box-breakout");
  assert.equal(byId(a).params.execInterval, "15m");
  assert.equal(byId(a).params.contextInterval, "4h");
  assert.equal(byId(a).params.boxTightMult, 0);
  assert.equal(byId(a).account.equity, 1000);
  assert.equal(byId(b).params.setup, "strong-bar");
  assert.equal(byId(b).params.execInterval, "1D");
  assert.equal(byId(a).lanes[0].watch, null);
});

test("破框：反向大K 把止损抬过进场价，风险要释放", () => {
  const ctx = flatCtx(120);
  const entryAt = NOW + 30 * M15;
  ctx.push(bar(entryAt + 2 * M15 - H4, H4, 140, 141, 120, 120));
  const bars = prior();
  after(bars, [[100, TRIGGER + 1, 99, 111], [111, 112, 108, 111]]);
  const account = createAccount(BOX.equity);
  const state = createState();
  evaluate(bars, ctx, BOX, state, { account });
  assert.ok(state.position.stop > state.position.entry);
  assert.equal(state.position.riskPct, 0);
  assert.equal(account.openRiskPct, 0);
});

// 停机超过最近 300 根：要翻页补齐，不能跳过中间的止损。假的币安接口：只认 K 线和交易规则
const fakeBinance = (exec, ctx, seen) => async (url) => {
  const u = new URL(String(url));
  const interval = u.searchParams.get("interval");
  const source = interval === "15m" ? exec : ctx;
  const limit = Number(u.searchParams.get("limit"));
  const start = Number(u.searchParams.get("startTime") || 0) / 1000;
  const end = Number(u.searchParams.get("endTime") || Infinity * 1) / 1000;
  seen.push({ interval, limit, start });
  const rows = start ? source.filter((b) => b.start >= start && b.start <= end).slice(0, limit) : source.slice(-limit);
  const body = JSON.stringify(rows.map((b) => [b.start * 1000, String(b.open), String(b.high), String(b.low), String(b.close), String(b.volume), b.end * 1000 - 1, String(b.volume * 2)]));
  return new Response(body, { status: 200 });
};
const engineWithLane = async (position, lastBar) => {
  const db = openDatabase(":memory:");
  setMeta(db, "auto.strategiesVersion", 1);
  setMeta(db, "auto.listVersion", 1);
  setMeta(db, "binance.symbolRules", { at: Date.now(), version: 2, rules: {} });
  db.prepare("insert into bot_universe (symbol, name, kind, note, added_at) values ('BTCUSDT', 'BTC', '加密', '', 1)").run();
  setMeta(db, "auto.enabled", false);
  const auto = createAutoTrader(db, null, {});
  const id = auto.createStrategy({ kind: "trend", preset: "box-breakout", name: "破框", symbols: ["BTCUSDT"], params: { equity: 1000 } });
  await new Promise((done) => setImmediate(done)); // 等建策略时顺手跑的那一轮结束（总开关关着，什么也不做）
  db.prepare("insert into bot_lanes (strategy, symbol, state, updated_at) values (?, 'BTCUSDT', ?, 1)").run(id, JSON.stringify({ lastBar, pending: null, position }));
  setMeta(db, "auto.enabled", true);
  return { db, auto, id };
};

test("破框：停机超过 300 根，翻页补齐，缺口里的止损不会被跳过；账户和持仓一起存", async () => {
  const end = Math.floor(Date.now() / 1000 / M15) * M15;
  const exec = [];
  for (let k = 800; k > 0; k -= 1) {
    const start = end - k * M15;
    // 缺口早期有一根砸穿止损，后面都回到 100
    exec.push(bar(start, M15, 100, 101, k === 700 ? 80 : 99, 100));
  }
  const ctx = [];
  for (let k = 200; k > 0; k -= 1) ctx.push(bar(Math.floor(end / H4) * H4 - k * H4, H4, 100, 101, 99, 100));
  const lastBar = exec[50].start;
  const position = { direction: "LONG", trigger: 100, entry: 100, stop: 90, stop0: 90, hard: null, target: null, qty: 1, notional: 100, plannedRisk: 10, riskPct: 1, entryTime: exec[50].end, signalTime: exec[50].end, reasons: [] };
  const { db, auto, id } = await engineWithLane(position, lastBar);
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = fakeBinance(exec, ctx, seen);
  try {
    await auto.tick();
  } finally {
    globalThis.fetch = real;
  }
  assert.ok(seen.some((call) => call.start > 0), "翻页补过数据");
  const exits = db.prepare("select data from bot_events where strategy = ? and type = 'exit'").all(id).map((row) => JSON.parse(row.data));
  assert.equal(exits.length, 1);
  assert.equal(exits[0].time, exec[100].end, "在缺口里那根K 止损");
  assert.equal(exits[0].exit, 90);
  const account = JSON.parse(db.prepare("select account from bot_strategies where id = ?").get(id).account);
  assert.ok(account.equity < 1000, "余额跟着存了");
  const lane = JSON.parse(db.prepare("select state from bot_lanes where strategy = ?").get(id).state);
  assert.equal(lane.position, null);
  assert.equal(lane.lastBar, exec.at(-1).start);
});

test("破框：缺口补不齐就报错，这个标的不往前走", async () => {
  const end = Math.floor(Date.now() / 1000 / M15) * M15;
  const exec = [];
  for (let k = 800; k > 0; k -= 1) exec.push(bar(end - k * M15, M15, 100, 101, 99, 100));
  const ctx = [];
  for (let k = 200; k > 0; k -= 1) ctx.push(bar(Math.floor(end / H4) * H4 - k * H4, H4, 100, 101, 99, 100));
  const lastBar = exec[0].start - 100 * M15; // 比能拿到的最早的K 线还早
  const { db, auto, id } = await engineWithLane(null, lastBar);
  const real = globalThis.fetch;
  globalThis.fetch = fakeBinance(exec, ctx, []);
  try {
    await auto.tick();
  } finally {
    globalThis.fetch = real;
  }
  const lane = JSON.parse(db.prepare("select state from bot_lanes where strategy = ?").get(id).state);
  assert.equal(lane.lastBar, lastBar);
  assert.match(auto.status().strategies[0].lanes[0].error, /补不齐/);
});

