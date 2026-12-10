// 看背景：「K线阅读 · Bzzb」（TradingView 指标）里判断背景的那部分，移植过来，规则和阈值照原样。
// 回答「这根K 收盘时行情处在什么背景下，这个方向的信号能不能做」：
// ① 行情：最近 6 个摆动周期（5 分钟线 = 30 根）里，只有向上突破留下的缺口（突破了阻力、下一根还站得住）= 多头趋势，只有向下的 = 空头趋势，
//    两边都有或都没有 = 震荡区间；缺口一直没被补（收盘没回到突破点另一边）= 强趋势，补过 = 弱趋势；没有缺口、最近三根又是交叠的小K = 窄震荡。
// ② 位置：收盘在前一腿（最近一个摆动高点和摆动低点之间）的下 1/3、中部还是上 1/3。
// ③ 始终在场：收在 20 均线上方之后，下一根收盘又高出前一根高点半个 ATR，就转成多头（空头反过来）；大一级周期用上一根已经收完的。
// 结论（原指标的 f_decide）：窄震荡不做；趋势里只顺势；震荡区间只在下 1/3 做多、上 1/3 做空，而且只做短线，中部不做；
// 顺势的单子，逆势那边的突破还有等距目标没到，先不做；信号K 要收在有利的那一半；大一级始终在场方向相反的，只做短线。
// 纯函数。摆动点要等右边 swing 根走完才确认，所以每根K 只用到它收盘时已经知道的东西，逐根喂和一次算完结果一样。
// K 线 bar = { start, end, open, high, low, close }（秒），只喂已经收盘的。

// 摆动点左右各看几根（原指标按周期自动定）
export const swingOf = (step) => (step <= 900 ? 5 : step <= 3600 ? 6 : step <= 14400 ? 8 : step <= 86400 ? 10 : 12);
// 大一级周期：5 分钟 → 15 分钟，15 分钟 → 1 小时，1 小时 → 4 小时，4 小时 → 日线，日线 → 周线
export const htfStepOf = (step) => (step <= 300 ? 900 : step <= 900 ? 3600 : step <= 3600 ? 14400 : step <= 14400 ? 86400 : 604800);

const ATR_LEN = 14;
const EMA_LEN = 20;
const MAX_OFF = 349; // 往回最多看多少根（原指标的上限）
const GAP_MIN_ATR = 1; // 摆动点离开至少 1 个 ATR 才算一个突破点
const GAP_DUP_ATR = 0.5; // 0.5 个 ATR 以内算同一个价位
const GAP_POOL = 20;
const TEST_ATR = 0.1; // 回到缺口 0.1 个 ATR 以内算回测了一次
const CAND_ATR = 1; // 顶部 / 底部的大反转K：至少 1 个 ATR
const CAND_KEEP = 8;
const CAND_AGE = 50;
const WIN_SW = 6; // 行情看最近几个摆动周期
const AI_BRK_ATR = 0.5;

// Pine 的 ta.rma / ta.ema：前 period 根先取简单平均，之后按指数平滑
const smoothed = (values, period, alpha) => {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  values.forEach((value, i) => {
    if (i < period) {
      sum += value;
      if (i === period - 1) out[i] = sum / period;
    } else out[i] = alpha * value + (1 - alpha) * out[i - 1];
  });
  return out;
};
const atrOf = (bars) => smoothed(bars.map((bar, i) => (i ? Math.max(bar.high - bar.low, Math.abs(bar.high - bars[i - 1].close), Math.abs(bar.low - bars[i - 1].close)) : bar.high - bar.low)), ATR_LEN, 1 / ATR_LEN);
const emaOf = (bars) => smoothed(bars.map((bar) => bar.close), EMA_LEN, 2 / (EMA_LEN + 1));

