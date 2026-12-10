import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_PARAMS, PUSH_PRESET, createState, evaluate } from "../server/auto/strategy.mjs";
import { openDatabase, setMeta } from "../server/db.mjs";
import { createAutoTrader } from "../server/auto/engine.mjs";

const M5 = 300;
// 2026-10-21（周三）纽约时间 09:30 开盘
const OPEN = Date.UTC(2026, 9, 21, 13, 30) / 1000;
const TSM = { tickSize: "0.01", stepSize: "0.001", minQty: "0.001", minNotional: 5, kind: "tradfi" };
// 不算手续费，数字好对
const P = { ...DEFAULT_PARAMS, ...PUSH_PRESET, equity: 100, feeTaker: 0, feeMaker: 0, rebate: 0 };
const series = (rows) => rows.map(([open, high, low, close], k) => ({ start: OPEN + k * M5, end: OPEN + (k + 1) * M5, open, high, low, close }));
const run = (rows, p = P) => evaluate(series(rows), [], p, createState(), { rules: TSM, equity: p.equity });

// 开盘 12 根小K 横着走（实体 0.1，最后一根是阴线），再 4 根大阳线推到 104.05
const BASE = [];
for (let k = 0; k < 6; k += 1) BASE.push([100, 100.15, 99.95, 100.1], [100.1, 100.15, 99.95, 100]);
const PUSH = [[100, 101.05, 99.95, 101], [101, 102.05, 100.95, 102], [102, 103.05, 101.95, 103], [103, 104.05, 102.95, 104]];
// 第一次尝试（小阴线，不够格）→ 回去（阳线）→ 一小段横盘 → 第二次尝试：大阴线跌破横盘
const SECOND = [
  [104, 104.02, 103.5, 103.6], [103.6, 103.95, 103.55, 103.9],
  [103.9, 103.98, 103.7, 103.75], [103.75, 103.95, 103.7, 103.9], [103.9, 103.98, 103.75, 103.8], [103.8, 103.95, 103.75, 103.9], [103.9, 103.98, 103.75, 103.8], [103.8, 103.95, 103.75, 103.9],
  [103.9, 103.92, 102.9, 102.95],
];
// 进场（跌破 102.89）→ 浮盈到 1R（101.72）→ 到 2R（100.55）出一半
const TO_TARGET = [[102.95, 103, 102.5, 102.6], [102.6, 102.7, 101.6, 101.7], [101.7, 101.8, 100.5, 100.6]];

test("推动后反转：推动 → 第一次尝试 → 回去 → 第二次尝试的大阴线跌破小横盘，低点下方一个价位进；止损在推动极点外", () => {
  const events = run([...BASE, ...PUSH, ...SECOND, [102.95, 103, 102.5, 102.6]]);
  assert.deepEqual(events.map((event) => event.type), ["signal", "entry"]);
  const [signal, entry] = events;
  assert.equal(signal.direction, "SHORT");
  assert.equal(signal.trigger, 102.89);
  assert.equal(signal.stop, 104.06);
  // 第一目标 2R：102.89 − 2 × 1.17
  assert.equal(signal.target, 100.55);
  assert.match(signal.reasons[1], /第一次反转尝试在 .*第二次尝试/);
  assert.equal(entry.entry, 102.89);
});

test("出法：浮盈到 1R 先保本 → 2R 出一半 → 出现反向大阳线，下一根破它高点一个价位走；整笔只记一笔", () => {
  const events = run([...BASE, ...PUSH, ...SECOND, ...TO_TARGET, [100.6, 100.7, 100.3, 100.4], [100.4, 101.5, 100.35, 101.4], [101.4, 101.6, 101.3, 101.55]]);
  assert.deepEqual(events.map((event) => event.type), ["signal", "entry", "protect", "partial", "exit"]);
  const partial = events[3];
  assert.equal(partial.price, 100.55);
  assert.equal(partial.qty, 0.614);
  const exit = events[4];
  assert.equal(exit.reason, "2R 出50% → 反向大K 上方一个价位走");
  assert.equal(exit.exit, 101.51);
  // 一半 2.34、一半 1.38，按整笔计划风险 1.17 算
  assert.ok(Math.abs(exit.trade.r - (2.34 + 1.38) / 2 / 1.17) < 0.01, `r=${exit.trade.r}`);
  assert.equal(exit.trade.stop, 104.06);
  assert.deepEqual(exit.trade.exits.map((part) => part.price), [100.55, 101.51]);
});

