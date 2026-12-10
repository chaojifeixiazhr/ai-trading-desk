import assert from "node:assert/strict";
import test from "node:test";
import { buildRounds, mergeOrderFills } from "../server/domain/rounds.mjs";

let seq = 0;
const fill = (time, side, price, qty, extra = {}) => ({ id: `f${seq++}`, source: "test", market: "cn", symbol: "118070", name: "南芯转债", time, side, positionSide: "LONG", price, qty, fee: 0.5, rebate: 0, realizedPnl: null, currency: "CNY", ...extra });

test("A 股多头：分批买入、分批卖出，空仓即成一个回合", () => {
  const { rounds, open } = buildRounds([
    fill(1000, "BUY", 100, 10),
    fill(2000, "BUY", 110, 10),
    fill(3000, "SELL", 120, 5),
    fill(4000, "SELL", 120, 15),
  ]);
  assert.equal(open.length, 0);
  assert.equal(rounds.length, 1);
  const [round] = rounds;
  assert.equal(round.direction, "LONG");
  assert.equal(round.entryPrice, 105);
  assert.equal(round.exitPrice, 120);
  assert.equal(round.gross, 300);
  assert.equal(round.fees, 2);
  assert.equal(round.net, 298);
  assert.equal(round.holdingMs, 3000);
  assert.equal(round.averagedDown, 0);
  assert.equal(round.id, "cn:118070:LONG:1000");
});

test("浮亏时以更差价格加仓记为摊平；没有开仓的卖出被跳过；未平仓的进入持仓列表", () => {
  const { rounds, open } = buildRounds([
    fill(500, "SELL", 99, 10),                // 导入范围之前的持仓，无法还原成本
    fill(1000, "BUY", 100, 10),
    fill(2000, "BUY", 95, 10),                // 更差价格加仓
    fill(3000, "SELL", 101, 20),
    fill(5000, "BUY", 102, 3),                // 还没平
  ]);
  assert.equal(rounds.length, 1);
  assert.equal(rounds[0].averagedDown, 1);
  assert.equal(rounds[0].gross, 101 * 20 - (1000 + 950));
  assert.deepEqual(open.map((item) => [item.symbol, item.position]), [["118070", 3]]);
});

test("币安空单：卖出开仓、买入平仓，用交易所的已实现盈亏，并扣手续费、加返佣", () => {
  const binance = (time, side, price, qty, realizedPnl) => fill(time, side, price, qty, { market: "binance", symbol: "ZECUSDT", positionSide: "SHORT", currency: "USDT", fee: 0.1, rebate: 0.02, realizedPnl });
  const { rounds } = buildRounds([binance(1000, "SELL", 100, 1, 0), binance(2000, "BUY", 95, 1, 4.9)]);
  assert.equal(rounds[0].direction, "SHORT");
  assert.equal(rounds[0].gross, 4.9);
  assert.ok(Math.abs(rounds[0].net - (4.9 - 0.2 + 0.04)) < 1e-9);
  assert.equal(rounds[0].movePct, 5);
});

test("资金费和强平按时间落到当时持有的回合上", () => {
  const binance = (time, side, price, qty) => fill(time, side, price, qty, { market: "binance", symbol: "SOLUSDT", currency: "USDT", fee: 0, realizedPnl: null });
  const { rounds } = buildRounds([binance(1000, "BUY", 10, 1), binance(9000, "SELL", 11, 1)], {
    fundings: [{ symbol: "SOLUSDT", time: 5000, amount: -0.3 }, { symbol: "SOLUSDT", time: 20000, amount: -9 }],
    liquidations: [{ symbol: "SOLUSDT", time: 9500, amount: -0.5 }],
  });
  assert.equal(rounds[0].funding, -0.3);
  // 毛利 1 + 资金费 -0.3 + 强平清算费 -0.5
  assert.ok(Math.abs(rounds[0].net - 0.2) < 1e-9);
  assert.equal(rounds[0].liquidated, true);
  assert.equal(rounds[0].liquidationFee, -0.5);
});

test("同一标的多空两个方向互不干扰（币安双向持仓）", () => {
  const longFill = (time, side) => fill(time, side, 10, 1, { market: "binance", symbol: "BTCUSDT", positionSide: "LONG", currency: "USDT" });
  const shortFill = (time, side) => fill(time, side, 10, 1, { market: "binance", symbol: "BTCUSDT", positionSide: "SHORT", currency: "USDT" });
  const { rounds } = buildRounds([longFill(1, "BUY"), shortFill(2, "SELL"), longFill(3, "SELL"), shortFill(4, "BUY")]);
  assert.deepEqual(rounds.map((round) => round.direction), ["LONG", "SHORT"]);
});

test("同一次下单拆成的多笔成交合并为一笔均价；不会误判成亏损加仓", () => {
  const order = (time, side, price, qty, orderId, realizedPnl = 0) => fill(time, side, price, qty, { market: "binance", symbol: "ZECUSDT", positionSide: "SHORT", currency: "USDT", fee: 0.1, rebate: 0.01, realizedPnl, orderId });
  // 一笔市价空单吃了三档：成交价越来越高（对空单是「更差」），拆开算会被当成两次摊平
  const raw = [order(1000, "SELL", 99, 1, "A"), order(1001, "SELL", 100, 2, "A"), order(1002, "SELL", 101, 1, "A"), order(5000, "BUY", 95, 4, "B", 21)];
  const merged = mergeOrderFills(raw);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, raw[0].id);
  assert.equal(merged[0].time, 1000);
  assert.equal(merged[0].qty, 4);
  assert.equal(merged[0].price, 100);
  assert.equal(merged[0].parts, 3);
  assert.ok(Math.abs(merged[0].fee - 0.3) < 1e-9);
  assert.equal(buildRounds(raw).rounds[0].averagedDown, 2);
  const [round] = buildRounds(merged).rounds;
  assert.equal(round.averagedDown, 0);
  assert.equal(round.fillCount, 2);
  assert.equal(round.id, buildRounds(raw).rounds[0].id);
  assert.ok(Math.abs(round.net - buildRounds(raw).rounds[0].net) < 1e-9);
});

test("中间夹了别的成交、或没有订单号且间隔超过 60 秒的，不合并", () => {
  const withOrder = (time, side, qty, orderId) => fill(time, side, 10, qty, { market: "binance", symbol: "ETHUSDT", currency: "USDT", orderId });
  // 限价单分两次成交，中间先平掉了一部分：合并会改变开平顺序
  assert.equal(mergeOrderFills([withOrder(1000, "BUY", 1, "A"), withOrder(2000, "SELL", 1, "B"), withOrder(3000, "BUY", 1, "A")]).length, 3);
  // 银河没有订单号：30 秒内同方向连着成交算一次，隔 2 分钟算另一次
  const cn = [fill(0, "BUY", 10, 100), fill(30_000, "BUY", 10.1, 100), fill(150_000, "BUY", 10.2, 100)];
  assert.deepEqual(mergeOrderFills(cn).map((item) => item.qty), [200, 100]);
});
