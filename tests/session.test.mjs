import assert from "node:assert/strict";
import test from "node:test";
import { barInSession, effectiveSession, isOpenAt, sessionNow } from "../server/auto/session.mjs";
import { DEFAULT_PARAMS, createAccount, createState, evaluate } from "../server/auto/strategy.mjs";

const at = (iso) => Date.parse(iso) / 1000;

test("美股交易时段：按纽约时间判断，夏令时 / 冬令时自动切换，休市日和提前收盘日照纽交所", () => {
  // 夏令时（10 月）：北京时间 21:30 开盘、次日 04:00 收盘
  assert.equal(isOpenAt(at("2026-10-19T13:29:00Z"), "us"), false); // 北京周一 21:29
  assert.equal(isOpenAt(at("2026-10-19T13:30:00Z"), "us"), true); // 北京周一 21:30
  assert.equal(isOpenAt(at("2026-10-19T19:59:00Z"), "us"), true); // 北京周二 03:59
  assert.equal(isOpenAt(at("2026-10-19T20:00:00Z"), "us"), false); // 北京周二 04:00
  // 冬令时（12 月）：北京时间 22:30 开盘
  assert.equal(isOpenAt(at("2026-12-07T13:30:00Z"), "us"), false);
  assert.equal(isOpenAt(at("2026-12-07T14:30:00Z"), "us"), true);
  assert.equal(isOpenAt(at("2026-12-07T20:30:00Z"), "us"), true); // 北京 04:30 还在盘中
  // 感恩节休市；第二天 13:00 提前收盘
  assert.equal(isOpenAt(at("2026-11-26T15:00:00Z"), "us"), false);
  assert.equal(isOpenAt(at("2026-11-27T17:59:00Z"), "us"), true);
  assert.equal(isOpenAt(at("2026-11-27T18:00:00Z"), "us"), false);
  assert.equal(isOpenAt(at("2026-10-24T15:00:00Z"), "us"), false); // 周六
});

test("工作日连续：北京时间周一 09:30 到周五美股收盘（周六凌晨）；7×24 一直开；按品种：股票走美股时段、加密全天", () => {
  assert.equal(isOpenAt(at("2026-10-19T01:29:00Z"), "weekdays"), false); // 北京周一 09:29
  assert.equal(isOpenAt(at("2026-10-19T01:30:00Z"), "weekdays"), true); // 北京周一 09:30
  assert.equal(isOpenAt(at("2026-10-21T04:00:00Z"), "weekdays"), true); // 周三中午
  assert.equal(isOpenAt(at("2026-10-23T19:59:00Z"), "weekdays"), true); // 北京周六 03:59
  assert.equal(isOpenAt(at("2026-10-23T20:00:00Z"), "weekdays"), false); // 北京周六 04:00
  assert.equal(isOpenAt(at("2026-10-25T06:00:00Z"), "weekdays"), false); // 周日
  assert.equal(isOpenAt(at("2026-10-25T06:00:00Z"), "24x7"), true);
  assert.equal(effectiveSession("mixed", "tradfi"), "us");
  assert.equal(effectiveSession("mixed", "crypto"), "24x7");
  // K 线要完整落在时段里：21:25–21:30 那根（开盘前最后一根）不算
  const before = { start: at("2026-10-19T13:25:00Z"), end: at("2026-10-19T13:30:00Z") };
  const first = { start: at("2026-10-19T13:30:00Z"), end: at("2026-10-19T13:35:00Z") };
  assert.equal(barInSession(before, "us"), false);
  assert.equal(barInSession(first, "us"), true);
  assert.equal(barInSession(before, "mixed", "crypto"), true);
  const now = sessionNow("us", at("2026-10-19T03:24:00Z")); // 北京周一 11:24
  assert.equal(now.open, false);
  assert.equal(now.next, at("2026-10-19T13:30:00Z"));
});

test("时段外不开新仓；收盘时撤掉挂单、平掉持仓（收盘平仓）；关掉收盘平仓就带着仓位过夜", () => {
  // 一段 5 分钟 K 线：北京时间 21:00 到次日 05:00（夏令时，美股 21:30 开、04:00 收）
  const start = at("2026-10-19T13:00:00Z");
  const bars = Array.from({ length: 96 }, (_, k) => {
    const t = start + k * 300;
    // 先跌到均线下方很久，开盘后第一次上破、跌回、再大阳线上破
    let close = 100 - Math.min(k, 40) * 0.01;
    if (k === 60 || k === 61) close = 100.2;
    if (k === 62) close = 99.5;
    if (k === 63) return { start: t, end: t + 300, open: 99.4, high: 100.9, low: 99.35, close: 100.85 };
    return { start: t, end: t + 300, open: close + 0.02, high: close + 0.08, low: close - 0.08, close };
  });
  // 信号K 后价格一直横在入场价上方、不碰止损，直到收盘
  for (let k = 64; k < 96; k += 1) bars[k] = { ...bars[k], open: 101, high: 101.1, low: 100.95, close: 101.05 };
  const P = { ...DEFAULT_PARAMS, htfFilter: "off", session: "us", baseBelowBars: 20, maxTradesPerDay: 10 };
  const rules = { tickSize: "0.01", stepSize: "0.001", minQty: "0.001", minNotional: 5, kind: "crypto" };
  const run = (params) => evaluate(bars, [], params, createState(), { rules, account: createAccount(1000) });
  const events = run(P);
  const types = events.map((event) => event.type);
  assert.ok(types.includes("signal"), types.join(","));
  const exit = events.find((event) => event.type === "exit");
  assert.equal(exit.reason, "收盘平仓");
  // 平仓发生在美股收盘后的第一根（北京时间 04:00 那根）
  assert.equal(exit.time, at("2026-10-19T20:05:00Z"));
  // 收盘前没有任何信号来自开盘前的 K 线
  for (const event of events.filter((item) => item.type === "signal")) assert.ok(event.time > at("2026-10-19T13:30:00Z"));
  // 不收盘平仓：持仓带过休市
  const overnight = run({ ...P, flattenAtSessionEnd: 0 });
  assert.ok(!overnight.some((event) => event.type === "exit"));
  // 7×24：同一段行情照常做，不会因为时间平仓
  assert.ok(!run({ ...P, session: "24x7" }).some((event) => event.reason === "收盘平仓"));
});
