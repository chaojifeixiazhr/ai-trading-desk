// 2026-11-29 第一批日线策略测试：strong-bar 200 日均线开关、rsi2-dip 形态、maxOpenRiskPct 护栏（全部离线手造K线）
import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_PARAMS,
  SETUPS,
  TREND_PRESETS,
  atrSeries,
  createAccount,
  createState,
  evaluate,
  rsiSeries,
  simulatePortfolio,
  smaSeries,
  withPerpExecution,
} from "../server/auto/strategy.mjs";
import { openDatabase } from "../server/db.mjs";
import { createAutoTrader } from "../server/auto/engine.mjs";

const D1 = 86400;
const H4 = 14400;
const H1 = 3600;
const T0 = Date.UTC(2024, 0, 1) / 1000;

const FREE = {
  feeTaker: 0,
  feeMaker: 0,
  feeTakerTradfi: 0,
  feeMakerTradfi: 0,
  rebate: 0,
  slipMarket: 0,
  slipStop: 0,
  fundingPer8h: 0,
  slippageReserve: 0,
  equity: 1000,
};

const mkBar = (start, step, open, high, low, close, volume = 100) => ({
  start,
  end: start + step,
  open,
  high,
  low,
  close,
  volume,
});

const dailyFromCloses = (closes, { t0 = T0, spread = 0.005, volume = 100 } = {}) =>
  closes.map((close, i) => {
    const open = i ? closes[i - 1] : close;
    const hi = Math.max(open, close) * (1 + spread);
    const lo = Math.min(open, close) * (1 - spread);
    return mkBar(t0 + i * D1, D1, open, hi, lo, close, volume);
  });

// ── 默认值与预设校验 ──

test("新参数默认值全部向后兼容，新增预设与形态登记正确", () => {
  assert.equal(DEFAULT_PARAMS.strongRegime, "off");
  assert.equal(DEFAULT_PARAMS.maxOpenRiskPct, 0);
  assert.equal(DEFAULT_PARAMS.rsiPeriod, 2);
  assert.equal(DEFAULT_PARAMS.rsiEntry, 10);
  assert.equal(DEFAULT_PARAMS.rsiExit, "prevHigh");
  assert.equal(DEFAULT_PARAMS.rsiExitSma, 5);
  assert.equal(DEFAULT_PARAMS.rsiMaxBars, 7);

  const setup = SETUPS.find((item) => item.id === "rsi2-dip");
  assert.ok(setup && setup.ready && setup.summary.includes("RSI(2)"));

  // 老预设不能被改动
  const oldStrong = TREND_PRESETS.find((item) => item.id === "strong-bar-1d");
  assert.ok(oldStrong);
  assert.equal(oldStrong.params.strongRegime, undefined);

  const smaPreset = TREND_PRESETS.find((item) => item.id === "strong-bar-1d-sma");
  assert.ok(smaPreset);
  assert.equal(smaPreset.label, "日线放量大K · 收在 200 日均线上");
  assert.deepEqual(smaPreset.params, { ...oldStrong.params, strongRegime: "sma" });

  const rsiPreset = TREND_PRESETS.find((item) => item.id === "rsi2-dip-us");
  assert.ok(rsiPreset);
  assert.equal(rsiPreset.label, "美股龙头 · 上升趋势 RSI(2) 超跌反弹");
  assert.equal(rsiPreset.symbols.length, 18);
  assert.equal(rsiPreset.params.setup, "rsi2-dip");
  assert.equal(rsiPreset.params.barSource, "stock");
  assert.equal(rsiPreset.params.execInterval, "1D");
  assert.equal(rsiPreset.params.session, "24x7");
  assert.equal(rsiPreset.params.riskPct, 1);
  assert.equal(rsiPreset.params.maxNotionalMult, 0.2);
  assert.equal(rsiPreset.params.maxOpenRiskPct, 5);
  assert.equal(rsiPreset.params.stopAtr, 4);
  assert.equal(rsiPreset.params.atrPeriod, 20);
  assert.equal(rsiPreset.params.feeTakerTradfi, 0.00036);
  assert.equal(rsiPreset.params.feeMakerTradfi, 0);
  assert.equal(rsiPreset.params.rebate, 0.18);
  assert.equal(rsiPreset.params.slipMarket, 0.0002);
  assert.equal(rsiPreset.params.slipStop, 0.0005);
  assert.equal(rsiPreset.params.fundingPer8h, 0.0001);
});

