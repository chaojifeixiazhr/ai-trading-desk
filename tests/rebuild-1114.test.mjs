import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { DEFAULT_PARAMS, createState, evaluate } from "../server/auto/strategy.mjs";
import { openDatabase } from "../server/db.mjs";
import { createAutoTrader } from "../server/auto/engine.mjs";

// 11-14 重构加的两个开关：推动后反转「只做一个方向」（pushSide）、通道突破「做多看大方向」（longRegime）。默认都关，老策略逐笔不变

test("两个新开关的默认值：多空都做、做多不看大方向", () => {
  assert.equal(DEFAULT_PARAMS.pushSide, "both");
  assert.equal(DEFAULT_PARAMS.longRegime, "off");
});

// ── 推动后反转只做空：用 11-09 点评的三单真实 5 分钟K（AVGO 那天是多单，MU、NBIS 是空单）
const FIX = JSON.parse(readFileSync(new URL("./fixtures/push-1109.json", import.meta.url), "utf8"));
const BASE = { ...DEFAULT_PARAMS, ...FIX.params, equity: 100 };
const FROM = { AVGO: "2026-11-05T20:00:00+08:00", MU: "2026-11-05T20:00:00+08:00", NBIS: "2026-11-06T20:00:00+08:00" };
const runPush = (name, overrides = {}) => {
  const item = FIX.cases[name];
  const bars = item.bars.map(([start, open, high, low, close, volume]) => ({ start, end: start + 300, open, high, low, close, volume }));
  const state = { ...createState(), lastBar: Date.parse(FROM[name]) / 1000 - 300 };
  return evaluate(bars, [], { ...BASE, ...overrides }, state, { rules: item.rules, equity: 100 });
};
const entries = (events) => events.filter((e) => e.type === "entry").map((e) => `${e.direction}@${e.time}:${e.entry}`);

test("推动后反转 · pushSide 不填和填 both 一样（老策略不变）", () => {
  for (const name of ["AVGO", "MU", "NBIS"]) assert.deepEqual(entries(runPush(name, { pushSide: "both" })), entries(runPush(name)));
});

test("推动后反转 · 只做空：一笔多单都没有，原来的空单都还在", () => {
  for (const name of ["AVGO", "MU", "NBIS"]) {
    const both = runPush(name).filter((e) => e.type === "entry");
    const short = runPush(name, { pushSide: "short" }).filter((e) => e.type === "entry");
    assert.ok(short.every((e) => e.direction === "SHORT"), `${name} 只做空时出现了多单`);
    const kept = new Set(short.map((e) => `${e.time}:${e.entry}`));
    for (const e of both.filter((x) => x.direction === "SHORT")) assert.ok(kept.has(`${e.time}:${e.entry}`), `${name} 的空单 ${e.entry} 只做空时不见了`);
  }
  // AVGO 那天原本做的是多单（298.51）；只做空时这笔多单不见了（那天另有一笔空单，原来被多单占着位置）
  assert.ok(runPush("AVGO").some((e) => e.type === "entry" && e.direction === "LONG" && e.entry === 298.51), "AVGO 那天原本应该有 298.51 的多单");
  assert.ok(!runPush("AVGO", { pushSide: "short" }).some((e) => e.type === "entry" && e.direction === "LONG"), "AVGO 只做空时不该有多单");
});

test("推动后反转 · 只做多：一笔空单都没有", () => {
  for (const name of ["AVGO", "MU", "NBIS"]) assert.ok(runPush(name, { pushSide: "long" }).filter((e) => e.type === "entry").every((e) => e.direction === "LONG"));
});

