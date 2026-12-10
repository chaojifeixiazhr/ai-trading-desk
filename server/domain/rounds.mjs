// 成交 → 回合。A 股和币安走同一套逻辑，所有统计因此天然可比。
//
// 成交（fill）的统一格式：
//   { id, source, market: "cn" | "binance", symbol, name, time(ms), side: "BUY" | "SELL",
//     positionSide: "LONG" | "SHORT", price, qty, fee(正数=成本，已折成计价货币), feeEstimated,
//     rebate(正数=返还), realizedPnl(交易所给的已实现盈亏，可为 null), currency: "CNY" | "USDT" }
//
// 回合 = 同一标的、同一持仓方向，从空仓到再次空仓。支持分批进出和加减仓。

const EPSILON = 1e-9;

export const roundId = (market, symbol, direction, entryTime) => `${market}:${symbol}:${direction}:${entryTime}`;

const opensPosition = (fill) => (fill.positionSide === "SHORT" ? fill.side === "SELL" : fill.side === "BUY");

// 一次下单被拆成多笔不同价格成交（吃了几档盘口），在复盘里只算一个动作：合并成一笔，价格取成交均价。
// 币安按订单号合并；银河没有订单号，同一标的、同方向、相邻成交间隔不超过 60 秒的算同一次操作。
// 合并后的成交沿用第一笔的 id 和时间，回合 id（按开仓时间生成）不变，已有的复盘记录不受影响。
const SAME_ACTION_MS = 60_000;
export const mergeOrderFills = (fills) => {
  const ordered = [...fills].sort((left, right) => left.time - right.time || String(left.id).localeCompare(String(right.id)));
  const merged = [];
  const openByKey = new Map();
  for (const fill of ordered) {
    // 同一交易所的不同账号各算各的持仓（Gate 可以存好几个号）
    const lane = `${fill.market}|${fill.account || ""}|${fill.symbol}|${fill.positionSide || "LONG"}`;
    const key = fill.orderId ? `${lane}|order:${fill.orderId}` : `${lane}|${fill.side}`;
    const target = openByKey.get(key);
    // 中间夹了同一标的的别的成交就不合并（否则会改变回合的开平顺序）；没有订单号时还要求间隔不超过 60 秒
    const contiguous = target && openByKey.get(`${lane}|last`) === target && (fill.orderId || target.lastTime >= fill.time - SAME_ACTION_MS);
    if (contiguous) {
      const qty = target.qty + fill.qty;
      target.price = (target.price * target.qty + fill.price * fill.qty) / qty;
      target.qty = qty;
      target.fee += fill.fee;
      target.rebate += fill.rebate || 0;
      target.realizedPnl = target.realizedPnl == null || fill.realizedPnl == null ? null : target.realizedPnl + fill.realizedPnl;
      target.feeEstimated = target.feeEstimated || fill.feeEstimated;
      target.parts += 1;
      target.lastTime = fill.time;
    } else {
      const copy = { ...fill, rebate: fill.rebate || 0, parts: 1, lastTime: fill.time };
      merged.push(copy);
      openByKey.set(key, copy);
    }
    openByKey.set(`${lane}|last`, openByKey.get(key));
  }
  return merged.map(({ lastTime: _lastTime, ...fill }) => fill);
};

export const buildRounds = (fills, { fundings = [], liquidations = [] } = {}) => {
  const groups = new Map();
  for (const fill of fills) {
    const key = `${fill.market}|${fill.account || ""}|${fill.symbol}|${fill.positionSide || "LONG"}`;
    groups.set(key, [...(groups.get(key) || []), fill]);
  }
  const rounds = [];
  const open = [];
  for (const groupFills of groups.values()) {
    const ordered = [...groupFills].sort((left, right) => left.time - right.time || String(left.id).localeCompare(String(right.id)));
    let current = null;
    for (const fill of ordered) {
      const qty = Number(fill.qty);
      if (!(qty > 0) || !(fill.price > 0)) continue;
      if (opensPosition(fill)) {
        if (!current) {
          current = { fills: [], position: 0, maxPosition: 0, entryQty: 0, entryValue: 0, exitQty: 0, exitValue: 0, averagedDown: 0 };
        }
        // 浮亏时以更差的价格加仓 = 摊平亏损
        if (current.position > EPSILON) {
          const average = current.entryValue / current.entryQty;
          const worse = fill.positionSide === "SHORT" ? fill.price > average : fill.price < average;
          if (worse) current.averagedDown += 1;
        }
        current.position += qty;
        current.maxPosition = Math.max(current.maxPosition, current.position);
        current.entryQty += qty;
        current.entryValue += qty * fill.price;
        current.fills.push(fill);
      } else {
        // 没有对应的开仓（导入范围之前的持仓、新股入账等）：无法还原成本，跳过
        if (!current) continue;
        const closing = Math.min(qty, current.position);
        current.position -= closing;
        current.exitQty += closing;
        current.exitValue += closing * fill.price;
        current.fills.push(closing < qty ? { ...fill, qty: closing } : fill);
        if (current.position <= Math.max(EPSILON, current.maxPosition * 1e-8)) {
          rounds.push(finishRound(current));
          current = null;
        }
      }
    }
    if (current) open.push(summarizeOpen(current));
  }
  attributeIncome(rounds, fundings, liquidations);
  return { rounds: rounds.sort((left, right) => left.entryTime - right.entryTime), open };
};