// ── ① strong-bar 加 200 日均线开关 ──

const STRONG_BASE = {
  ...DEFAULT_PARAMS,
  ...TREND_PRESETS.find((item) => item.id === "strong-bar-1d").params,
  ...FREE,
};

// 造一段K 线：包含 3 次放量大K 信号：
// (1) 第 30 根（不够 200 根）；(2) 第 230 根（大跌后反弹，收在 200 日均线下方）；(3) 第 350 根（稳步上涨后，收在 200 日均线上方）
const makeStrongBarSeries = (step = D1) => {
  const bars = [];
  const push = (open, high, low, close, volume = 100) => {
    const start = bars.length ? bars.at(-1).end : T0;
    bars.push(mkBar(start, step, open, high, low, close, volume));
  };
  // 0..29：平盘小波动（约 200，日振幅 0.5%），第 30 根放量大涨
  for (let i = 0; i < 30; i += 1) {
    const c = 200 + (i % 2 ? 0.5 : -0.5);
    push(200, c + 0.5, c - 0.5, c, 100);
  }
  // idx 30：放量大K（涨幅 ~8%，量 5 倍，收在最高点）
  push(200, 216.5, 199.5, 216, 500);
  // 31：立刻跌破最低价平仓
  push(216, 216, 195, 196, 100);
  // 32..229：一路跌到 100 并低位横盘（此时 SMA200 远高于 108）
  for (let i = 32; i < 230; i += 1) {
    const base = i < 160 ? 196 - ((i - 31) / 129) * 96 : 100 + (i % 2 ? 0.3 : -0.3);
    push(base, base + 0.4, base - 0.4, base, 100);
  }
  // idx 230：均线下方出现放量大K（100 → 108，量 5 倍，收在最高附近），但 SMA200 > 120
  push(100, 108.2, 99.8, 108, 500);
  // 231：跌破最低价平仓
  push(108, 108, 98, 99, 100);
  // 232..349：稳步拉升到 260 并小幅震荡（此时 SMA200 远低于 260）
  for (let i = 232; i < 350; i += 1) {
    const base = i < 320 ? 100 + ((i - 231) / 89) * 160 : 260 + (i % 2 ? 0.6 : -0.6);
    push(base, base + 0.8, base - 0.8, base, 100);
  }
  // idx 350：均线上方出现放量大K（260 → 286，量 5 倍，收在最高）
  push(260, 286.5, 259.5, 286, 500);
  // 351..353：小涨后跌破信号K 最低价 259.5 平仓
  push(286, 290, 280, 288, 100);
  push(288, 289, 255, 258, 100);
  return bars;
};

test("strong-bar · strongRegime 关（或未传）时，逐笔和事件与原逻辑完全一致", () => {
  const bars = makeStrongBarSeries(D1);
  const withoutField = { ...STRONG_BASE };
  delete withoutField.strongRegime;
  const evDefault = evaluate(bars, [], withoutField, createState(), { equity: 1000 });
  const evOff = evaluate(bars, [], { ...STRONG_BASE, strongRegime: "off" }, createState(), { equity: 1000 });
  assert.deepEqual(evOff, evDefault);
  const entries = evOff.filter((e) => e.type === "entry");
  assert.equal(entries.length, 3, "开关关闭时 3 处放量大K 都应该进场");
});

