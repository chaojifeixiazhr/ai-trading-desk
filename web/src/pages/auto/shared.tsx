import type { ReactNode } from "react";
import type { AutoEvent, AutoParams, AutoSession, AutoStatus, AutoStrategy, AutoSummary } from "../../api";
import { navigate } from "../../App";
import { dateTime, pct, price, tone } from "../../format";

// 自动交易各个子页共用的小东西：格式、说明文字、事件行、回测结论、策略选择

export const r = (value: number | null | undefined, digits = 2) => (value == null ? "—" : `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(digits)}R`);
export const usd = (value: number | null | undefined, digits = 2) => (value == null ? "—" : `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(digits)}U`);
export const minutesLeft = (seconds: number) => Math.max(0, Math.ceil((seconds * 1000 - Date.now()) / 60_000));
export const STEP: Record<string, number> = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 14400, "1D": 86400 };
// 年化：期末 ÷ 起始，按天数折成一年
export const annualized = (finalEquity: number | null | undefined, start: number, days: number) => (finalEquity == null || !(start > 0) || !(days > 0) ? null : (Math.pow(finalEquity / start, 365 / days) - 1) * 100);
// 事件里记的策略 id → 名字（组合自己的事件记成 g:组合id）
export const nameMap = (data: AutoStatus): Record<string, string> => ({ ...Object.fromEntries(data.strategies.map((item) => [item.id, item.name])), ...Object.fromEntries(data.groups.map((item) => [`g:${item.id}`, item.name])) });
// 子页之间跳：概览不带参数；其余带上 tab 和选中的策略
export const go = (tab: string, strategy?: string) => (tab === "overview" ? navigate("auto") : navigate("auto", strategy ? { tab, s: strategy } : { tab }));

export function Stat({ label, value, sub, className = "" }: { label: string; value: ReactNode; sub?: ReactNode; className?: string }) {
  return <div><dt>{label}</dt><dd className={className}>{value}</dd>{sub != null && <small className="stat-sub">{sub}</small>}</div>;
}