// 始终在场方向（原指标的 f_alwaysIn）：每根收盘更新，返回每根收完以后的方向 1 / −1 / 0
const alwaysInOf = (bars, ema, atr) => {
  const out = [];
  let dir = 0;
  let cand = 0;
  let trigger = null;
  bars.forEach((bar, i) => {
    if (ema[i] != null) {
      const brk = atr[i] == null ? 0 : atr[i] * AI_BRK_ATR;
      if ((cand === 1 && bar.close < ema[i]) || (cand === -1 && bar.close > ema[i])) { cand = 0; trigger = null; }
      if (cand === 1 && trigger != null && bar.close > trigger + brk) { dir = 1; cand = 0; trigger = null; }
      else if (cand === -1 && trigger != null && bar.close < trigger - brk) { dir = -1; cand = 0; trigger = null; }
      if (bar.close > ema[i] && dir !== 1) { cand = 1; trigger = bar.high; }
      else if (bar.close < ema[i] && dir !== -1) { cand = -1; trigger = bar.low; }
    }
    out.push(dir);
  });
  return out;
};

// 大一级的始终在场：没给大周期 K 线就按时间把本周期的 K 线拼起来；每根取「它所在那根大周期K 的前一根」收完时的方向（不偷看）
const htfDirOf = (bars, step, htfBars) => {
  const big = htfStepOf(step);
  let htf = htfBars;
  if (!htf) {
    htf = [];
    for (const bar of bars) {
      const start = bar.start - (bar.start % big);
      const last = htf.at(-1);
      if (last && last.start === start) Object.assign(last, { high: Math.max(last.high, bar.high), low: Math.min(last.low, bar.low), close: bar.close, end: bar.end });
      else htf.push({ start, end: bar.end, open: bar.open, high: bar.high, low: bar.low, close: bar.close });
    }
  }
  const dirs = alwaysInOf(htf, emaOf(htf), atrOf(htf));
  const out = [];
  let k = -1;
  for (const bar of bars) {
    const bucket = bar.start - (bar.start % big);
    while (k + 1 < htf.length && htf[k + 1].end <= bucket) k += 1;
    out.push(k >= 0 ? dirs[k] : 0);
  }
  return out;
};

const near = (list, px, tol) => list.some((item) => Math.abs(item.px - px) <= tol);