test("strong-bar · strongRegime = sma：K 线不够和均线下方的信号都发 filtered 挡掉，均线上方正常进场", () => {
  const bars = makeStrongBarSeries(D1);
  const sma200 = smaSeries(bars.map((b) => b.close), 200);
  assert.equal(sma200[30], null);
  assert.ok(bars[230].close < sma200[230], "第 230 根应在 200 日均线下方");
  assert.ok(bars[350].close > sma200[350], "第 350 根应在 200 日均线上方");

  const events = evaluate(bars, [], { ...STRONG_BASE, strongRegime: "sma" }, createState(), { equity: 1000 });
  const entries = events.filter((e) => e.type === "entry");
  const filtered = events.filter((e) => e.type === "filtered");
  const signals = events.filter((e) => e.type === "signal");
  const exits = events.filter((e) => e.type === "exit");

  assert.equal(entries.length, 1, "只应在 200 日均线上方的第 350 根进场");
  assert.equal(entries[0].time, bars[350].end);
  assert.equal(entries[0].entry, 286);
  assert.ok(signals[0].reasons.some((r) => r.includes("200 日均线上方") && r.includes("286")), "进场理由要带均线方向和数值");
  assert.equal(exits.length, 1);
  assert.match(exits[0].reason, /收盘跌破信号K 最低价/);

  // 第 30 根：K 线不够
  const fEarly = filtered.find((e) => e.time === bars[30].end);
  assert.ok(fEarly, "K 线不够时必须发 filtered");
  assert.match(fEarly.reason, /不够 200 根/);

  // 第 230 根：在 200 日均线下方，理由要写出收盘价和均线数值
  const fBelow = filtered.find((e) => e.time === bars[230].end);
  assert.ok(fBelow, "均线下方的信号必须发 filtered");
  assert.match(fBelow.reason, /200 日均线下方/);
  assert.ok(fBelow.reason.includes("108"), "filtered 理由应包含收盘价数值");
  assert.ok(fBelow.reason.includes(String(Number(sma200[230].toPrecision(6)))), "filtered 理由应包含均线数值");
});

test("strong-bar · strongRegime = sma 在非日线周期发 filtered 并给出明确理由", () => {
  const bars = makeStrongBarSeries(H4);
  const events = evaluate(bars, [], { ...STRONG_BASE, execInterval: "4h", strongRegime: "sma" }, createState(), { equity: 1000 });
  const entries = events.filter((e) => e.type === "entry");
  const filtered = events.filter((e) => e.type === "filtered");
  assert.equal(entries.length, 0);
  assert.ok(filtered.length >= 1);
  assert.ok(filtered.every((e) => e.reason === "200 日均线开关只支持日线"));
});

// ── ② 新形态 rsi2-dip：Wilder RSI、趋势过滤、三种离场、盘中保命止损 ──

test("rsiSeries · 与手算 Wilder RSI(2) 数值逐根精确一致", () => {
  // 手算 closes = [100, 102, 100, 99, 98, 96], period = 2:
  // i=0,1: null
  // i=2: diffs=[+2, -2] → avgGain=1, avgLoss=1 → RSI=50
  // i=3: diff=-1 → avgGain=(1*1+0)/2=0.5, avgLoss=(1*1+1)/2=1 → RS=0.5 → RSI=100/3
  // i=4: diff=-1 → avgGain=0.25, avgLoss=1 → RS=0.25 → RSI=20
  // i=5: diff=-2 → avgGain=0.125, avgLoss=1.5 → RS=1/12 → RSI=100/13
  const rsi = rsiSeries([100, 102, 100, 99, 98, 96], 2);
  assert.equal(rsi[0], null);
  assert.equal(rsi[1], null);
  assert.ok(Math.abs(rsi[2] - 50) < 1e-12);
  assert.ok(Math.abs(rsi[3] - 100 / 3) < 1e-12);
  assert.ok(Math.abs(rsi[4] - 20) < 1e-12);
  assert.ok(Math.abs(rsi[5] - 100 / 13) < 1e-12);

  // 边界情况：全平 / 全涨 / 全跌
  assert.equal(rsiSeries([100, 100, 100], 2)[2], 50);
  assert.equal(rsiSeries([100, 101, 102], 2)[2], 100);
  assert.equal(rsiSeries([100, 99, 98], 2)[2], 0);
});

const RSI_BASE = {
  ...DEFAULT_PARAMS,
  ...TREND_PRESETS.find((item) => item.id === "rsi2-dip-us").params,
  ...FREE,
  barSource: "perp",
  maxNotionalMult: 5,
  maxOpenRiskPct: 0,
  dailyLossPct: 30,
  weeklyLossPct: 50,
  maxDrawdownPct: 60,
};

