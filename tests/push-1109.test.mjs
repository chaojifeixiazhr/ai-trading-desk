import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { DEFAULT_PARAMS, createState, evaluate } from "../server/auto/strategy.mjs";

// 推动后反转 · 11-09 打磨：用你点评的三单的真实 5 分钟K（fixtures/push-1109.json：前两个交易日的盘中K + 当天开盘前 2.5 小时到收盘）。
// 新参数默认关时，结果和模拟盘那天一样；打开以后，按你说的进出
const FIX = JSON.parse(readFileSync(new URL("./fixtures/push-1109.json", import.meta.url), "utf8"));
const BASE = { ...DEFAULT_PARAMS, ...FIX.params, equity: 100 };
const TREND = { trendHours: 2, trendStrong: 6 };
// 当天那一段从北京时间 20:00 开始（前面两天只用来算平均实体和左边趋势）
const FROM = { AVGO: "2026-11-05T20:00:00+08:00", MU: "2026-11-05T20:00:00+08:00", NBIS: "2026-11-06T20:00:00+08:00" };
const bj = (seconds) => new Date((seconds + 8 * 3600) * 1000).toISOString().slice(5, 16).replace("T", " ");
const run = (name, overrides = {}) => {
  const item = FIX.cases[name];
  const bars = item.bars.map(([start, open, high, low, close, volume]) => ({ start, end: start + 300, open, high, low, close, volume }));
  const state = { ...createState(), lastBar: Date.parse(FROM[name]) / 1000 - 300 };
  return evaluate(bars, [], { ...BASE, ...overrides }, state, { rules: item.rules, equity: 100 });
};
const first = (events, type) => events.find((event) => event.type === type);

test("11-09 三单 · 新参数都关：和模拟盘那天一样（AVGO、NBIS 浮盈过后保本出；MU 第二次尝试 685.89 才进）", () => {
  const avgo = first(run("AVGO"), "exit").trade;
  assert.equal(avgo.entry, 298.51);
  assert.equal(avgo.exit, 298.51);
  assert.equal(avgo.exitReason, "浮盈过后保本出");
  assert.equal(avgo.trend, undefined);
  assert.equal(first(run("MU"), "entry").entry, 685.89);
  const nbis = first(run("NBIS"), "exit").trade;
  assert.equal(nbis.exit, 131.66);
  assert.equal(nbis.exitReason, "浮盈过后保本出");
});

test("左边趋势：AVGO 那笔多单是逆势单（前 2 小时跌了平常一根K 振幅的十几倍）；只分类时进出不变", () => {
  const events = run("AVGO", TREND);
  const exit = first(events, "exit").trade;
  assert.equal(exit.trend, "counter");
  assert.ok(exit.trendScore < -16 && exit.trendScore > -17.5, `trendScore=${exit.trendScore}`);
  assert.equal(exit.exitReason, "浮盈过后保本出");
  assert.match(first(events, "signal").reasons.join("\n"), /左边趋势：前 2 小时跌了平常一根K 振幅的 16\.\d 倍.*逆势单/);
});

test("逆势单跑得快：推动的 50% 回撤位 303.82 先出一半；00:40 那根阴线下方一个价位 303.44 出剩下的", () => {
  const events = run("AVGO", { ...TREND, ctTarget: "half50", ctExitBody: 1 });
  assert.equal(first(events, "signal").target, 303.82);
  assert.equal(first(events, "partial").price, 303.82);
  const exit = first(events, "exit");
  assert.deepEqual(exit.trade.exits.map((part) => part.price), [303.82, 303.44]);
  assert.equal(exit.reason, "50% 回撤位 出50% → 逆势单：反向K 下方一个价位走");
  // 00:40 那根收完挂单，下一根（00:45 开始）碰到
  assert.equal(bj(exit.trade.exits[1].time - 300), "11-06 00:45");
  assert.ok(exit.trade.r > 0.8, `r=${exit.trade.r}`);
});