test("出过一半后，剩下的最差保本出：价格拉回进场价就走，整笔还是赚的", () => {
  const events = run([...BASE, ...PUSH, ...SECOND, ...TO_TARGET, [100.6, 103.2, 100.5, 103.1]]);
  const exit = events.at(-1);
  assert.equal(exit.type, "exit");
  assert.equal(exit.reason, "2R 出50% → 剩下的保本出");
  assert.equal(exit.exit, 102.89);
  assert.ok(Math.abs(exit.trade.r - 1) < 0.01, `r=${exit.trade.r}`);
});

test("还没到第一目标、浮盈先到过 1R：拉回进场价按保本走，不会再打回原来的止损（热身第 5 张）", () => {
  const events = run([...BASE, ...PUSH, ...SECOND, [102.95, 103, 102.5, 102.6], [102.6, 102.7, 101.6, 101.7], [101.7, 104.2, 101.6, 104.1]]);
  assert.deepEqual(events.map((event) => event.type), ["signal", "entry", "protect", "exit"]);
  assert.equal(events[3].reason, "浮盈过后保本出");
  assert.equal(events[3].exit, 102.89);
  assert.equal(events[3].trade.r, 0);
});

test("第一次尝试本身够大（比前两根加起来还大、收盘跌破前两根低点）就直接做", () => {
  const events = run([...BASE, ...PUSH, [104, 104.02, 101.8, 101.9], [101.9, 101.95, 101.7, 101.75]]);
  assert.deepEqual(events.map((event) => event.type), ["signal", "entry"]);
  assert.equal(events[0].trigger, 101.79);
  assert.match(events[0].reasons[1], /第一次反转尝试就够大/);
});

test("推动结束后又慢慢磨了很久才创新高：不算这段推动，后面的大阴线不做；止损太窄的也不做", () => {
  const grind = [[104, 104.02, 103.3, 103.4]];
  for (let k = 0; k < 4; k += 1) grind.push([103.4 + k * 0.15, 103.6 + k * 0.15, 103.35 + k * 0.15, 103.55 + k * 0.15], [103.55 + k * 0.15, 103.6 + k * 0.15, 103.45 + k * 0.15, 103.5 + k * 0.15]);
  grind.push([103.95, 104.1, 103.9, 104.05], [104.05, 104.07, 102.9, 102.95], [102.95, 103, 102.5, 102.6]);
  assert.equal(run([...BASE, ...PUSH, ...grind]).filter((event) => event.type === "signal").length, 0);
  // 同一个形态，止损要求放到 2%（这笔 1.14%）：记一条「条件不符」，不挂单
  const events = run([...BASE, ...PUSH, ...SECOND], { ...P, minStopPct: 2 });
  assert.deepEqual(events.map((event) => event.type), ["filtered"]);
  assert.match(events[0].reason, /止损离进场只有 1\.14%/);
});

test("你的跟踪出法：浮盈到过 1R 以后，止损每根收盘跟到上一根K 的高点上方一个价位，打到就走（不设固定目标）", () => {
  const rows = [...BASE, ...PUSH, ...SECOND, [102.95, 103, 102.5, 102.6], [102.6, 102.7, 101.6, 101.7], [101.7, 101.8, 100.9, 101], [101, 101.9, 100.95, 101.85]];
  const events = run(rows, { ...P, t1R: 0, trailAtR: 1, trailN: 1 });
  assert.equal(events.find((event) => event.type === "signal").target, null);
  const exit = events.find((event) => event.type === "exit");
  assert.equal(exit.reason, "跟踪止损（最近 1 根K 外）");
  // 101.6 那根之后止损在 102.71，再下一根（高点 101.8）之后挪到 101.81，被最后一根打到
  assert.equal(exit.exit, 101.81);
  assert.ok(Math.abs(exit.trade.r - (102.89 - 101.81) / 1.17) < 0.01, `r=${exit.trade.r}`);
});