// 构造 210 根平稳上升的日线（100 → 200），末尾先小跌 1 根（RSI 仍 > 10），再大跌 1 根把 RSI(2) 首次打到 < 10 且收盘仍在 SMA200 上方
const uptrendWithDip = () => {
  const closes = [];
  for (let i = 0; i < 210; i += 1) closes.push(100 + (i / 209) * 100);
  // 210: 200 → 199.5（RSI ≈ 49，不触发）；211: 199.5 → 193（RSI ≈ 3.4 < 10，首次触发，且 193 > SMA200 ≈ 152）
  closes.push(199.5, 193);
  const bars = dailyFromCloses(closes, { spread: 0.002 });
  const rsi = rsiSeries(bars.map((b) => b.close), 2);
  const sma = smaSeries(bars.map((b) => b.close), 200);
  const dipIdx = bars.length - 1;
  for (let k = 199; k < dipIdx; k += 1) assert.ok(rsi[k] >= 10, `预期 dipIdx 之前不触发，k=${k} RSI=${rsi[k]}`);
  assert.ok(rsi[dipIdx] < 10, `预期 dipIdx RSI < 10，实际 ${rsi[dipIdx]}`);
  assert.ok(bars[dipIdx].close > sma[dipIdx], "dipIdx 收盘应在 200 日均线上方");
  return { bars, dipIdx };
};

test("rsi2-dip · 均线下方或K 线不够时不进场，发 filtered", () => {
  // 一路下跌（200 → 100），末尾再连跌 3 根把 RSI(2) 打到 < 10
  const closes = [];
  for (let i = 0; i < 210; i += 1) closes.push(200 - (i / 209) * 100);
  closes.push(98, 95, 91);
  const bars = dailyFromCloses(closes, { spread: 0.002 });
  const events = evaluate(bars, [], RSI_BASE, createState(), { equity: 1000 });
  assert.equal(events.filter((e) => e.type === "entry").length, 0, "均线下方绝不进场");
  const filtered = events.filter((e) => e.type === "filtered");
  assert.ok(filtered.some((e) => e.reason.includes("不够 200 根")), "前 200 根内 RSI 超跌应提示K 线不够");
  assert.ok(filtered.some((e) => e.reason.includes("200 日均线下方")), "均线下方 RSI 超跌应提示均线下方");
});

test("rsi2-dip · 离场方式 1：rsiExit = prevHigh（收盘越过前一根最高价）", () => {
  const { bars, dipIdx } = uptrendWithDip();
  const prev = bars[dipIdx]; // close = 193, high ≈ 199.899
  // 第 1 根持有：没越过前一根高点 199.899
  bars.push(mkBar(bars.at(-1).end, D1, 193, 195, 192, 194));
  // 第 2 根持有：收盘 196 > 前一根最高价 195 → 触发离场
  bars.push(mkBar(bars.at(-1).end, D1, 194, 197, 193.5, 196));

  const events = evaluate(bars, [], { ...RSI_BASE, rsiExit: "prevHigh" }, createState(), { equity: 1000 });
  const entries = events.filter((e) => e.type === "entry");
  const exits = events.filter((e) => e.type === "exit");
  assert.equal(entries.length, 1);
  assert.equal(entries[0].entry, prev.close);
  assert.equal(exits.length, 1);
  assert.equal(exits[0].time, bars.at(-1).end);
  assert.equal(exits[0].exit, 196);
  assert.match(exits[0].reason, /收盘越过前一根最高价/);
});

test("rsi2-dip · 离场方式 2：rsiExit = sma（收盘站上 5 日均线）", () => {
  const { bars } = uptrendWithDip();
  // 进场在 bars[211] (close=193)，前 5 根收盘 [199.04, 199.52, 200, 199.5, 193]
  // 第 1 根持有（212）：close=194，SMA5 ≈ 197.2，不走
  bars.push(mkBar(bars.at(-1).end, D1, 193, 194.5, 192.5, 194));
  // 第 2 根持有（213）：close=195 > 前一根最高价 194.5（prevHigh 会走，但 SMA5 ≈ 196.3，sma 模式还不走！）
  bars.push(mkBar(bars.at(-1).end, D1, 194, 195.5, 193.5, 195));
  // 第 3 根持有（214）：close=198 > SMA5 ≈ 195.9 → 触发离场！
  bars.push(mkBar(bars.at(-1).end, D1, 195, 199, 194.5, 198));

  const events = evaluate(bars, [], { ...RSI_BASE, rsiExit: "sma", rsiExitSma: 5 }, createState(), { equity: 1000 });
  const exits = events.filter((e) => e.type === "exit");
  assert.equal(exits.length, 1);
  assert.equal(exits[0].time, bars.at(-1).end, "前一根虽过前高但未站上 5 日均线，应在最后一根才走");
  assert.equal(exits[0].exit, 198);
  assert.match(exits[0].reason, /收盘站上 5 日均线/);
});

