import assert from "node:assert/strict";
import test from "node:test";
import { entryContext, excursion } from "../server/domain/analysis.mjs";
import { detectFlags } from "../server/domain/flags.mjs";
import { costByTag, effectiveTags, slices, summarize } from "../server/domain/stats.mjs";

const T0 = Date.parse("2026-10-12T02:00:00Z"); // 北京时间 10:00
const round = (index, overrides = {}) => ({
  id: `r${index}`, market: "binance", symbol: "ZECUSDT", name: "ZEC", direction: "LONG", currency: "USDT",
  entryTime: T0 + index * 3600_000, exitTime: T0 + index * 3600_000 + 30 * 60_000, holdingMs: 30 * 60_000,
  entryPrice: 100, exitPrice: 101, entryNotional: 100, gross: 1, fees: 0.05, rebates: 0, net: 0.95, movePct: 1,
  averagedDown: 0, liquidated: false, ...overrides,
});
const bar = (start, step, high, low, close = (high + low) / 2) => ({ start, end: start + step, open: close, high, low, close, volume: 1 });

test("MAE / MFE：多头取持仓期间最低点和最高点，捕获率只对盈利单有意义", () => {
  const r = round(0, { entryTime: 60_000, exitTime: 239_000, entryPrice: 100, exitPrice: 105, movePct: 5 });
  const candles = [bar(0, 60, 130, 70), bar(60, 60, 104, 97), bar(120, 60, 108, 99), bar(180, 60, 106, 101), bar(240, 60, 200, 10)];
  const result = excursion(r, candles);
  assert.equal(result.maePct, 3);
  assert.equal(result.mfePct, 8);
  assert.equal(result.capture, 5 / 8);
  assert.equal(result.bars, 3);
});

test("入场环境：15 分钟 EMA20 趋势、距均线几个 ATR、在当日区间的位置", () => {
  const start = Date.parse("2026-10-12T00:00:00Z") / 1000;
  const candles = Array.from({ length: 40 }, (_, i) => bar(start + i * 900, 900, 100 + i + 0.5, 100 + i - 0.5, 100 + i));
  const ctx = entryContext(round(0, { entryTime: (start + 40 * 900) * 1000, entryPrice: 140 }), candles);
  assert.equal(ctx.trend, "up");
  assert.ok(ctx.distanceAtr > 1.5);
  assert.equal(ctx.dayPosition, 1);
  assert.equal(entryContext(round(0), candles.slice(0, 10)), null);
});

test("自动标签：追涨、扛单、拿不住、报复、连败、超短、手续费吞噬、果断止损，并带证据", () => {
  const rounds = [];
  const analyses = {};
  // 10 笔正常盈利单建立常态：盈利单最大浮亏中位数 0.4%
  for (let i = 0; i < 10; i += 1) {
    rounds.push(round(i));
    analyses[`r${i}`] = { excursion: { maePct: 0.4, mfePct: 1.2, capture: 1 / 1.2 } };
  }
  // 4 笔普通亏损，建立亏损常态：亏损中位数 1，亏损单浮亏中位数 1%
  for (let i = 10; i < 14; i += 1) {
    rounds.push(round(i, { gross: -0.95, net: -1, movePct: -1 }));
    analyses[`r${i}`] = { excursion: { maePct: 1, mfePct: 0.1, capture: null } };
  }
  const hold = round(20, { gross: -4.9, net: -5, movePct: -5 });
  analyses.r20 = { excursion: { maePct: 5, mfePct: 0.2, capture: null }, context: { ema20: 95, atr: 2, trend: "up", distanceAtr: 2.5, dayPosition: 0.9 } };
  const revenge = round(21, { entryTime: hold.exitTime + 5 * 60_000, exitTime: hold.exitTime + 5 * 60_000 + 30_000, holdingMs: 30_000, gross: 0.1, fees: 0.06, net: 0.04, movePct: 0.1 });
  analyses.r21 = { excursion: { maePct: 0.1, mfePct: 0.5, capture: 0.2 } };
  const cut = round(30, { movePct: 0.3, gross: 0.3, net: 0.25 });
  analyses.r30 = { excursion: { maePct: 0.1, mfePct: 1.5, capture: 0.2 } };
  rounds.push(hold, revenge, cut);
  const { flags } = detectFlags(rounds, analyses);
  const tags = (id) => flags[id].map((flag) => flag.tag);
  assert.deepEqual(tags("r20"), ["chase", "hold-loser"]);
  assert.match(flags.r20[0].evidence, /90% 高位追多.*2\.5 倍平均波幅/);
  assert.ok(tags("r21").includes("revenge"));
  assert.ok(tags("r21").includes("noise-scalp"));
  assert.ok(tags("r21").includes("fee-drag"));
  assert.ok(tags("r30").includes("cut-winner"));
  assert.ok(tags("r0").includes("held-winner"));
  assert.ok(tags("r10").includes("clean-stop"));
});