const finishRound = (state) => {
  const first = state.fills[0];
  const last = state.fills.at(-1);
  const direction = first.positionSide === "SHORT" ? "SHORT" : "LONG";
  const sign = direction === "SHORT" ? -1 : 1;
  const entryPrice = state.entryValue / state.entryQty;
  const exitPrice = state.exitValue / state.exitQty;
  const exits = state.fills.filter((fill) => !opensPosition(fill));
  // 交易所给了逐笔已实现盈亏（币安）就用它，否则按成交价自己算
  const exchangePnl = exits.length && exits.every((fill) => fill.realizedPnl != null && Number.isFinite(Number(fill.realizedPnl)))
    ? exits.reduce((sum, fill) => sum + Number(fill.realizedPnl), 0)
    : null;
  const gross = exchangePnl ?? sign * (state.exitValue - state.entryValue);
  const fees = state.fills.reduce((sum, fill) => sum + (Number(fill.fee) || 0), 0);
  const rebates = state.fills.reduce((sum, fill) => sum + (Number(fill.rebate) || 0), 0);
  return {
    id: roundId(first.market, first.symbol, direction, first.time),
    market: first.market,
    ...(first.account ? { account: first.account } : {}),
    symbol: first.symbol,
    name: first.name || first.symbol,
    currency: first.currency,
    direction,
    entryTime: first.time,
    exitTime: last.time,
    holdingMs: last.time - first.time,
    entryPrice,
    exitPrice,
    qty: state.entryQty,
    maxQty: state.maxPosition,
    entryNotional: state.entryValue,
    gross,
    fees,
    rebates,
    funding: 0,
    liquidationFee: 0,
    net: gross - fees + rebates,
    feeEstimated: state.fills.some((fill) => fill.feeEstimated),
    movePct: (sign * (exitPrice - entryPrice) / entryPrice) * 100,
    fillCount: state.fills.length,
    averagedDown: state.averagedDown,
    liquidated: false,
    fillIds: state.fills.map((fill) => fill.id),
  };
};

const summarizeOpen = (state) => {
  const first = state.fills[0];
  return {
    market: first.market,
    symbol: first.symbol,
    name: first.name || first.symbol,
    direction: first.positionSide === "SHORT" ? "SHORT" : "LONG",
    since: first.time,
    position: state.position,
    averagePrice: state.entryValue / state.entryQty,
  };
};

// 资金费、强平按时间落到当时持有该标的的回合上（交易教练只做标的级汇总，这里细到回合）
const attributeIncome = (rounds, fundings, liquidations) => {
  // 资金费带了 market / account 的（Gate）按它找，没带的是币安
  const holding = (symbol, time, slackMs = 0, market = "binance", account = undefined) => rounds.find((round) => round.market === market && (account == null || round.account === account) && round.symbol === symbol && round.entryTime - slackMs <= time && time <= round.exitTime + slackMs);
  for (const funding of fundings) {
    const round = holding(funding.symbol, funding.time, 0, funding.market || "binance", funding.account);
    if (!round) continue;
    round.funding += funding.amount;
    round.net += funding.amount;
  }
  // 强平清算费（INSURANCE_CLEAR）是实打实的亏损，要计入这笔回合的净盈亏
  for (const event of liquidations) {
    const round = holding(event.symbol, event.time, 60_000);
    if (!round) continue;
    round.liquidated = true;
    round.liquidationFee += Number(event.amount) || 0;
    round.net += Number(event.amount) || 0;
  }
};