test("rsi2-dip · 离场方式 3：拿满 rsiMaxBars（7 根）按收盘价走", () => {
  const { bars } = uptrendWithDip();
  // 进场后连来 7 根小阴线横盘（每天收盘都低于前一根最高价，且远在 4×ATR 止损上方）
  let c = 193;
  for (let k = 0; k < 7; k += 1) {
    const nextClose = c - 0.1;
    bars.push(mkBar(bars.at(-1).end, D1, c, c + 1.5, nextClose - 0.2, nextClose));
    c = nextClose;
  }
  const events = evaluate(bars, [], { ...RSI_BASE, rsiExit: "prevHigh", rsiMaxBars: 7 }, createState(), { equity: 1000 });
  const entries = events.filter((e) => e.type === "entry");
  const exits = events.filter((e) => e.type === "exit");
  assert.equal(entries.length, 1);
  assert.equal(exits.length, 1);
  assert.equal(exits[0].time, bars.at(-1).end);
  assert.equal(exits[0].reason, "拿满 7 根");
  assert.equal(exits[0].exit, bars.at(-1).close);
});

test("rsi2-dip · 盘中刺穿 4×ATR 保命止损按止损价走，跳空低开按开盘价走", () => {
  // 场景 A：盘中刺穿（open > stop, low <= stop, close > stop）
  const { bars: barsA, dipIdx } = uptrendWithDip();
  const atr = atrSeries(barsA, 20)[dipIdx];
  const expectedStop = barsA[dipIdx].close - 4 * atr;
  barsA.push(mkBar(barsA.at(-1).end, D1, expectedStop + 2, expectedStop + 5, expectedStop - 1, expectedStop + 4));

  const evA = evaluate(barsA, [], RSI_BASE, createState(), { equity: 1000 });
  const exitA = evA.find((e) => e.type === "exit");
  assert.ok(exitA);
  assert.equal(exitA.reason, "保命止损");
  assert.ok(Math.abs(exitA.exit - expectedStop) < 1e-9, `应按止损价 ${expectedStop} 成交，实际 ${exitA.exit}`);
  assert.ok(Math.abs(exitA.r + 1) < 1e-9, "无滑点无手续费打到止损应正好 -1R");

  // 场景 B：跳空低开在止损下方（open < stop）→ 按开盘价走
  const { bars: barsB } = uptrendWithDip();
  const gapOpen = expectedStop - 3;
  barsB.push(mkBar(barsB.at(-1).end, D1, gapOpen, gapOpen + 1, gapOpen - 1, gapOpen + 0.5));
  const evB = evaluate(barsB, [], RSI_BASE, createState(), { equity: 1000 });
  const exitB = evB.find((e) => e.type === "exit");
  assert.ok(exitB);
  assert.equal(exitB.reason, "保命止损");
  assert.ok(Math.abs(exitB.exit - gapOpen) < 1e-9, "跳空越过止损应按开盘价成交");
});

test("rsi2-dip · 配合 withPerpExecution（stock 模式）按 fill 成交、按小时线 path 检查盘中止损，且分段喂K 与整段一致", () => {
  const { bars, dipIdx } = uptrendWithDip();
  const atr = atrSeries(bars, 20)[dipIdx];
  // 下一根日线本身收盘反弹，但在 7×24 小时线 path 的第 3 个小时刺穿保命止损
  const nextStart = bars.at(-1).end;
  bars.push(mkBar(nextStart, D1, 194, 198, 193, 197));

  const perpFill = 193.5;
  const expectedStop = perpFill - 4 * atr;
  // 为进场日和次日构造合约小时线
  const hourly = [];
  const startH = bars[dipIdx - 1].end;
  const endH = bars[dipIdx + 1].end;
  for (let t = startH; t < endH; t += H1) {
    const isEntryEnd = t + H1 === bars[dipIdx].end;
    const isHitHour = t === nextStart + 2 * H1;
    const o = isEntryEnd ? perpFill : 194;
    const l = isHitHour ? expectedStop - 0.5 : 193.5;
    const c = isEntryEnd ? perpFill : 194.5;
    hourly.push(mkBar(t, H1, o, 195, l, c));
  }
  const merged = withPerpExecution(bars, hourly);
  assert.equal(merged[dipIdx].fill, perpFill);
  assert.ok(merged[dipIdx + 1].path.length > 0);

  const whole = evaluate(merged, [], RSI_BASE, createState(), { equity: 1000 });
  const entry = whole.find((e) => e.type === "entry");
  const exit = whole.find((e) => e.type === "exit");
  assert.equal(entry.entry, perpFill, "stock 模式应按合约 08:00 价格 fill 成交");
  assert.equal(exit.reason, "保命止损");
  assert.ok(Math.abs(exit.exit - expectedStop) < 1e-9);
  assert.equal(exit.trade.exitTime, nextStart + 3 * H1, "止损时间应记录为触发那根小时线的收盘时间");

  // 逐根喂K + JSON 序列化状态存取，结果必须与一次跑完完全一致
  let state = createState();
  const account = createAccount(1000);
  const incremental = [];
  for (let n = 1; n <= merged.length; n += 1) {
    incremental.push(...evaluate(merged.slice(0, n), [], RSI_BASE, state, { account }));
    state = JSON.parse(JSON.stringify(state));
  }
  assert.deepEqual(incremental, whole);
});