export function Panel({ title, hint, actions, children, className = "" }: { title: ReactNode; hint?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel ${className}`}>
      <header className="panel-head"><div><h2>{title}</h2>{hint && <span>{hint}</span>}</div>{actions && <div className="panel-actions">{actions}</div>}</header>
      {children}
    </section>
  );
}

// 趋势参照：只做顺 1h / 15m 趋势的反转，或者 5m（不看大周期）
export const trendRefOf = (p: AutoParams, data: AutoStatus) => (p.htfFilter !== "aligned" ? "5m" : data.trendRefs.find((item) => item.params.contextInterval === p.contextInterval)?.id || String(p.contextInterval));
const SHORT_MODE: Record<string, string> = { off: "只做多", regime: "多 + 严格空", all: "多空对称" };
// 一句话说清这个策略是什么：形态、参数组合、交易时段
export const kindText = (strategy: AutoStrategy, data: AutoStatus) => {
  const p = strategy.params;
  const session = data.sessions.find((item) => item.id === p.session)?.label || String(p.session);
  if (p.setup === "donchian") return `${p.execInterval} 通道突破 ${p.entryN}/${p.exitN} · ${SHORT_MODE[String(p.shortMode)] || p.shortMode}${p.longRegime === "trend" ? " · 大方向向上才做多" : ""}${p.execInterval === "1D" && p.barSource === "stock" ? " · 美股按收盘" : ""}${p.stopMode === "close" ? " · 收盘价止损" : ""} · ${session}`;
  if (p.setup === "trend-pullback") return `${p.execInterval} 趋势回调 · ${session}`;
  if (p.setup === "box-breakout") return `${p.contextInterval} 破框（前 ${p.boxBars} 根）· ${p.execInterval} 进场 · 只做多`;
  if (p.setup === "strong-bar") return `${p.execInterval} 放量大K${p.strongRegime === "sma" ? ` · 收在 ${p.regimePeriod} 日均线上` : ""} · 只做多 · 收盘价止损`;
  if (p.setup === "rsi2-dip") return `${p.execInterval} RSI(${p.rsiPeriod})<${p.rsiEntry} 超跌反弹 · ${p.rsiExit === "sma" ? `过 ${p.rsiExitSma} 日均线走` : "过前高走"}${p.execInterval === "1D" && p.barSource === "stock" ? " · 美股按收盘" : ""} · 只做多`;
  if (p.setup === "push-reversal") return `${p.execInterval} 推动后反转${p.pushSide === "short" ? " · 只做空" : p.pushSide === "long" ? " · 只做多" : ""} · ${p.t1R}R 出${Math.round(Number(p.t1Part) * 100)}% · ${session}`;
  const template = data.templates.find((item) => item.id === strategy.origin.template)?.label || "自定义";
  const trend = data.trendRefs.find((item) => item.id === trendRefOf(p, data))?.label || trendRefOf(p, data);
  return `${p.execInterval} 二次突破反转 · ${template}${strategy.origin.from ? "（改过参数）" : ""} · ${trend} · ${session}`;
};
// 这个策略现在的状态：暂停 / 熔断 / 休市 / 在跑
export const stateOf = (strategy: AutoStrategy, data: AutoStatus) => {
  if (!data.enabled) return { text: "总开关关着", tone: "muted" };
  if (!strategy.enabled) return { text: "已暂停", tone: "muted" };
  if (strategy.account.halted) return { text: "熔断中", tone: "warn-text" };
  if (!strategy.symbols.length) return { text: "没有标的", tone: "muted" };
  if (!strategy.sessionNow.open) return { text: `休市 · ${strategy.sessionNow.next ? dateTime(strategy.sessionNow.next * 1000) : ""} 开`, tone: "muted" };
  return { text: "运行中", tone: "is-running" };
};
// 交易时段现在开没开、下一次什么时候变（概览顶上那块）
export const sessionLine = (session: string, now: { open: boolean; next: number | null }, sessions: AutoSession[]) => {
  const label = sessions.find((item) => item.id === session)?.label || session;
  const when = now.next ? dateTime(now.next * 1000) : "";
  return { label, open: now.open, text: now.open ? `交易中 · ${when} 收` : `休市中 · ${when} 开` };
};

// 策略选择：一排可点的名字（带运行状态的小点）
export function StrategyPicker({ data, current, onPick, all, extra }: { data: AutoStatus; current: string; onPick: (id: string) => void; all?: boolean; extra?: ReactNode }) {
  return (
    <div className="strategy-picker">
      {all && <button className={current === "all" ? "active" : ""} onClick={() => onPick("all")}>全部策略</button>}
      {data.strategies.map((item) => (
        <button key={item.id} className={current === item.id ? "active" : ""} onClick={() => onPick(item.id)} title={kindText(item, data)}>
          <i className={item.enabled && data.enabled ? "is-on" : ""} />{item.name}
        </button>
      ))}
      {extra}
    </div>
  );
}

// 参数表单：分组、中文名、一句说明。only：只有这些形态才用得到。数值范围由后端校验
// nullable：可以空着（空着 = 跟着别的参数走，比如 TradFi 费率空着就和加密一样）
export type Field = { key: string; label: string; hint: string; step?: number; numeric?: boolean; nullable?: boolean; options?: { value: string; label: string }[] };
// 推动后反转另外记的滑点（只扣钱、不改成交价）；老的回测结果里没有这一项
export type WithSlippage = AutoSummary & { slippage?: number };
const opts = (...values: string[]) => values.map((value) => ({ value, label: value }));
export const GROUPS: { title: string; only?: string[]; fields: Field[] }[] = [
  { title: "形态与周期", fields: [
    { key: "setup", label: "交易形态", hint: "换形态等于换一套完全不同的规则", options: [{ value: "push-reversal", label: "推动后反转" }, { value: "ema-reversal", label: "EMA20 二次突破反转" }, { value: "donchian", label: "通道突破趋势" }, { value: "strong-bar", label: "放量大K跟进" }, { value: "rsi2-dip", label: "上升趋势 RSI(2) 超跌反弹" }, { value: "trend-pullback", label: "趋势回调（对照）" }] },
    { key: "execInterval", label: "看信号的周期", hint: "信号、进出场都看这个周期", options: opts("1m", "5m", "15m", "1h", "4h", "1D") },
  ] },
  { title: "交易时段", fields: [
    { key: "session", label: "什么时候做", hint: "时段外不开新仓、撤掉挂单", options: [{ value: "us", label: "美股交易时段" }, { value: "weekdays", label: "工作日连续" }, { value: "24x7", label: "7×24 小时" }, { value: "mixed", label: "按品种" }] },
    { key: "flattenAtSessionEnd", label: "收盘平仓", hint: "时段结束时把持仓平掉，不带着仓位过休市", numeric: true, options: [{ value: "1", label: "平掉" }, { value: "0", label: "不平" }] },
  ] },
  { title: "推动后反转：形态", only: ["push-reversal"], fields: [
    { key: "pushSide", label: "做哪一边", hint: "只做空：只找先涨一段之后的反转空单；只做多反过来", options: [{ value: "both", label: "多空都做" }, { value: "short", label: "只做空" }, { value: "long", label: "只做多" }] },
    { key: "pushBig", label: "推动里的大K", hint: "倍：实体至少是推动前 10 根平均的这么多倍；推动至少 3 根同向K、其中 2 根大K", step: 0.1 },
    { key: "pushExtendBars", label: "推动后最多再磨", hint: "根：推动结束后还在慢慢创新高，超过这么多根就不算这段推动了", step: 1 },
    { key: "pushMaxBars", label: "推动后最多看", hint: "根：过了这么多根还没出信号就不看了（48 根 = 4 小时）", step: 1 },
    { key: "sigBodyMult", label: "信号K：实体至少是最近平均的", hint: "倍", step: 0.1 },
    { key: "sigEngulf", label: "信号K：比前几根加起来还大", hint: "根：实体 ≥ 前这么多根实体之和", step: 1 },
    { key: "signalCloseZone", label: "信号K：收在 K 线的", hint: "下（做多是上）这么多以内（0.33 = 三分之一）", step: 0.05 },
    { key: "sigBreakBars", label: "第二次尝试：收盘破前几根", hint: "根：收盘跌破前这么多根的最低价（从小横盘里砸出来）", step: 1 },
    { key: "sigRoomR", label: "第二次尝试：离阶段高低点不到几 R 就要突破", hint: "R：第一次尝试以来那段的低点（做多是高点）离进场不到这么多倍风险，就要收盘突破它才做；0 = 不看", step: 0.5 },
    { key: "allowFirst", label: "第一次尝试够大也做", hint: "第一根反转K 本身够格就直接做，不一定等第二次", numeric: true, options: [{ value: "1", label: "做" }, { value: "0", label: "只做第二次" }] },
    { key: "firstBreakBars", label: "第一次尝试：收盘破前几根", hint: "根", step: 1 },
    { key: "lastEntryMinute", label: "几点以后不出新信号", hint: "纽约时间，换成分钟（900 = 15:00）", step: 15 },
    { key: "bzzbFilter", label: "看背景（K线阅读）", hint: "K线阅读 · Bzzb 指标里判断背景的规则。15 分钟同向：大一级始终在场和这笔同向才做；按它的结论：它说不做（窄震荡、趋势里逆势、区间中部等）的不做", options: [{ value: "off", label: "不看" }, { value: "htf", label: "只做 15 分钟始终在场同向" }, { value: "verdict", label: "按它的结论" }] },
  ] },
  { title: "推动后反转：进场与离场", only: ["push-reversal"], fields: [
    { key: "entryBars", label: "等触发的根数", hint: "信号K 收盘后这么多根内突破才进场，否则作废", step: 1 },
    { key: "minStopPct", label: "止损至少", hint: "%：离进场太近的不做，手续费占风险的比例太大", step: 0.05 },
    { key: "t1R", label: "第一目标", hint: "风险的几倍，挂限价单；0 = 不设固定目标，全靠跟踪止损", step: 0.5 },
    { key: "t1Part", label: "第一目标出", hint: "仓位的几成（0.5 = 一半）", step: 0.1 },
    { key: "beAtR", label: "浮盈到几倍就保本", hint: "第一目标还没到、浮盈先到这么多倍风险，止损挪到进场价", step: 0.5 },
    { key: "bigExitMult", label: "剩下的：反向大K", hint: "倍：实体 ≥ 前 10 根平均这么多倍的反向K，下一根破它一个价位就走", step: 0.1 },
    { key: "trailAtR", label: "浮盈到几倍开始跟踪", hint: "R：之后每根收盘把止损挪到最近几根K 的高点上方（做多是低点下方）一个价位；0 = 不用", step: 0.5 },
    { key: "trailN", label: "跟踪看最近几根", hint: "根", step: 1 },
    { key: "strongExitMult", label: "浮盈后的反向强K", hint: "倍：浮盈到过下面那么多 R 以后、出第一部分之前，实体 ≥ 前 10 根平均这么多倍、收在 K 线最外侧 20% 的反向K，就在它外面一个价位挂单走；0 = 不用", step: 0.1 },
    { key: "strongExitAfterR", label: "反向强K 从浮盈几 R 起看", hint: "R：浮盈到过这么多倍风险以后才看", step: 0.5 },
  ] },
  { title: "推动后反转：左边趋势（顺势 / 逆势）", only: ["push-reversal"], fields: [
    { key: "trendHours", label: "左边趋势看几小时", hint: "小时：信号K 收盘时，前这么多小时涨跌了多少；0 = 不分顺势 / 逆势", step: 1 },
    { key: "trendStrong", label: "涨跌超过几倍算强", hint: "倍：涨跌 ÷ 前两个交易日平均一根K 的振幅（最高 − 最低）。这笔和强趋势同向 = 顺势单，反向 = 逆势单", step: 0.5 },
    { key: "trendFilter", label: "按左边趋势挑单", hint: "只做顺势单：左边没有强趋势、或者这笔和强趋势反向的都不做", options: [{ value: "off", label: "都做" }, { value: "skipCounter", label: "逆势单不做" }, { value: "withOnly", label: "只做顺势单" }] },
    { key: "wtBody", label: "顺势单：第一次尝试实体至少", hint: "倍：平均实体的这么多倍就够（普通单看「信号K」那一条）；极点附近的反向小十字星不算一次尝试；0 = 不放宽", step: 0.1 },
    { key: "ctTarget", label: "逆势单：第一目标", hint: "50% 回撤位：推动起点和极点的正中间，挂限价出一半（这种反弹多半到一半就回去）", options: [{ value: "off", label: "和普通单一样" }, { value: "half50", label: "推动的 50% 回撤位" }, { value: "r1", label: "1R" }] },
    { key: "ctMinRoomR", label: "逆势单：空间至少", hint: "R：50% 回撤位离进场不到这么多倍风险就不做", step: 0.1 },
    { key: "ctExitBody", label: "逆势单：像样的反向K 就走", hint: "倍：有过浮盈以后，第一根实体 ≥ 平均这么多倍、收在最外侧三分之一的反向K，就在它外面一个价位走；0 = 不用", step: 0.1 },
  ] },
  { title: "通道突破", only: ["donchian"], fields: [
    { key: "entryN", label: "突破前几根的最高价", hint: "根：收盘站上前这么多根的最高价才进（做空看最低价）", step: 1 },
    { key: "exitN", label: "跌破前几根的最低价离场", hint: "根：收盘跌破就走（做空反过来）", step: 1 },
    { key: "stopAtr", label: "止损几倍 ATR", hint: "倍：进场价下方这么多个 ATR", step: 0.5 },
    { key: "stopMode", label: "止损怎么执行", hint: "盘中：一碰到就走；收盘：收在止损线外才走（下一次判断时按市价平），配一张保命止损", options: [{ value: "intrabar", label: "盘中碰到就走" }, { value: "close", label: "收盘收在外面才走" }] },
    { key: "hardStopAtr", label: "保命止损几倍 ATR", hint: "倍：7×24 挂在交易所、按标记价格触发；0 = 不挂", step: 0.5 },
    { key: "barSource", label: "美股合约看谁的日线", hint: "合约：币安 UTC 日线（一周 7 根）；股票本身：交易日日线判断信号，收盘后北京时间早上 8 点在合约上成交。只对日线、美股和 ETF 合约起作用", options: [{ value: "perp", label: "合约 UTC 日线" }, { value: "stock", label: "股票本身（按美股收盘）" }] },
    { key: "atrPeriod", label: "ATR 看几根", hint: "根：平均波幅的长度", step: 1 },
    { key: "shortMode", label: "做空", hint: "严格：日线收在均线下方（大趋势向下）才做空", options: [{ value: "off", label: "不做空" }, { value: "regime", label: "严格做空" }, { value: "all", label: "和做多一样" }] },
    { key: "shortRiskMult", label: "做空仓位打几折", hint: "做空的风险是做多的几成（0.5 = 一半）", step: 0.1 },
    { key: "longRegime", label: "做多看不看大方向", hint: "看：日线收在大趋势均线上方、50 日均线比 10 天前高才做多", options: [{ value: "off", label: "不看" }, { value: "trend", label: "看大方向" }] },
    { key: "regimePeriod", label: "大趋势看几日均线", hint: "日：做多看大方向、严格做空时用", step: 10 },
  ] },
  { title: "放量大K", only: ["strong-bar"], fields: [
    { key: "strongRetMult", label: "涨幅至少是平均的", hint: "倍：和前 strongLookback 根平均涨跌幅比", step: 0.5 },
    { key: "strongVolMult", label: "量至少是平均的", hint: "倍：和前 strongLookback 根平均量比", step: 0.5 },
    { key: "strongCloseZone", label: "收在最高多少以内", hint: "0.3 = 收在整根K 最上面 30% 以内", step: 0.05 },
    { key: "strongLookback", label: "平均涨跌幅和量看前", hint: "根", step: 1 },
    { key: "strongMaxBars", label: "最多拿几根", hint: "根：到期按收盘价走", step: 1 },
    { key: "minStopPct", label: "止损至少", hint: "%：信号K 最低价离进场不到这么多不做", step: 0.05 },
    { key: "strongRegime", label: "大方向过滤（日线均线）", hint: "收在均线上方才买（仅日线有效；默认关，老策略不变）", options: [{ value: "off", label: "不看" }, { value: "sma", label: "收在均线上方才买" }] },
    { key: "regimePeriod", label: "大方向看几日均线", hint: "日：默认 200 日均线", step: 10 },
  ] },
  { title: "上升趋势 RSI(2) 超跌反弹", only: ["rsi2-dip"], fields: [
    { key: "regimePeriod", label: "上升趋势看几日均线", hint: "日：收盘必须站在这条均线上方才买（默认 200）", step: 10 },
    { key: "rsiPeriod", label: "RSI 周期", hint: "根：Wilder RSI 周期（默认 2）", step: 1 },
    { key: "rsiEntry", label: "RSI 低于多少买入", hint: "Wilder RSI 低于这个值就按收盘价买（默认 10）", step: 1 },
    { key: "rsiExit", label: "离场条件", hint: "满足即按收盘价走", options: [{ value: "prevHigh", label: "收盘越过前一根最高价" }, { value: "sma", label: "收盘站上短期均线" }] },
    { key: "rsiExitSma", label: "短期均线根数", hint: "日：离场选「站上短期均线」时用（默认 5）", step: 1 },
    { key: "rsiMaxBars", label: "最多拿几根", hint: "根：拿满这么多根按收盘价走（默认 7）", step: 1 },
    { key: "stopAtr", label: "保命止损几倍 ATR", hint: "倍：盘中碰到就走（默认 4）", step: 0.5 },
    { key: "atrPeriod", label: "ATR 看几根", hint: "根：平均波幅的长度（默认 20）", step: 1 },
    { key: "barSource", label: "美股合约看谁的日线", hint: "股票本身：交易日日线判断信号，收盘后北京时间早上 8 点在合约上成交，7×24 检查保命止损", options: [{ value: "perp", label: "合约 UTC 日线" }, { value: "stock", label: "股票本身（按美股收盘）" }] },
  ] },
  { title: "二次突破反转", only: ["ema-reversal"], fields: [
    { key: "baseBelowBars", label: "底部至少", hint: "根：信号前在均线一侧连续收盘的根数，越大越要求「长期」在一侧", step: 1 },
    { key: "maxFirstBreakBars", label: "第一次突破最多", hint: "根：第一次突破后在均线另一侧停留的根数", step: 1 },
    { key: "maxPullbackBars", label: "回落最多", hint: "根：第一次突破失败后回到原来一侧的根数，超过就不算「二次」", step: 1 },
    { key: "bigBodyMult", label: "大K：实体至少是平均的", hint: "倍：和前面一段 K 线的平均实体比", step: 0.1 },
    { key: "bodyLookback", label: "平均实体看前", hint: "根", step: 1 },
    { key: "recoverPullback", label: "一根就涨回来", hint: "信号K 收盘要收复前面整段回落的实体最高处", numeric: true, options: [{ value: "1", label: "要求" }, { value: "0", label: "不要求" }] },
    { key: "htfFilter", label: "顺大周期趋势", hint: "只做顺着大周期趋势的反转", options: [{ value: "aligned", label: "只做顺势" }, { value: "off", label: "不看大周期" }] },
    { key: "contextInterval", label: "大周期", hint: "顺不顺势看这个周期", options: opts("15m", "1h", "4h") },
    { key: "htfSlopeMinAtr", label: "大周期均线至少走", hint: "个 ATR（20 均线 5 根内往这笔方向走的幅度）", step: 0.05 },
  ] },
  { title: "趋势回调（对照）", only: ["trend-pullback"], fields: [
    { key: "contextInterval", label: "看背景的周期", hint: "趋势方向看这个大周期", options: opts("15m", "1h", "4h") },
    { key: "slopeMinAtr", label: "均线最少斜率", hint: "大周期 20 均线 5 根内至少走多少个 ATR", step: 0.05 },
    { key: "trendSideShare", label: "收在均线同侧的比例", hint: "最近 10 根里至少这么多收在均线同一侧", step: 0.05 },
    { key: "pullbackTouchAtr", label: "回调碰均线的距离", hint: "离 20 均线多少个 ATR 以内算碰到", step: 0.05 },
    { key: "signalBodyMin", label: "实体至少占", hint: "信号K 实体占整根的比例", step: 0.05 },
  ] },
  { title: "信号K、进场与离场", only: ["ema-reversal", "trend-pullback"], fields: [
    { key: "signalCloseZone", label: "收在 K 线的", hint: "上（下）这么多以内（0.25 = 上四分之一）", step: 0.05 },
    { key: "signalMaxRangeAtr", label: "K 线最长", hint: "超过这么多个 ATR 的 K 线（消息、插针）不做", step: 0.5 },
    { key: "entryBars", label: "等触发的根数", hint: "信号K 收盘后这么多根内突破才进场，否则作废", step: 1 },
    { key: "stopBufferAtr", label: "止损在极点外再让出", hint: "个 ATR", step: 0.05 },
    { key: "exitMode", label: "离场方式", hint: "跟踪：一有浮盈，形成下降结构就走，让利润跑", options: [{ value: "trail", label: "跟踪（不设止盈）" }, { value: "target", label: "固定倍数止盈（对照）" }] },
    { key: "trailBars", label: "下降结构：跌破前几根低点", hint: "根：收盘跌破前这么多根的最低点就算形成下降结构", step: 1 },
    { key: "takeProfitR", label: "固定倍数止盈", hint: "风险的几倍（只在「固定倍数止盈」时用）", step: 0.5 },
  ] },
  { title: "仓位与风险", fields: [
    { key: "equity", label: "模拟账户起始金额", hint: "U：这个策略自己的模拟余额从多少起", step: 10 },
    { key: "sizing", label: "仓位算法", hint: "按风险：按止损距离反推仓位；最小一手：每笔只开交易所允许的最小数量，不随余额变", options: [{ value: "risk", label: "按风险反推" }, { value: "min", label: "每笔最小一手" }] },
    { key: "riskPct", label: "每笔最多亏余额的", hint: "%，不含手续费。按风险时用来反推仓位；最小一手时，超过这个就不做", step: 0.5 },
    { key: "maxNotionalMult", label: "名义金额不超过余额的", hint: "倍", step: 0.1 },
    { key: "leverage", label: "交易所杠杆设置", hint: "倍：保证金 = 名义 ÷ 杠杆", step: 1 },
    { key: "slippageReserve", label: "止损滑点预留", hint: "算仓位时把止损再放远这么多（0.0005 = 0.05%），真打到止损成交差一点也不超过上限", step: 0.0001 },
  ] },
  { title: "账户护栏（这个策略的所有标的一起算）", fields: [
    { key: "maxTradesPerDay", label: "每天最多", hint: "笔（已成交 + 挂着的）", step: 1 },
    { key: "maxOpenRiskPct", label: "同时持仓风险上限", hint: "%：已开仓和挂单的风险加上这一笔，超过就不开；0 = 不限", step: 0.5 },
    { key: "dailyLossPct", label: "当天亏损最多", hint: "%：开新仓前按「手里的单子和这笔都打止损」预估，超过就不开", step: 1 },
    { key: "weeklyLossPct", label: "本周亏损最多", hint: "%", step: 1 },
    { key: "maxDrawdownPct", label: "熔断：从最高点回撤", hint: "%：到了就全部停下（模拟盘第二天自动恢复）", step: 1 },
    { key: "cooldownMinutes", label: "亏损后冷静", hint: "分钟", step: 5 },
  ] },
  { title: "成本（你账户的实际费率）", fields: [
    { key: "feeTaker", label: "吃单费率", hint: "市价进出、止损（加密；TradFi 没单独填也按这个）", step: 0.0001 },
    { key: "feeMaker", label: "挂单费率", hint: "固定止盈的限价单（同上）", step: 0.0001 },
    { key: "feeTakerTradfi", label: "TradFi 吃单费率", hint: "美股、黄金、港股合约。实测 0.00036（BNB 抵扣；用 USDT 付是 0.0004）；空着 = 和上面一样", step: 0.00001, nullable: true },
    { key: "feeMakerTradfi", label: "TradFi 挂单费率", hint: "实测 0；空着 = 和上面一样", step: 0.0001, nullable: true },
    { key: "rebate", label: "返佣比例", hint: "8 月正好 20%，9 月起实际约 18%", step: 0.01 },
    { key: "slipMarket", label: "市价成交滑点", hint: "0.0002 = 0.02%。通道突破：市价进出；推动后反转：进场条件单和收盘平仓（只扣钱、不改成交价）", step: 0.0001 },
    { key: "slipStop", label: "止损成交滑点", hint: "0.0005 = 0.05%。止损、保本、跟踪止损；推动后反转还有反向大K 外那张单", step: 0.0001 },
    { key: "fundingPer8h", label: "资金费（每 8 小时）", hint: "0.0001 = 0.01%：多头付、空头收；短线基本碰不到", step: 0.00005 },
  ] },
];

// 规则说明：把参数写成人话
const pctOf = (value: number | string, digits = 2) => `${(Number(value) * 100).toFixed(digits)}%`;
// 费率写成人话，去掉多余的 0：0.00036 → 0.036%，0 → 0%
const rateOf = (value: unknown) => `${Number((Number(value ?? 0) * 100).toFixed(4))}%`;
const blank = (value: unknown) => value == null || value === "";
// TradFi 合约单独的费率（填了才写）
const tradfiFees = (p: AutoParams) => (blank(p.feeTakerTradfi) && blank(p.feeMakerTradfi) ? "" : `；TradFi 合约（美股、黄金、港股）吃单 ${rateOf(blank(p.feeTakerTradfi) ? p.feeTaker : p.feeTakerTradfi)}、挂单 ${rateOf(blank(p.feeMakerTradfi) ? p.feeMaker : p.feeMakerTradfi)}`);
export const describe = (p: AutoParams, sessions: AutoSession[] = []) => {
  const lev = Number(p.leverage);
  const sizing = p.sizing === "min"
    ? `仓位：每笔只开交易所允许的最小一手（名义刚够最小下单额，ETH 是 20U），不随余额变大变小；这一手打到止损如果会亏超过余额的 ${p.riskPct}%（不含手续费，止损按再远 ${pctOf(p.slippageReserve)} 算），这笔就不做。`
    : `仓位：打到止损最多亏这个策略当前模拟余额的 ${p.riskPct}%（不含手续费；止损按再远 ${pctOf(p.slippageReserve)} 算，留出滑点），亏了仓位自动变小；名义金额不超过余额的 ${p.maxNotionalMult} 倍，至少满足交易所最小下单额，做不到就放弃。`;
  const leverage = `杠杆：逐仓 ${lev} 倍。杠杆只决定占多少保证金（名义 ÷ ${lev}），亏多少由止损决定；逐仓时爆仓价大约在反向 ${((1 / lev - 0.005) * 100).toFixed(1)}% 处，止损必须远在它里面——就算止损单失灵，最多也只亏这一笔的保证金。${lev > 5 ? "注意：超过 5 倍，爆仓线离止损越来越近，20 倍时只有 4.5%，会比止损先爆。" : ""}`;
  const guards = `护栏（这个策略的所有标的一起算）：每天最多 ${p.maxTradesPerDay} 笔${Number(p.maxOpenRiskPct) > 0 ? `；同时持仓和挂单的风险合计不超过 ${p.maxOpenRiskPct}%` : ""}；开新仓前按「手里的单子和这笔都打止损」预估——当天亏损超过 ${p.dailyLossPct}%、本周超过 ${p.weeklyLossPct}% 就不开；从最高点回撤到 ${p.maxDrawdownPct}% 熔断（模拟盘第二天自动恢复）${Number(p.cooldownMinutes) ? `；亏损后冷静 ${p.cooldownMinutes} 分钟` : ""}。`;
  const session = sessions.find((item) => item.id === p.session);
  const when = p.session === "24x7" ? null : `时段：${session?.label || p.session}——${session?.summary || ""}${Number(p.flattenAtSessionEnd) ? "；收盘那一刻把持仓平掉" : ""}。`;
  if (p.setup === "donchian") {
    const shorts = p.shortMode === "off" ? "做空：不做。"
      : p.shortMode === "regime" ? `做空要更严：收盘跌破前 ${p.entryN} 根的最低价，并且日线收在 ${p.regimePeriod} 日均线下方（大趋势向下）才做；仓位风险是做多的 ${Math.round(Number(p.shortRiskMult) * 100)}%。`
      : `做空：和做多对称，收盘跌破前 ${p.entryN} 根的最低价就做空。`;
    const stockDay = p.execInterval === "1D" && p.barSource === "stock";
    const hard = Number(p.hardStopAtr) > 0
      ? `保命止损：进场价下方 ${p.hardStopAtr} 倍 ATR，7×24 挂在交易所（触发价用标记价格），防盘后、夜盘、周末出大事；${p.stopMode === "close" ? `最坏一笔大约亏计划风险的 ${(Number(p.hardStopAtr) / Number(p.stopAtr)).toFixed(1)} 倍。` : "平时碰不到。"}`
      : null;
    return [
      stockDay
        ? `进场：美股、ETF 合约看股票本身的日线——收盘（美东 16:00）突破前 ${p.entryN} 个交易日的最高价，收盘后北京时间早上 8 点按合约当时的价格市价买入（别的标的照常看合约 K 线）。`
        : `进场：${p.execInterval} K 线收盘价突破前 ${p.entryN} 根的最高价，按收盘价市价买入。插针刺破、但收盘收不上去的不算。${p.execInterval === "1D" ? "美股合约用的是币安自己的 UTC 日线：一周 7 根（周末也算），北京时间早上 8 点收，止损 7×24 生效——和用股票数据验证过的口径不一样。" : ""}`,
      ...(p.longRegime === "trend" ? [`做多看大方向：${stockDay ? "股票本身的" : ""}日线收在 ${p.regimePeriod} 日均线上方、并且 50 日均线比 10 天前高，才做多；大方向不向上时突破了也不做。`] : []),
      shorts,
      p.stopMode === "close"
        ? `止损线：进场价下方 ${p.stopAtr} 倍 ATR（${p.atrPeriod} 根的平均波幅），${stockDay ? "美股收盘" : "收盘"}收在下面才走，下一次判断时按市价平——盘后、夜盘、周末合约的来回波动打不掉它。不挪、不扛、不加仓。`
        : `止损：进场价下方 ${p.stopAtr} 倍 ATR（${p.atrPeriod} 根的平均波幅），进场就挂好，不挪、不扛、不加仓。`,
      ...(hard ? [hard] : []),
      stockDay
        ? `离场：不设止盈。股票收盘跌破前 ${p.exitN} 个交易日的最低价就走（收盘后北京时间早上 8 点按合约价格市价平），吃整段趋势；赚钱的单子会先回吐一段利润才离场，这是让利润跑的代价。`
        : `离场：不设止盈。收盘跌破前 ${p.exitN} 根的最低价就走（做空反过来），吃整段趋势；赚钱的单子会先回吐一段利润才离场，这是让利润跑的代价。`,
      sizing,
      leverage,
      guards,
      ...(when ? [when] : []),
      `成本：吃单 ${pctOf(p.feeTaker, 3)}${tradfiFees(p)}、返佣 ${Math.round(Number(p.rebate) * 100)}%；市价成交按差 ${pctOf(p.slipMarket)}、止损按差 ${pctOf(p.slipStop)} 算；资金费按每 8 小时 ${pctOf(p.fundingPer8h, 3)} 算（多头付、空头收）。`,
    ];
  }
  // 大级别破框、放量大K：2026-11-06 冻结的两条，只做多
  if (p.setup === "box-breakout" || p.setup === "strong-bar") {
    const cost = `成本：吃单 ${pctOf(p.feeTaker, 3)}、返佣 ${Math.round(Number(p.rebate) * 100)}%，进出都按吃单算；市价和止损都按差 ${pctOf(p.slipStop)} 扣钱；资金费按每 8 小时 ${pctOf(p.fundingPer8h, 3)} 算。`;
    return [
      ...(p.setup === "box-breakout"
        ? [
            `进场：${p.execInterval} K 线碰到前 ${p.boxBars} 根 ${p.contextInterval} 最高价外 ${pctOf(p.boxBuffer)} 就成交（提前挂好的突破单，跳空按开盘价）。只用已经收完的 ${p.contextInterval} K 算框；碰过一次后 ${p.boxCooldownBars} 根 ${p.contextInterval} 内不再进。`,
            `止损：前 ${p.boxStopBars} 根 ${p.execInterval} 的最低价外 ${pctOf(p.boxBuffer)}，离进场不到 ${p.minStopPct}% 不做。进场那根K 碰到止损算止损。`,
            `离场：不设止盈。浮盈到 ${p.beAtR}R 止损挪保本；之后每收完一根 ${p.contextInterval} 反向大K（实体 ≥ 前 ${p.boxExitLookback} 根平均的 ${p.boxExitBody} 倍），离场单挂到它最低价外，只紧不松，碰到才走；最多拿 ${p.boxMaxHold} 根 ${p.contextInterval}。`,
          ]
        : [
            `进场：这根 ${p.execInterval} 涨幅 ≥ 前 ${p.strongLookback} 根平均涨跌幅的 ${p.strongRetMult} 倍、量 ≥ 平均的 ${p.strongVolMult} 倍、收在最高 ${Math.round(Number(p.strongCloseZone) * 100)}% 以内，按收盘价买入。`,
            ...(p.strongRegime === "sma" ? [`大方向过滤：日线收盘必须站上 ${p.regimePeriod} 日均线才买（仅日线有效）。`] : []),
            `止损线：这根K 的最低价，收盘跌破才走，盘中刺穿不算；离进场不到 ${p.minStopPct}% 不做。`,
            `离场：不设止盈。收盘跌破止损线就按收盘价走，最多拿 ${p.strongMaxBars} 根。`,
          ]),
      "做空：不做。",
      sizing,
      leverage,
      guards,
      cost,
    ];
  }
  if (p.setup === "rsi2-dip") {
    const stockDay = p.execInterval === "1D" && p.barSource === "stock";
    const exitText = p.rsiExit === "sma" ? `收盘站上 ${p.rsiExitSma} 日均线` : "收盘越过前一根最高价";
    return [
      stockDay
        ? `进场：美股、ETF 合约看股票本身的日线——收盘站上 ${p.regimePeriod} 日均线、且 Wilder RSI(${p.rsiPeriod}) 低于 ${p.rsiEntry}，收盘后北京时间早上 8 点按合约当时的价格市价买入。`
        : `进场：${p.execInterval} K 线收盘站上 ${p.regimePeriod} 日均线、且 Wilder RSI(${p.rsiPeriod}) 低于 ${p.rsiEntry}，按收盘价市价买入。`,
      `保命止损：进场价下方 ${p.stopAtr} 倍 ATR（${p.atrPeriod} 根的平均波幅），盘中碰到就走${stockDay ? "（7×24 按合约小时线检查）" : ""}。`,
      `离场：不设固定止盈。${exitText}就按收盘价走${stockDay ? "（收盘后北京时间早上 8 点按合约价格市价平）" : ""}，最多拿 ${p.rsiMaxBars} 根。`,
      "做空：不做。",
      sizing,
      leverage,
      guards,
      ...(when ? [when] : []),
      `成本：吃单 ${pctOf(p.feeTaker, 3)}${tradfiFees(p)}、返佣 ${Math.round(Number(p.rebate) * 100)}%；市价成交按差 ${pctOf(p.slipMarket)}、止损按差 ${pctOf(p.slipStop)} 算；资金费按每 8 小时 ${pctOf(p.fundingPer8h, 3)} 算。`,
    ];
  }
  if (p.setup === "push-reversal") {
    const minute = Number(p.lastEntryMinute);
    return [
      `推动：${p.execInterval} K 线（只看美股正式时段）从一根阳线开始连续上涨，中间最多夹一根小阴线，至少 3 根、其中 2 根是大K（实体至少是推动前 10 根平均的 ${p.pushBig} 倍）。推动结束后还能接着创新高，但过了 ${p.pushExtendBars} 根还在慢慢磨新高的，不算这段推动。${p.pushSide === "short" ? "只做空：先跌一段之后的反转多单不找。" : p.pushSide === "long" ? "只做多：先连续下跌、再反转向上的才做，下面的说明反过来看。" : "做多完全反过来（先连续下跌）。"}`,
      `第一次尝试：极点之后第一根阴线。${Number(p.allowFirst) ? `它本身就够格（见下）、收盘跌破前 ${p.firstBreakBars} 根的最低价，就直接做。` : "不做，等第二次。"}`,
      `第二次尝试（信号K）：价格回去（出现一根阳线）之后，一根够格的阴线，收盘跌破前 ${p.sigBreakBars} 根的最低价（从一小段横盘里砸出来）。够格 = 收在 K 线下 ${Math.round(Number(p.signalCloseZone) * 100)}% 以内、实体至少是最近平均的 ${p.sigBodyMult} 倍、并且比前 ${p.sigEngulf} 根实体加起来还大。`,
      ...(Number(p.sigRoomR) > 0 ? [`不在区间边上追：第一次尝试以来那段的低点（做多是高点，阶段性的高低点）离进场不到 ${p.sigRoomR}R——第一目标都到不了——信号K 就必须收盘突破它才做；没突破就不做，免得在震荡区间的上沿追多、下沿追空（三重顶、三重底）。`] : []),
      ...(Number(p.trendHours) > 0 ? [`左边趋势：信号K 收盘时，前 ${p.trendHours} 小时涨跌了多少，是前两个交易日平均一根K 振幅（最高 − 最低）的几倍；${p.trendStrong} 倍以上算强。这笔和强趋势同向 = 顺势单（比如大跌后的反弹里做空），反向 = 逆势单（大跌后抄底），其余是普通单。${p.trendFilter === "withOnly" ? "只做顺势单，逆势单和普通单都不做。" : p.trendFilter === "skipCounter" ? "逆势单不做。" : ""}`] : []),
      ...(Number(p.trendHours) > 0 && Number(p.wtBody) > 0 ? [`顺势单早进：不等第二次尝试——极点之后第一根像样的反向K（实体 ≥ 最近平均的 ${p.wtBody} 倍、收在 K 线外侧 ${Math.round(Number(p.signalCloseZone) * 100)}% 以内、比前 ${p.sigEngulf} 根实体加起来还大、收盘破前 ${p.firstBreakBars} 根）就挂单；极点附近实体不到平均 ${p.wtDoji} 倍的反向小十字星不算一次尝试。`] : []),
      ...(Number(p.trendHours) > 0 && p.ctTarget !== "off" && p.trendFilter === "off" ? [`逆势单的第一目标：${p.ctTarget === "half50" ? `推动起点和极点的正中间（50% 回撤位），挂限价先出一半；离进场不到 ${p.ctMinRoomR}R 的不做` : "1R 先出一半"}。`] : []),
      ...(Number(p.trendHours) > 0 && Number(p.ctExitBody) > 0 && p.trendFilter === "off" ? [`逆势单跑得快：有过浮盈以后，第一根像样的反向K（实体 ≥ 前 10 根平均的 ${p.ctExitBody} 倍、收在最外侧三分之一）就在它外面一个价位走。`] : []),
      ...(p.bzzbFilter === "htf" ? [`看背景（K线阅读）：信号K 收盘时，15 分钟的「始终在场」方向（收在 20 均线一侧之后，下一根收盘再越过前一根高 / 低点半个 ATR 才算转向；用上一根已经收完的 15 分钟K）要和这笔同向才做——做空要 15 分钟还在空头里，做多要还在多头里。`] : []),
      ...(p.bzzbFilter === "verdict" ? [`看背景（K线阅读）：按它的结论，它说不做的不做——窄震荡区间不做；趋势里只顺势；震荡区间只在前一腿下 1/3 做多、上 1/3 做空，中部不做；顺势时逆势那边的突破还有等距目标没到，先不做。`] : []),
      `不再看：价格跌穿推动起点、推动结束后过了 ${p.pushMaxBars} 根、或者这段推动已经做过一笔；纽约时间 ${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")} 以后不出新信号。`,
      `进场：信号K 收盘后在它的低点下方 1 个价位挂条件单（做多是高点上方），${p.entryBars} 根内触发才进；没触发、或者先创了新的极点，就撤单。止损：推动极点外 1 个价位，离进场不到 ${p.minStopPct}% 的不做（手续费占风险的比例太大）。`,
      Number(p.t1R) > 0
        ? `离场：${p.t1R}R 挂限价单先出 ${Math.round(Number(p.t1Part) * 100)}%；还没到、浮盈先到 ${p.beAtR}R，止损挪到进场价（保本）。出过第一部分后，剩下的止损在保本，出现一根反向大K（实体至少是前 10 根平均的 ${p.bigExitMult} 倍），下一根破它一个价位就走——这个价比保本差就按保本走，剩下的绝不会让这笔变亏。${Number(p.strongExitMult) > 0 ? `还没出第一部分、浮盈已经到过 ${p.strongExitAfterR}R 时，出现一根反向强K（实体至少是前 10 根平均的 ${p.strongExitMult} 倍、收在 K 线最外侧 ${Math.round(Number(p.strongExitZone) * 100)}%），就在它外面一个价位挂单走。` : ""}${Number(p.trailAtR) > 0 ? `浮盈到过 ${p.trailAtR}R 以后，止损每根收盘跟到最近 ${p.trailN} 根K 的高点上方一个价位（做多是低点下方）。` : ""}${Number(p.flattenAtSessionEnd) ? "美股收盘时还没走完的全部平掉。" : ""}`
        : `离场：不设固定目标。浮盈先到 ${p.beAtR}R 就把止损挪到保本；浮盈到过 ${p.trailAtR}R 以后，止损每根收盘跟到最近 ${p.trailN} 根K 的高点上方一个价位（做多是低点下方），打到就走。${Number(p.flattenAtSessionEnd) ? "美股收盘时还没走完的全部平掉。" : ""}`,
      sizing,
      leverage,
      guards,
      ...(when ? [when] : []),
      `成本：吃单 ${rateOf(p.feeTaker)}、挂单 ${rateOf(p.feeMaker)}${tradfiFees(p)}，返佣 ${Math.round(Number(p.rebate) * 100)}%——进场条件单、止损、收盘平仓算吃单，第一目标的限价单算挂单。${Number(p.slipMarket) || Number(p.slipStop)
        ? `滑点：进场条件单和收盘平仓按差 ${rateOf(p.slipMarket)}、止损类（止损、保本、反向大K 外那张单）按差 ${rateOf(p.slipStop)} 扣，第一目标的限价单不算；只扣钱、不改成交价。`
        : "滑点：不算（和最早的回测同一个口径）。"}`,
    ];
  }
  const exit = p.exitMode === "trail"
    ? `不设止盈，让利润跑：一有浮盈，每根 K 线收盘看一次，收盘跌破前 ${p.trailBars} 根的最低点（做空：涨破最高点）就认为形成了下降结构，出局`
    : `止盈 ${p.takeProfitR}R，挂限价单（对照用）`;
  const common = [
    `进场：信号K 收盘后马上在它的高点上方 1 个价位挂条件市价单（比如 10:00–10:05 这根最高 100，10:05 收盘后挂 100.01，碰到就市价买入；做空反过来），${p.entryBars} 根内触发才进场；没触发、或者先打到止损位，就撤单。`,
    `离场：${exit}；止损进场时就挂好，不挪、不扛、不加仓。`,
    sizing,
    leverage,
    guards,
    ...(when ? [when] : []),
  ];
  if (p.setup === "trend-pullback") {
    return [
      `背景：${p.contextInterval} 的 20 均线 5 根内至少走 ${p.slopeMinAtr} 个 ATR，最近 10 根至少 ${Math.round(Number(p.trendSideShare) * 100)}% 收在均线同一侧，只顺着这个方向做。`,
      `回调与信号K：${p.execInterval} 回调到 20 均线附近后，出一根顺势、收在上（下）1/3、实体至少 ${Math.round(Number(p.signalBodyMin) * 100)}% 的 K 线。止损放在信号K 另一端外。`,
      ...common,
    ];
  }
  return [
    p.htfFilter === "aligned"
      ? `大趋势：只做顺着 ${p.contextInterval} 趋势的反转——${p.contextInterval} 的 20 均线 5 根内往这笔的方向走了至少 ${p.htfSlopeMinAtr} 个 ATR。逆着大趋势、或者大周期没方向，形态再好也不做。`
      : "大趋势：不看大周期，5 分钟的趋势一反转就做。",
    `底部：${p.execInterval} K 线先在 20 均线下方连续收盘至少 ${p.baseBelowBars} 根（做空：在上方）。`,
    `第一次突破：收到均线上方（1–${p.maxFirstBreakBars} 根）后失败，又收回均线下方（1–${p.maxPullbackBars} 根）。`,
    `第二次突破（信号K）：一根收在均线上方的大阳线——实体至少是前 ${p.bodyLookback} 根平均实体的 ${p.bigBodyMult} 倍，收在 K 线上 ${Math.round(Number(p.signalCloseZone) * 100)}% 以内，${Number(p.recoverPullback) ? "并且一根就收复前面整段回落（「连跌了 4 根，我一根就涨回来」）" : "不要求收复回落"}；超过 ${p.signalMaxRangeAtr} 个 ATR 的插针不做。`,
    `止损：这一整段（底部 + 第一次突破 + 回落 + 信号K）的最低点下方，再让出 ${p.stopBufferAtr} 个 ATR（做空是最高点上方）。`,
    ...common,
  ];
};

