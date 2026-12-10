import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_PARAMS, TREND_PRESETS, createState, evaluate, withPerpExecution } from "../server/auto/strategy.mjs";
import { openDatabase, setMeta } from "../server/db.mjs";
import { createAutoTrader } from "../server/auto/engine.mjs";

const H4 = 14400;
const D = 86400;
const T0 = 1_790_000_000 - (1_790_000_000 % D);
const bar = (start, step, open, high, low, close) => ({ start, end: start + step, open, high, low, close });
const ETH = { tickSize: "0.01", stepSize: "0.001", minQty: "0.001", minNotional: 20 };
// 通道突破的测试：不打折的费率、不算滑点和资金费，数字好对；资金费单独测
const P = { ...DEFAULT_PARAMS, ...TREND_PRESETS[0].params, equity: 100, feeTaker: 0.0005, rebate: 0, slipMarket: 0, slipStop: 0, fundingPer8h: 0 };

// 60 根在 99.5–100.5 之间横着走，再接 after 里的 K 线
const range = (after = []) => {
  const bars = [];
  for (let k = 0; k < 60; k += 1) bars.push(bar(T0 + k * H4, H4, 100, 100.5, 99.5, 100));
  for (const [open, high, low, close] of after) bars.push(bar(T0 + bars.length * H4, H4, open, high, low, close));
  return bars;
};
const run = (bars, p = P, ctx = []) => evaluate(bars, ctx, p, createState(), { rules: ETH, equity: p.equity });

test("通道突破：收盘站上前 55 根最高价才按收盘价买；止损 2 倍 ATR；收盘跌破前 20 根最低价离场，不设止盈", () => {
  const up = [[100, 101.2, 99.9, 101], [101, 103, 100.9, 102.8], [102.8, 104, 102.5, 103.8]];
  // 再横 20 根后，收盘跌破前 20 根的最低价
  for (let k = 0; k < 20; k += 1) up.push([103.8, 104.2, 103.4, 103.8]);
  up.push([103.8, 103.9, 102.6, 102.7]);
  const events = run(range(up));
  assert.deepEqual(events.map((event) => event.type), ["signal", "entry", "exit"]);
  const entry = events[1];
  assert.equal(entry.direction, "LONG");
  assert.equal(entry.entry, 101);
  // ATR(20)：横盘 1 + 突破那根 1.3 → 约 1.015；止损约 101 − 2.03
  assert.ok(entry.stop > 98.9 && entry.stop < 99.1, `stop=${entry.stop}`);
  const exit = events[2];
  assert.equal(exit.reason, "收盘跌破前 20 根最低价");
  assert.equal(exit.exit, 102.7);
  assert.ok(exit.trade.r > 0.7 && exit.trade.r < 0.9, `r=${exit.trade.r}`);
  // 插针刺破通道但收盘收不上去：不算突破
  assert.deepEqual(run(range([[100, 102, 99.9, 100.2]])).map((event) => event.type), []);
});

test("通道突破：打到止损按止损价走（跳空越过按开盘价），这根不再开新仓", () => {
  const events = run(range([[100, 101.2, 99.9, 101], [101, 101.1, 98, 98.5]]));
  assert.deepEqual(events.map((event) => event.type), ["signal", "entry", "exit"]);
  assert.equal(events[2].reason, "止损");
  assert.equal(events[2].exit, events[1].stop);
  const gap = run(range([[100, 101.2, 99.9, 101], [97, 97.5, 96, 96.5]]));
  assert.equal(gap[2].exit, 97);
});

test("做空：默认不做；严格做空只在日线收在 200 日均线下方时做，仓位风险减半", () => {
  const down = [[100, 100.1, 98.8, 99]];
  assert.deepEqual(run(range(down)).map((event) => event.type), []);
  const strict = { ...DEFAULT_PARAMS, ...TREND_PRESETS[1].params, equity: 100, feeTaker: 0.0005, rebate: 0, slipMarket: 0, slipStop: 0, fundingPer8h: 0 };
  const daily = (closes) => closes.map((close, k) => bar(T0 - (closes.length - k) * D, D, close, close, close, close));
  // 日线一路涨（收在均线上方）：跌破通道也不做空，记一条「条件不符」
  const above = run(range(down), strict, daily(Array.from({ length: 220 }, (_, k) => 50 + k)));
  assert.deepEqual(above.map((event) => event.type), ["filtered"]);
  assert.match(above[0].reason, /200 日均线上方/);
  // 日线一路跌（收在均线下方）：做空，风险是做多的一半
  const below = run(range(down), strict, daily(Array.from({ length: 220 }, (_, k) => 400 - k)));
  assert.deepEqual(below.map((event) => event.type), ["signal", "entry"]);
  assert.equal(below[1].direction, "SHORT");
  const longRisk = run(range([[100, 101.2, 99.9, 101]]), strict)[0];
  const shortRisk = below[0];
  // 做多 1.5% × 100U = 1.5U；做空 0.75U（都按止损再远 0.05% 算）
  assert.ok(longRisk.risk < 1.5 && longRisk.risk > 1.4, `long=${longRisk.risk}`);
  assert.ok(shortRisk.risk < 0.75 && shortRisk.risk > 0.7, `short=${shortRisk.risk}`);
});