// ── 通用护栏 maxOpenRiskPct ──

test("maxOpenRiskPct · 同时开 6 只标的（每只 1% 风险）：上限 5% 挡住第 6 只，默认 0 时 6 只全开", () => {
  const { bars } = uptrendWithDip();
  const symbols = ["SYM1USDT", "SYM2USDT", "SYM3USDT", "SYM4USDT", "SYM5USDT", "SYM6USDT"];
  const series = symbols.map((symbol) => ({ symbol, bars }));

  // 护栏打开：maxOpenRiskPct = 5，每笔 riskPct = 1（无费无滑点，每笔占正好 1% 风险）
  const capped = simulatePortfolio(series, { ...RSI_BASE, riskPct: 1, maxOpenRiskPct: 5, maxTradesPerDay: 20 }, { equity: 1000 });
  const cappedEntries = capped.lanes.flatMap((lane) => lane.events.filter((e) => e.type === "entry").map((e) => ({ symbol: lane.symbol, ...e })));
  const cappedBlocked = capped.lanes.flatMap((lane) => lane.events.filter((e) => e.type === "blocked").map((e) => ({ symbol: lane.symbol, ...e })));
  assert.equal(cappedEntries.length, 5, "前 5 只应正常开仓");
  assert.equal(cappedBlocked.length, 1, "第 6 只应被护栏挡住");
  assert.equal(cappedBlocked[0].symbol, "SYM6USDT");
  assert.match(cappedBlocked[0].reason, /超过同时持仓风险上限 5%/);
  assert.ok(Math.abs(capped.account.openRiskPct - 5) < 1e-9);

  // 默认 maxOpenRiskPct = 0（不限）：6 只全开，老策略行为不变
  const unlimited = simulatePortfolio(series, { ...RSI_BASE, riskPct: 1, maxOpenRiskPct: 0, maxTradesPerDay: 20 }, { equity: 1000 });
  const unlEntries = unlimited.lanes.flatMap((lane) => lane.events.filter((e) => e.type === "entry"));
  const unlBlocked = unlimited.lanes.flatMap((lane) => lane.events.filter((e) => e.type === "blocked"));
  assert.equal(unlEntries.length, 6, "maxOpenRiskPct = 0 时不应限制同时持仓风险");
  assert.equal(unlBlocked.length, 0);
});

// ── 引擎参数校验、预设建策略、回测预热 ──

