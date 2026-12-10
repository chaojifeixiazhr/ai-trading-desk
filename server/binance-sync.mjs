// 币安 U 本位合约实时同步：逐笔成交、资金流水（手续费 / 返佣 / 资金费 / 强平 / 已实现盈亏）。
// 增量：记住每条流同步到哪里，每次只拉新的；原始记录永久存进 SQLite（币安的资金流水只保留约 3 个月）。
// 只需要「只读」权限的 API Key。Key 的值不会出现在日志、页面或接口返回里。
import { BinanceBlockedError, afterBinanceResponse, beforeBinanceRequest } from "./market/binance-gate.mjs";
import crypto from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { getMeta, setMeta, upsertAssetPrices, upsertBinanceIncome, upsertBinanceTrades } from "./db.mjs";
import { binanceBars } from "./market/candles.mjs";

const DAY = 86_400_000;

// 按顺序找第一个同时有 Key 和 Secret 的 .env 文件；只读取这两个字段
export const loadBinanceKeys = (files) => {
  for (const file of files) {
    if (!file || !existsSync(file)) continue;
    const env = {};
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const match = line.match(/^\s*(BINANCE_API_KEY|BINANCE_API_SECRET)\s*=\s*(.*?)\s*$/);
      if (match) env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
    }
    if (env.BINANCE_API_KEY && env.BINANCE_API_SECRET) return { apiKey: env.BINANCE_API_KEY, apiSecret: env.BINANCE_API_SECRET, source: file };
  }
  return null;
};

export const createBinanceClient = ({ apiKey, apiSecret, base = "https://fapi.binance.com", fetchImpl = fetch }) => {
  let offset = 0;
  let offsetAt = 0;
  const raw = async (path, params = {}, signed = false) => {
    const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value != null).map(([key, value]) => [key, String(value)]));
    if (signed) {
      query.set("timestamp", String(Date.now() + offset));
      query.set("recvWindow", "10000");
      query.set("signature", crypto.createHmac("sha256", apiSecret).update(query.toString()).digest("hex"));
    }
    await beforeBinanceRequest();
    const response = await fetchImpl(`${base}${path}?${query}`, { headers: signed ? { "X-MBX-APIKEY": apiKey } : {}, signal: AbortSignal.timeout(15_000) });
    if (!afterBinanceResponse(response)) throw new BinanceBlockedError();
    const text = await response.text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    if (!response.ok) {
      const error = new Error(body?.code === -2015 || response.status === 401 ? "API Key 无效或没有读取权限" : `币安接口错误 ${body?.code ?? response.status}: ${body?.msg ?? text}`);
      error.code = body?.code;
      throw error;
    }
    return body;
  };
  const syncTime = async () => {
    if (Date.now() - offsetAt < 5 * 60_000) return;
    try { offset = Number((await raw("/fapi/v1/time")).serverTime) - Date.now(); } catch { offset = 0; }
    offsetAt = Date.now();
  };
  const signedGet = async (path, params) => {
    for (let attempt = 1; ; attempt += 1) {
      await syncTime();
      try {
        return await raw(path, params, true);
      } catch (error) {
        // 时间窗偏差、限流、网络抖动：重新校时后重试
        const retriable = error.code === -1021 || error.code === -1003 || error.code === -1001 || error.name === "TypeError" || error.name === "TimeoutError";
        if (!retriable || attempt >= 3) throw error;
        if (error.code === -1021) offsetAt = 0;
        await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
      }
    }
  };
  return {
    // userTrades：单次时间窗最多 7 天、单页最多 1000 条；满页就二分，保证不截断
    async userTrades(symbol, fromMs, toMs) {
      const fetchWindow = async (from, to) => {
        const batch = await signedGet("/fapi/v1/userTrades", { symbol, startTime: from, endTime: to, limit: 1000 });
        if (!Array.isArray(batch) || batch.length < 1000 || to - from <= 1000) return Array.isArray(batch) ? batch : [];
        const middle = Math.floor((from + to) / 2);
        return [...await fetchWindow(from, middle), ...await fetchWindow(middle + 1, to)];
      };
      const rows = [];
      for (let from = fromMs; from <= toMs; from += 7 * DAY) rows.push(...await fetchWindow(from, Math.min(from + 7 * DAY - 1, toMs)));
      return rows;
    },
    // income：按 7 天分块 + 分页
    async income(fromMs, toMs) {
      const rows = [];
      for (let from = fromMs; from <= toMs; from += 7 * DAY) {
        const to = Math.min(from + 7 * DAY - 1, toMs);
        for (let page = 1; page <= 100; page += 1) {
          const batch = await signedGet("/fapi/v1/income", { startTime: from, endTime: to, page, limit: 1000 });
          if (!Array.isArray(batch) || !batch.length) break;
          rows.push(...batch);
          if (batch.length < 1000) break;
        }
      }
      return rows;
    },
    // 账户余额（只读）：自动交易按它算仓位
    async account() {
      const account = await signedGet("/fapi/v2/account", {});
      return { wallet: Number(account.totalWalletBalance), available: Number(account.availableBalance), at: Date.now() };
    },
    async openPositionSymbols() {
      const positions = await signedGet("/fapi/v2/positionRisk", {});
      return (Array.isArray(positions) ? positions : []).filter((item) => Math.abs(Number(item.positionAmt)) > 0).map((item) => item.symbol);
    },
  };
};