test("逆势单：碰到第一目标的那根本身就是像样的反向K，剩下的离场单当根就挂上（Codex 复核 11-09）", () => {
  // 把进场后第二根（北京 00:15 开始）改成冲到 304.60 碰到 50% 位、再收在低点附近的大阴线，下一根跌破它
  const item = FIX.cases.AVGO;
  const at = Date.parse("2026-11-06T00:15:00+08:00") / 1000;
  const bars = item.bars.map(([start, open, high, low, close, volume]) => {
    if (start === at) return { start, end: start + 300, open: 304.0, high: 304.6, low: 299.6, close: 299.8, volume };
    if (start === at + 300) return { start, end: start + 300, open: 299.8, high: 300.2, low: 299.0, close: 299.3, volume };
    return { start, end: start + 300, open, high, low, close, volume };
  });
  const state = { ...createState(), lastBar: Date.parse(FROM.AVGO) / 1000 - 300 };
  const events = evaluate(bars, [], { ...BASE, ...TREND, ctTarget: "half50", ctExitBody: 1 }, state, { rules: item.rules, equity: 100 });
  const exit = first(events, "exit");
  assert.deepEqual(exit.trade.exits.map((part) => part.price), [303.82, 299.59]);
  assert.equal(bj(exit.trade.exits[1].time - 300), "11-06 00:20");
  assert.equal(exit.reason, "50% 回撤位 出50% → 逆势单：反向K 下方一个价位走");
});

test("左边趋势看 1.1 小时这种不是整根的时长：按 5 分钟取整（13 根），照样有读数", () => {
  const exit = first(run("AVGO", { trendHours: 1.1, trendStrong: 6 }), "exit").trade;
  assert.ok(Number.isFinite(exit.trendScore), `trendScore=${exit.trendScore}`);
  assert.equal(exit.trend, "counter");
});

test("逆势单 1R 先出一半：AVGO 的 1R 正好也是 303.82", () => {
  const events = run("AVGO", { ...TREND, ctTarget: "r1" });
  assert.equal(first(events, "signal").target, 303.82);
  assert.match(first(events, "partial").reason, /^1R 出50%/);
});

test("逆势单空间不够不做；只做顺势单时逆势单不做", () => {
  const room = first(run("AVGO", { ...TREND, ctTarget: "half50", ctMinRoomR: 1.5 }), "filtered");
  assert.match(room.reason, /50% 回撤位 303\.82 离进场只有 1\.00R，不到 1\.5R/);
  const only = run("AVGO", { ...TREND, trendFilter: "withOnly" });
  assert.ok(only.some((event) => event.type === "filtered" && /逆势单/.test(event.reason)));
  assert.ok(!only.some((event) => event.type === "entry"));
  const skip = run("AVGO", { ...TREND, trendFilter: "skipCounter" });
  assert.ok(skip.some((event) => event.type === "filtered" && /逆势单/.test(event.reason)));
});

test("顺势单早进：MU 极点那根十字星不算一次尝试，00:40 那根阴线（实体 1.1 倍）就挂 701.52 做空，止损 714.51", () => {
  const events = run("MU", { ...TREND, wtBody: 1 });
  const signal = first(events, "signal");
  assert.equal(signal.direction, "SHORT");
  assert.equal(signal.trigger, 701.52);
  assert.equal(signal.stop, 714.51);
  assert.equal(bj(signal.time - 300), "11-06 00:40");
  const text = signal.reasons.join("\n");
  assert.match(text, /顺势单，第一次尝试放宽到实体 ≥ 平均 1 倍/);
  assert.match(text, /顺势单（和强趋势同向）/);
  assert.equal(first(events, "entry").entry, 701.52);
  // 不放宽（wtBody = 0）时还是原来的第二次尝试
  assert.equal(first(run("MU", TREND), "entry").entry, 685.89);
});

test("浮盈到过 1R 以后的反向强K：NBIS 01:55 那根大阳线（2.6 倍、收在 95%）上方一个价位 126.41 走", () => {
  const exit = first(run("NBIS", { strongExitMult: 1.5 }), "exit");
  assert.equal(exit.exit, 126.41);
  assert.equal(exit.reason, "浮盈过后出现反向强K，在它上方一个价位走");
  assert.equal(bj(exit.trade.exitTime - 300), "11-07 02:00");
  // 浮盈还没到 1R 时（23:45 那根 2.4 倍的大阳线）不走：要求到过 3R 就一直拿到保本
  assert.equal(first(run("NBIS", { strongExitMult: 1.5, strongExitAfterR: 3 }), "exit").exit, 131.66);
});