test("engine · 新预设建策略、参数校验、以及离线回测 200 日均线预热长度", async () => {
  const db = openDatabase(":memory:");
  db.prepare("insert into meta (key, value) values ('auto.enabled', 'false')").run();
  const rsiPreset = TREND_PRESETS.find((item) => item.id === "rsi2-dip-us");
  const ins = db.prepare("insert or ignore into bot_universe (symbol, name, kind, note, added_at) values (?, ?, ?, '', 0)");
  ins.run("BTCUSDT", "BTC", "加密");
  for (const s of rsiPreset.symbols) ins.run(s, s.replace(/USDT$/, ""), "美股");

  // 写入缓存规则（离线模式只读库，不联网）
  const rules = {
    BTCUSDT: { tickSize: "0.1", stepSize: "0.001", minQty: "0.001", minNotional: 5, status: "TRADING", kind: "crypto", underlying: "COIN", base: "BTC", perpetual: true, quote: "USDT" },
    SPYUSDT: { tickSize: "0.01", stepSize: "0.01", minQty: "0.01", minNotional: 5, status: "TRADING", kind: "tradfi", underlying: "EQUITY", base: "SPY", perpetual: true, quote: "USDT" },
  };
  db.prepare("insert or replace into meta (key, value) values ('binance.symbolRules', ?)").run(JSON.stringify({ at: Date.now(), version: 2, rules }));

  // 造本地离线K 线存储，记录 engine 请求的预热起点 from
  const requested = [];
  const nowSec = Math.floor(Date.now() / 1000);
  const startSec = nowSec - 450 * D1;
  const cryptoBars = [];
  const stockBars = [];
  for (let i = 0; i < 450; i += 1) {
    const start = startSec + i * D1;
    const base = 100 + i * 0.3;
    cryptoBars.push(mkBar(start, D1, base, base + 1, base - 1, base + 0.2, 100));
    // 美股按每周 5 天模拟交易日（跳过第 5、6 天）
    if (i % 7 < 5) stockBars.push(mkBar(start, D1, base, base + 1, base - 1, base + 0.2, 100));
  }
  const fakeCandles = {
    range(market, symbol, interval, from, to) {
      requested.push({ market, symbol, interval, from, to });
      const src = market === "us" ? stockBars : interval === "1h" ? [] : cryptoBars;
      return src.filter((b) => b.start >= from && b.start <= to);
    },
  };

  const auto = createAutoTrader(db, fakeCandles, { offline: true });

  // 1. 新建两条预设策略都应通过参数校验
  const strongId = auto.createStrategy({ kind: "trend", preset: "strong-bar-1d-sma", symbols: ["BTCUSDT"] });
  const rsiId = auto.createStrategy({ kind: "trend", preset: "rsi2-dip-us" });
  const all = auto.status().strategies;
  const sStrong = all.find((x) => x.id === strongId);
  const sRsi = all.find((x) => x.id === rsiId);
  assert.equal(sStrong.params.strongRegime, "sma");
  assert.equal(sRsi.params.setup, "rsi2-dip");
  assert.equal(sRsi.params.maxNotionalMult, 0.2);
  assert.equal(sRsi.params.maxOpenRiskPct, 5);
  assert.equal(sRsi.symbols.length, 18, "rsi2-dip-us 应自带 18 只美股标的");

  // 2. 非法参数值应报错
  assert.throws(() => auto.createStrategy({ kind: "trend", preset: "strong-bar-1d", symbols: ["BTCUSDT"], params: { strongRegime: "ema" } }), /strongRegime/);
  assert.throws(() => auto.createStrategy({ kind: "trend", preset: "rsi2-dip-us", symbols: ["SPYUSDT"], params: { rsiExit: "bogus" } }), /rsiExit/);
  assert.throws(() => auto.createStrategy({ kind: "trend", preset: "rsi2-dip-us", symbols: ["SPYUSDT"], params: { rsiPeriod: 1 } }), /rsiPeriod/);
  assert.throws(() => auto.createStrategy({ kind: "trend", preset: "rsi2-dip-us", symbols: ["SPYUSDT"], params: { maxOpenRiskPct: -1 } }), /maxOpenRiskPct/);

  // 3. 回测预热：strong-bar + sma 至少提前 220 天；rsi2-dip + stock 按 1.5 倍至少提前 330 自然日
  const days = 60;
  await auto.computeBacktest("strategy", strongId, days);
  const reqStrong = requested.find((r) => r.market === "binance" && r.symbol === "BTCUSDT" && r.interval === "1D");
  assert.ok(reqStrong);
  assert.ok((reqStrong.to - reqStrong.from) / D1 >= days + 220 - 1, `strong-bar+sma 预热应 ≥ 220 天，实际 ${(reqStrong.to - reqStrong.from) / D1 - days}`);

  // 单用 SPYUSDT 测 rsi2-dip-us 的美股 1.5 倍预热
  const rsiOneId = auto.createStrategy({ kind: "trend", preset: "rsi2-dip-us", symbols: ["SPYUSDT"] });
  await auto.computeBacktest("strategy", rsiOneId, days);
  const reqStock = requested.find((r) => r.market === "us" && r.symbol === "SPY" && r.interval === "1D");
  assert.ok(reqStock);
  assert.ok((reqStock.to - reqStock.from) / D1 >= days + 330 - 1, `rsi2-dip stock 预热应按 1.5 倍 ≥ 330 自然日，实际 ${(reqStock.to - reqStock.from) / D1 - days}`);
});
