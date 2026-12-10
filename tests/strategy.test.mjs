import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_PARAMS, TREND_REFS, atrSeries, contextTrend, createAccount, createState, emaReversalSignal, emaSeries, evaluate, findSignal, simulatePortfolio, sizePosition, summarizeTrades, trendRefOf } from "../server/auto/strategy.mjs";

const H = 3600;
const Q = 900;
const M5 = 300;
const T0 = 1_790_000_000 - (1_790_000_000 % H);
const bar = (start, step, open, high, low, close) => ({ start, end: start + step, open, high, low, close });
// 币安 ZEC / ETH 的真实下单规则（exchangeInfo）
const ZEC = { tickSize: "0.01", stepSize: "0.001", minQty: "0.001", minNotional: 5 };
const ETH = { tickSize: "0.01", stepSize: "0.001", minQty: "0.001", minNotional: 20 };

// ── EMA20 二次突破反转
// 平台 → 跌到均线下方 20 根 → 第一次上破 2 根 → 跌回 2 根 → 大阳线第二次上破（信号K）→ after 决定后面怎么走
const reversal = (after = () => [], { skipFirstBreak = false } = {}) => {
  const bars = [];
  const push = (open, high, low, close) => bars.push(bar(T0 + bars.length * M5, M5, open, high, low, close));
  for (let k = 0; k < 40; k += 1) push(100.05, 100.2, 99.9, 100);
  for (let k = 0; k < 20; k += 1) push(99.05, 99.2, 98.9, 99);
  if (!skipFirstBreak) {
    for (let k = 0; k < 2; k += 1) push(99, 99.9, 98.95, 99.8);
    for (let k = 0; k < 2; k += 1) push(99.8, 99.85, 98.95, 99);
  }
  push(99, 100.25, 98.95, 100.2); // 信号K
  const signalBar = bars.at(-1);
  for (const make of after(signalBar)) push(...make);
  return { bars, signalBar };
};
// 下面多数测试验的是形态和执行本身：固定用 3% 风险、不打折的费率、不开大周期过滤，数字好对；默认值单独测
// 交易时段固定成 7×24，测试数据的时间点落在哪都不影响；交易时段单独测
const P = { ...DEFAULT_PARAMS, maxTradesPerDay: 10, riskPct: 3, feeTaker: 0.0005, feeMaker: 0.0002, htfFilter: "off", session: "24x7" };
const indicatorsOf = (bars) => ({ ema: emaSeries(bars.map((item) => item.close), P.emaPeriod), atr: atrSeries(bars, P.atrPeriod) });

test("二次突破：长期在均线下方 → 第一次上破失败 → 大阳线第二次上破，才是信号；止损在这一整段最低点外", () => {
  const { bars } = reversal();
  const signal = emaReversalSignal(bars, bars.length - 1, indicatorsOf(bars), P, ZEC);
  assert.equal(signal.direction, "LONG");
  assert.equal(signal.trigger, 100.26); // 信号K 高点 100.25 + 1 个价位 0.01
  assert.ok(signal.stop < 98.9 && signal.stop > 98.7, `stop=${signal.stop}`); // 这一段最低 98.9，再让出 0.1 个 ATR
  assert.equal(Number(signal.stop.toFixed(2)), signal.stop); // 按价位取整
  assert.match(signal.reasons[1], /第一次上破均线 2 根后失败/);
  // 没有第一次失败的突破（直接一根大阳线上去）：不是二次突破
  const once = reversal(() => [], { skipFirstBreak: true });
  assert.equal(emaReversalSignal(once.bars, once.bars.length - 1, indicatorsOf(once.bars), P, ZEC), null);
  // 信号K 不够大：不做
  const small = reversal();
  small.bars[small.bars.length - 1] = bar(small.signalBar.start, M5, 99.3, 99.6, 99.2, 99.55);
  assert.equal(emaReversalSignal(small.bars, small.bars.length - 1, indicatorsOf(small.bars), P, ZEC), null);
});