// 事件：一行一件事
export const EVENT_LABEL: Record<string, string> = { signal: "信号", entry: "进场", partial: "出一部分", protect: "保本", exit: "离场", cancel: "作废", blocked: "被护栏拦下", filtered: "条件不符", mode: "开关", toggle: "开关", switch: "总开关", resume: "恢复", halt: "熔断" };
export const EVENT_GROUPS: { id: string; label: string; types: string[] }[] = [
  { id: "all", label: "全部", types: [] },
  { id: "trades", label: "进出场", types: ["entry", "partial", "protect", "exit"] },
  { id: "signals", label: "信号与撤单", types: ["signal", "cancel"] },
  { id: "blocked", label: "没做的", types: ["blocked", "filtered"] },
  { id: "system", label: "系统", types: ["mode", "toggle", "switch", "resume", "halt"] },
];
export function EventRow({ event, strategy }: { event: AutoEvent; strategy?: string }) {
  const side = event.direction === "SHORT" ? "空" : event.direction === "LONG" ? "多" : "";
  const detail = event.type === "signal" ? (event.market ? `${side}，按 ${price(event.trigger)} 市价进，止损 ${price(event.stop)}，不设止盈` : `${side}，突破 ${price(event.trigger)} 才进，止损 ${price(event.stop)}，${event.target != null ? (event.partial ? `${price(event.target)} 先出 ${Math.round(event.partial * 100)}%` : `止盈 ${price(event.target)}`) : "跟踪离场"}`)
    : event.type === "partial" ? `${price(event.price)} · ${event.reason || ""}`
    : event.type === "switch" ? (event.on ? "打开总开关" : "关闭总开关")
    : event.type === "toggle" ? (event.on ? "开始跑" : "暂停")
    : event.type === "resume" ? (event.auto ? "熔断后第二天自动恢复（模拟盘）" : "手动恢复")
    : event.type === "halt" ? `熔断：${event.reason || ""}`
    : event.type === "entry" ? `${side} ${price(event.entry)}`
    : event.type === "exit" ? `${event.reason} ${price(event.exit)} · ${r(event.r)}`
    : event.type === "mode" ? (event.mode === "paper" ? "打开模拟" : "关闭")
    : event.reason || "";
  return (
    <div className={`auto-event type-${event.type} ${strategy ? "with-strategy" : ""}`} title={event.reasons?.join("\n")}>
      <span>{dateTime(event.time * 1000)}</span>
      {strategy && <small className="event-strategy">{strategy}</small>}
      <b>{event.symbol === "ACCOUNT" ? "账户" : event.symbol.replace(/USDT$/, "")}</b>
      <em>{EVENT_LABEL[event.type] || event.type}</em>
      <span className={event.type === "exit" ? tone(event.r) : ""}>{detail}</span>
    </div>
  );
}

