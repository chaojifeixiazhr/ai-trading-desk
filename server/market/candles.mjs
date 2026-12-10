// K 线：拉取 + 写入 SQLite 缓存。统一格式 { start, end, open, high, low, close, volume }（秒）。
// 数据源（旧项目里实测过）：A 股走腾讯（东方财富在本机经常被断连），新浪兜底；币安走官方 fapi，可按时间范围取。
// 拉到的 K 线都存下来，所以历史越用越全——这正是旧工具做 MAE / MFE 时缺的东西。

import { BinanceBlockedError, afterBinanceResponse, beforeBinanceRequest, isBinanceUrl } from "./binance-gate.mjs";

const HEADERS = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) TradeDesk/1.0" };
export const STEP = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 14400, "1D": 86400, "1W": 604800, "1M": 2_592_000 };

export const fetchText = async (url, { encoding = "utf-8", timeoutMs = 8000, headers = {} } = {}) => {
  const binance = isBinanceUrl(url);
  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      if (binance) await beforeBinanceRequest();
      const response = await fetch(url, { headers: { ...HEADERS, ...headers }, signal: AbortSignal.timeout(timeoutMs) });
      // 币安限流 / 封禁：记下解封时间，立刻停手，不重试
      if (binance && !afterBinanceResponse(response)) throw new BinanceBlockedError();
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return new TextDecoder(encoding).decode(await response.arrayBuffer());
    } catch (error) {
      lastError = error;
      if (error instanceof BinanceBlockedError) break;
    }
  }
  throw lastError;
};

export const cnCode = (symbol) => {
  const code = String(symbol);
  if (/^(4|8|92)/.test(code)) return `bj${code}`;
  if (/^(5|6|9)/.test(code) || /^(110|111|113|118)/.test(code)) return `sh${code}`;
  return `sz${code}`;
};

const shanghaiSeconds = (text) => {
  const value = String(text);
  const iso = value.length >= 12 && /^\d+$/.test(value)
    ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T${value.slice(8, 10)}:${value.slice(10, 12)}:00+08:00`
    : /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T15:00:00+08:00` : `${value.replace(" ", "T")}+08:00`;
  return Math.floor(Date.parse(iso) / 1000);
};

// ── 币安：按时间范围分页（单次最多 1500 根）
const BINANCE_INTERVAL = { "1m": "1m", "5m": "5m", "15m": "15m", "1h": "1h", "4h": "4h", "1D": "1d", "1W": "1w", "1M": "1M" };
export const binanceBars = async (symbol, interval, fromSec, toSec) => {
  const bars = [];
  let cursor = fromSec * 1000;
  const end = toSec * 1000;
  // 分页上限放宽到 400 页（60 万根）：一年的 5 分钟线就有 10 万根；节奏由币安闸门控制
  for (let page = 0; page < 400 && cursor <= end; page += 1) {
    const url = `https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${BINANCE_INTERVAL[interval]}&startTime=${cursor}&endTime=${end}&limit=1500`;
    const rows = JSON.parse(await fetchText(url, { timeoutMs: 10000 }));
    if (!Array.isArray(rows)) throw new Error(rows?.msg || "币安 K 线不可用");
    if (!rows.length) break;
    for (const row of rows) {
      bars.push({ start: row[0] / 1000, end: row[0] / 1000 + STEP[interval], open: +row[1], high: +row[2], low: +row[3], close: +row[4], volume: +row[5], quoteVolume: +row[7] });
    }
    if (rows.length < 1500) break;
    cursor = rows.at(-1)[0] + 1;
  }
  return bars;
};
export const binanceLatestBars = async (symbol, interval, limit = 800) => {
  const rows = JSON.parse(await fetchText(`https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${BINANCE_INTERVAL[interval]}&limit=${limit}`, { timeoutMs: 10000 }));
  if (!Array.isArray(rows)) throw new Error(rows?.msg || "币安 K 线不可用");
  // quoteVolume：成交额。只有这里（实时K 线）带，放量大K 用它算量，和研究口径一样；存进库的历史K 线没有这个字段
  return rows.map((row) => ({ start: row[0] / 1000, end: row[0] / 1000 + STEP[interval], open: +row[1], high: +row[2], low: +row[3], close: +row[4], volume: +row[5], quoteVolume: +row[7] }));
};
// 合约的第一根日线（秒），就是上线那天：startTime=0、limit=1 只要 1 根，权重 1。K 线回放挑随机起点时用
export const binanceFirstBarTime = async (symbol) => {
  const rows = JSON.parse(await fetchText(`https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=1d&startTime=0&limit=1`, { timeoutMs: 10000 }));
  if (!Array.isArray(rows) || !rows.length) throw new Error(rows?.msg || "币安没有这个合约的 K 线");
  return rows[0][0] / 1000;
};

