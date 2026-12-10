import assert from "node:assert/strict";
import test from "node:test";
import { BinanceBlockedError, afterBinanceResponse, beforeBinanceRequest, binanceBlockedUntil, isBinanceUrl } from "../server/market/binance-gate.mjs";

const response = (status, headers = {}) => ({ status, headers: { get: (name) => headers[name] ?? null } });

test("币安闸门：只管币安的地址；收到 418 后所有币安请求立刻停手，直到 retry-after 过去", async () => {
  assert.equal(isBinanceUrl("https://fapi.binance.com/fapi/v1/klines?symbol=ZECUSDT"), true);
  assert.equal(isBinanceUrl("https://qt.gtimg.cn/q=sh600000"), false);
  assert.equal(afterBinanceResponse(response(200, { "x-mbx-used-weight-1m": "40" })), true);
  await beforeBinanceRequest();
  assert.equal(binanceBlockedUntil(), 0);

  assert.equal(afterBinanceResponse(response(418, { "retry-after": "900" })), false);
  const until = binanceBlockedUntil();
  assert.ok(until > Date.now() + 890_000 && until <= Date.now() + 900_000);
  await assert.rejects(beforeBinanceRequest(), BinanceBlockedError);
  // 没有 headers 的响应（测试里的假 fetch）也不能出错
  assert.equal(afterBinanceResponse({ status: 200 }), true);
});