test("资金费：持仓跨过几次 8 小时结算就扣几次（多头付）", () => {
  const up = [[100, 101.2, 99.9, 101], [101, 101.5, 100.8, 101.2], [101.2, 101.6, 101, 101.4], [101.4, 101.5, 99, 99.2]];
  const free = run(range(up)).find((event) => event.type === "exit").trade;
  const paid = run(range(up), { ...P, fundingPer8h: 0.0001 }).find((event) => event.type === "exit").trade;
  const settlements = Math.floor(paid.exitTime / 28800) - Math.floor(paid.entryTime / 28800);
  assert.ok(settlements >= 1);
  assert.ok(Math.abs(free.pnl - paid.pnl - settlements * 0.0001 * paid.qty * paid.entry) < 1e-9);
  assert.ok(Math.abs(paid.funding - settlements * 0.0001 * paid.qty * paid.entry) < 1e-9);
});

test("收盘价止损：盘中刺破止损线不走，收盘收在下面才走；保命止损盘中一碰到就走", () => {
  const p = { ...P, stopMode: "close", hardStopAtr: 4 };
  // 进场 101，止损线约 98.97，保命止损约 96.94
  const dip = run(range([[100, 101.2, 99.9, 101], [101, 101.1, 98, 99.5], [99.5, 99.6, 98.5, 98.6]]), p);
  assert.deepEqual(dip.map((event) => event.type), ["signal", "entry", "exit"]);
  assert.ok(dip[1].stop > 98.9 && dip[1].stop < 99.1 && dip[0].hard > 96.8 && dip[0].hard < 97.1, `stop=${dip[1].stop} hard=${dip[0].hard}`);
  assert.equal(dip[2].reason, "收盘跌破止损线");
  assert.equal(dip[2].exit, 98.6);
  // 同样的行情，盘中止损第二根就走了
  assert.equal(run(range([[100, 101.2, 99.9, 101], [101, 101.1, 98, 99.5]])).at(-1).reason, "止损");
  const crash = run(range([[100, 101.2, 99.9, 101], [101, 101.1, 96, 99]]), p);
  assert.equal(crash.at(-1).reason, "保命止损");
  assert.equal(crash.at(-1).exit, crash[0].hard);
});

test("按美股收盘：信号看股票本身的收盘，按收盘后北京时间 8 点合约的价格成交；两次判断之间合约 7×24 碰到保命止损就走", () => {
  const H = 3600;
  const stock = [];
  for (let k = 0; k < 60; k += 1) stock.push(bar(T0 + k * D, D, 100, 100.5, 99.5, 100));
  stock.push(bar(T0 + 60 * D, D, 100, 101.2, 99.9, 101), bar(T0 + 61 * D, D, 101, 101.5, 100.5, 101.2));
  // 合约第 59 天才上线
  const hourly = [];
  for (let t = T0 + 59 * D; t < T0 + 62 * D; t += H) hourly.push(bar(t, H, 101.4, 101.6, 101.2, 101.4));
  const at = (end) => hourly.find((item) => item.end === end);
  at(T0 + 61 * D).close = 101.5;
  // 第二天夜里合约跌到 97，股票本身那天最低才 100.5
  at(T0 + 61 * D + 6 * H).low = 97;
  const bars = withPerpExecution(stock, hourly);
  assert.equal(bars[10], stock[10]);
  assert.equal(bars[60].fill, 101.5);
  assert.equal(bars[60].path.length, 24);
  const p = { ...P, execInterval: "1D", stopMode: "close", hardStopAtr: 4, barSource: "stock" };
  const events = run(bars, p);
  assert.deepEqual(events.map((event) => event.type), ["signal", "entry", "exit"]);
  assert.equal(events[1].entry, 101.5);
  assert.equal(events[2].reason, "保命止损");
  assert.equal(events[2].exit, events[0].hard);
  assert.equal(events[2].trade.exitTime, T0 + 61 * D + 6 * H);
  // 不看合约（老口径）：股票那天没碰到止损，单子还拿着
  assert.deepEqual(run(stock, p).map((event) => event.type), ["signal", "entry"]);
});