// 非 USDT 计价的手续费 / 返佣（主要是 BNB）需要当时的价格折算；缺哪段补哪段（公开行情，不需要 Key）
export const backfillAssetPrices = async (db) => {
  const rows = db.prepare(`select json_extract(raw, '$.commissionAsset') as asset, min(time) as first, max(time) as last from binance_trades
    where json_extract(raw, '$.commissionAsset') not in ('USDT', 'USDC') group by asset`).all();
  let added = 0;
  for (const row of rows) {
    const known = db.prepare("select min(time) as first, max(time) as last from asset_prices where asset = ?").get(row.asset);
    const needFrom = known.first == null || known.first > row.first ? row.first - 2 * 3600_000 : null;
    const needTo = known.last == null || known.last < row.last ? row.last + 3600_000 : null;
    if (needFrom == null && needTo == null) continue;
    const from = needFrom ?? known.last;
    const to = needTo ?? known.first;
    const bars = await binanceBars(`${row.asset}USDT`, "1h", Math.floor(from / 1000), Math.ceil(Math.max(to, from) / 1000));
    added += upsertAssetPrices(db, row.asset, bars.map((bar) => ({ time: bar.end * 1000 - 1, price: bar.close })));
  }
  return added;
};

export const syncBinance = async (db, client, { now = Date.now() } = {}) => {
  const lastIncome = getMeta(db, "binance.incomeSyncedTo") ?? db.prepare("select max(time) as t from binance_income").get().t ?? now - 90 * DAY;
  const from = Math.max(lastIncome - 3600_000, now - 92 * DAY);
  const incomes = await client.income(from, now);
  const addedIncome = upsertBinanceIncome(db, incomes);
  setMeta(db, "binance.incomeSyncedTo", now);
  // 这段时间里有过成交的标的（每笔成交都会产生手续费流水）+ 当前持仓的标的
  const symbols = new Set(incomes.filter((record) => record.symbol && ["COMMISSION", "REALIZED_PNL", "COMMISSION_REBATE"].includes(record.incomeType)).map((record) => record.symbol));
  try { for (const symbol of await client.openPositionSymbols()) symbols.add(symbol); } catch { /* 持仓查询失败不影响成交同步 */ }
  let addedTrades = 0;
  for (const symbol of symbols) {
    const synced = getMeta(db, `binance.tradesSyncedTo.${symbol}`) ?? db.prepare("select max(time) as t from binance_trades where symbol = ?").get(symbol).t ?? from;
    const trades = await client.userTrades(symbol, Math.max(Math.min(synced, from) - 3600_000, now - 180 * DAY), now);
    addedTrades += upsertBinanceTrades(db, trades);
    setMeta(db, `binance.tradesSyncedTo.${symbol}`, now);
  }
  let addedPrices = 0;
  try { addedPrices = await backfillAssetPrices(db); } catch { /* 折算价格下次再补 */ }
  return { addedTrades, addedIncome, addedPrices, symbols: [...symbols] };
};