export const readContext = (bars, { step = bars.length > 1 ? bars[1].start - bars[0].start : 300, htfBars = null } = {}) => {
  const n = bars.length;
  const sw = swingOf(step);
  const atr = atrOf(bars);
  const ema = emaOf(bars);
  const bodies = bars.map((bar) => Math.abs(bar.close - bar.open));
  const bodyAvg = bars.map((_, i) => {
    if (i < ATR_LEN - 1) return null;
    let sum = 0;
    for (let k = i - ATR_LEN + 1; k <= i; k += 1) sum += bodies[k];
    return sum / ATR_LEN;
  });
  const ai = alwaysInOf(bars, ema, atr);
  const htf = htfDirOf(bars, step, htfBars);
  const win = WIN_SW * sw;

  const highs = [];
  const lows = [];
  const pivot = (i, isHigh) => {
    const p = i - sw;
    if (p - sw < 0) return null;
    const v = isHigh ? bars[p].high : bars[p].low;
    for (let k = p - sw; k < p; k += 1) if (isHigh ? bars[k].high >= v : bars[k].low <= v) return null;
    for (let k = p + 1; k <= i; k += 1) if (isHigh ? bars[k].high > v : bars[k].low < v) return null;
    return v;
  };
  const lowest = (from, to) => { let m = Infinity; for (let k = Math.max(0, from); k <= to; k += 1) m = Math.min(m, bars[k].low); return m; };
  const highest = (from, to) => { let m = -Infinity; for (let k = Math.max(0, from); k <= to; k += 1) m = Math.max(m, bars[k].high); return m; };
  // 突破了这个价位以后，从它形成那根起到现在的极点，往突破方向再量一倍（等距目标）
  const legTarget = (px, t0, up, i) => {
    let ext = up ? bars[i].low : bars[i].high;
    for (let k = 0; k <= Math.min(MAX_OFF, i); k += 1) {
      if (bars[i - k].start < t0) break;
      ext = up ? Math.min(ext, bars[i - k].low) : Math.max(ext, bars[i - k].high);
    }
    return up ? px + (px - ext) : px - (ext - px);
  };
  const leftTarget = (mm, up, bar) => ((up ? bar.high >= mm : bar.low <= mm) ? null : mm);

  // 突破点池（原指标的 f_gpPool）：上方的阻力 up、下方的支撑 dn
  const up = [];
  const dn = [];
  const addLevel = (pool, px, t, tol, flip) => {
    const same = pool.filter((item) => Math.abs(item.px - px) <= tol);
    if (same.length) { if (flip) same.forEach((item) => { item.flip = true; }); return; }
    pool.push({ px, t, flip });
    if (pool.length > GAP_POOL) pool.shift();
  };
  // 缺口（原指标的 f_zCore）：s = 向上突破后留下的支撑，r = 向下突破后留下的阻力
  let s = [];
  let r = [];
  let qs = [];
  let qr = [];
  const cu = [];
  const cd = [];
  const mkS = new Array(n).fill(0);
  const mkR = new Array(n).fill(0);
  const flS = new Array(n).fill(0);
  const flR = new Array(n).fill(0);
  let sums = { mkS: 0, mkR: 0, flS: 0, flR: 0 };
  let rev = 0;
  let trendBefore = 0;
  const out = [];

  for (let i = 0; i < n; i += 1) {
    const bar = bars[i];
    const a = atr[i];
    const range = bar.high - bar.low;
    const body = bodies[i];
    const bull = bar.close > bar.open;
    const bear = bar.close < bar.open;
    // ── 摆动点：右边 sw 根走完才确认，记在它自己那根上
    const ph = pivot(i, true);
    const pl = pivot(i, false);
    if (ph != null) { highs.push({ px: ph, i: i - sw }); if (highs.length > 12) highs.shift(); }
    if (pl != null) { lows.push({ px: pl, i: i - sw }); if (lows.length > 12) lows.shift(); }

    if (a > 0) {
      // ── 突破点池：碰到就移出；收盘站过去（而且不是翻转来的）= 一次突破，翻成另一边的价位
      const upBroken = [];
      const dnBroken = [];
      for (let k = up.length - 1; k >= 0; k -= 1) {
        if (bar.high >= up[k].px) {
          if (bar.close > up[k].px && !up[k].flip) upBroken.push(up[k]);
          up.splice(k, 1);
        }
      }
      for (let k = dn.length - 1; k >= 0; k -= 1) {
        if (bar.low <= dn[k].px) {
          if (bar.close < dn[k].px && !dn[k].flip) dnBroken.push(dn[k]);
          dn.splice(k, 1);
        }
      }
      for (const level of upBroken) addLevel(dn, level.px, bar.start, GAP_DUP_ATR * a, true);
      for (const level of dnBroken) addLevel(up, level.px, bar.start, GAP_DUP_ATR * a, true);
      if (ph != null && ph - lowest(i - sw + 1, i) >= GAP_MIN_ATR * a) addLevel(up, ph, bars[i - sw].start, GAP_DUP_ATR * a, false);
      if (pl != null && highest(i - sw + 1, i) - pl >= GAP_MIN_ATR * a) addLevel(dn, pl, bars[i - sw].start, GAP_DUP_ATR * a, false);
      const big = bodyAvg[i] != null && body >= bodyAvg[i] * 1.5 && body >= range * 0.6;
      if (big && bull && i > 0 && bar.close > highest(i - sw, i - 1) && bar.close - bar.low >= GAP_MIN_ATR * a) addLevel(dn, bar.low, bar.start, GAP_DUP_ATR * a, false);
      if (big && bear && i > 0 && bar.close < lowest(i - sw, i - 1) && bar.high - bar.close >= GAP_MIN_ATR * a) addLevel(up, bar.high, bar.start, GAP_DUP_ATR * a, false);

      // ── 缺口：收盘回到另一边 = 被补（失败）；回测一次计一次
      const tol = TEST_ATR * a;
      const dup = GAP_DUP_ATR * a;
      for (let k = s.length - 1; k >= 0; k -= 1) {
        const z = s[k];
        if (bar.close < z.px) { s.splice(k, 1); flS[i] += 1; continue; }
        const touched = bar.low <= z.px + tol;
        if (touched && z.away) z.tests += 1;
        z.away = !touched;
        if (z.mm != null && bar.high >= z.mm) z.mm = null;
      }
      for (let k = r.length - 1; k >= 0; k -= 1) {
        const z = r[k];
        if (bar.close > z.px) { r.splice(k, 1); flR[i] += 1; continue; }
        const touched = bar.high >= z.px - tol;
        if (touched && z.away) z.tests += 1;
        z.away = !touched;
        if (z.mm != null && bar.low <= z.mm) z.mm = null;
      }
      // 上一根突破的价位，这根收盘还站得住，才算留下一个缺口
      for (const q of qs) {
        if (bar.close >= q.px && !near(s, q.px, dup)) {
          s.push({ px: q.px, t: q.t, tests: 0, away: bar.low > q.px + tol, mm: q.mm == null ? null : leftTarget(q.mm, true, bar) });
          mkS[i] += 1;
          if (s.length > GAP_POOL) s.shift();
        }
      }
      for (const q of qr) {
        if (bar.close <= q.px && !near(r, q.px, dup)) {
          r.push({ px: q.px, t: q.t, tests: 0, away: bar.high < q.px - tol, mm: q.mm == null ? null : leftTarget(q.mm, false, bar) });
          mkR[i] += 1;
          if (r.length > GAP_POOL) r.shift();
        }
      }
      qs = [];
      qr = [];
      const queue = (list, zones, px, t, upward) => {
        if (near(list, px, dup) || near(zones, px, dup)) return;
        list.push({ px, t, mm: leftTarget(legTarget(px, t, upward, i), upward, bar) });
      };
      for (const level of upBroken) queue(qs, s, level.px, level.t, true);
      for (const level of dnBroken) queue(qr, r, level.px, level.t, false);
      // 顶部的大阴线（开在最高附近或长上影）被收盘突破，底部的大阳线被收盘跌破，也算一次突破
      for (let k = cu.length - 1; k >= 0; k -= 1) {
        const broke = bar.close > cu[k].px;
        if (broke) queue(qs, s, cu[k].px, cu[k].t, true);
        if (broke || i - cu[k].i > CAND_AGE) cu.splice(k, 1);
      }
      for (let k = cd.length - 1; k >= 0; k -= 1) {
        const broke = bar.close < cd[k].px;
        if (broke) queue(qr, r, cd[k].px, cd[k].t, false);
        if (broke || i - cd[k].i > CAND_AGE) cd.splice(k, 1);
      }
      if (range >= CAND_ATR * a) {
        const upper = bar.high - Math.max(bar.close, bar.open);
        const lower = Math.min(bar.close, bar.open) - bar.low;
        if (bear && (bar.high - bar.open <= 0.1 * range || upper >= 2 * body)) { cu.push({ px: bar.high, t: bar.start, i }); if (cu.length > CAND_KEEP) cu.shift(); }
        if (bull && (bar.open - bar.low <= 0.1 * range || lower >= 2 * body)) { cd.push({ px: bar.low, t: bar.start, i }); if (cd.length > CAND_KEEP) cd.shift(); }
      }
    }

    // ── 最近 win 根里留下 / 被补的缺口
    sums = { mkS: sums.mkS + mkS[i], mkR: sums.mkR + mkR[i], flS: sums.flS + flS[i], flR: sums.flR + flR[i] };
    if (i >= win) sums = { mkS: sums.mkS - mkS[i - win], mkR: sums.mkR - mkR[i - win], flS: sums.flS - flS[i - win], flR: sums.flR - flR[i - win] };
    const trend = sums.mkS > 0 && sums.mkR === 0 ? 1 : sums.mkR > 0 && sums.mkS === 0 ? -1 : 0;
    const both = sums.mkS > 0 && sums.mkR > 0;
    rev = !both ? 0 : trendBefore === -1 ? 1 : trendBefore === 1 ? -1 : rev;
    trendBefore = trend;
    // 铁丝网：三根交叠、至少一根小实体、三根加起来不到 1.5 个 ATR
    const wire = i >= 2 && a > 0
      && Math.min(bar.high, bars[i - 1].high, bars[i - 2].high) > Math.max(bar.low, bars[i - 1].low, bars[i - 2].low)
      && [0, 1, 2].some((k) => bodies[i - k] <= (bars[i - k].high - bars[i - k].low) * 0.25)
      && Math.max(bar.high, bars[i - 1].high, bars[i - 2].high) - Math.min(bar.low, bars[i - 1].low, bars[i - 2].low) <= 1.5 * a;
    const tight = sums.mkS === 0 && sums.mkR === 0 && wire;
    const state = tight ? "窄震荡区间"
      : sums.mkS === 0 && sums.mkR === 0 ? "震荡区间·没有缺口"
      : both ? "震荡区间·双向缺口"
      : sums.mkS > 0 ? (sums.flS === 0 ? "多头强趋势·缺口不补" : "多头弱趋势·缺口被补")
      : (sums.flR === 0 ? "空头强趋势·缺口不补" : "空头弱趋势·缺口被补");
    // ── 前一腿：最近一个摆动高点和摆动低点
    const legHi = highs.at(-1)?.px;
    const legLo = lows.at(-1)?.px;
    const legPos = legHi != null && legLo != null && legHi > legLo ? (bar.close - legLo) / (legHi - legLo) : null;
    out.push({
      ready: i >= Math.max(win, EMA_LEN, 2 * sw + 1) && a > 0,
      trend, state, tight, rev, legPos,
      inLow: legPos != null && legPos <= 1 / 3,
      inHigh: legPos != null && legPos >= 2 / 3,
      ai: ai[i], htf: htf[i],
      // 逆势那边的突破还有等距目标没到（做多看向下突破的目标在不在下面，做空反过来）
      vetoLong: r.some((z) => z.mm != null && z.mm < bar.close),
      vetoShort: s.some((z) => z.mm != null && z.mm > bar.close),
      strongLong: bull && bar.close - bar.low >= 0.5 * range,
      strongShort: bear && bar.high - bar.close >= 0.5 * range,
    });
  }
  return out;
};