test("二次突破全流程：挂单触发进场 → 2R 止盈；盈亏按实际仓位和费率（吃单进、挂单止盈、返佣 20%）算", () => {
  const { bars, signalBar } = reversal((s) => [[s.close, s.high + 0.3, s.close - 0.1, s.high + 0.2], [s.high + 0.2, 104, s.high + 0.1, 103.8]]);
  const events = evaluate(bars, [], { ...P, exitMode: "target" }, createState(), { rules: ZEC, equity: 10.7 });
  assert.deepEqual(events.map((event) => event.type), ["signal", "entry", "exit"]);
  assert.equal(events[0].time, signalBar.end);
  const exit = events.at(-1);
  assert.equal(exit.reason, "止盈");
  const trade = exit.trade;
  // 风险上限 0.321U（止损距离再加 0.05% 滑点预留）、名义上限 21.4U，取小的，按 0.001 步长往下取
  const byRisk = 0.321 / (trade.trigger - trade.stop + trade.trigger * 0.0005);
  assert.equal(trade.qty, Math.floor(Math.min(byRisk, 21.4 / trade.trigger) * 1000) / 1000);
  assert.ok(trade.qty * trade.entry <= 21.4);
  assert.ok(trade.qty * (trade.trigger - trade.stop) * (1 + 0.0005 * trade.trigger / (trade.trigger - trade.stop)) <= 0.321 + 1e-9);
  const fees = (trade.qty * trade.entry * 0.0005 + trade.qty * trade.exit * 0.0002) * 0.8;
  assert.ok(Math.abs(trade.fees - fees) < 1e-9);
  assert.ok(Math.abs(trade.pnl - (trade.qty * (trade.exit - trade.entry) - fees)) < 1e-9);
  assert.ok(trade.r > 1.95 && trade.r < 2, `r=${trade.r}`);
});

test("一根就涨回来：信号K 收盘没收复前面回落的实体最高处，不算；等距目标 = 底部区间高度往上再量一倍", () => {
  const { bars } = reversal();
  const signal = emaReversalSignal(bars, bars.length - 1, indicatorsOf(bars), P, ZEC);
  // 底部区间：最低 98.9，最高 100.2（平台段）→ 高度 1.3 → 目标 101.5
  assert.ok(Math.abs(signal.mmTarget - 101.5) < 1e-9, `mm=${signal.mmTarget}`);
  const weak = reversal();
  // 回落那两根实体最高 99.8；这根大阳线只收到 99.75，没收复
  weak.bars[weak.bars.length - 1] = bar(weak.signalBar.start, M5, 98.3, 99.76, 98.25, 99.75);
  assert.equal(emaReversalSignal(weak.bars, weak.bars.length - 1, indicatorsOf(weak.bars), P, ZEC), null);
  assert.ok(emaReversalSignal(weak.bars, weak.bars.length - 1, indicatorsOf(weak.bars), { ...P, recoverPullback: 0 }, ZEC));
});

test("跟踪离场（默认）：不设止盈；盈利时收盘跌破前 3 根最低点才走；还没盈利时只靠止损", () => {
  const { bars } = reversal((s) => [
    [s.close, s.high + 0.3, s.close - 0.1, s.high + 0.2], // 进场
    [s.high + 0.2, 101.4, s.high + 0.1, 101.3],
    [101.3, 102.6, 101.2, 102.5],
    [102.5, 103.4, 102.4, 103.3], // 涨过 2R 也不走
    [103.3, 103.4, 102.5, 102.6], // 回落但没跌破前 3 根最低点（100.35）
    [102.6, 102.7, 100.9, 101.0], // 收盘 101.0 跌破前 3 根最低点 101.2 → 走
  ]);
  const events = evaluate(bars, [], P, createState(), { rules: ZEC, equity: 10.7 });
  const exit = events.find((event) => event.type === "exit");
  assert.equal(exit.reason, "盈利后跌破前 3 根低点");
  assert.equal(exit.exit, 101);
  assert.ok(exit.r > 0);
});

// 大周期 1h K 线：信号前 35 小时开始，每小时按 trend 走（+1 上涨、−1 下跌、0 来回震荡）
const hourly = (trend) => Array.from({ length: 40 }, (_, k) => {
  const close = 100 + (trend ? trend * k : (k % 2 ? 0.3 : -0.3));
  return bar(T0 - 35 * H + k * H, H, close - trend * 0.5, close + 0.6, close - 0.6, close);
});
test("大周期过滤（默认打开）：只做顺着 1h 趋势的反转；逆势、1h 没方向，形态再好也不做", () => {
  const { bars, signalBar } = reversal();
  const D = { ...DEFAULT_PARAMS, maxTradesPerDay: 10, session: "24x7" };
  const signals = (ctx) => evaluate(bars, ctx.filter((item) => item.end <= signalBar.end), D, createState(), { rules: ZEC, equity: 10.7 }).filter((event) => event.type === "signal");
  const up = signals(hourly(1));
  assert.equal(up.length, 1);
  assert.match(up[0].reasons[0], /1h 大趋势顺着这笔：20 均线 5 根内上行/);
  assert.equal(signals(hourly(-1)).length, 0); // 1h 在跌，5 分钟做多的反转不做
  assert.equal(signals(hourly(0)).length, 0); // 1h 没方向，也不做
  assert.equal(signals([]).length, 0); // 拿不到大周期，宁可不做
  // 关掉过滤，同一个形态就会做
  assert.equal(evaluate(bars, [], { ...D, htfFilter: "off" }, createState(), { rules: ZEC, equity: 10.7 }).filter((event) => event.type === "signal").length, 1);
});