// 回测时间：一年以上按年说
export const span = (days: number) => (days >= 365 ? `${Math.round(days / 365)} 年` : `${days} 天`);

// 回测结论：同时看平均 R、实际盈亏、前后两半
export function Verdict({ summary, days, halves }: { summary: AutoSummary; days: number; halves?: AutoSummary[] }) {
  if (!summary.count) return <p className="verdict is-bad">过去 {span(days)}这套规则一笔都没成交。条件可能太严，或者 K 线没拉到。</p>;
  const avg = summary.avgR ?? 0;
  const enough = summary.count >= 30;
  const stable = halves?.length === 2 && halves.every((item) => (item.avgR ?? 0) > 0);
  if (Math.abs(avg) < 0.05) {
    return <p className="verdict is-bad">过去 {span(days)}基本打平：平均每笔 <b>{r(summary.avgR)}</b>，账户 {usd(summary.pnl)}（已扣成本）。打平的规则扛不住实盘的意外，<b>先别下真单。</b></p>;
  }
  return (
    <p className={`verdict ${avg > 0 && stable ? "is-ok" : "is-bad"}`}>
      {avg > 0 && stable
        ? <>过去 {span(days)}是赚钱的，前后两半都赚：平均每笔 <b>{r(summary.avgR)}</b>（已扣成本）。{enough ? "" : <b>但只有 {summary.count} 笔，样本太少，还说明不了什么。</b>}下真单之前，还要用模拟盘再跑一段，看实际和回测对不对得上。</>
        : avg > 0 ? <>平均每笔 <b>{r(summary.avgR)}</b>，但前后两半没有都赚——还不稳，<b>先别下真单。</b></>
        : <>过去 {span(days)}是亏的：平均每笔 <b>{r(summary.avgR)}</b>（已扣成本）。胜率 {pct((summary.winRate ?? 0) * 100, 0)}，要到 {pct((summary.breakevenWinRate ?? 0) * 100, 0)} 才打平。<b>不要用它下真单。</b></>}
    </p>
  );
}
