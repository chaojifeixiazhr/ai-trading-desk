import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRounds, mergeOrderFills } from "../server/domain/rounds.mjs";
import { gateFillsFromTrade, parseGateArchives } from "../server/importers/gate.mjs";

const H = 3_600_000;
const base = { account: "a1", contract: "ETH_USDT", multiplier: 0.01, pointFee: 0, orderId: "" };

test("开多 / 平多：张数折成币数，盈亏按价差算", () => {
  const trades = [
    { ...base, id: "1", time: 10 * H, size: 100, closeSize: 0, price: 3000, fee: 0.15 },
    { ...base, id: "2", time: 11 * H, size: -100, closeSize: -100, price: 3030, fee: 0.15 },
  ];
  const { fills } = parseGateArchives({ trades, accounts: [{ id: "a1", name: "主号" }] });
  assert.deepEqual(fills.map((f) => [f.side, f.positionSide, f.qty]), [["BUY", "LONG", 1], ["SELL", "LONG", 1]]);
  assert.equal(fills[0].name, "ETH · 主号");
  const { rounds } = buildRounds(mergeOrderFills(fills));
  assert.equal(rounds.length, 1);
  assert.equal(rounds[0].market, "gate");
  assert.equal(rounds[0].direction, "LONG");
  assert.ok(Math.abs(rounds[0].gross - 30) < 1e-9);
  assert.ok(Math.abs(rounds[0].net - 29.7) < 1e-9);
});

test("反手成交拆成平空 + 开多，手续费按张数分", () => {
  const parts = gateFillsFromTrade({ ...base, id: "9", time: H, size: 30, closeSize: 10, price: 100, fee: 0.3 });
  assert.deepEqual(parts.map((f) => [f.side, f.positionSide, f.qty]), [["BUY", "SHORT", 0.1], ["BUY", "LONG", 0.2]]);
  assert.ok(Math.abs(parts[0].fee - 0.1) < 1e-12 && Math.abs(parts[1].fee - 0.2) < 1e-12);
});

test("返佣按到账时间往前推 2 小时，按手续费比例分到那个小时的成交", () => {
  const trades = [
    { ...base, id: "1", time: 10 * H + 60_000, size: 100, closeSize: 0, price: 3000, fee: 0.3 },
    { ...base, id: "2", time: 10 * H + 120_000, size: -100, closeSize: -100, price: 3000, fee: 0.1 },
  ];
  const incomes = [
    { account: "a1", type: "rebate", time: 12 * H + 10 * 60_000, amount: 0.2 },
    { account: "other", type: "rebate", time: 12 * H + 10 * 60_000, amount: 5 },
  ];
  const { fills, unmatchedRebate } = parseGateArchives({ trades, incomes });
  assert.ok(Math.abs(fills[0].rebate - 0.15) < 1e-12);
  assert.ok(Math.abs(fills[1].rebate - 0.05) < 1e-12);
  assert.equal(unmatchedRebate, 5);
});

test("不同账号同一合约各算各的持仓，资金费挂到对应账号的回合", () => {
  const trades = [
    { ...base, id: "1", time: 1 * H, size: 100, closeSize: 0, price: 100, fee: 0 },
    { ...base, account: "a2", id: "1", time: 2 * H, size: -100, closeSize: 0, price: 100, fee: 0 },
    { ...base, id: "2", time: 9 * H, size: -100, closeSize: -100, price: 110, fee: 0 },
    { ...base, account: "a2", id: "2", time: 10 * H, size: 100, closeSize: 100, price: 90, fee: 0 },
  ];
  const incomes = [{ account: "a2", type: "fund", time: 8 * H, contract: "ETH_USDT", amount: -0.5 }];
  const { fills, fundings } = parseGateArchives({ trades, incomes });
  const { rounds } = buildRounds(mergeOrderFills(fills), { fundings });
  assert.equal(rounds.length, 2);
  const long = rounds.find((r) => r.direction === "LONG");
  const short = rounds.find((r) => r.direction === "SHORT");
  assert.equal(long.account, "a1");
  assert.ok(Math.abs(long.net - 10) < 1e-9);
  assert.equal(short.account, "a2");
  assert.ok(Math.abs(short.net - 9.5) < 1e-9);
});