test("趋势参照：按 15m 趋势时看 15 分钟的均线方向；5m 趋势反转不看大周期；选项和参数一一对应", () => {
  const { bars, signalBar } = reversal();
  // 15 分钟 K 线：信号前 6 小时开始，每根按 trend 走
  const quarter = (trend) => Array.from({ length: 46 }, (_, k) => {
    const close = 100 + trend * 0.2 * k;
    return bar(T0 - 6 * H + k * Q, Q, close - trend * 0.1, close + 0.15, close - 0.15, close);
  });
  const D15 = { ...DEFAULT_PARAMS, maxTradesPerDay: 10, session: "24x7", ...TREND_REFS.find((item) => item.id === "15m").params };
  const signals = (ctx, params = D15) => evaluate(bars, ctx.filter((item) => item.end <= signalBar.end), params, createState(), { rules: ZEC, equity: 10.7 }).filter((event) => event.type === "signal");
  const up = signals(quarter(1));
  assert.equal(up.length, 1);
  assert.match(up[0].reasons[0], /15m 大趋势顺着这笔/);
  assert.equal(signals(quarter(-1)).length, 0);
  const D5 = { ...D15, ...TREND_REFS.find((item) => item.id === "5m").params };
  assert.equal(signals([], D5).length, 1);
  assert.equal(trendRefOf(D15), "15m");
  assert.equal(trendRefOf(D5), "5m");
  assert.equal(trendRefOf(DEFAULT_PARAMS), "1h");
});

test("默认风险 1.5%、BNB 抵扣后的费率；止损超过约 3.2% 时，最小下单额 5U 打止损就超过 1.5%，不做", () => {
  assert.equal(DEFAULT_PARAMS.riskPct, 1.5);
  assert.equal(DEFAULT_PARAMS.feeTaker, 0.00045);
  assert.equal(DEFAULT_PARAMS.feeMaker, 0.00018);
  // 止损 3%：最多亏 0.1605U，按止损 + 0.05% 滑点预留算出 0.0175，取 0.017（名义 5.1U，够最小下单额）
  const ok = sizePosition({ entry: 300, stop: 291, equity: 10.7, rules: ZEC }, DEFAULT_PARAMS);
  assert.equal(ok.qty, 0.017);
  assert.ok(ok.worstRisk - ok.notional * 0.00045 * 2 * 0.8 <= 0.1605 + 1e-9);
  assert.match(sizePosition({ entry: 300, stop: 288, equity: 10.7, rules: ZEC }, DEFAULT_PARAMS).skip, /止损太远/);
  assert.equal(DEFAULT_PARAMS.session, "us");
});

test("仓位：按 3% 风险和 2 倍名义上限算，满足最小下单额；做不到就不做并说明原因", () => {
  // 止损 1%：风险允许 0.107，名义上限只允许 0.0713 → 取 0.071
  const near = sizePosition({ entry: 300, stop: 297, equity: 10.7, rules: ZEC }, P);
  assert.equal(near.qty, 0.071);
  assert.ok(near.notional <= 21.4 && near.risk <= 0.321);
  assert.ok(Math.abs(near.margin - near.notional / 5) < 1e-12);
  // 止损 3%：风险允许 0.0356 → 名义 10.7U，满足最小 5U
  const mid = sizePosition({ entry: 300, stop: 291, equity: 10.7, rules: ZEC }, P);
  assert.equal(mid.qty, 0.035);
  // 止损 10%：按风险只能开 3.2U，不到最小下单额 5U；开到 5U 打止损要亏 0.51U，超过 0.321U → 不做
  assert.match(sizePosition({ entry: 300, stop: 270, equity: 10.7, rules: ZEC }, P).skip, /止损太远/);
  // ETH 最小 20U：止损 2% 时开到 20U 就要亏 0.4U 以上 → 不做
  assert.match(sizePosition({ entry: 2400, stop: 2350, equity: 10.7, rules: ETH }, P).skip, /止损太远/);
  // 账户太小、最小下单额超过名义上限
  assert.match(sizePosition({ entry: 2400, stop: 2300, equity: 9, rules: ETH }, { ...P, riskPct: 100 }).skip, /超过了名义上限/);
});