// ── 引擎：多个策略各跑各的。总开关关着，测试里不会去连币安
const engine = () => {
  const db = openDatabase(":memory:");
  const insert = db.prepare("insert into bot_universe (symbol, name, kind, note, added_at) values (?, ?, ?, ?, ?)");
  ["ETHUSDT", "BNBUSDT", "QQQUSDT"].forEach((symbol, index) => insert.run(symbol, symbol.replace("USDT", ""), "加密", "默认列表", index));
  for (const symbol of ["ETHUSDT", "QQQUSDT"]) db.prepare("insert into bot_symbols (symbol, mode, updated_at) values (?, 'paper', 0)").run(symbol);
  db.prepare("insert into bot_state (symbol, state, updated_at) values ('ETHUSDT', ?, 0)").run(JSON.stringify({ lastBar: 123, pending: null, position: null }));
  db.prepare("insert into bot_events (symbol, mode, type, time, data) values ('ETHUSDT', 'paper', 'mode', 1, '{}')").run();
  setMeta(db, "auto.listVersion", 1);
  setMeta(db, "auto.params", { baseBelowBars: 6, riskPct: 1, maxTradesPerDay: 12, session: "us", htfFilter: "aligned", contextInterval: "1h" });
  setMeta(db, "auto.template", "busy");
  setMeta(db, "binance.symbolRules", { at: Date.now(), version: 2, rules: {} });
  setMeta(db, "auto.enabled", false);
  return { db, auto: createAutoTrader(db, {}) };
};

test("升级到多策略：原来那套原样搬成第一个策略（进度和记录跟着走），另建三个对照；每个策略 100U", () => {
  const { db, auto } = engine();
  const { strategies } = auto.status();
  assert.deepEqual(strategies.map((item) => item.name), ["反转 · 高频 × 1h", "反转 · 稳健 × 5m", "趋势 4h · 只做多", "趋势 4h · 多 + 严格空"]);
  const [legacy, steady, long, both] = strategies;
  assert.deepEqual(legacy.symbols, ["ETHUSDT", "QQQUSDT"]);
  assert.equal(legacy.params.riskPct, 1);
  assert.equal(legacy.params.baseBelowBars, 6);
  assert.equal(legacy.account.equity, 100);
  assert.equal(legacy.lanes.find((lane) => lane.symbol === "ETHUSDT").lastBar, 123);
  assert.equal(db.prepare("select strategy from bot_events where type = 'mode'").get().strategy, legacy.id);
  assert.equal(steady.params.htfFilter, "off");
  assert.equal(steady.params.baseBelowBars, 24);
  assert.deepEqual(long.symbols, ["ETHUSDT"]);
  assert.equal(long.params.setup, "donchian");
  assert.equal(long.params.shortMode, "off");
  assert.equal(both.params.shortMode, "regime");
  // 再打开一次不会重复建
  assert.equal(auto.status().strategies.length, 4);
});

