// Gate 合约（USDT 本位）：本地库里存的逐笔成交 + 资金费 / 返佣流水 → 统一成交格式（见 domain/rounds.mjs）。
//
// Gate 是单向持仓：size > 0 买、< 0 卖；close_size 是这笔里平掉的部分（和 size 同号），其余是新开的。
// 一笔「平空 + 开多」的反手成交拆成一笔平仓、一笔开仓，手续费按张数分摊。
// 数量统一折成币数（张数 × 合约乘数），价格就是每个币的价格，盈亏 = 价差 × 币数，和 Gate 的算法一致。
//
// 返佣不带成交号，是每小时汇总一批打进现货（pu_rebate），大约在成交那个小时之后 2 小时到账。
// 所以按「到账时间往前推 2 小时」找到对应那个小时的成交，按手续费比例分下去；
// 那个小时没有成交就往前找最近一个有成交的小时（最多 12 小时），还找不到的记为 unmatched。

const HOUR = 3_600_000;
const REBATE_DELAY = 2 * HOUR;
const LOOKBACK_HOURS = 12;

export const gateFillsFromTrade = (trade, accountName = "") => {
  const size = Number(trade.size) || 0;
  const closeSize = Number(trade.closeSize) || 0;
  const multiplier = Number(trade.multiplier) || 0;
  if (!size || !multiplier) return [];
  const base = String(trade.contract).replace(/_USDT$/, "");
  const common = {
    source: "gate",
    market: "gate",
    account: trade.account,
    symbol: String(trade.contract),
    name: accountName ? `${base} · ${accountName}` : base,
    time: Number(trade.time),
    price: Number(trade.price),
    realizedPnl: null,
    feeEstimated: false,
    rebate: 0,
    currency: "USDT",
    orderId: trade.orderId ? `${trade.account}:${trade.orderId}` : "",
  };
  const fee = (Number(trade.fee) || 0) + (Number(trade.pointFee) || 0);
  const parts = [];
  const closing = Math.abs(closeSize);
  const opening = Math.abs(size - closeSize);
  // 平仓部分：买入平空 / 卖出平多
  if (closing > 0) parts.push({ ...common, id: `gate:${trade.account}:${trade.id}:close`, side: size > 0 ? "BUY" : "SELL", positionSide: size > 0 ? "SHORT" : "LONG", contracts: closing });
  // 开仓部分：买入开多 / 卖出开空
  if (opening > 0) parts.push({ ...common, id: `gate:${trade.account}:${trade.id}${closing > 0 ? ":open" : ""}`, side: size > 0 ? "BUY" : "SELL", positionSide: size > 0 ? "LONG" : "SHORT", contracts: opening });
  const total = closing + opening;
  return parts.map(({ contracts, ...fill }) => ({ ...fill, qty: contracts * multiplier, fee: fee * (contracts / total), tradeId: `${trade.account}:${trade.id}` }));
};

export const parseGateArchives = ({ trades = [], incomes = [], accounts = [] }) => {
  const names = new Map(accounts.map((account) => [account.id, account.name]));
  const fills = trades.flatMap((trade) => gateFillsFromTrade(trade, names.get(trade.account) || ""));

  // 每个号每个小时的成交（按手续费分返佣）
  const buckets = new Map();
  for (const fill of fills) {
    const key = `${fill.account}|${Math.floor(fill.time / HOUR)}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(fill);
  }
  let unmatched = 0;
  for (const income of incomes) {
    if (income.type !== "rebate") continue;
    const amount = Number(income.amount) || 0;
    const target = Math.floor((Number(income.time) - REBATE_DELAY) / HOUR);
    let bucket = null;
    for (let back = 0; back <= LOOKBACK_HOURS && !bucket; back += 1) bucket = buckets.get(`${income.account}|${target - back}`) || null;
    const fee = bucket ? bucket.reduce((sum, fill) => sum + fill.fee, 0) : 0;
    if (!bucket || !(fee > 0)) { unmatched += amount; continue; }
    for (const fill of bucket) fill.rebate += amount * (fill.fee / fee);
  }

  const fundings = incomes.filter((income) => income.type === "fund").map((income) => ({
    market: "gate",
    account: income.account,
    symbol: String(income.contract),
    time: Number(income.time),
    amount: Number(income.amount) || 0,
  }));
  return { fills, fundings, unmatchedRebate: unmatched };
};