test("连败后继续、亏损加仓、强平", () => {
  const rounds = [0, 1, 2].map((i) => round(i, { net: -1, gross: -1, movePct: -1 }));
  rounds.push(round(3, { averagedDown: 2, liquidated: true }));
  const { flags } = detectFlags(rounds, {});
  assert.deepEqual(flags.r3.map((flag) => flag.tag), ["average-down", "liquidation", "tilt"]);
});

test("生效标签：复盘过的以你的确认 / 否认为准，没复盘的用自动判定", () => {
  const auto = [{ tag: "chase" }, { tag: "revenge" }];
  assert.deepEqual(effectiveTags(round(0), auto, null), { tags: ["chase", "revenge"], source: "auto" });
  assert.deepEqual(effectiveTags(round(0), auto, { dismissed: ["revenge"], tags: ["impulsive"] }), { tags: ["chase", "impulsive"], source: "reviewed" });
});

test("统计：期望值、利润因子、回撤；错误代价算出去掉这类交易后的期望；切片", () => {
  const rounds = [
    { ...round(0), netCny: 100, grossCny: 110, feesCny: 10 },
    { ...round(1), netCny: -50, grossCny: -45, feesCny: 5 },
    { ...round(2), netCny: -150, grossCny: -140, feesCny: 10 },
    { ...round(3), netCny: 60, grossCny: 65, feesCny: 5 },
    { ...round(4), netCny: -40, grossCny: -35, feesCny: 5 },
  ];
  const summary = summarize(rounds);
  assert.equal(summary.net, -80);
  assert.equal(summary.winRate, 0.4);
  assert.equal(summary.expectancy, -16);
  assert.equal(summary.maxDrawdown, -200);
  assert.ok(Math.abs(summary.profitFactor - 160 / 240) < 1e-9);
  const costs = costByTag(rounds, (r) => (r.id === "r2" || r.id === "r4" ? ["chase"] : []));
  assert.equal(costs[0].tag, "chase");
  assert.equal(costs[0].net, -190);
  assert.equal(costs[0].expectancyWithout, 110 / 3);
  assert.ok(Math.abs(costs[0].lossShare - 190 / 240) < 1e-9);
  const groups = slices(rounds);
  assert.ok(groups.some((group) => group.title === "时段"));
  assert.equal(costs[0].unconfirmed, 2);
  // 样本太少（每组 < 8 笔）时不下结论
  assert.ok(groups.every((group) => group.finding === null));
});

test("规律：每组都够 8 笔、且差距明显时才下结论", () => {
  const longs = Array.from({ length: 8 }, (_, index) => ({ ...round(index), netCny: 10 }));
  const shorts = Array.from({ length: 8 }, (_, index) => ({ ...round(index + 8, { direction: "SHORT" }), netCny: -5 }));
  const direction = slices([...longs, ...shorts]).find((group) => group.title === "方向");
  assert.deepEqual(direction.finding, { worst: "做空", best: "做多" });
  const few = slices([...longs, ...shorts.slice(0, 7)]).find((group) => group.title === "方向");
  assert.equal(few.finding, null);
});
