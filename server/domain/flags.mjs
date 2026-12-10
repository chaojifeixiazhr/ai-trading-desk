// 自动行为标签：能从数据判断的错误 / 做对的，逐笔判定并附上证据。规则说明见 docs/review-framework.md。
// 自动标签是「疑似」，复盘时可以确认或否认。阈值相对的是你自己的历史常态（中位数、分位数），
// 不是拍脑袋的固定数字；样本太少时相关规则不触发。

const MIN_BASELINE = 8;

const median = (values) => {
  const sorted = values.filter(Number.isFinite).sort((left, right) => left - right);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const quantile = (values, ratio) => {
  const sorted = values.filter(Number.isFinite).sort((left, right) => left - right);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))] : null;
};
export const shanghaiDay = (ms) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
const fmt = (value, digits = 2) => Number(value).toFixed(digits);
const minutes = (ms) => (ms < 60_000 ? `${Math.round(ms / 1000)} 秒` : `${Math.round(ms / 60_000)} 分钟`);

// 各市场的「你自己的常态」
export const baselines = (rounds, analyses) => {
  const byMarket = {};
  for (const market of new Set(rounds.map((round) => round.market))) {
    const own = rounds.filter((round) => round.market === market);
    const winners = own.filter((round) => round.net > 0);
    const losers = own.filter((round) => round.net < 0);
    const maeOf = (items) => items.map((round) => analyses[round.id]?.excursion?.maePct);
    const dailyCounts = Object.values(own.reduce((map, round) => { const day = shanghaiDay(round.entryTime); map[day] = (map[day] || 0) + 1; return map; }, {}));
    byMarket[market] = {
      samples: own.length,
      medianNotional: own.length >= MIN_BASELINE ? median(own.map((round) => round.entryNotional)) : null,
      medianLoss: losers.length >= MIN_BASELINE / 2 ? median(losers.map((round) => Math.abs(round.net))) : null,
      medianWinnerMae: winners.length >= MIN_BASELINE / 2 ? median(maeOf(winners)) : null,
      medianLoserMae: losers.length >= MIN_BASELINE / 2 ? median(maeOf(losers)) : null,
      overtradeThreshold: Math.max(8, quantile(dailyCounts, 0.8) || 0),
    };
  }
  return byMarket;
};

