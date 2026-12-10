import assert from "node:assert/strict";
import test from "node:test";
import { judgeContext, readContext } from "../server/auto/context.mjs";
import { DEFAULT_PARAMS, PUSH_PRESET, createState, evaluate } from "../server/auto/strategy.mjs";

const M5 = 300;
const OPEN = Date.UTC(2026, 9, 21, 13, 30) / 1000;
const series = (rows, start = OPEN) => rows.map(([open, high, low, close], k) => ({ start: start + k * M5, end: start + (k + 1) * M5, open, high, low, close }));
// 可重复的随机游走
const walk = (n, seed = 1) => {
  let s = seed;
  const rand = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const rows = [];
  let price = 100;
  for (let k = 0; k < n; k += 1) {
    const open = price;
    const close = Math.max(1, open + (rand() - 0.5) * 1.2 + (k % 120 < 60 ? 0.05 : -0.05));
    rows.push([open, Math.max(open, close) + rand() * 0.4, Math.min(open, close) - rand() * 0.4, close]);
    price = close;
  }
  return series(rows);
};

test("看背景不偷看：只给前 k 根算出来的，和给全部 K 线时第 k 根的结论一模一样", () => {
  const bars = walk(600, 3);
  const full = readContext(bars);
  for (const k of [80, 151, 233, 400, 599]) {
    const part = readContext(bars.slice(0, k + 1));
    assert.deepEqual(part[k], full[k], `第 ${k} 根不一样`);
  }
});

test("始终在场：收到 20 均线上方，下一根收盘再高出前一根高点半个 ATR，才转成多头", () => {
  const rows = [];
  for (let k = 0; k < 40; k += 1) rows.push(k % 2 ? [100, 100.3, 99.7, 99.9] : [99.9, 100.3, 99.7, 100]);
  rows.push([100, 100.5, 99.9, 100.4]); // 收在均线上方：触发价 = 这根高点 100.5
  rows.push([100.4, 100.7, 100.3, 100.6]); // 只高出 0.1，不到半个 ATR：还没转
  rows.push([100.6, 101.4, 100.5, 101.3]); // 高出前一根高点 0.6 > 半个 ATR：转成多头
  const ctx = readContext(series(rows));
  assert.equal(ctx[41].ai, 0);
  assert.equal(ctx[42].ai, 1);
});

test("结论：窄震荡不做；趋势里只顺势；震荡区间只在有利的 1/3、只做短线；大一级反向只做短线", () => {
  const base = { ready: true, tight: false, trend: 0, rev: 0, legPos: 0.5, inLow: false, inHigh: false, ai: 0, htf: 0, vetoLong: false, vetoShort: false, strongLong: true, strongShort: true };
  assert.deepEqual(judgeContext({ ...base, tight: true }, "LONG"), { ok: false, short: false, why: "窄震荡区间" });
  assert.deepEqual(judgeContext({ ...base, trend: -1 }, "LONG"), { ok: false, short: false, why: "趋势里只顺势" });
  assert.deepEqual(judgeContext({ ...base, trend: 1 }, "LONG"), { ok: true, short: false, why: "" });
  assert.deepEqual(judgeContext({ ...base, trend: 1, vetoLong: true }, "LONG"), { ok: false, short: false, why: "逆势方缺口目标未到" });
  assert.deepEqual(judgeContext({ ...base, legPos: 0.2, inLow: true }, "LONG"), { ok: true, short: true, why: "" });
  assert.deepEqual(judgeContext({ ...base, legPos: 0.8, inHigh: true }, "LONG"), { ok: false, short: false, why: "震荡区间上沿只做空" });
  assert.deepEqual(judgeContext(base, "SHORT"), { ok: false, short: false, why: "震荡区间中部" });
  assert.deepEqual(judgeContext({ ...base, trend: -1, htf: 1 }, "SHORT"), { ok: true, short: true, why: "" });
  assert.deepEqual(judgeContext({ ...base, trend: -1, strongShort: false }, "SHORT"), { ok: false, short: false, why: "信号K太弱" });
});

test("推动后反转接上看背景：不看时和原来一样出信号；只做 15 分钟同向时，15 分钟方向还没定就不做，理由写清楚", () => {
  const rows = [];
  for (let k = 0; k < 6; k += 1) rows.push([100, 100.15, 99.95, 100.1], [100.1, 100.15, 99.95, 100]);
  rows.push([100, 101.05, 99.95, 101], [101, 102.05, 100.95, 102], [102, 103.05, 101.95, 103], [103, 104.05, 102.95, 104]);
  rows.push([104, 104.02, 103.5, 103.6], [103.6, 103.95, 103.55, 103.9], [103.9, 103.98, 103.7, 103.75], [103.75, 103.95, 103.7, 103.9], [103.9, 103.98, 103.75, 103.8], [103.8, 103.95, 103.75, 103.9], [103.9, 103.98, 103.75, 103.8], [103.8, 103.95, 103.75, 103.9], [103.9, 103.92, 102.9, 102.95]);
  const rules = { tickSize: "0.01", stepSize: "0.001", minQty: "0.001", minNotional: 5, kind: "tradfi" };
  const P = { ...DEFAULT_PARAMS, ...PUSH_PRESET, equity: 100 };
  const run = (p) => evaluate(series(rows), [], p, createState(), { rules, equity: 100 });
  assert.deepEqual(run(P).map((event) => event.type), ["signal"]);
  const filtered = run({ ...P, bzzbFilter: "htf" });
  assert.deepEqual(filtered.map((event) => event.type), ["filtered"]);
  assert.match(filtered[0].reason, /K线阅读：15 分钟始终在场未定/);
  assert.ok(filtered[0].reasons.some((line) => line.startsWith("背景（K线阅读）：")));
});
