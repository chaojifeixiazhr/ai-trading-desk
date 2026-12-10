// 币安合约：读取交易教练（trading-coach）已经同步好的原始数据，不需要 API Key，也不需要它在运行。
//   trade-archive.json   逐笔成交（userTrades）
//   income-archive.json  资金流水：返佣、资金费、强平清算……
//   price-series-cache.json  BNB 等资产的小时收盘价，用来把 BNB 付的手续费折成 USDT

const priceLookup = (series = []) => {
  const sorted = [...series].sort((left, right) => left.time - right.time);
  return (time) => {
    if (!sorted.length) return null;
    let found = sorted[0].price;
    for (const point of sorted) {
      if (point.time > time) break;
      found = point.price;
    }
    return found;
  };
};

export const toUsdt = (amount, asset, time, priceSeries = {}) => {
  const value = Number(amount) || 0;
  if (!asset || asset === "USDT" || asset === "USDC" || asset === "BUSD") return value;
  const lookup = priceLookup(priceSeries[asset]);
  const price = lookup(time);
  return price ? value * price : null;
};

export const parseBinanceArchives = ({ trades = [], incomes = [], priceSeries = {} }) => {
  // 返佣流水自带成交号，按成交号挂回逐笔成交
  const rebateByTrade = new Map();
  for (const record of incomes) {
    if (record.incomeType !== "COMMISSION_REBATE" || !record.tradeId) continue;
    const value = toUsdt(record.income, record.asset, record.time, priceSeries) ?? 0;
    rebateByTrade.set(String(record.tradeId), (rebateByTrade.get(String(record.tradeId)) || 0) + value);
  }
  let unconverted = 0;
  const fills = trades.map((record) => {
    const fee = toUsdt(record.commission, record.commissionAsset, record.time, priceSeries);
    if (fee == null) unconverted += 1;
    return {
      id: `binance:${record.id}`,
      source: "binance",
      market: "binance",
      symbol: String(record.symbol),
      name: String(record.symbol).replace(/USDT$/, ""),
      time: Number(record.time),
      side: record.side === "SELL" ? "SELL" : "BUY",
      // 单向持仓模式下 positionSide 为 BOTH：买开卖平按多头处理
      positionSide: record.positionSide === "SHORT" ? "SHORT" : "LONG",
      price: Number(record.price),
      qty: Number(record.qty),
      fee: fee ?? 0,
      feeEstimated: fee == null,
      rebate: rebateByTrade.get(String(record.id)) || 0,
      realizedPnl: record.realizedPnl == null ? null : Number(record.realizedPnl),
      currency: "USDT",
      orderId: String(record.orderId ?? ""),
    };
  });
  const fundings = incomes.filter((record) => record.incomeType === "FUNDING_FEE").map((record) => ({
    symbol: String(record.symbol),
    time: Number(record.time),
    amount: toUsdt(record.income, record.asset, record.time, priceSeries) ?? 0,
  }));
  const liquidations = incomes.filter((record) => record.incomeType === "INSURANCE_CLEAR").map((record) => ({
    symbol: String(record.symbol),
    time: Number(record.time),
    amount: Number(record.income) || 0,
  }));
  return { fills, fundings, liquidations, unconverted };
};