export const detectFlags = (rounds, analyses = {}) => {
  const ordered = [...rounds].sort((left, right) => left.entryTime - right.entryTime);
  const base = baselines(ordered, analyses);
  const result = {};
  const dayCounters = new Map();
  for (const round of ordered) {
    const flags = [];
    const add = (tag, evidence) => flags.push({ tag, evidence });
    const b = base[round.market];
    const analysis = analyses[round.id] || {};
    const ex = analysis.excursion;
    const ctx = analysis.context;
    const long = round.direction !== "SHORT";
    const day = shanghaiDay(round.entryTime);
    const sameMarketBefore = ordered.filter((other) => other.market === round.market && other.exitTime <= round.entryTime);
    const previous = sameMarketBefore.at(-1);

    // ── 入场
    if (ctx) {
      const dayPct = ctx.dayPosition * 100;
      if (long ? ctx.dayPosition >= 0.8 && ctx.distanceAtr >= 1.5 : ctx.dayPosition <= 0.2 && ctx.distanceAtr <= -1.5) {
        add("chase", `在今天价格区间的 ${fmt(dayPct, 0)}% ${long ? "高位追多" : "低位追空"}，离 15 分钟 20 均线已有 ${fmt(Math.abs(ctx.distanceAtr), 1)} 倍平均波幅（ATR）`);
      }
      if (long ? ctx.trend === "down" && round.entryPrice < ctx.ema20 : ctx.trend === "up" && round.entryPrice > ctx.ema20) {
        add("counter-trend", `15 分钟 20 均线在${long ? "往下" : "往上"}走，价格也在均线${long ? "下方" : "上方"}，却${long ? "做多" : "做空"}`);
      }
    }
    const sameSymbolToday = ordered.filter((other) => other.market === round.market && other.symbol === round.symbol && shanghaiDay(other.entryTime) === day && other.entryTime <= round.entryTime);
    const lastSameSymbol = sameSymbolToday.filter((other) => other.id !== round.id).at(-1);
    if (sameSymbolToday.length >= 3 && lastSameSymbol && round.entryTime - lastSameSymbol.exitTime <= 10 * 60_000) {
      add("churn", `当日第 ${sameSymbolToday.length} 次进 ${round.name}，距上次平仓仅 ${minutes(round.entryTime - lastSameSymbol.exitTime)}`);
    }

    // ── 风险
    if (b?.medianNotional && round.entryNotional >= 2 * b.medianNotional) {
      add("oversize", `仓位 ${fmt(round.entryNotional, 0)} 是你常用仓位（中位数 ${fmt(b.medianNotional, 0)}）的 ${fmt(round.entryNotional / b.medianNotional, 1)} 倍`);
    }
    if (round.net < 0 && ex && b?.medianWinnerMae && b?.medianLoss && ex.maePct >= 2.5 * b.medianWinnerMae && Math.abs(round.net) >= 1.5 * b.medianLoss) {
      add("hold-loser", `最大浮亏 ${fmt(ex.maePct)}%，是你盈利单正常回撤（${fmt(b.medianWinnerMae)}%）的 ${fmt(ex.maePct / b.medianWinnerMae, 1)} 倍，最终亏损是平常的 ${fmt(Math.abs(round.net) / b.medianLoss, 1)} 倍`);
    }
    if (round.averagedDown > 0) add("average-down", `浮亏时以更差的价格加仓 ${round.averagedDown} 次`);
    if (round.liquidated) add("liquidation", "这笔交易出现强平清算记录");

    // ── 出场
    if (ex && round.movePct > 0 && ex.mfePct >= 1 && ex.mfePct >= 3 * round.movePct) {
      add("cut-winner", `最多浮盈 ${fmt(ex.mfePct)}%，实际只拿到 ${fmt(round.movePct)}%（${fmt((round.movePct / ex.mfePct) * 100, 0)}%）`);
    }
    if (ex && round.movePct < 0 && ex.mfePct >= Math.max(0.5, Math.abs(round.movePct))) {
      add("round-trip", `曾经浮盈 ${fmt(ex.mfePct)}%，最后亏 ${fmt(Math.abs(round.movePct))}% 离场`);
    }

    // ── 节奏
    if (previous && previous.net < 0 && b?.medianLoss && Math.abs(previous.net) >= b.medianLoss && round.entryTime - previous.exitTime <= 15 * 60_000) {
      add("revenge", `上一笔 ${previous.name} 亏 ${fmt(Math.abs(previous.net))}，平仓后 ${minutes(round.entryTime - previous.exitTime)} 就再次开仓`);
    }
    let streak = 0;
    for (const other of [...sameMarketBefore].reverse()) {
      if (shanghaiDay(other.entryTime) !== day || other.net >= 0) break;
      streak += 1;
    }
    if (streak >= 3) add("tilt", `当日已连续亏损 ${streak} 笔后继续开仓`);
    const counterKey = `${round.market}|${day}`;
    const nth = (dayCounters.get(counterKey) || 0) + 1;
    dayCounters.set(counterKey, nth);
    if (b && nth > b.overtradeThreshold) add("overtrading", `当日第 ${nth} 笔，超过你的常态上限（${b.overtradeThreshold} 笔）`);
    if (round.holdingMs < 60_000) add("noise-scalp", `持仓仅 ${minutes(round.holdingMs)}`);

    // ── 成本
    const netFees = round.fees - round.rebates;
    if (round.gross > 0 && netFees >= 0.4 * round.gross) {
      add("fee-drag", `毛盈利 ${fmt(round.gross)}，手续费（扣返佣）${fmt(netFees)}，吃掉了 ${fmt((netFees / round.gross) * 100, 0)}%`);
    }

    // ── 做对的
    if (round.net < 0 && ex && b?.medianLoss && b?.medianLoserMae && Math.abs(round.net) <= b.medianLoss && ex.maePct <= b.medianLoserMae) {
      add("clean-stop", `亏损 ${fmt(Math.abs(round.net))} 与最大浮亏 ${fmt(ex.maePct)}% 都低于你的亏损单常态`);
    }
    if (ex && round.net > 0 && ex.capture != null && ex.capture >= 0.6) {
      add("held-winner", `拿住了最大浮盈的 ${fmt(ex.capture * 100, 0)}%`);
    }
    result[round.id] = flags;
  }
  return { flags: result, baselines: base };
};
