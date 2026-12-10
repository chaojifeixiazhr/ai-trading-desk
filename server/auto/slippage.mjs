// 真实滑点：拿币安逐笔成交（aggTrades）看一张条件单、市价单实际会成交在哪，和回测假设的成交价比。
// 币安的逐笔成交只能查最近 2 天（-4166 "Search window is restricted to recent 2 days only"），
// 所以只能量最近的交易夜，量出来的再按标的套回回测。
// 一笔成交：a 编号、p 价格、q 数量、T 毫秒时间戳、m 买方是不是挂单方（true = 主动卖，false = 主动买）
const AGG = "https://fapi.binance.com/fapi/v1/aggTrades";
export const TAPE_WINDOW_MS = 2 * 86_400_000;

const takerSide = (trade) => (trade.m ? "SELL" : "BUY");
const crosses = (trade, side, level) => (side === "BUY" ? trade.p >= level : trade.p <= level);
const worse = (side, a, b) => (side === "BUY" ? Math.max(a, b) : Math.min(a, b));
const away = (side, price, tick) => price + (side === "BUY" ? tick : -tick);

// 条件单（进场的突破单、止损、保本、反向大K 外那张）：最新成交价第一次碰到 level 就触发，按市价成交。估两个价，取更差的：
//   book：触发那一刻的盘口——触发它的那张单（同一时间戳的一串）里和我们同方向的最远一档；触发的那笔是反方向的
//         （比如买入条件单被一笔主动卖碰到），说明那一刻对手价至少再远一个价位
//   next：fastMs 内的下一笔同方向主动成交——那一刻真实的对手价
// later 是 waitMs 内第一笔同方向主动成交（偏乐观：价格可能已经回去了），只用来对照。from（毫秒）以前的成交不算；没触发返回 null
export const stopFill = (tape, { side, level, tick = 0, from = 0, fastMs = 200, waitMs = 2000 }) => {
  const k = tape.findIndex((trade) => trade.T >= from && crosses(trade, side, level));
  if (k < 0) return null;
  const t0 = tape[k].T;
  let j = k;
  while (j + 1 < tape.length && tape[j + 1].T === t0) j += 1;
  let book = null;
  for (let i = k; i <= j; i += 1) if (takerSide(tape[i]) === side) book = tape[i].p;
  if (book == null) book = away(side, tape[k].p, tick);
  const after = tape.slice(j + 1).filter((trade) => takerSide(trade) === side && trade.T <= t0 + waitMs);
  const next = after.find((trade) => trade.T <= t0 + fastMs)?.p ?? null;
  return { triggerTime: t0, triggerPrice: tape[k].p, book, next, later: after[0]?.p ?? null, fill: next == null ? book : worse(side, book, next) };
};

// 市价单（收盘平仓）：at（毫秒）那一刻发出去。at 之后第一笔成交是同方向的，就按它的价；是反方向的，对手价至少再远一个价位。
// fastMs 内有同方向主动成交就再和它比，取更差的。at 之后没有成交返回 null
export const marketFill = (tape, { side, at, tick = 0, fastMs = 1000 }) => {
  const k = tape.findIndex((trade) => trade.T >= at);
  if (k < 0) return null;
  const first = tape[k];
  const book = takerSide(first) === side ? first.p : away(side, first.p, tick);
  const next = tape.slice(k).find((trade) => takerSide(trade) === side && trade.T <= first.T + fastMs)?.p ?? null;
  return { firstTime: first.T, firstPrice: first.p, book, next, fill: next == null ? book : worse(side, book, next) };
};

// 比回测假设的成交价差多少，正数 = 更差（买贵了 / 卖便宜了），单位万分之一
export const slipBps = (side, ref, fill) => ((side === "BUY" ? fill - ref : ref - fill) / ref) * 10_000;

// 从 startMs 起往后拉逐笔成交，直到 enough(tape) 为真、过了 endMs 或拉满 maxPages 页。每页最多 1000 笔、权重 20；
// 节奏交给调用方的 beforePage（再加上 fetchText 里的币安闸门）
export const fetchTape = async (fetchText, symbol, startMs, endMs, { enough = () => false, maxPages = 12, beforePage = async () => {} } = {}) => {
  const tape = [];
  let url = `${AGG}?symbol=${encodeURIComponent(symbol)}&startTime=${startMs}&endTime=${Math.min(endMs, startMs + 3_600_000 - 1)}&limit=1000`;
  let pages = 0;
  while (pages < maxPages) {
    await beforePage();
    const rows = JSON.parse(await fetchText(url, { timeoutMs: 15_000 }));
    pages += 1;
    if (!Array.isArray(rows)) throw new Error(rows?.msg || "币安逐笔成交不可用");
    for (const row of rows) if (row.T <= endMs) tape.push({ a: row.a, p: Number(row.p), q: Number(row.q), T: row.T, m: Boolean(row.m) });
    if (rows.length < 1000 || rows.at(-1).T > endMs || enough(tape)) break;
    url = `${AGG}?symbol=${encodeURIComponent(symbol)}&fromId=${rows.at(-1).a + 1}&limit=1000`;
  }
  return { tape, pages };
};