// ── 通道突破做多看大方向：合成的日线
const daily = (prices) => {
  const t0 = Date.UTC(2024, 0, 1) / 1000;
  return prices.map((close, i) => {
    const open = i ? prices[i - 1] : close;
    return { start: t0 + i * 86400, end: t0 + (i + 1) * 86400, open, high: Math.max(open, close) * 1.002, low: Math.min(open, close) * 0.998, close, volume: 1000 };
  });
};
const CH = { ...DEFAULT_PARAMS, setup: "donchian", execInterval: "1D", entryN: 55, exitN: 20, stopAtr: 2, atrPeriod: 14, session: "24x7", flattenAtSessionEnd: 0, shortMode: "off", riskPct: 1, maxNotionalMult: 5, maxTradesPerDay: 20, dailyLossPct: 30, weeklyLossPct: 50, maxDrawdownPct: 60, cooldownMinutes: 0, equity: 1000 };
const runCh = (bars, overrides = {}) => evaluate(bars, [], { ...CH, ...overrides }, createState(), { equity: 1000 });

test("通道突破 · 大方向向上才做多：一路上涨时，均线够 200 根以后才开始做，之前的突破过滤掉", () => {
  const bars = daily(Array.from({ length: 320 }, (_, i) => 100 * Math.pow(1.006, i)));
  const off = runCh(bars).filter((e) => e.type === "entry");
  const on = runCh(bars, { longRegime: "trend" });
  const onEntries = on.filter((e) => e.type === "entry");
  assert.ok(off.length && off[0].time < bars[199].end, "不看大方向时，前 200 根里就该有突破单");
  assert.ok(onEntries.length, "大方向向上时应该做多");
  assert.ok(onEntries.every((e) => e.time >= bars[199].end), "200 日均线算得出来（第 200 根）以后才做");
  assert.ok(on.some((e) => e.type === "filtered" && e.reason.includes("日线不够")), "均线不够时要说明为什么不做");
  assert.ok(on.find((e) => e.type === "signal").reasons.some((r) => r.startsWith("大方向向上")), "进场理由里要写大方向");
});

test("通道突破 · 大方向向上才做多：跌了很久之后的反弹突破，还在 200 日均线下方，不做", () => {
  const prices = [];
  for (let i = 0; i < 300; i += 1) prices.push(400 * Math.pow(0.25, i / 299)); // 400 → 100
  for (let i = 1; i <= 50; i += 1) prices.push(100 * Math.pow(1.3, i / 50)); // 反弹到 130，还在 200 日均线（约 135）下面
  const bars = daily(prices);
  const rally = (events) => events.filter((e) => e.type === "entry" && e.time > bars[300].end);
  assert.ok(rally(runCh(bars)).length, "不看大方向时，反弹里应该有突破单");
  const on = runCh(bars, { longRegime: "trend" });
  assert.equal(rally(on).length, 0, "反弹还在 200 日均线下方，不该做多");
  assert.ok(on.some((e) => e.type === "filtered" && e.time > bars[300].end && e.reason.includes("200 日均线下方")));
});

// Gemini 审查（11-14）指出的两处：4 小时通道突破打开「看大方向」时大周期要是日线；均线天数不能长到模拟盘拿不到那么多日线
test("新建 4 小时通道突破、打开做多看大方向：大周期自动设成日线；均线天数超过 250 不让建", () => {
  const db = openDatabase(":memory:");
  db.prepare("insert into meta (key, value) values ('auto.enabled', 'false')").run();
  db.prepare("insert into bot_universe (symbol, name, kind, note, added_at) values ('ETHUSDT', 'ETH', '加密', '', 0)").run();
  const auto = createAutoTrader(db, null, {});
  const id = auto.createStrategy({ kind: "trend", preset: "trend-long", symbols: ["ETHUSDT"], params: { longRegime: "trend" } });
  const p = auto.status().strategies.find((item) => item.id === id).params;
  assert.equal(p.execInterval, "4h");
  assert.equal(p.contextInterval, "1D");
  const daily = auto.createStrategy({ kind: "trend", preset: "trend-long", symbols: ["ETHUSDT"], params: { execInterval: "1D", longRegime: "trend" } });
  assert.notEqual(auto.status().strategies.find((item) => item.id === daily).params.contextInterval, undefined);
  assert.throws(() => auto.createStrategy({ kind: "trend", preset: "trend-long", symbols: ["ETHUSDT"], params: { regimePeriod: 300 } }), /regimePeriod/);
});
