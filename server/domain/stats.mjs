// 统计：核心指标、错误代价、维度切片（规律）、权益曲线。全部统一成人民币（币安按汇率折算）。
import { TAG_BY_ID } from "./taxonomy.mjs";
import { shanghaiDay } from "./flags.mjs";

// 每笔回合「生效」的标签：复盘过的用你的判断（确认的自动标签 + 手动标签），没复盘的用自动判定兜底
export const effectiveTags = (round, autoFlags = [], review = null) => {
  const auto = autoFlags.map((flag) => flag.tag);
  if (!review) return { tags: auto, source: "auto" };
  const dismissed = new Set(review.dismissed || []);
  return { tags: [...new Set([...auto.filter((tag) => !dismissed.has(tag)), ...(review.tags || [])])], source: "reviewed" };
};

export const summarize = (rounds) => {
  const nets = rounds.map((round) => round.netCny);
  const wins = nets.filter((value) => value > 0);
  const losses = nets.filter((value) => value < 0);
  const total = nets.reduce((sum, value) => sum + value, 0);
  const avgWin = wins.length ? wins.reduce((sum, value) => sum + value, 0) / wins.length : 0;
  const avgLoss = losses.length ? losses.reduce((sum, value) => sum + value, 0) / losses.length : 0;
  let equity = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const value of [...rounds].sort((left, right) => left.exitTime - right.exitTime).map((round) => round.netCny)) {
    equity += value;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.min(maxDrawdown, equity - peak);
  }
  const grossProfit = wins.reduce((sum, value) => sum + value, 0);
  const grossLoss = Math.abs(losses.reduce((sum, value) => sum + value, 0));
  return {
    count: rounds.length,
    net: total,
    winRate: rounds.length ? wins.length / rounds.length : null,
    avgWin,
    avgLoss,
    payoff: avgLoss ? avgWin / Math.abs(avgLoss) : null,
    expectancy: rounds.length ? total / rounds.length : null,
    profitFactor: grossLoss ? grossProfit / grossLoss : null,
    maxDrawdown,
    fees: rounds.reduce((sum, round) => sum + round.feesCny, 0),
    avgHoldingMs: rounds.length ? rounds.reduce((sum, round) => sum + round.holdingMs, 0) / rounds.length : null,
  };
};

// 错误代价：每个标签的笔数、净盈亏合计，以及「去掉这类交易后期望值会变成多少」。
// isConfirmed 判断这一笔的标签是不是你复盘确认过的；没确认的只是自动判定，结论要打折扣
export const costByTag = (rounds, tagsOf, isConfirmed = () => false) => {
  const totalLoss = Math.abs(rounds.filter((round) => round.netCny < 0).reduce((sum, round) => sum + round.netCny, 0)) || 1;
  const overall = summarize(rounds);
  const groups = new Map();
  for (const round of rounds) for (const tag of tagsOf(round)) groups.set(tag, [...(groups.get(tag) || []), round]);
  return [...groups.entries()].map(([tag, items]) => {
    const net = items.reduce((sum, round) => sum + round.netCny, 0);
    const rest = rounds.filter((round) => !items.includes(round));
    const definition = TAG_BY_ID[tag] || { label: tag, category: "other", polarity: "mistake" };
    return {
      tag,
      label: definition.label,
      category: definition.category,
      polarity: definition.polarity,
      count: items.length,
      unconfirmed: items.filter((round) => !isConfirmed(round)).length,
      net,
      avg: net / items.length,
      winRate: items.filter((round) => round.netCny > 0).length / items.length,
      // 这类交易贡献了多少亏损（只算其中亏损的部分）
      lossShare: Math.abs(items.filter((round) => round.netCny < 0).reduce((sum, round) => sum + round.netCny, 0)) / totalLoss,
      expectancyWithout: rest.length ? rest.reduce((sum, round) => sum + round.netCny, 0) / rest.length : null,
      expectancyAll: overall.expectancy,
    };
  }).sort((left, right) => left.net - right.net);
};