test("离阶段低点太近、又没跌破它：第二次尝试不做（区间下沿追空 / 上沿追多，AVGO 10-23 那种）", () => {
  // 第一次尝试一路跌到 102.5，留下阶段低点；第二次尝试的阴线收在 102.95，没破 102.5，离它只有 0.33R
  const deep = [[104, 104.02, 102.5, 102.6], [102.6, 103.95, 102.55, 103.9], ...SECOND.slice(2)];
  assert.equal(run([...BASE, ...PUSH, ...deep]).filter((event) => event.type === "signal").length, 1);
  assert.equal(run([...BASE, ...PUSH, ...deep], { ...P, sigRoomR: 2 }).filter((event) => event.type === "signal").length, 0);
  // 原来那个形态：信号K 收盘已经跌破了阶段低点（103.5），照做
  assert.equal(run([...BASE, ...PUSH, ...SECOND], { ...P, sigRoomR: 2 }).filter((event) => event.type === "signal").length, 1);
});

test("模拟盘每次只拿到最新的 K 线、一根根往后走，和回测一次喂完结果一样（信号只用到它之前的 K 线）", () => {
  const rows = [...BASE, ...PUSH, ...SECOND, ...TO_TARGET, [100.6, 100.7, 100.3, 100.4], [100.4, 101.5, 100.35, 101.4], [101.4, 101.6, 101.3, 101.55]];
  const all = run(rows);
  const state = createState();
  const bars = series(rows);
  const stepwise = [];
  for (let n = 1; n <= bars.length; n += 1) stepwise.push(...evaluate(bars.slice(Math.max(0, n - 20), n), [], P, state, { rules: TSM, equity: P.equity }));
  assert.deepEqual(stepwise.map((event) => event.type), all.map((event) => event.type));
  assert.equal(stepwise.at(-1).trade.r, all.at(-1).trade.r);
});

test("新建推动后反转：用定稿的参数、不带标的；删除组合连同里面的策略一起收起来", () => {
  const db = openDatabase(":memory:");
  setMeta(db, "auto.listVersion", 1);
  setMeta(db, "auto.strategiesVersion", 1);
  setMeta(db, "binance.symbolRules", { at: Date.now(), version: 2, rules: {} });
  setMeta(db, "auto.enabled", false);
  const auto = createAutoTrader(db, {});
  db.prepare("insert into bot_universe (symbol, name, kind, note, added_at) values ('TSMUSDT', 'TSM', '美股', '', 1)").run();
  const id = auto.createStrategy({ kind: "push", symbols: ["TSMUSDT"] });
  const strategy = auto.status().strategies.find((item) => item.id === id);
  assert.equal(strategy.name, "推动后反转 · 5m");
  assert.equal(strategy.params.setup, "push-reversal");
  assert.equal(strategy.params.t1R, 2);
  assert.equal(strategy.params.entryBars, 4);
  assert.deepEqual(strategy.symbols, ["TSMUSDT"]);
  const group = auto.createGroup({ name: "测试组合", members: [{ kind: "push" }] });
  assert.equal(auto.status().groups.length, 1);
  auto.archiveGroup(group);
  const after = auto.status();
  assert.equal(after.groups.length, 0);
  assert.deepEqual(after.strategies.map((item) => item.id), [id]);
});

