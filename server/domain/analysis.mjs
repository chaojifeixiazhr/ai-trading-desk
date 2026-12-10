// 单个回合的 K 线分析：持仓期间的最大浮亏 / 浮盈，以及入场那一刻的市场环境。
// K 线统一格式：{ start, end, open, high, low, close, volume }（秒）。
//   execCandles    覆盖持仓区间的细粒度 K 线（币安 1 分钟起；A 股取能覆盖到的最细周期）
//   contextCandles 入场前的 15 分钟 K 线，用来判断趋势、位置、距均线多远

const shanghaiDay = (seconds) => new Date((seconds + 8 * 3600) * 1000).toISOString().slice(0, 10);
const utcDay = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10);

const ema = (values, period = 20) => {
  const alpha = 2 / (period + 1);
  const out = [];
  values.forEach((value, index) => out.push(index ? value * alpha + out[index - 1] * (1 - alpha) : value));
  return out;
};

const atr = (bars, period = 14) => {
  if (bars.length < 2) return null;
  const ranges = bars.map((bar, index) => {
    const previous = index ? bars[index - 1].close : bar.close;
    return Math.max(bar.high - bar.low, Math.abs(bar.high - previous), Math.abs(bar.low - previous));
  });
  const recent = ranges.slice(-period);
  return recent.reduce((sum, value) => sum + value, 0) / recent.length;
};

export const excursion = (round, candles) => {
  const entry = round.entryPrice;
  const entrySec = round.entryTime / 1000;
  const exitSec = round.exitTime / 1000;
  const window = candles.filter((bar) => bar.end > entrySec && bar.start < Math.max(exitSec, entrySec + 1));
  if (!window.length || !(entry > 0)) return null;
  const high = Math.max(...window.map((bar) => bar.high), entry, round.exitPrice);
  const low = Math.min(...window.map((bar) => bar.low), entry, round.exitPrice);
  const long = round.direction !== "SHORT";
  const pct = (value) => (value / entry) * 100;
  const maePct = pct(long ? entry - low : high - entry);
  const mfePct = pct(long ? high - entry : entry - low);
  return {
    maePct,
    mfePct,
    // 盈利单拿住了多少浮盈；亏损单或没有浮盈时没有意义
    capture: mfePct > 0 && round.movePct > 0 ? round.movePct / mfePct : null,
    bars: window.length,
    // 持仓不足 3 根 K 线时，高低点主要来自入场 / 出场那几根，只作参考
    coarse: window.length < 3,
  };
};

export const entryContext = (round, contextCandles) => {
  const entrySec = round.entryTime / 1000;
  const before = contextCandles.filter((bar) => bar.end <= entrySec).slice(-80);
  if (before.length < 21) return null;
  const closes = before.map((bar) => bar.close);
  const emaSeries = ema(closes, 20);
  const emaNow = emaSeries.at(-1);
  const emaPast = emaSeries.at(-6);
  const range = atr(before, 14);
  if (!(range > 0)) return null;
  const slopeAtr = (emaNow - emaPast) / range;
  const dayOf = round.market === "binance" || round.market === "gate" ? utcDay : shanghaiDay;
  const today = dayOf(entrySec);
  // 当日到入场为止已经走出来的区间（含正在走的那根，只取它开盘前的部分不可得，按已完成 K 线 + 入场价计算）
  const sameDay = contextCandles.filter((bar) => dayOf(bar.start) === today && bar.start < entrySec);
  const dayHigh = Math.max(...sameDay.map((bar) => bar.high), round.entryPrice);
  const dayLow = Math.min(...sameDay.map((bar) => bar.low), round.entryPrice);
  return {
    ema20: emaNow,
    atr: range,
    // EMA20 在 5 根 K 线里移动了多少个 ATR：> 0.15 视为向上，< -0.15 视为向下
    trend: slopeAtr > 0.15 ? "up" : slopeAtr < -0.15 ? "down" : "flat",
    distanceAtr: (round.entryPrice - emaNow) / range,
    dayPosition: dayHigh > dayLow ? (round.entryPrice - dayLow) / (dayHigh - dayLow) : 0.5,
  };
};