export const DIR_TXT = { 1: "多", "-1": "空", 0: "未定" };
export const htfLabelOf = (step) => ({ 900: "15 分钟", 3600: "1 小时", 14400: "4 小时", 86400: "日线", 604800: "周线" })[htfStepOf(step)];
export const describeContext = (c, step = 300) => {
  const position = c.legPos == null ? "前一腿未定" : c.inLow ? "前一腿下 1/3" : c.inHigh ? "前一腿上 1/3" : "前一腿中部";
  return `${c.state}；${position}；始终在场${DIR_TXT[c.ai]}，${htfLabelOf(step)}始终在场${DIR_TXT[c.htf]}`;
};

// 这根K 收盘时，direction（LONG / SHORT）方向的信号能不能做（原指标的 f_decide）。
// setup：信号算哪一类——range = 震荡区间里的反转（推动后反转按这个算），mtr = 大反转（震荡里出现反转迹象时不看位置）
export const judgeContext = (c, direction, { setup = "range" } = {}) => {
  const d = direction === "LONG" ? 1 : -1;
  if (!c?.ready) return { ok: false, short: false, why: "K 线不够，判断不了背景" };
  let ok = false;
  let short = false;
  let why = "";
  if (c.tight) why = "窄震荡区间";
  else if (c.trend === d) ok = true;
  else if (c.trend === -d) why = "趋势里只顺势";
  else if (setup === "mtr" && c.rev === d) ok = true;
  else if (d > 0 ? c.inLow : c.inHigh) { ok = true; short = true; }
  else why = c.legPos == null ? "前一腿未定" : (d > 0 ? c.inHigh : c.inLow) ? (d > 0 ? "震荡区间上沿只做空" : "震荡区间下沿只做多") : "震荡区间中部";
  if (ok && c.trend === d && (d > 0 ? c.vetoLong : c.vetoShort)) { ok = false; why = "逆势方缺口目标未到"; }
  if (ok && !(d > 0 ? c.strongLong : c.strongShort)) { ok = false; why = "信号K太弱"; }
  if (ok && c.htf === -d) short = true;
  return { ok, short, why };
};