// ── A 股：腾讯（分钟线最多 800 根，时间是 K 线结束时刻；日线以上可到上千根）
const TENCENT_MINUTE = { "1m": "m1", "5m": "m5", "15m": "m15", "1h": "m60" };
const TENCENT_PERIOD = { "1D": "day", "1W": "week", "1M": "month" };
export const tencentBars = async (code, interval) => {
  const minute = TENCENT_MINUTE[interval];
  const url = minute
    ? `https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=${code},${minute},,800`
    : `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${code},${TENCENT_PERIOD[interval] || "day"},,,1000,`;
  const payload = JSON.parse(await fetchText(url));
  const block = payload?.data?.[code];
  const key = minute || TENCENT_PERIOD[interval] || "day";
  const rows = block?.[key] || block?.[`qfq${key}`] || [];
  if (!rows.length) throw new Error("腾讯暂无 K 线");
  const step = STEP[interval];
  return rows.map((row) => {
    const end = minute ? shanghaiSeconds(row[0]) : shanghaiSeconds(row[0]);
    return { start: minute ? end - step : end - 5.5 * 3600, end, open: +row[1], close: +row[2], high: +row[3], low: +row[4], volume: +row[5] || 0 };
  }).filter((bar) => Number.isFinite(bar.end) && bar.high > 0);
};

// ── A 股兜底：新浪（各周期约 1000 根：5 分钟约 20 个交易日、15 分钟约 3 个月、60 分钟约 1 年）
const SINA_SCALE = { "1m": 1, "5m": 5, "15m": 15, "1h": 60, "1D": 240 };
export const sinaBars = async (code, interval) => {
  const text = await fetchText(`https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20_k=/CN_MarketDataService.getKLineData?symbol=${code}&scale=${SINA_SCALE[interval] || 60}&ma=no&datalen=1000`, { headers: { Referer: "https://finance.sina.com.cn/" } });
  const match = text.match(/var\s+_k=\((\[.*\])\);?\s*$/s);
  if (!match) throw new Error("新浪暂无 K 线");
  const step = interval === "1D" ? 5.5 * 3600 : STEP[interval];
  return JSON.parse(match[1]).map((item) => {
    const end = shanghaiSeconds(item.day.length === 10 ? item.day : item.day);
    return { start: end - step, end, open: +item.open, high: +item.high, low: +item.low, close: +item.close, volume: +item.volume };
  });
};

// ── 美股本身（Yahoo 日线，拆股已复权；和纳斯达克官网对过数，收盘价一致）。只用来回测：币安的股票合约才上线几个月，历史不够
// 每根按美国交易日的 UTC 0 点算起、到第二天 0 点（和币安日线一样的口径）
export const yahooBars = async (ticker, interval, fromSec, toSec) => {
  if (interval !== "1D") throw new Error("美股历史目前只接了日线");
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?period1=${Math.max(0, Math.floor(fromSec))}&period2=${Math.floor(toSec)}&interval=1d`;
  const body = JSON.parse(await fetchText(url, { timeoutMs: 20_000 }));
  const result = body?.chart?.result?.[0];
  if (!result?.timestamp) throw new Error(body?.chart?.error?.description || "Yahoo 没有这只股票的日线");
  const quote = result.indicators.quote[0];
  const bars = [];
  result.timestamp.forEach((time, index) => {
    const [open, high, low, close] = [quote.open[index], quote.high[index], quote.low[index], quote.close[index]];
    if ([open, high, low, close].some((value) => value == null)) return;
    const start = Math.floor(time / 86400) * 86400;
    bars.push({ start, end: start + 86400, open, high, low, close, volume: quote.volume[index] || 0 });
  });
  return bars;
};

// ── Gate 合约（公开接口，不用 Key）：一次最多 2000 根，按时间窗口分段拉
const GATE_INTERVAL = { "1m": "1m", "5m": "5m", "15m": "15m", "1h": "1h", "4h": "4h", "1D": "1d", "1W": "7d", "1M": "30d" };
export const gateBars = async (contract, interval, fromSec, toSec) => {
  const step = STEP[interval];
  if (!GATE_INTERVAL[interval]) throw new Error(`Gate 没有 ${interval} K 线`);
  const bars = [];
  for (let start = Math.floor(fromSec / step) * step, page = 0; start <= toSec && page < 200; start += 1999 * step, page += 1) {
    const end = Math.min(toSec, start + 1999 * step);
    const url = `https://api.gateio.ws/api/v4/futures/usdt/candlesticks?contract=${encodeURIComponent(contract)}&interval=${GATE_INTERVAL[interval]}&from=${start}&to=${end}`;
    const rows = JSON.parse(await fetchText(url, { timeoutMs: 10000 }));
    if (!Array.isArray(rows)) throw new Error(rows?.message || "Gate K 线不可用");
    for (const row of rows) bars.push({ start: Number(row.t), end: Number(row.t) + step, open: +row.o, high: +row.h, low: +row.l, close: +row.c, volume: +row.v });
  }
  return bars;
};