test("成本：TradFi 合约按自己那套费率（空着就和加密一样）；滑点只扣钱、不改成交价——进场按市价滑点，止损类离场按止损滑点，第一目标的限价单不算", () => {
  const rows = [...BASE, ...PUSH, ...SECOND, ...TO_TARGET, [100.6, 100.7, 100.3, 100.4], [100.4, 101.5, 100.35, 101.4], [101.4, 101.6, 101.3, 101.55]];
  const base = { ...P, feeTaker: 0.00045, feeMaker: 0.00018, rebate: 0.2 };
  const plain = run(rows, base).at(-1);
  assert.equal(plain.type, "exit");
  assert.equal(plain.slippage, 0);
  // 空着 = 和原来一模一样（在跑的老策略就是这样）
  assert.deepEqual(run(rows, { ...base, feeTakerTradfi: null, feeMakerTradfi: null }).at(-1), plain);
  // TradFi 合约按自己的费率：进场吃单，第一目标那一半挂单 0，剩下那一半吃单
  const real = run(rows, { ...base, feeTakerTradfi: 0.00036, feeMakerTradfi: 0, rebate: 0.18 }).at(-1);
  const { qty, entry, exits: [first, rest] } = real.trade;
  assert.equal(first.price, 100.55);
  assert.ok(Math.abs(real.fees - (qty * entry * 0.00036 + rest.qty * rest.price * 0.00036) * 0.82) < 1e-12, `fees=${real.fees}`);
  assert.deepEqual(real.trade.exits, plain.trade.exits);
  // 加密合约不受 TradFi 那套影响
  const crypto = (p) => evaluate(series(rows), [], p, createState(), { rules: { ...TSM, kind: "crypto" }, equity: p.equity }).at(-1);
  assert.equal(crypto({ ...base, feeTakerTradfi: 0.00036, feeMakerTradfi: 0 }).fees, crypto(base).fees);
  // 滑点：成交价不变，钱少了「进场 × 市价滑点 + 止损类离场 × 止损滑点」，限价目标那一半不算
  const slipped = run(rows, { ...base, slipMarket: 0.0002, slipStop: 0.0005 }).at(-1);
  assert.equal(slipped.trade.entry, plain.trade.entry);
  assert.deepEqual(slipped.trade.exits, plain.trade.exits);
  const expected = qty * entry * 0.0002 + rest.qty * rest.price * 0.0005;
  assert.ok(Math.abs(slipped.slippage - expected) < 1e-12, `slippage=${slipped.slippage}`);
  assert.ok(Math.abs(slipped.pnl - (plain.pnl - expected)) < 1e-12);
  assert.ok(slipped.r < plain.r);
});

test("推动后反转：收盘平仓按市价滑点扣", () => {
  const flat = Array.from({ length: 60 }, () => [102.6, 102.7, 102.5, 102.6]);
  const rows = [...BASE, ...PUSH, ...SECOND, [102.95, 103, 102.5, 102.6], ...flat];
  const base = { ...P, feeTaker: 0.00045, feeMaker: 0, rebate: 0.2 };
  const plain = run(rows, base).at(-1);
  assert.equal(plain.reason, "收盘平仓");
  const slipped = run(rows, { ...base, slipMarket: 0.0002, slipStop: 0.0005 }).at(-1);
  const { qty, entry, exit } = slipped.trade;
  assert.equal(exit, plain.trade.exit);
  assert.ok(Math.abs(slipped.slippage - (qty * entry * 0.0002 + qty * exit * 0.0002)) < 1e-12, `slippage=${slipped.slippage}`);
});

test("复制策略时 TradFi 费率可以空着（= 和加密一样），也可以填自己的数；原策略不动", () => {
  const db = openDatabase(":memory:");
  setMeta(db, "auto.listVersion", 1);
  setMeta(db, "auto.strategiesVersion", 1);
  setMeta(db, "binance.symbolRules", { at: Date.now(), version: 2, rules: {} });
  setMeta(db, "auto.enabled", false);
  const auto = createAutoTrader(db, {});
  const id = auto.createStrategy({ kind: "push" });
  const paramsOf = (sid) => auto.status().strategies.find((item) => item.id === sid).params;
  assert.equal(paramsOf(id).feeTakerTradfi, null);
  const copy = auto.createStrategy({ from: id, params: { ...paramsOf(id), feeTakerTradfi: 0.00036, feeMakerTradfi: "", rebate: 0.18, slipMarket: 0.0002 } });
  assert.equal(paramsOf(copy).feeTakerTradfi, 0.00036);
  assert.equal(paramsOf(copy).feeMakerTradfi, null);
  assert.equal(paramsOf(copy).rebate, 0.18);
  assert.equal(paramsOf(copy).slipMarket, 0.0002);
  assert.equal(paramsOf(id).feeTakerTradfi, null);
  assert.equal(paramsOf(id).rebate, 0.2);
  assert.throws(() => auto.createStrategy({ from: id, params: { feeTakerTradfi: 0.01 } }), /feeTakerTradfi/);
});