test("复制成新策略：在原参数上改，原策略不动；换标的、暂停、删除都只影响它自己", () => {
  const { db, auto } = engine();
  const id = auto.createStrategy({ from: "trend-1", params: { entryN: 20, exitN: 10 } });
  let byId = Object.fromEntries(auto.status().strategies.map((item) => [item.id, item]));
  assert.equal(byId[id].params.entryN, 20);
  assert.equal(byId[id].name, "趋势 4h · 只做多（副本）");
  assert.equal(byId["trend-1"].params.entryN, 55);
  assert.throws(() => auto.createStrategy({ from: "trend-1", params: { riskPct: 50 } }), /riskPct/);

  auto.updateStrategy(id, { symbols: ["ETHUSDT", "BNBUSDT", "NOTLISTED"] });
  auto.updateStrategy(id, { enabled: false });
  byId = Object.fromEntries(auto.status().strategies.map((item) => [item.id, item]));
  assert.deepEqual(byId[id].symbols, ["ETHUSDT", "BNBUSDT"]);
  assert.equal(byId[id].enabled, false);
  assert.deepEqual(byId["trend-1"].symbols, ["ETHUSDT"]);
  assert.equal(byId["trend-1"].enabled, true);

  // 有模拟持仓的标的不能移出（哪个策略都一样）
  db.prepare("insert into bot_lanes (strategy, symbol, state, updated_at) values ('trend-1', 'ETHUSDT', ?, 0)").run(JSON.stringify({ lastBar: 1, pending: null, position: { direction: "LONG", entry: 1, stop: 0.9 } }));
  assert.throws(() => auto.updateStrategy("trend-1", { symbols: [] }), /还有这个策略的模拟持仓/);
  assert.throws(() => auto.removeFromPool("ETHUSDT"), /还有模拟持仓/);

  auto.archiveStrategy(id);
  assert.ok(!auto.status().strategies.some((item) => item.id === id));
});

test("还回风险时浮点残值当成 0：不然护栏一直以为手里有单，回撤到线边上既不熔断也不恢复", async () => {
  const { releaseRisk } = await import("../server/auto/strategy.mjs");
  const account = { openRiskPct: 0 };
  for (const pct of [1.0723, 0.9871, 1.4402]) account.openRiskPct += pct;
  for (const pct of [0.9871, 1.4402, 1.0723]) releaseRisk(account, pct);
  assert.equal(account.openRiskPct, 0);
});

test("最小一手：每笔只开交易所允许的最小数量；这一手打到止损亏超过上限就不做", async () => {
  const { sizePosition } = await import("../server/auto/strategy.mjs");
  const p = { ...DEFAULT_PARAMS, sizing: "min", riskPct: 3, maxNotionalMult: 2, slippageReserve: 0.0005, feeTaker: 0.00045, rebate: 0.2 };
  // ETH 2406：最小下单额 20U → 0.009 ETH（21.65U）；止损 3% → 亏约 0.66U，60U 账户的 3% 是 1.8U，能做
  const ok = sizePosition({ entry: 2406, stop: 2406 * 0.97, equity: 60, rules: ETH }, p);
  assert.equal(ok.qty, 0.009);
  assert.ok(Math.abs(ok.notional - 21.654) < 1e-9);
  // 同样的单，10.7U 账户的 3% 只有 0.32U：亏不起，不做
  assert.match(sizePosition({ entry: 2406, stop: 2406 * 0.97, equity: 10.7, rules: ETH }, p).skip, /止损太远：最小仓位/);
  // 按风险算（默认）时，60U、3% 会开得比最小一手大
  assert.ok(sizePosition({ entry: 2406, stop: 2406 * 0.97, equity: 60, rules: ETH }, { ...p, sizing: "risk" }).qty > 0.009);
});

test("组合账户：几个策略共用一份余额，护栏和起始金额用组合的；原来的策略不动", () => {
  const { auto } = engine();
  const id = auto.createGroup({ name: "进取组合", params: { equity: 100, dailyLossPct: 13, weeklyLossPct: 25, maxDrawdownPct: 35, maxTradesPerDay: 12 }, members: [
    { from: "trend-1", name: "组合 · ETH 4h", params: { riskPct: 2 } },
    { from: "trend-1", name: "组合 · 3 币 4h", params: { riskPct: 1 }, symbols: ["BNBUSDT"] },
  ] });
  const status = auto.status();
  const group = status.groups.find((item) => item.id === id);
  assert.equal(group.name, "进取组合");
  assert.equal(group.members.length, 2);
  const members = status.strategies.filter((item) => item.group === id);
  assert.deepEqual(members.map((item) => item.params.riskPct).sort(), [1, 2]);
  // 护栏用组合的；两个成员看到的是同一份账户
  assert.ok(members.every((item) => item.params.maxDrawdownPct === 35 && item.params.dailyLossPct === 13 && item.account.equity === 100));
  // 原来的「趋势 4h · 只做多」不动
  const original = status.strategies.find((item) => item.id === "trend-1");
  assert.equal(original.params.riskPct, 1.5);
  assert.equal(original.params.maxDrawdownPct, 15);
  assert.equal(original.group, null);
  // 暂停组合 → 组合关了，成员各自的开关不变
  auto.updateGroup(id, { enabled: false });
  assert.equal(auto.status().groups.find((item) => item.id === id).enabled, false);
});