// ── 趋势回调（第一版，留作对照）
const T = { ...P, setup: "trend-pullback", execInterval: "15m" };
const uptrendContext = (count = 60) => Array.from({ length: count }, (_, k) => bar(T0 + k * H, H, 100 + k - 0.3, 100 + k + 0.4, 100 + k - 0.6, 100 + k));

test("趋势回调：大周期趋势判断；信号K 顺势、收在上 1/3、碰过均线；大K 不追", () => {
  assert.equal(contextTrend(uptrendContext(), T).trend, "up");
  const flat = Array.from({ length: 60 }, (_, k) => bar(T0 + k * H, H, 100, 100.5, 99.5, k % 2 ? 100.2 : 99.8));
  assert.equal(contextTrend(flat, T).trend, null);
  const bars = Array.from({ length: 30 }, (_, k) => bar(k * Q, Q, 100, 101, 99, 100));
  const indicators = { ema: bars.map(() => 100), atr: bars.map(() => 2) };
  const up = { trend: "up", reason: "向上" };
  bars[29] = bar(29 * Q, Q, 99.8, 101.2, 99.6, 101.1);
  assert.equal(findSignal(bars, 29, indicators, up, T).direction, "LONG");
  bars[29] = bar(29 * Q, Q, 99.8, 101.2, 99.6, 100.0);
  assert.equal(findSignal(bars, 29, indicators, up, T), null);
  bars[29] = bar(29 * Q, Q, 99.8, 112, 99.6, 111.9);
  assert.equal(findSignal(bars, 29, indicators, up, T), null);
});

const pullback = (after) => {
  const ctx = uptrendContext();
  const start = T0 + 40 * H;
  const bars = [];
  let price = 140;
  for (let k = 0; k < 40; k += 1) { bars.push(bar(start + k * Q, Q, price, price + 0.5, price - 0.3, price + 0.3)); price += 0.3; }
  for (let k = 0; k < 3; k += 1) { bars.push(bar(start + bars.length * Q, Q, price, price + 0.1, price - 1.2, price - 1)); price -= 1; }
  bars.push(bar(start + bars.length * Q, Q, price - 0.2, price + 1, price - 0.4, price + 0.95));
  const signalBar = bars.at(-1);
  for (const make of after(signalBar)) bars.push(make(start + bars.length * Q));
  return { bars, ctx: ctx.filter((item) => item.end <= bars.at(-1).end), signalBar };
};

test("执行规则：没有触发就作废；同一根里碰到止损和止盈按止损算", () => {
  const noFollow = pullback((s) => [(t) => bar(t, Q, s.close, s.high - 0.1, s.close - 0.3, s.close - 0.2), (t) => bar(t, Q, s.close - 0.2, s.high - 0.1, s.close - 0.4, s.close - 0.3)]);
  const events = evaluate(noFollow.bars, noFollow.ctx, T, createState());
  assert.equal(events[0].time, noFollow.signalBar.end);
  assert.equal(events.find((event) => event.type === "cancel")?.reason, "2 根内没有触发，作废");
  assert.ok(!events.some((event) => event.type === "entry"));
  const whipsaw = pullback((s) => [(t) => bar(t, Q, s.close, s.high + 8, s.low - 2, s.close)]);
  const exit = evaluate(whipsaw.bars, whipsaw.ctx, T, createState()).find((event) => event.type === "exit");
  assert.equal(exit.reason, "止损");
  assert.ok(exit.r < -1);
});

test("分批喂 K 线（模拟盘每次只拿最近一段）和一次喂完结果一样", () => {
  const { bars } = reversal((s) => [[s.close, s.high + 0.3, s.close - 0.1, s.high + 0.2], [s.high + 0.2, 104, s.high + 0.1, 103.8]]);
  const env = { rules: ZEC, equity: 10.7 };
  const whole = evaluate(bars, [], P, createState(), env).map((event) => event.type);
  const state = createState();
  const parts = [];
  for (let end = 40; end <= bars.length; end += 1) parts.push(...evaluate(bars.slice(0, end), [], P, state, env).map((event) => event.type));
  assert.deepEqual(parts, whole);
});

