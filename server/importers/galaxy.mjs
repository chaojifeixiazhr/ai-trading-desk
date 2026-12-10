// 银河证券：历史成交（带成交时间）+ 交割单（带佣金、印花税、过户费）。
// 两者的成交编号不是同一套，费用按「交割日期 + 证券代码 + 买卖方向」匹配，
// 交割单可能把同一天的多笔成交合并成一行，所以按成交额比例分摊。
// 匹配不上的，用已匹配记录的实际费率估算，并标为「估算」。

export const cleanCell = (value) => String(value ?? "").replace(/^="|"$/g, "").trim();
const numberCell = (value) => Number(cleanCell(value).replace(/,/g, "")) || 0;

export const kindOf = (symbol) => {
  if (/^(110|111|113|118|123|127|128)/.test(symbol)) return "转债";
  if (/^(15|16|51|52|56|58)/.test(symbol)) return "ETF";
  if (/^(204|1318)/.test(symbol)) return "逆回购";
  return "股票";
};

// 银河导出的 xls 其实是 GBK 编码的制表符文本
export const parseGalaxyTable = (text) => {
  const lines = String(text).replace(/^﻿/, "").split(/\r?\n/).filter((line) => line.trim());
  const heads = (lines.shift() || "").split("\t").map((head) => head.trim());
  return { heads, rows: lines.map((line) => { const cells = line.split("\t"); return Object.fromEntries(heads.map((head, index) => [head, cells[index] ?? ""])); }) };
};

export const detectGalaxyTable = ({ heads, rows }) => {
  if (["成交日期", "成交时间", "买卖标志"].every((head) => heads.includes(head))) {
    return { type: "trades", trades: rows.map((row) => ({
      date: cleanCell(row.成交日期), time: cleanCell(row.成交时间), symbol: cleanCell(row.证券代码).padStart(6, "0"),
      name: cleanCell(row.证券名称), side: cleanCell(row.买卖标志), price: numberCell(row.成交价格),
      quantity: numberCell(row.成交数量), amount: numberCell(row.成交金额), tradeId: cleanCell(row.成交编号),
    })) };
  }
  if (["交割日期", "业务类型", "发生金额"].every((head) => heads.includes(head))) return { type: "settlement", settlementRows: rows };
  return { type: "unknown" };
};

const sideOf = (text) => (/卖/.test(text) ? "SELL" : /买/.test(text) ? "BUY" : null);
const groupKey = (date, symbol, side) => `${date}|${symbol}|${side}`;

export const galaxyFills = (trades = [], settlementRows = []) => {
  const feeGroups = new Map();
  for (const row of settlementRows) {
    const type = cleanCell(row.业务类型);
    if (type !== "证券买入" && type !== "证券卖出") continue;
    const key = groupKey(cleanCell(row.交割日期), cleanCell(row.证券代码).padStart(6, "0"), type === "证券买入" ? "BUY" : "SELL");
    const fee = numberCell(row.佣金) + numberCell(row.印花税) + numberCell(row.过户费);
    const entry = feeGroups.get(key) || { fee: 0, amount: 0 };
    entry.fee += Math.abs(fee);
    entry.amount += Math.abs(numberCell(row.成交金额));
    feeGroups.set(key, entry);
  }
  const normalized = trades.flatMap((trade) => {
    const side = sideOf(trade.side);
    const symbol = cleanCell(trade.symbol).padStart(6, "0");
    const price = Number(trade.price);
    const qty = Number(trade.quantity);
    if (!side || !(price > 0) || !(qty > 0) || kindOf(symbol) === "逆回购") return [];
    const date = cleanCell(trade.date);
    const time = Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${cleanCell(trade.time) || "15:00:00"}+08:00`);
    if (!Number.isFinite(time)) return [];
    return [{ trade, side, symbol, price, qty, date, time, notional: price * qty }];
  });
  // 同一组（日期 + 代码 + 方向）的成交额合计，用来按比例分摊交割单上的费用
  const groupNotional = new Map();
  for (const item of normalized) {
    const key = groupKey(item.date, item.symbol, item.side);
    groupNotional.set(key, (groupNotional.get(key) || 0) + item.notional);
  }
  const ratesByKind = new Map();
  for (const item of normalized) {
    const group = feeGroups.get(groupKey(item.date, item.symbol, item.side));
    if (!group || !(group.amount > 0)) continue;
    const kind = kindOf(item.symbol);
    ratesByKind.set(kind, [...(ratesByKind.get(kind) || []), group.fee / group.amount]);
  }
  const medianRate = (kind) => {
    const rates = [...(ratesByKind.get(kind) || [])].sort((left, right) => left - right);
    return rates.length ? rates[Math.floor(rates.length / 2)] : 0.0001;
  };
  return normalized.map((item) => {
    const key = groupKey(item.date, item.symbol, item.side);
    const group = feeGroups.get(key);
    const fee = group ? group.fee * (item.notional / groupNotional.get(key)) : item.notional * medianRate(kindOf(item.symbol));
    return {
      id: item.trade.tradeId ? `galaxy:${item.date}:${item.trade.tradeId}` : `galaxy:${item.date}:${cleanCell(item.trade.time)}:${item.symbol}:${item.side}:${item.price}:${item.qty}`,
      source: "galaxy",
      market: "cn",
      symbol: item.symbol,
      name: cleanCell(item.trade.name) || item.symbol,
      time: item.time,
      side: item.side,
      positionSide: "LONG",
      price: item.price,
      qty: item.qty,
      fee,
      feeEstimated: !group,
      rebate: 0,
      realizedPnl: null,
      currency: "CNY",
      kind: kindOf(item.symbol),
    };
  });
};
