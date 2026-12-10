import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getMeta, openDatabase } from "../server/db.mjs";
import { createBinanceClient, loadBinanceKeys, syncBinance } from "../server/binance-sync.mjs";

const DAY = 86_400_000;

test("读取 Key：只取币安两个字段，按顺序用第一个完整的文件，返回来源但不改动值", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "td-keys-"));
  const partial = path.join(dir, "a.env");
  const full = path.join(dir, "b.env");
  writeFileSync(partial, "BINANCE_API_KEY=only-key\n");
  writeFileSync(full, "# comment\nOTHER=1\nBINANCE_API_KEY=\"k\"\nBINANCE_API_SECRET=s\n");
  assert.deepEqual(loadBinanceKeys([path.join(dir, "missing.env"), partial, full]), { apiKey: "k", apiSecret: "s", source: full });
  assert.equal(loadBinanceKeys([partial]), null);
});

test("签名请求：带时间戳和 HMAC 签名，Key 放在请求头", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: new URL(url), headers: options.headers });
    if (url.includes("/fapi/v1/time")) return new Response(JSON.stringify({ serverTime: Date.now() }));
    return new Response("[]");
  };
  const client = createBinanceClient({ apiKey: "KEY", apiSecret: "SECRET", fetchImpl });
  await client.income(0, 1000);
  const signed = calls.find((call) => call.url.pathname === "/fapi/v1/income");
  const query = new URLSearchParams(signed.url.search);
  const signature = query.get("signature");
  query.delete("signature");
  assert.equal(signature, crypto.createHmac("sha256", "SECRET").update(query.toString()).digest("hex"));
  assert.equal(signed.headers["X-MBX-APIKEY"], "KEY");
});

test("userTrades 满 1000 条就二分时间窗，保证不截断", async () => {
  const fetchImpl = async (url) => {
    const params = new URL(url).searchParams;
    if (url.includes("/fapi/v1/time")) return new Response(JSON.stringify({ serverTime: Date.now() }));
    const from = Number(params.get("startTime"));
    const to = Number(params.get("endTime"));
    // 模拟：时间窗超过 1 天就返回满页
    const rows = to - from > DAY ? Array.from({ length: 1000 }, (_, i) => ({ id: i })) : [{ id: `${from}` }];
    return new Response(JSON.stringify(rows));
  };
  const client = createBinanceClient({ apiKey: "k", apiSecret: "s", fetchImpl });
  const rows = await client.userTrades("BTCUSDT", 0, 3 * DAY);
  assert.ok(rows.length >= 4);
  assert.ok(rows.every((row) => typeof row.id === "string"));
});

test("增量同步：资金流水去重入库，按流水里出现的标的 + 持仓标的拉成交，并记下同步位置", async () => {
  const db = openDatabase(":memory:");
  const now = Date.parse("2026-10-15T00:00:00Z");
  const requested = [];
  const client = {
    income: async (from, to) => {
      requested.push(["income", from, to]);
      return [
        { incomeType: "COMMISSION", income: "-0.1", asset: "USDT", time: now - 1000, tranId: 1, symbol: "ZECUSDT", tradeId: "7" },
        { incomeType: "COMMISSION", income: "-0.1", asset: "USDT", time: now - 1000, tranId: 1, symbol: "ZECUSDT", tradeId: "7" },
        { incomeType: "TRANSFER", income: "5", asset: "USDT", time: now - 500, tranId: 2, symbol: "" },
      ];
    },
    openPositionSymbols: async () => ["SOLUSDT"],
    userTrades: async (symbol, from, to) => {
      requested.push(["trades", symbol, from, to]);
      return symbol === "ZECUSDT" ? [{ id: 7, symbol, time: now - 1000, side: "BUY", price: "1", qty: "1", commission: "0.1", commissionAsset: "USDT" }] : [];
    },
  };
  const result = await syncBinance(db, client, { now });
  assert.equal(result.addedIncome, 2);
  assert.equal(result.addedTrades, 1);
  assert.deepEqual(result.symbols.sort(), ["SOLUSDT", "ZECUSDT"]);
  assert.equal(getMeta(db, "binance.incomeSyncedTo"), now);
  // 第一次同步从 90 天前开始，后面只从上次位置往回重叠 1 小时
  assert.equal(requested[0][1], now - 90 * DAY - 3600_000 < now - 92 * DAY ? now - 92 * DAY : now - 90 * DAY - 3600_000);
  const again = await syncBinance(db, client, { now: now + 60_000 });
  assert.equal(again.addedIncome, 0);
  assert.equal(again.addedTrades, 0);
  assert.equal(requested.at(-3)[1], now - 3600_000);
});