// SQLite 读出来的每一行是「无原型」对象，V8 按字典存，一根 K 线约 630 字节；换成固定形状的普通对象约 190 字节。
// 回测一次要装上百万根 5 分钟线，这一步决定了 1GB 的云服务器跑不跑得动
const compact = (rows) => rows.map((row) => ({ start: row.start, end: row.end, open: row.open, high: row.high, low: row.low, close: row.close, volume: row.volume }));

export const createCandleStore = (db) => {
  const upsert = db.prepare(`insert into candles (market, symbol, interval, start, end_time, open, high, low, close, volume) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    on conflict(market, symbol, interval, start) do update set end_time = excluded.end_time, open = excluded.open, high = excluded.high, low = excluded.low, close = excluded.close, volume = excluded.volume`);
  const rangeQuery = db.prepare("select start, end_time as end, open, high, low, close, volume from candles where market = ? and symbol = ? and interval = ? and end_time > ? and start < ? order by start");
  const coverageQuery = db.prepare("select min(start) as first, max(end_time) as last, count(*) as n from candles where market = ? and symbol = ? and interval = ?");
  const fetchedAt = new Map();
  const latestQuery = db.prepare("select * from (select start, end_time as end, open, high, low, close, volume from candles where market = ? and symbol = ? and interval = ? order by start desc limit ?) order by start");
  const save = (market, symbol, interval, bars) => {
    db.exec("begin");
    try {
      for (const bar of bars) upsert.run(market, symbol, interval, bar.start, bar.end, bar.open, bar.high, bar.low, bar.close, bar.volume);
      db.exec("commit");
    } catch (error) {
      db.exec("rollback");
      throw error;
    }
  };
  const fetchLatest = async (market, symbol, interval) => {
    if (market === "binance") return binanceLatestBars(symbol, interval, 1000);
    if (market === "gate") { const now = Math.floor(Date.now() / 1000); return gateBars(symbol, interval, now - 1000 * STEP[interval], now); }
    const code = cnCode(symbol);
    try { return await tencentBars(code, interval); }
    catch { return sinaBars(code, interval); }
  };
  return {
    coverage: (market, symbol, interval) => coverageQuery.get(market, symbol, interval),
    range: (market, symbol, interval, fromSec, toSec) => compact(rangeQuery.all(market, symbol, interval, fromSec, toSec)),
    // 图表用：拉最新一段并入库，返回库里最近 limit 根（历史会越存越多）
    async latest(market, symbol, interval, limit = 1500) {
      try { save(market, symbol, interval, await fetchLatest(market, symbol, interval)); }
      catch (error) { if (!coverageQuery.get(market, symbol, interval).n) throw error; }
      return compact(latestQuery.all(market, symbol, interval, limit));
    },
    // 不管缓存里有没有，都把这一段重拉一遍存下（美股拆股后 Yahoo 会把历史整段复权，只补尾巴会和旧的接不上）
    async refresh(market, symbol, interval, fromSec, toSec) {
      const bars = market === "binance" ? await binanceBars(symbol, interval, fromSec, toSec) : market === "gate" ? await gateBars(symbol, interval, fromSec, toSec) : market === "us" ? await yahooBars(symbol, interval, fromSec, toSec) : await fetchLatest(market, symbol, interval);
      save(market, symbol, interval, bars);
      return compact(rangeQuery.all(market, symbol, interval, fromSec, toSec));
    },
    // 分析用：确保 [fromSec, toSec] 被覆盖。币安可按范围补；A 股只能拿到最近一段，拿不到就返回空
    async ensure(market, symbol, interval, fromSec, toSec) {
      const cover = coverageQuery.get(market, symbol, interval);
      const covered = cover.n && cover.first <= fromSec && cover.last >= toSec;
      // A 股接口只给最近一段，较早的回合怎么拉都不会覆盖：同一标的同一周期 10 分钟内只拉一次
      const key = `${market}:${symbol}:${interval}`;
      const ranged = market === "binance" || market === "gate" || market === "us";
      const recentlyFetched = !ranged && Date.now() - (fetchedAt.get(key) || 0) < 10 * 60_000;
      if (!covered && !recentlyFetched) {
        fetchedAt.set(key, Date.now());
        try {
          const bars = market === "binance" ? await binanceBars(symbol, interval, fromSec, toSec) : market === "gate" ? await gateBars(symbol, interval, fromSec, toSec) : market === "us" ? await yahooBars(symbol, interval, fromSec, toSec) : await fetchLatest(market, symbol, interval);
          save(market, symbol, interval, bars);
        } catch { /* 用已有缓存 */ }
      }
      return compact(rangeQuery.all(market, symbol, interval, fromSec, toSec));
    },
  };
};
