// 云端：服务器上的引擎建组合、写状态（runner.mjs）。都不联网
import assert from "node:assert/strict";
import test from "node:test";
import { openDatabase } from "../server/db.mjs";
import { createAutoTrader } from "../server/auto/engine.mjs";
import { CLOUD_GROUP, CLOUD_SOLO, CLOUD_STRATEGIES, buildStatus, seedRunner } from "../server/auto/runner.mjs";

const setup = () => {
  const db = openDatabase(":memory:");
  db.prepare("insert into meta (key, value) values ('auto.enabled', 'false')").run();
  const auto = createAutoTrader(db, null, {});
  return { db, auto };
};

test("云端建新组合：三条策略共用 1000U，不带默认标的和老策略；重启不重复建", () => {
  const { db, auto } = setup();
  const first = seedRunner(db, auto);
  assert.deepEqual(Object.keys(first).sort(), [CLOUD_GROUP.key, ...CLOUD_GROUP.members.map((item) => item.key), ...CLOUD_SOLO.map((item) => item.key)].sort());
  assert.ok(Object.values(first).every(Boolean));
  const again = seedRunner(db, auto);
  assert.deepEqual(again, first);
  const data = auto.status();
  const list = data.strategies.filter((item) => item.group);
  assert.deepEqual(list.map((item) => item.params.setup).sort(), ["donchian", "donchian", "push-reversal"]);
  assert.ok(list.every((item) => item.group === first[CLOUD_GROUP.key] && item.account.equity === 1000 && item.enabled && item.params.riskPct === 0.5 && item.params.dailyLossPct === 5));
  const of = (key) => list.find((item) => item.id === first[key]);
  assert.equal(of("crypto-1d").symbols.length, 5);
  assert.equal(of("crypto-1d").params.longRegime, "trend");
  assert.equal(of("stocks-1d").symbols.length, 23);
  assert.equal(of("stocks-1d").params.barSource, "stock");
  assert.equal(of("stocks-1d").params.stopMode, "close");
  assert.equal(of("push-short").symbols.length, 30);
  assert.equal(of("push-short").params.pushSide, "short");
  assert.equal(of("push-short").params.trendFilter, "withOnly");
  assert.equal(db.prepare("select count(*) as n from bot_universe").get().n, 35);
  assert.equal(data.groups.length, 1);
});

test("S1 单独上云：自己的 1000U 账户，进场参数和 C 一样，只有出场是 1R 全走；已经在跑的组合不动", () => {
  const { db, auto } = setup();
  // 先模拟 11-14 版本：只建过组合
  const solo = CLOUD_SOLO.map((item) => item.key);
  const before = seedRunner(db, auto);
  const groupOnly = Object.fromEntries(Object.entries(before).filter(([key]) => !solo.includes(key)));
  for (const key of solo) db.prepare("delete from bot_strategies where id = ?").run(before[key]);
  db.prepare("update meta set value = ? where key = 'runner.seeded'").run(JSON.stringify(groupOnly));
  const after = seedRunner(db, auto);
  for (const [key, id] of Object.entries(groupOnly)) assert.equal(after[key], id, `${key} 不重建`);
  const list = auto.status().strategies;
  const s1 = list.find((item) => item.id === after["push-short-1r"]);
  const c = list.find((item) => item.id === after["push-short"]);
  assert.ok(s1 && s1.enabled);
  assert.equal(s1.group, null);
  assert.equal(s1.account.equity, 1000);
  assert.equal(s1.symbols.length, 30);
  assert.deepEqual([...s1.symbols].sort(), [...c.symbols].sort());
  const exits = { t1R: 1, t1Part: 1, beAtR: 0, trailAtR: 0, strongExitMult: 0 };
  for (const [key, value] of Object.entries(exits)) assert.equal(s1.params[key], value, key);
  const differs = Object.keys({ ...s1.params, ...c.params }).filter((key) => JSON.stringify(s1.params[key]) !== JSON.stringify(c.params[key]));
  assert.deepEqual(differs.sort(), Object.keys(exits).sort(), "除了出场五项，其他参数和 C 一样");
  assert.equal(c.params.t1R, 2, "C 没被改");
  assert.equal(list.length, 4);
});

test("云端已经在跑老的两条：建新组合时把它们收起来，记录保留", () => {
  const { db, auto } = setup();
  const add = db.prepare("insert or ignore into bot_universe (symbol, name, kind, note, added_at) values (?, ?, '加密', '云端', 0)");
  for (const symbol of CLOUD_STRATEGIES[0].symbols) add.run(symbol, symbol);
  const old = Object.fromEntries(CLOUD_STRATEGIES.map((item) => [item.key, auto.createStrategy({ kind: "trend", preset: item.preset, name: item.name, symbols: item.symbols, params: item.params })]));
  db.prepare("insert into meta (key, value) values ('runner.seeded', ?)").run(JSON.stringify(old));
  const seeded = seedRunner(db, auto);
  assert.equal(seeded["box-16d"], old["box-16d"]);
  const rows = db.prepare("select id, archived from bot_strategies").all();
  for (const id of Object.values(old)) assert.equal(rows.find((row) => row.id === id).archived, 1);
  assert.equal(auto.status().strategies.length, 4);
});

test("状态文件带齐成绩、持仓、全部成交，也带回测参照和组合账户", () => {
  const { db, auto } = setup();
  const seeded = seedRunner(db, auto);
  const id = seeded["crypto-1d"];
  const trade = { entryTime: 100, exitTime: 200, entry: 10, stop: 9, exit: 11, qty: 1, r: 0.9, pnl: 0.9, fees: 0.1, slippage: 0, funding: 0, exitReason: "反向大K下方走", equityAfter: 1000.9, reasons: ["很长的理由"] };
  db.prepare("insert into bot_events (strategy, symbol, mode, type, time, data) values (?, 'BTCUSDT', 'paper', 'exit', 200, ?)").run(id, JSON.stringify({ type: "exit", time: 200, reason: trade.exitReason, exit: 11, r: 0.9, trade }));
  const status = buildStatus(db, auto, { startedAt: 1, lastTick: { at: 2, ms: 3, error: null }, seeded, memory: { rss: 70 * 1048576, heapUsed: 10 * 1048576 } });
  assert.equal(status.version, 1);
  assert.deepEqual(status.memoryMB, { rss: 70, heap: 10 });
  const box = status.strategies.find((item) => item.key === "crypto-1d");
  assert.equal(box.setup, "donchian");
  assert.match(box.reference, /每笔/);
  assert.equal(box.lanes.length, 5);
  assert.equal(box.trades.length, 1);
  assert.equal(box.trades[0].symbol, "BTCUSDT");
  assert.equal(box.trades[0].reasons, undefined, "成交只带数字，不带长理由");
  assert.equal(box.stats.count, 1);
  assert.equal(status.events[0].strategyName, box.name);
  assert.equal(status.groups.length, 1);
  assert.equal(status.groups[0].key, CLOUD_GROUP.key);
  assert.equal(status.groups[0].equity, 1000);
  assert.equal(status.groups[0].members.length, 3);
  assert.doesNotMatch(JSON.stringify(status), /apiKey|apiSecret|secret/i);
});

const good = JSON.stringify({ version: 1, at: 5, strategies: [] });