const shanghaiParts = (ms) => {
  const date = new Date(ms + 8 * 3600_000);
  return { hour: date.getUTCHours(), minute: date.getUTCMinutes(), weekday: date.getUTCDay() };
};
const sessionBucket = (round) => {
  const { hour, minute } = shanghaiParts(round.entryTime);
  const hm = hour * 100 + minute;
  if (round.market === "cn") {
    if (hm < 1000) return "开盘 30 分钟";
    if (hm < 1130) return "上午";
    if (hm < 1430) return "下午";
    return "尾盘 30 分钟";
  }
  if (hour < 8) return "凌晨 0–8 点";
  if (hour < 14) return "上午 8–14 点";
  if (hour < 20) return "下午 14–20 点";
  return "晚上 20–24 点";
};
const holdingBucket = (ms) => (ms < 60_000 ? "< 1 分钟" : ms < 5 * 60_000 ? "1–5 分钟" : ms < 30 * 60_000 ? "5–30 分钟" : ms < 2 * 3600_000 ? "30 分钟–2 小时" : ms < 86_400_000 ? "2 小时–1 天" : "> 1 天");
const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

// 一个维度里只有样本够多的分组才拿来下结论：最差的那组平均每笔为负、且和最好的那组拉开了差距
export const MIN_SAMPLE = 8;
const finding = (rows) => {
  const solid = rows.filter((row) => row.count >= MIN_SAMPLE);
  if (solid.length < 2) return null;
  const sorted = [...solid].sort((left, right) => left.expectancy - right.expectancy);
  const worst = sorted[0];
  const best = sorted.at(-1);
  if (worst.expectancy >= 0 || best.expectancy - worst.expectancy < Math.abs(worst.expectancy) * 0.5) return null;
  return { worst: worst.label, best: best.label };
};

export const slices = (rounds) => {
  const ordered = [...rounds].sort((left, right) => left.entryTime - right.entryTime);
  const nthOfDay = new Map();
  const afterResult = new Map();
  const counters = new Map();
  ordered.forEach((round, index) => {
    const key = `${round.market}|${shanghaiDay(round.entryTime)}`;
    const nth = (counters.get(key) || 0) + 1;
    counters.set(key, nth);
    nthOfDay.set(round.id, nth === 1 ? "当日第 1 笔" : nth === 2 ? "第 2 笔" : nth === 3 ? "第 3 笔" : nth <= 5 ? "第 4–5 笔" : "第 6 笔以后");
    const previous = ordered.slice(0, index).reverse().find((other) => other.market === round.market && other.exitTime <= round.entryTime);
    afterResult.set(round.id, !previous ? "之前没有交易" : previous.netCny < 0 ? "上一笔亏损后" : "上一笔盈利后");
  });
  const dimension = (title, keyOf, order) => {
    const groups = new Map();
    for (const round of rounds) {
      const key = keyOf(round);
      groups.set(key, [...(groups.get(key) || []), round]);
    }
    const rows = [...groups.entries()].map(([label, items]) => ({ label, ...summarize(items) }));
    if (order) rows.sort((left, right) => order.indexOf(left.label) - order.indexOf(right.label));
    else rows.sort((left, right) => right.count - left.count);
    return { title, rows, finding: finding(rows) };
  };
  return [
    dimension("时段", sessionBucket, ["开盘 30 分钟", "上午", "下午", "尾盘 30 分钟", "凌晨 0–8 点", "上午 8–14 点", "下午 14–20 点", "晚上 20–24 点"]),
    dimension("持仓时长", (round) => holdingBucket(round.holdingMs), ["< 1 分钟", "1–5 分钟", "5–30 分钟", "30 分钟–2 小时", "2 小时–1 天", "> 1 天"]),
    dimension("方向", (round) => (round.direction === "SHORT" ? "做空" : "做多"), ["做多", "做空"]),
    dimension("当日第几笔", (round) => nthOfDay.get(round.id), ["当日第 1 笔", "第 2 笔", "第 3 笔", "第 4–5 笔", "第 6 笔以后"]),
    dimension("上一笔的结果", (round) => afterResult.get(round.id), ["之前没有交易", "上一笔盈利后", "上一笔亏损后"]),
    dimension("星期", (round) => WEEKDAYS[shanghaiParts(round.entryTime).weekday], ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]),
    (({ rows, ...rest }) => ({ ...rest, rows: rows.slice(0, 12) }))(dimension("标的", (round) => round.name)),
  ];
};

export const equityCurve = (rounds) => {
  const byDay = new Map();
  for (const round of rounds) {
    const day = shanghaiDay(round.exitTime);
    byDay.set(day, (byDay.get(day) || 0) + round.netCny);
  }
  let total = 0;
  return [...byDay.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([day, net]) => {
    total += net;
    return { day, net, total };
  });
};
