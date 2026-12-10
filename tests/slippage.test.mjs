import assert from "node:assert/strict";
import test from "node:test";
import { fetchTape, marketFill, slipBps, stopFill } from "../server/auto/slippage.mjs";

// m = false 主动买，m = true 主动卖
const T0 = 1_793_900_000_000;
const tr = (a, p, q, dt, m) => ({ a, p, q, T: T0 + dt, m });
const near = (a, b) => Math.abs(a - b) < 1e-9;

test("买入条件单：按触发那张单扫到的那一档算，200ms 内的下一笔主动买更贵就按它；from 之前的不算", () => {
  const tape = [
    tr(1, 100.02, 5, 0, false), // from 之前，不算
    tr(2, 99.98, 1, 50, true),
    tr(3, 100.0, 2, 100, false), // 触发（≥ 100）
    tr(4, 100.01, 3, 100, false), // 同一张单扫到 100.01
    tr(5, 100.0, 1, 120, true), // 主动卖，不算
    tr(6, 100.03, 0.5, 150, false), // 50ms 后真有人在 100.03 买到
  ];
  const fill = stopFill(tape, { side: "BUY", level: 100, tick: 0.01, from: T0 + 10 });
  assert.equal(fill.triggerTime, T0 + 100);
  assert.equal(fill.triggerPrice, 100);
  assert.equal(fill.book, 100.01);
  assert.equal(fill.next, 100.03);
  assert.equal(fill.fill, 100.03);
  assert.ok(near(slipBps("BUY", 100, fill.fill), 3));
});

test("买入条件单：下一笔主动买来得晚、价格已经回去了，不能按它算（按触发那一刻的盘口）", () => {
  const tape = [tr(1, 142.04, 1, 0, false), tr(2, 142.02, 1, 900, false)];
  const fill = stopFill(tape, { side: "BUY", level: 142.04, tick: 0.01 });
  assert.equal(fill.next, null);
  assert.equal(fill.later, 142.02);
  assert.equal(fill.fill, 142.04);
});

test("被反方向的成交触发：买入条件单被一笔主动卖碰到，卖一至少再高一个价位；卖出的一样", () => {
  const buy = stopFill([tr(1, 50.0, 1, 0, true)], { side: "BUY", level: 50, tick: 0.01 });
  assert.ok(near(buy.fill, 50.01));
  const sell = stopFill([tr(1, 49.99, 1, 0, false), tr(2, 49.99, 1, 0, false), tr(3, 49.97, 1, 100, true)], { side: "SELL", level: 50, tick: 0.01 });
  assert.ok(near(sell.book, 49.98));
  assert.equal(sell.fill, 49.97);
  assert.ok(near(slipBps("SELL", 50, sell.fill), 6));
  assert.equal(stopFill([tr(1, 50.0, 1, 0, true)], { side: "SELL", level: 49.5 }), null);
});

test("市价单：at 之后第一笔是同方向的就按它，是反方向的就再远一个价位，再和 1 秒内第一笔同向成交比、取更差的", () => {
  const tape = [tr(1, 20.0, 1, -10, true), tr(2, 20.02, 1, 0, false), tr(3, 20.01, 4, 30, true), tr(4, 20.03, 1, 40, false)];
  const buy = marketFill(tape, { side: "BUY", at: T0, tick: 0.01 });
  assert.equal(buy.firstPrice, 20.02);
  assert.equal(buy.fill, 20.02);
  const sell = marketFill(tape, { side: "SELL", at: T0, tick: 0.01 });
  assert.ok(near(sell.book, 20.01));
  assert.ok(near(sell.fill, 20.01));
  assert.equal(marketFill(tape, { side: "BUY", at: T0 + 1000 }), null);
});

test("拉逐笔成交：第一页按时间窗，往后按编号翻；够了就停，窗外的不要", async () => {
  const urls = [];
  const pages = [
    Array.from({ length: 1000 }, (_, i) => ({ a: i + 1, p: "10.00", q: "1", T: T0 + i, m: false })),
    [{ a: 1001, p: "10.01", q: "1", T: T0 + 1000, m: true }, { a: 1002, p: "10.02", q: "1", T: T0 + 99_999, m: false }],
  ];
  const fetchText = async (url) => { urls.push(url); return JSON.stringify(pages[urls.length - 1]); };
  let waits = 0;
  const { tape, pages: count } = await fetchTape(fetchText, "TSMUSDT", T0, T0 + 5000, { beforePage: async () => { waits += 1; } });
  assert.equal(count, 2);
  assert.equal(waits, 2);
  assert.match(urls[0], /startTime=1793900000000&endTime=1793900005000&limit=1000/);
  assert.match(urls[1], /fromId=1001&limit=1000/);
  assert.equal(tape.length, 1001);
  assert.equal(tape.at(-1).m, true);
  assert.equal(typeof tape[0].p, "number");
  urls.length = 0;
  const once = await fetchTape(fetchText, "TSMUSDT", T0, T0 + 5000, { enough: (list) => list.length >= 10 });
  assert.equal(once.pages, 1);
});
