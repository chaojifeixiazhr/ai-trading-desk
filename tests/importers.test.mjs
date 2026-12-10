import assert from "node:assert/strict";
import test from "node:test";
import { parseBinanceArchives, toUsdt } from "../server/importers/binance.mjs";
import { detectGalaxyTable, galaxyFills, parseGalaxyTable } from "../server/importers/galaxy.mjs";

test("币安：BNB 手续费按当时的小时价折成 USDT，返佣按成交号挂回，资金费和强平单独取出", () => {
  const priceSeries = { BNB: [{ time: 1000, price: 600 }, { time: 5000, price: 700 }] };
  assert.ok(Math.abs(toUsdt("0.001", "BNB", 6000, priceSeries) - 0.7) < 1e-12);
  assert.equal(toUsdt("0.5", "USDT", 0, priceSeries), 0.5);
  assert.equal(toUsdt("1", "ETH", 0, priceSeries), null);
  const { fills, fundings, liquidations } = parseBinanceArchives({
    trades: [{ id: 11, orderId: 9, symbol: "ZECUSDT", side: "SELL", positionSide: "SHORT", price: "100", qty: "2", realizedPnl: "0", commission: "0.001", commissionAsset: "BNB", time: 2000 }],
    incomes: [
      { incomeType: "COMMISSION_REBATE", income: "0.05", asset: "USDT", time: 2000, tradeId: "11", symbol: "ZECUSDT" },
      { incomeType: "FUNDING_FEE", income: "-0.2", asset: "USDT", time: 3000, symbol: "ZECUSDT" },
      { incomeType: "INSURANCE_CLEAR", income: "-1", asset: "USDT", time: 4000, symbol: "ZECUSDT" },
      { incomeType: "TRANSFER", income: "10", asset: "USDT", time: 1, symbol: "" },
    ],
    priceSeries,
  });
  assert.deepEqual(fills[0], { id: "binance:11", source: "binance", market: "binance", symbol: "ZECUSDT", name: "ZEC", time: 2000, side: "SELL", positionSide: "SHORT", price: 100, qty: 2, fee: 0.6, feeEstimated: false, rebate: 0.05, realizedPnl: 0, currency: "USDT", orderId: "9" });
  assert.deepEqual(fundings, [{ symbol: "ZECUSDT", time: 3000, amount: -0.2 }]);
  assert.deepEqual(liquidations, [{ symbol: "ZECUSDT", time: 4000, amount: -1 }]);
});

test("银河：交割单费用按日期 + 代码 + 方向匹配，合并行按成交额分摊，匹配不上的按同类实际费率估算", () => {
  const trades = [
    { date: "20260901", time: "09:31:00", symbol: "118070", name: "南芯转债", side: "证券买入", price: 100, quantity: 10, tradeId: "1" },
    { date: "20260901", time: "09:35:00", symbol: "118070", name: "南芯转债", side: "证券买入", price: 100, quantity: 30, tradeId: "2" },
    { date: "20260902", time: "10:00:00", symbol: "118070", name: "南芯转债", side: "证券卖出", price: 110, quantity: 40, tradeId: "3" },
    { date: "20260903", time: "10:00:00", symbol: "204001", name: "GC001", side: "证券买入", price: 1, quantity: 1, tradeId: "4" },
  ];
  const settlement = [{ 交割日期: "20260901", 证券代码: '="118070"', 业务类型: "证券买入", 成交金额: "4000", 佣金: '="0.40"', 印花税: "", 过户费: '="0"' }];
  const fills = galaxyFills(trades, settlement);
  assert.equal(fills.length, 3);
  assert.ok(Math.abs(fills[0].fee - 0.1) < 1e-9);
  assert.ok(Math.abs(fills[1].fee - 0.3) < 1e-9);
  assert.equal(fills[1].feeEstimated, false);
  assert.ok(Math.abs(fills[2].fee - 4400 * 0.0001) < 1e-9);
  assert.equal(fills[2].feeEstimated, true);
  assert.equal(fills[0].time, Date.parse("2026-09-01T09:31:00+08:00"));
  assert.equal(fills[2].side, "SELL");
});

test("识别银河导出文件：历史成交 / 交割单", () => {
  const trades = detectGalaxyTable(parseGalaxyTable("﻿成交日期\t成交时间\t证券代码\t证券名称\t买卖标志\t成交价格\t成交数量\t成交金额\t成交编号\n20260901\t09:31:00\t=\"118070\"\t南芯转债\t证券买入\t100\t10\t1000\t=\"77\"\n"));
  assert.equal(trades.type, "trades");
  assert.deepEqual(trades.trades[0], { date: "20260901", time: "09:31:00", symbol: "118070", name: "南芯转债", side: "证券买入", price: 100, quantity: 10, amount: 1000, tradeId: "77" });
  assert.equal(detectGalaxyTable(parseGalaxyTable("交割日期\t业务类型\t发生金额\n20260901\t证券买入\t-1000\n")).type, "settlement");
  assert.equal(detectGalaxyTable(parseGalaxyTable("a\tb\n1\t2\n")).type, "unknown");
});