test("账户护栏：按「再打一次止损」预估——当天 6.5%、本周 12.5%、做满笔数、冷静期；回撤到熔断线就全部停下", () => {
  const { bars } = reversal();
  // 先把信号K 之前的 K 线走完（日期、周都对上），再改账户状态，只处理最后一根（信号K）
  const run = (overrides, params = P) => {
    const state = createState();
    const account = createAccount(10.7);
    evaluate(bars.slice(0, -1), [], params, state, { rules: ZEC, account });
    Object.assign(account, overrides);
    return evaluate(bars, [], params, state, { rules: ZEC, account }).map((event) => [event.type, event.reason]);
  };
  assert.deepEqual(run({}).map(([type]) => type), ["signal"]);
  // 这笔打止损约亏 3%：今天已亏 3.5%，加起来超过 6%
  assert.deepEqual(run({ dayLossPct: 3.5 }), [["blocked", "今天已经亏了 3.5%，再打止损就超过当天上限 6.5%"]]);
  assert.deepEqual(run({ dayLossPct: 2.9 }).map(([type]) => type), ["signal"]);
  assert.deepEqual(run({ weekLossPct: 9.5 }), [["blocked", "本周已经亏了 9.5%，再打止损就超过本周上限 12.5%"]]);
  assert.deepEqual(run({ tradesToday: 3 }, { ...P, maxTradesPerDay: 3 }), [["blocked", "今天已经做了 3 笔，到上限了"]]);
  assert.deepEqual(run({ cooldownUntil: bars.at(-1).end + 600 }), [["blocked", "上一笔亏损后的冷静期，还剩 10 分钟"]]);
  // 从 10.9 回撤到 9.5（12.8%），再亏 3% 就过了 15%：熔断
  const halted = run({ equity: 9.5, peak: 10.9 });
  assert.equal(halted[0][0], "halt");
  assert.equal(halted[1][0], "blocked");
});

test("整个账户一起跑：多个标的同时出信号，也只按账户的笔数和总风险来；余额变了仓位跟着变", () => {
  const { bars } = reversal((s) => [[s.close, s.high + 0.3, s.close - 0.1, s.high + 0.2], [s.high + 0.2, s.high + 0.25, 97, 97.5]]);
  const lane = (symbol) => ({ symbol, bars, ctxBars: [], rules: ZEC });
  // 每天最多 1 笔：两个标的同一刻出信号，只挂第一个
  const one = simulatePortfolio([lane("A"), lane("B")], { ...P, maxTradesPerDay: 1 }, { equity: 10.7 });
  assert.equal(one.lanes[0].events.filter((event) => event.type === "signal").length, 1);
  assert.equal(one.lanes[1].events.find((event) => event.type === "blocked").reason, "今天已经做了 0 笔、挂着 1 笔，到上限了");
  // 不限笔数：两笔各约 3.1%（含手续费），一起打止损约 6.2%，没超过当天 6.5%；第三个标的就不能再挂
  const three = simulatePortfolio([lane("A"), lane("B"), lane("C")], P, { equity: 10.7 });
  const signals = three.lanes.map((item) => item.events.filter((event) => event.type === "signal").length);
  assert.deepEqual(signals, [1, 1, 0]);
  assert.match(three.lanes[2].events.find((event) => event.type === "blocked").reason, /加上手里的单子/);
  // 两笔都打了止损：账户少了约 6%，每笔不含手续费的亏损都不超过当时余额的 3%
  const exits = three.lanes.flatMap((item) => item.events.filter((event) => event.type === "exit"));
  assert.equal(exits.length, 2);
  for (const exit of exits) assert.ok(-(exit.pnl + exit.fees) <= 10.7 * 0.03 + 1e-9);
  assert.ok(three.account.equity < 10.7 * 0.95 && three.account.equity > 10.7 * 0.93, `equity=${three.account.equity}`);
});

test("成绩：R 和 U 都给，含打平胜率", () => {
  const summary = summarizeTrades([{ r: 2, pnl: 0.6, fees: 0.01 }, { r: -1, pnl: -0.3, fees: 0.01 }, { r: -1, pnl: -0.3, fees: 0.01 }, { r: 1.95, pnl: 0.58, fees: 0.01 }]);
  assert.equal(summary.count, 4);
  assert.equal(summary.winRate, 0.5);
  assert.equal(summary.maxDrawdownR, -2);
  assert.ok(Math.abs(summary.pnl - 0.58) < 1e-9);
  assert.ok(Math.abs(summary.maxDrawdownU + 0.6) < 1e-9);
  assert.ok(Math.abs(summary.breakevenWinRate - 1 / 2.975) < 1e-9);
});
