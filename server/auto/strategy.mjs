// 自动交易策略 = 「形态」 + 「执行」。
// 形态只回答一件事：刚收盘的这根 K 线是不是信号，是的话进场触发价、止损放哪、理由是什么。
// 执行对所有形态都一样：信号K 收盘后挂突破单 → 几根内触发就进场，否则作废 → 止损 / 止盈（或跌回均线离场）→ 护栏和仓位。
// 纯函数、不碰网络和数据库。回测、模拟盘、以后的实盘都调用同一个 evaluate，保证「回测怎么算」就是「实盘会怎么做」。
// K 线时间是秒，bar = { start, end, open, high, low, close }，只喂已经收盘的 K 线。
import { barInSession, localParts } from "./session.mjs";
import { DIR_TXT, describeContext, htfLabelOf, judgeContext, readContext } from "./context.mjs";

// 程序能识别的形态。先把一种做扎实，其余的按顺序加
export const SETUPS = [
  { id: "push-reversal", label: "推动后反转", ready: true, summary: "连续大K 推一段后，第一次反转尝试、价格回到那一带，再出一根比前两根加起来还大、收在极端、从小横盘里砸（拉）出来的反向大K（第一次就够大也做）→ 破它一个价位进；止损在推动极点外；2R 先出一半，浮盈到 1R 就保本，剩下的出现反向大K 就走、最差保本，收盘全平" },
  { id: "ema-reversal", label: "EMA20 二次突破反转", ready: true, summary: "长期在 20 均线一侧，第一次突破失败，第二次用大K 突破才进场；止损放在这一整段的极点外" },
  { id: "donchian", label: "通道突破趋势", ready: true, summary: "收盘突破前 55 根最高价才进（做空反过来），止损 2 倍 ATR，收盘跌破前 20 根最低价离场；不设止盈，吃整段趋势（海龟交易法）" },
  { id: "trend-pullback", label: "趋势回调", ready: true, summary: "大周期有趋势，小周期回调到 20 均线后出顺势信号K（第一版，回测不赚钱，留作对照）" },
  { id: "box-breakout", label: "大级别破框", ready: true, summary: "只做多。价格碰到前 96 根 4 小时K 最高价外约 0.1% 就进（15 分钟线上看）；止损在前 24 根 15 分钟K 最低价外；浮盈到 1R 保本；之后每收完一根 4 小时反向大K，离场单挂到它外面，碰到才走" },
  { id: "strong-bar", label: "放量大K跟进", ready: true, summary: "只做多。这根K 涨幅 ≥ 平时 2 倍、量 ≥ 2 倍、收在最高 30% 以内，收盘买；之后哪根收盘跌破这根K 的最低价就走，最多拿 20 根" },
  { id: "rsi2-dip", label: "上升趋势 RSI(2) 超跌反弹", ready: true, summary: "只做多。日线收在 200 日均线上方、Wilder RSI(2) 低于 10 时按收盘价买；挂 4 倍 ATR 盘中保命止损，收盘越过前一根最高价（或站上 5 日均线）就走，最多拿 7 根" },
  { id: "range-fade", label: "区间高抛低吸", ready: false, summary: "识别震荡区间的上下沿，在边缘出反向信号K 时反着做" },
  { id: "breakout-pullback", label: "突破回踩", ready: false, summary: "突破区间或前高后回踩不破再进" },
  { id: "wedge", label: "楔形 / 三推、双顶双底", ready: false, summary: "需要先识别摆动高低点，难度最高" },
];

// 趋势参照：5 分钟的二次突破反转，要不要顺着更大一级的趋势做、看哪一级。和模板、交易时段互相独立，可以随意组合。
// 越小的周期，趋势变化越频繁，能过滤的单子越少 → 频次越高；「5m 趋势反转」完全不看大周期，频次最高
export const TREND_REFS = [
  { id: "1h", label: "按 1h 趋势（已验证）", summary: "只做顺着 1h 趋势的 5 分钟反转。两段数据都验证过的那条", params: { htfFilter: "aligned", contextInterval: "1h" } },
  { id: "15m", label: "按 15m 趋势", summary: "只做顺着 15 分钟趋势的 5 分钟反转。15 分钟的趋势变得快，限制更松、单子更多", params: { htfFilter: "aligned", contextInterval: "15m" } },
  { id: "5m", label: "5m 趋势反转", summary: "不看大周期，5 分钟的趋势一反转就做。频次最高，也最容易做到逆着大势的单", params: { htfFilter: "off" } },
];
// 频次参考：模板 × 趋势参照，在默认 14 个标的、10.7U 账户、全部护栏下近 90 天的回测（2026-10-19 测；100U 的模拟账户能做的单子会多一些）。
// [每周几笔, 平均每笔 R, 前后两半是不是都为正]。样本都不大，只用来比较频次和大致方向
export const REFERENCE = {
  measuredAt: "2026-10-19",
  note: "默认 14 个标的 · 10.7U · 全部护栏 · 近 90 天",
  us: {
    steady: { "1h": [0.5, 0.08, false], "15m": [0, null, false], "5m": [5.8, 0.09, true] },
    active: { "1h": [3.6, -0.07, false], "15m": [0.4, -0.61, false], "5m": [4.8, -0.21, false] },
    busy: { "1h": [13.5, -0.16, false], "15m": [3.9, -0.22, false], "5m": [12.7, -0.13, false] },
  },
  "24x7": {
    steady: { "1h": [5.1, -0.08, false], "15m": [0.1, -0.07, false], "5m": [12.8, -0.25, false] },
    active: { "1h": [19.2, -0.14, false], "15m": [1.9, -0.09, false], "5m": [10, -0.26, false] },
    busy: { "1h": [14.3, -0.19, false], "15m": [14.2, -0.28, false], "5m": [12, -0.11, false] },
  },
};
export const trendRefOf = (p) => (p.htfFilter !== "aligned" ? "5m" : TREND_REFS.find((item) => item.params.contextInterval === p.contextInterval)?.id || p.contextInterval);

// 参数模板：形态从严到宽。频次和成绩还取决于「趋势参照」和交易时段，见下面的 REFERENCE
export const TEMPLATES = [
  {
    id: "steady",
    label: "稳健（已验证）",
    summary: "两段数据都验证过的形态：底部 2 小时以上、大K 1.5 倍、一根收复回落、收在上 1/4。每笔风险 1.5%",
    params: {},
  },
  {
    id: "active",
    label: "活跃",
    summary: "放宽形态：底部 1 小时、大K 1.3 倍、收在上 1/3。每笔风险 1.5%，每天最多 6 笔",
    params: { baseBelowBars: 12, bigBodyMult: 1.3, signalCloseZone: 0.33, maxTradesPerDay: 6, cooldownMinutes: 20 },
  },
  {
    id: "busy",
    label: "高频（测试用）",
    summary: "形态放得很宽：底部 30 分钟、大K 1.2 倍、不要求收复回落；每笔风险降到 1%，每天最多 12 笔。用来多看系统怎么做，回测是亏的",
    params: { baseBelowBars: 6, bigBodyMult: 1.2, signalCloseZone: 0.4, recoverPullback: 0, riskPct: 1, maxTradesPerDay: 12, cooldownMinutes: 5 },
  },
];

// 模拟盘每个策略的起始金额：和真实余额无关，避开 10U 账户做不了最小下单额的问题，策略之间也好比
export const PAPER_EQUITY = 100;

// 通道突破趋势的两个预设：参数是海龟交易法的经典值（55 根突破、20 根离场、2 倍 ATR 止损），没有按回测调过。
// 2019–2026 年 12 个币的检验：做多每笔约 +0.7R，做空约 −0.07R；做空加上「日线在 200 日均线下方」也只到 −0.03R，所以分成两个策略并排跑
const TREND_BASE = { setup: "donchian", execInterval: "4h", atrPeriod: 20, entryN: 55, exitN: 20, stopAtr: 2, session: "24x7", flattenAtSessionEnd: 0, cooldownMinutes: 0, maxTradesPerDay: 3, slipMarket: 0.0002, slipStop: 0.0005, fundingPer8h: 0.0001, riskPct: 1.5 };
const FROZEN_BASE = { session: "24x7", flattenAtSessionEnd: 0, shortMode: "off", riskPct: 1, maxNotionalMult: 3, minStopPct: 0.3, beAtR: 1, cooldownMinutes: 0, maxTradesPerDay: 20, dailyLossPct: 30, weeklyLossPct: 50, maxDrawdownPct: 60, slipMarket: 0.0001, slipStop: 0.0001, fundingPer8h: 0.0001, rebate: 0.18 };
const RSI2_US_SYMBOLS = ["SPYUSDT", "QQQUSDT", "AAPLUSDT", "MSFTUSDT", "AMZNUSDT", "GOOGLUSDT", "METAUSDT", "NVDAUSDT", "AVGOUSDT", "TSMUSDT", "AMDUSDT", "MUUSDT", "PLTRUSDT", "NFLXUSDT", "ORCLUSDT", "JPMUSDT", "WMTUSDT", "XOMUSDT"];
export const TREND_PRESETS = [
  { id: "trend-long", label: "只做多", summary: "4 小时收盘突破前 55 根最高价才买，止损 2 倍 ATR，收盘跌破前 20 根最低价离场。回测里做多是赚钱的那一边", params: { ...TREND_BASE, shortMode: "off" } },
  { id: "trend-both", label: "多 + 严格空", summary: "做多同上；做空要更严：日线收在 200 日均线下方（大趋势向下）才做，仓位风险减半。用来看做空到底值不值得做", params: { ...TREND_BASE, shortMode: "regime", shortRiskMult: 0.5, contextInterval: "1D", regimePeriod: 200 } },
  // 下面两条是 2026-11-06 研究后冻结的版本（qipu-research/bigbox-smallstop.mjs、strongbar-offset.mjs），参数不再按结果调。想换参数就新建一个策略对照。
  // 只做多：做空在这几个币上基本没有优势。护栏放宽到几乎不起作用，要看的是规则本身的成绩，不是护栏的
  { id: "box-breakout", label: "大级别破框（16 天）", summary: "只做多。碰到前 96 根 4 小时K 最高价外约 0.1% 就进，止损在前 24 根 15 分钟K 最低价外，1R 保本，4 小时反向大K外挂离场单。5 个主流币 2020 年起回测约每笔 +0.3R，持有约 1.6 天；近两年的优势还没被证实", params: { ...FROZEN_BASE, setup: "box-breakout", execInterval: "15m", contextInterval: "4h" } },
  { id: "strong-bar-1d", label: "日线放量大K", summary: "只做多。日线涨幅 ≥ 平时 2 倍、量 ≥ 2 倍、收在最高 30% 以内，收盘买；哪天收盘跌破这根日线最低价就走，最多拿 20 天。止损平均约 15%，一年约 18 笔", params: { ...FROZEN_BASE, setup: "strong-bar", execInterval: "1D", stopMode: "close" } },
  // 2026-11-29 第一批日线新增预设（不改上面老预设）
  { id: "strong-bar-1d-sma", label: "日线放量大K · 收在 200 日均线上", summary: "只做多。在日线放量大K 基础上增加大方向过滤：信号K 收盘必须站上 200 日均线才买，其余规则不变", params: { ...FROZEN_BASE, setup: "strong-bar", execInterval: "1D", stopMode: "close", strongRegime: "sma" } },
  { id: "rsi2-dip-us", label: "美股龙头 · 上升趋势 RSI(2) 超跌反弹", summary: "只做多。18 只美股龙头/ETF，看股票日线收盘 > 200 日均线且 Wilder RSI(2) < 10 收盘买；4 倍 ATR 盘中保命止损，收盘越过前一日最高价就走，最多拿 7 天；单票名义 ≤ 20%，同时风险 ≤ 5%", symbols: RSI2_US_SYMBOLS, params: { setup: "rsi2-dip", execInterval: "1D", barSource: "stock", session: "24x7", flattenAtSessionEnd: 0, atrPeriod: 20, stopAtr: 4, regimePeriod: 200, rsiPeriod: 2, rsiEntry: 10, rsiExit: "prevHigh", rsiExitSma: 5, rsiMaxBars: 7, riskPct: 1, maxNotionalMult: 0.2, maxOpenRiskPct: 5, maxTradesPerDay: 20, cooldownMinutes: 0, slipMarket: 0.0002, slipStop: 0.0005, fundingPer8h: 0.0001, feeTakerTradfi: 0.00036, feeMakerTradfi: 0, rebate: 0.18 } },
];

// 推动后反转：热身标注之后定稿的那版（2026-10-23）。研究回测（23 个美股合约，2026-01-28 → 10-21）：1662 笔、胜率 41%、每笔 −0.04R，还没转正——
// 先放进模拟盘，看它实际挑的单子和你的判断差在哪。只做美股正式时段、收盘全平；第一目标是限价单（币安美股合约挂单 0 费率）
export const PUSH_PRESET = { setup: "push-reversal", execInterval: "5m", session: "us", flattenAtSessionEnd: 1, signalCloseZone: 1 / 3, entryBars: 4, riskPct: 1.5, maxTradesPerDay: 10, cooldownMinutes: 0, feeMaker: 0 };

export const DEFAULT_PARAMS = {
  setup: "ema-reversal",
  execInterval: "5m",
  contextInterval: "1h", // 大周期：二次突破反转用来判断「顺不顺大趋势」，趋势回调用来判断背景
  emaPeriod: 20,
  atrPeriod: 14,

  // ── EMA20 二次突破反转（做多为例，做空完全对称）
  // 底部：信号前在均线下方连续收盘至少 baseBelowBars 根（24 根 5 分钟 = 2 小时）
  baseBelowBars: 24,
  // 第一次突破：收在均线上方的根数（1 到 maxFirstBreakBars 根），随后跌回均线下方（1 到 maxPullbackBars 根）
  maxFirstBreakBars: 12,
  maxPullbackBars: 12,
  // 信号K（第二次突破）：收在均线上方的阳线，实体至少是前 bodyLookback 根平均实体的 bigBodyMult 倍，收在 K 线上 signalCloseZone 以内
  bigBodyMult: 1.5,
  bodyLookback: 20,
  // 「一根就涨回来」：信号K 收盘要收复前面整段回落（回落那几根 K 线实体的最高处），1 = 要求，0 = 不要求
  recoverPullback: 1,
  // 大周期过滤：只做和 1h 趋势同方向的反转。这是唯一在「最近 180 天」和「更早 180 天」两段数据里都成立的改进。
  // 1h 的 20 均线 5 根内往这笔的方向走了至少 htfSlopeMinAtr 个 ATR 才算顺势；1h 没方向（走平）也不做
  htfFilter: "aligned", // aligned：只做顺势；off：不过滤
  htfSlopeMinAtr: 0.3,

  // ── 趋势回调（第一版，留作对照）
  trendLookback: 10,
  trendSideShare: 0.7,
  slopeMinAtr: 0.3,
  pullbackBars: 6,
  pullbackTouchAtr: 0.3,
  signalBodyMin: 0.4,

  // ── 通道突破趋势（海龟交易法：55 根突破 / 20 根离场）
  entryN: 55, // 收盘突破前 entryN 根的最高价（做空：跌破最低价）才进场，按收盘价市价成交——插针刺破但收不上去的不算
  exitN: 20, // 收盘跌破前 exitN 根的最低价（做空：涨破最高价）离场
  stopAtr: 2, // 止损 = 进场价 ∓ stopAtr × ATR
  shortMode: "off", // 做空：off = 不做；regime = 只在日线收在 regimePeriod 日均线下方时做（更严）；all = 和做多一样
  shortRiskMult: 0.5, // 做空的仓位风险是做多的几成
  regimePeriod: 200, // 判断大趋势用的日线均线
  // 做多也看大方向（11-14 重构）：trend = 日线收在 regimePeriod 日均线上方、并且 50 日均线比 10 天前高，才做多；off = 不看（老策略都是这个）。
  // 日线：执行周期就是日线时用它本身（美股按收盘时就是股票本身的日线），否则用 contextInterval（要设成 1D）
  longRegime: "off",
  // 止损怎么执行：intrabar = 盘中一碰到就按止损价走（默认）；close = 收盘收在止损线外才走（下一次判断时按市价平），这时最好配一张保命止损
  stopMode: "intrabar",
  hardStopAtr: 0, // 保命止损：进场价外 hardStopAtr 个 ATR，7×24 挂在交易所（按标记价格触发），0 = 不挂
  // 美股日线的 K 线从哪来：perp = 币安合约自己的 UTC 日线（一周 7 根，北京时间早上 8 点收，止损 7×24 生效）；
  // stock = 信号看股票本身的交易日日线（和回测验证的一样），收盘后北京时间早上 8 点按合约当时的价格成交，保命止损在合约上 7×24 检查
  barSource: "perp",

  // ── 推动后反转（做空为例：先涨一段，最后做空；做多完全对称）。只看美股正式时段的 K 线
  pushBig: 1.5, // 推动：至少 3 根同向K（中间最多夹一根小反向K），其中 2 根是大K——实体 ≥ 推动前 10 根平均实体的这么多倍
  pushExtendBars: 6, // 推动结束后还能接着磨出新高的根数（极点跟着挪），超过就不算这段推动了：慢慢磨上去的不做
  pushMaxBars: 48, // 推动结束后最多看多少根找反转（48 根 5 分钟 = 4 小时）
  sigBodyMult: 1.3, // 信号K 实体 ≥ 最近几根平均实体的这么多倍
  sigEngulf: 2, // 信号K 实体 ≥ 前这么多根K 的实体加起来
  sigBreakBars: 6, // 第二次尝试：收盘跌破前这么多根的最低价（从一小段横盘里砸出来）
  firstBreakBars: 2, // 第一次尝试就够大：收盘跌破前这么多根的最低价
  // 第二次尝试：第一次尝试以来那段的低点（做多是高点，「阶段性的高低点」）离进场不到这么多倍风险，就要收盘突破它才做——
  // 不在震荡区间的边上、离阻力只差一点的地方追进去（三重顶）。0 = 不看；99 = 一律要突破
  sigRoomR: 0,
  allowFirst: 1, // 1 = 第一次尝试那根本身够格也直接做；0 = 只做第二次
  lastEntryMinute: 900, // 纽约时间几点（换成分钟）以后不出新信号：900 = 15:00
  minStopPct: 0.25, // 止损离进场至少这么多 %：太窄的，手续费占风险的比例太大
  t1R: 2, // 第一目标：风险的几倍，挂限价单；0 = 不设固定目标（全靠跟踪止损走）
  t1Part: 0.5, // 第一目标出多少仓位
  beAtR: 1, // 第一目标还没到、浮盈先到这么多倍风险，就把止损挪到保本
  bigExitMult: 1.5, // 出过第一部分后：出现实体 ≥ 前 10 根平均这么多倍的反向K，下一根破它一个价位就走（比保本差就按保本）
  // 你的跟踪出法（SNDK 10-22、10-26 两笔空单）：浮盈到过 trailAtR 倍风险以后，每根收盘把止损挪到最近 trailN 根K 的高点外一个价位
  // （做多是低点），只往有利的方向挪。0 = 不用
  trailAtR: 0,
  trailN: 1,
  // 看背景（K线阅读 · Bzzb 指标里判断背景的规则，见 context.mjs）：off = 不看；verdict = 按它的结论，它说不做的不做；
  // htf = 只做大一级（5 分钟看 15 分钟）始终在场和这笔同向的
  bzzbFilter: "off",
  // ── 推动后反转 · 11-09 打磨（你点评的 NBIS、AVGO、MU 三单）。默认都关，已有的策略不受影响
  // 左边趋势：信号K 收盘时，前 trendHours 小时涨跌了多少，是前两个交易日盘中K 平均振幅的几倍（带方向）。0 = 不分顺势 / 逆势
  trendHours: 0,
  trendStrong: 8, // 超过这么多倍算左边趋势强：这笔和它反向 = 逆势单（AVGO 那种，大跌后抄底）；同向 = 顺势单（MU 那种，大跌后的反弹里做空）
  // 逆势单的第一目标：half50 = 推动的 50% 回撤位先出一半（限价单；这种反弹多半到一半就回去）；r1 = 1R 先出一半；off = 和普通单一样
  ctTarget: "off",
  // 按左边趋势挑单：off = 都做；skipCounter = 逆势单不做；withOnly = 只做顺势单
  trendFilter: "off",
  // 只做一个方向（11-14 重构）：both = 多空都做（老策略都是这个）；short = 只做空（先涨一段之后的反转空）；long = 只做多
  pushSide: "both",
  ctMinRoomR: 0.5, // half50 时，50% 回撤位离进场不到这么多倍风险就不做（空间不够）
  // 逆势单跑得快：有过浮盈以后，第一根像样的反向K（实体 ≥ 前 10 根平均 ctExitBody 倍、收在最外侧 ctExitZone）→ 剩下的挂在它外面一个价位走。0 = 不用
  ctExitBody: 0,
  ctExitZone: 1 / 3,
  // 顺势单早进：第一次尝试的信号K 实体 ≥ 平均 wtBody 倍就够（普通单是 sigBodyMult）；极点附近实体不到平均 wtDoji 倍的反向小K 不算一次尝试。0 = 不放宽
  wtBody: 0,
  wtDoji: 0.5,
  // 所有单：浮盈到过 strongExitAfterR 倍风险以后、出第一部分之前，出现反向强K（实体 ≥ 前 10 根平均 strongExitMult 倍、收在 K 线最外侧 strongExitZone）
  // → 离场单挂到它外面一个价位（只紧不松）。0 = 不用
  strongExitMult: 0,
  strongExitZone: 0.2,
  strongExitAfterR: 1,

  // ── 大级别破框（只做多）：大周期用 contextInterval，进场和止损看 execInterval
  boxBars: 96, // 框 = 前这么多根大周期K 的最高价（只用收完的K）
  boxTightMult: 0, // 框宽 ≤ 平均振幅 × 这个数 × √(boxBars/12) 才算；0 = 不要求（复核发现这个条件没有增加价值）
  boxBuffer: 0.001, // 触发价、止损、离场单都放在结构外约 0.1%
  boxStopBars: 24, // 止损在前这么多根 execInterval K 的最低价外
  boxCooldownBars: 12, // 碰过一次后，这么多根大周期K 内不再进
  boxExitBody: 1.5, // 反向大K：大周期阴线实体 ≥ 前 boxExitLookback 根平均实体的这么多倍
  boxExitLookback: 20,
  boxMaxHold: 96, // 最多拿这么多根大周期K

  // ── 放量大K跟进（只做多）
  strongRetMult: 2, // 涨幅 ≥ 前 strongLookback 根平均涨跌幅（绝对值）的这么多倍
  strongVolMult: 2, // 量 ≥ 前 strongLookback 根平均量的这么多倍
  strongCloseZone: 0.3, // 收在这根K 最高的这么多以内
  strongLookback: 20,
  strongMaxBars: 20, // 最多拿这么多根
  strongRegime: "off", // 日线大方向过滤：off = 不看（老策略默认）；sma = 收盘价必须 > regimePeriod 日均线（仅 1D 有效）

  // ── 上升趋势 RSI(2) 超跌反弹（只做多）
  rsiPeriod: 2, // Wilder RSI 周期
  rsiEntry: 10, // RSI 低于这个值才买
  rsiExit: "prevHigh", // 离场条件：prevHigh = 收盘越过前一根最高价；sma = 收盘站上 rsiExitSma 日均线
  rsiExitSma: 5, // rsiExit = sma 时用的短期均线根数
  rsiMaxBars: 7, // 最多拿这么多根（按实际K线根数计）

  // ── 成交滑点（只在模拟盘和回测里扣）。通道突破：市价进出、止损的成交价各差一点。
  // 推动后反转：进场条件单和收盘平仓按 slipMarket、止损类（止损、保本、跟踪、反向大K 外那张单）按 slipStop 扣钱，第一目标的限价单不算；
  // 只扣钱、不改成交价，所以价格、目标和 R 的分母都和不算滑点时一样，两份策略能逐笔对上。
  // 二次突破反转保持原来的口径（0），方便和之前的结果对照
  slipMarket: 0,
  slipStop: 0,
  // 资金费：持仓每跨过一次结算（每 8 小时），多头付、空头收「名义 × 这个费率」。短线基本不过夜，默认 0；趋势单一拿好几天，预设里按 0.01% 算
  fundingPer8h: 0,

  // ── 二次突破反转、趋势回调共用
  signalCloseZone: 0.25, // 收在 K 线上（下）四分之一以内
  signalMaxRangeAtr: 5, // 超过这么多个 ATR 的 K 线（消息、插针）不做
  entryBars: 2, // 信号K 收盘后这么多根内突破才进场，否则作废
  stopBufferAtr: 0.1, // 止损在极点外再让出多少个 ATR
  // 离场方式：
  // trail：不设止盈。一有浮盈，每根 K 线收盘看一次，收盘跌破前 trailBars 根的最低点（形成下降结构）就走——让利润跑
  // target：固定 takeProfitR 倍风险止盈（只用来对照）
  exitMode: "trail",
  trailBars: 3,
  takeProfitR: 2,

  // ── 仓位与风险（你定的规则）
  riskPct: 1.5, // 打到止损最多亏「当前」账户余额的 1.5%（不含手续费）
  // 仓位算法：risk = 按风险反推（不少于交易所最小下单额，凑不够就放弃）；min = 每笔只开最小一手，风险上限只用来卡亏不亏得起
  // （推动后反转出第一部分时按数量步长往下取整，分不开就在第一目标全走）
  sizing: "risk",
  slippageReserve: 0.0005, // 止损可能成交得比挂单价差一点：算仓位时按止损再远 0.05% 算，保证真打到止损也不超过上限
  maxNotionalMult: 2, // 每笔名义金额不超过账户的 2 倍
  leverage: 5, // 交易所里的杠杆设置：保证金 = 名义 ÷ 5
  equity: 10, // 回测用的账户权益（U）；接上账户后用实际余额

  // ── 交易时段（见 session.mjs）：us = 美股正式交易时段（默认）；weekdays = 工作日连续；24x7 = 全天候；mixed = 按品种（股票美股时段、加密 7×24）。
  // 时段外不开新仓、撤掉挂单；flattenAtSessionEnd = 1 时，收盘那一刻把持仓平掉（不带着仓位过休市）
  session: "us",
  flattenAtSessionEnd: 1,

  // ── 账户护栏（整个账户一起算，不是每个标的各算各的）。开新仓前按「这笔打到止损」预估，超过就不开
  maxTradesPerDay: 3,
  maxOpenRiskPct: 0, // 已开仓 + 挂单的风险加上这一笔，超过这么多 % 就不开；0 = 不限（老策略默认）
  dailyLossPct: 6.5, // 当天亏损最多 6.5%（含手续费）
  weeklyLossPct: 12.5, // 本周亏损最多 12.5%（含手续费）
  maxDrawdownPct: 15, // 从最高点回撤到 15%（含手续费）就熔断：全部停下；模拟盘第二天自动恢复（1.5% 一笔，大约连亏 9 笔才会到）
  cooldownMinutes: 60,

  // ── 成本（这个账户的实际费率）：进场突破单、止损、跟踪离场都是吃单；固定止盈挂限价单算挂单。
  // 基础费率吃单 0.05%、挂单 0.02%，你开了 BNB 抵扣（币安合约打 9 折）→ 0.045% / 0.018%，再返佣约 20%
  feeTaker: 0.00045,
  feeMaker: 0.00018,
  // TradFi 合约（美股、黄金、港股……）自己的费率：币安给 TradFi 的是挂单 0、吃单 0.04%，BNB 抵扣后 0.036%（2026-11-05 从成交明细实测）。
  // null = 和上面（加密）一样——老策略都是这个口径，不变
  feeTakerTradfi: null,
  feeMakerTradfi: null,
  rebate: 0.2, // 返佣比例：8 月正好 20%，9 月起实际约 18%（按笔返，11 月加密 18.4%、TradFi 17.6%）
};

export const emaSeries = (values, period) => {
  const alpha = 2 / (period + 1);
  const out = [];
  values.forEach((value, index) => out.push(index ? value * alpha + out[index - 1] * (1 - alpha) : value));
  return out;
};
export const atrSeries = (bars, period) => {
  const out = [];
  let sum = 0;
  const ranges = bars.map((bar, index) => Math.max(bar.high - bar.low, index ? Math.abs(bar.high - bars[index - 1].close) : 0, index ? Math.abs(bar.low - bars[index - 1].close) : 0));
  ranges.forEach((range, index) => {
    sum += range;
    if (index >= period) sum -= ranges[index - period];
    out.push(sum / Math.min(index + 1, period));
  });
  return out;
};

export const smaSeries = (values, period) => {
  const out = [];
  let sum = 0;
  values.forEach((value, index) => {
    sum += value;
    if (index >= period) sum -= values[index - period];
    out.push(index >= period - 1 ? sum / period : null);
  });
  return out;
};

// Wilder RSI：前 period 根涨跌取简单平均起步，之后按 Wilder 平滑 (prev*(period-1) + cur) / period
export const rsiSeries = (values, period) => {
  const out = new Array(values.length).fill(null);
  if (!(period >= 1) || values.length <= period) return out;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i < values.length; i += 1) {
    const diff = values[i] - values[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    if (i <= period) {
      avgGain += gain;
      avgLoss += loss;
      if (i === period) {
        avgGain /= period;
        avgLoss /= period;
        out[i] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
      }
    } else {
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
      out[i] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
    }
  }
  return out;
};

const dayOf = (seconds) => new Date((seconds + 8 * 3600) * 1000).toISOString().slice(0, 10);
const fmt = (value, digits = 1) => Number(value).toFixed(digits);
const decimals = (step) => (String(step).includes(".") ? String(step).replace(/0+$/, "").split(".")[1].length : 0);
// 价格按最小变动单位取整：做多的触发价往上取、止损往下取（做空反过来），保证不会比规则更激进
const toTick = (price, tick, direction) => {
  if (!tick) return price;
  const units = price / tick;
  const rounded = direction === "up" ? Math.ceil(units - 1e-9) : Math.floor(units + 1e-9);
  return Number((rounded * tick).toFixed(decimals(tick)));
};
const tickOf = (rules, price) => Number(rules?.tickSize) || price * 0.0001;

// ── 形态一：EMA20 二次突破反转
export const emaReversalSignal = (bars, i, { ema, atr }, p, rules = null) => {
  const bar = bars[i];
  const a = atr[i];
  const range = bar.high - bar.low;
  if (i < p.bodyLookback + p.baseBelowBars || !(range > 0) || !(a > 0)) return null;
  const side = (k) => (bars[k].close > ema[k] ? 1 : -1);
  const long = side(i) === 1;
  const sign = long ? 1 : -1;
  // 从信号K 往前数：回落段（跌回均线另一侧）→ 第一次突破段 → 底部段
  let k = i - 1;
  const run = (wanted) => { let count = 0; while (k >= 0 && side(k) === wanted) { count += 1; k -= 1; } return count; };
  const pullback = run(-sign);
  if (pullback < 1 || pullback > p.maxPullbackBars) return null;
  const pullbackBars = bars.slice(i - pullback, i);
  const firstBreak = run(sign);
  if (firstBreak < 1 || firstBreak > p.maxFirstBreakBars) return null;
  const base = run(-sign);
  if (base < p.baseBelowBars) return null;
  // 信号K：顺着突破方向的大K，收在极端
  const body = (bar.close - bar.open) * sign;
  if (!(body > 0)) return null;
  const recent = bars.slice(i - p.bodyLookback, i);
  const avgBody = recent.reduce((sum, item) => sum + Math.abs(item.close - item.open), 0) / recent.length;
  const closeAt = (bar.close - bar.low) / range;
  if (body < p.bigBodyMult * avgBody || (long ? closeAt < 1 - p.signalCloseZone : closeAt > p.signalCloseZone) || range > p.signalMaxRangeAtr * a) return null;
  // 「连跌了 4 根，我一根就涨回来」：收盘收复整段回落的实体最高处（做空：跌破整段反弹的实体最低处）
  const pullbackEdge = long ? Math.max(...pullbackBars.map((item) => Math.max(item.open, item.close))) : Math.min(...pullbackBars.map((item) => Math.min(item.open, item.close)));
  if (p.recoverPullback && (long ? bar.close < pullbackEdge : bar.close > pullbackEdge)) return null;
  // 止损：这一整段（底部 + 第一次突破 + 回落 + 信号K）的极点外
  const leg = bars.slice(k + 1, i + 1);
  const extreme = long ? Math.min(...leg.map((item) => item.low)) : Math.max(...leg.map((item) => item.high));
  // 底部区间（不含信号K）的高度，往突破方向再量一倍，就是等距目标
  const box = leg.slice(0, -1);
  const boxEdge = long ? Math.max(...box.map((item) => item.high)) : Math.min(...box.map((item) => item.low));
  const mmTarget = boxEdge + (boxEdge - extreme);
  const tick = tickOf(rules, bar.close);
  const trigger = long ? toTick(bar.high + tick, rules?.tickSize, "up") : toTick(bar.low - tick, rules?.tickSize, "down");
  const stop = long ? toTick(extreme - p.stopBufferAtr * a, rules?.tickSize, "down") : toTick(extreme + p.stopBufferAtr * a, rules?.tickSize, "up");
  const where = long ? "下方" : "上方";
  const there = long ? "上方" : "下方";
  return {
    direction: long ? "LONG" : "SHORT",
    trigger,
    stop,
    mmTarget,
    reasons: [
      `${p.execInterval} 先在 20 均线${where}连续收盘 ${base} 根`,
      `第一次${long ? "上破" : "下破"}均线 ${firstBreak} 根后失败，又回到均线${where} ${pullback} 根`,
      `第二次${long ? "上破" : "下破"}：${long ? "阳" : "阴"}线实体是前 ${p.bodyLookback} 根平均的 ${fmt(body / (avgBody || 1))} 倍，收盘离${long ? "最高" : "最低"}点只有 K 线长度的 ${Math.round((long ? 1 - closeAt : closeAt) * 100)}%，收在均线${there}，一根就${long ? "收复了前面 " + pullback + " 根的回落" : "吞掉了前面 " + pullback + " 根的反弹"}`,
      `${long ? "高点上方" : "低点下方"} 1 个价位 ${trigger} 挂条件市价单，${p.entryBars} 根内触发才进场；止损放在这一段${long ? "最低点" : "最高点"} ${extreme} 外：${stop}`,
      `底部区间 ${long ? extreme + "–" + boxEdge : boxEdge + "–" + extreme}，等距目标 ${Number(mmTarget.toPrecision(8))}`,
    ],
  };
};

// ── 形态二：趋势回调（第一版，留作对照）
const contextIndicators = (ctxBars, p) => ({ ema: emaSeries(ctxBars.map((bar) => bar.close), p.emaPeriod), atr: atrSeries(ctxBars, p.atrPeriod) });
const contextTrendAt = (ctxBars, { ema, atr }, count, p) => {
  if (count < p.emaPeriod + p.trendLookback) return { trend: null, reason: "大周期 K 线不够，判断不了趋势" };
  const n = count - 1;
  const slope = (ema[n] - ema[n - 5]) / (atr[n] || 1);
  const recent = ctxBars.slice(count - p.trendLookback, count);
  const above = recent.filter((bar, index) => bar.close > ema[n - p.trendLookback + 1 + index]).length / p.trendLookback;
  const close = ctxBars[n].close;
  if (slope >= p.slopeMinAtr && above >= p.trendSideShare && close > ema[n]) {
    return { trend: "up", reason: `${p.contextInterval} 趋势向上：20 均线上行 ${fmt(slope)} 个 ATR，最近 ${p.trendLookback} 根有 ${Math.round(above * p.trendLookback)} 根收在均线上方` };
  }
  if (slope <= -p.slopeMinAtr && 1 - above >= p.trendSideShare && close < ema[n]) {
    return { trend: "down", reason: `${p.contextInterval} 趋势向下：20 均线下行 ${fmt(-slope)} 个 ATR，最近 ${p.trendLookback} 根有 ${Math.round((1 - above) * p.trendLookback)} 根收在均线下方` };
  }
  return { trend: null, reason: `${p.contextInterval} 没有清楚的趋势（均线斜率 ${fmt(slope)} ATR）` };
};
export const contextTrend = (ctxBars, p) => contextTrendAt(ctxBars, contextIndicators(ctxBars, p), ctxBars.length, p);

// 二次突破反转的大周期过滤：前 count 根已收盘的大周期 K 线里，20 均线 5 根内往 direction 方向走了多少个 ATR
export const htfAlignment = (ctxBars, { ema, atr }, count, direction, p) => {
  if (count < p.emaPeriod + 5) return { ok: false, reason: `${p.contextInterval} K 线不够，判断不了大趋势` };
  const n = count - 1;
  const slope = ((ema[n] - ema[n - 5]) / (atr[n] || 1)) * (direction === "LONG" ? 1 : -1);
  const ok = slope >= p.htfSlopeMinAtr;
  const side = direction === "LONG" ? "上行" : "下行";
  return { ok, slope, reason: ok ? `${p.contextInterval} 大趋势顺着这笔：20 均线 5 根内${side} ${fmt(slope)} 个 ATR` : `${p.contextInterval} 大趋势不顺（${fmt(slope)} ATR）` };
};

export const findSignal = (bars, i, indicators, context, p, rules = null) => {
  if (!context.trend || i < p.emaPeriod) return null;
  const { ema, atr } = indicators;
  const bar = bars[i];
  const range = bar.high - bar.low;
  const a = atr[i];
  if (!(range > 0) || !(a > 0)) return null;
  const long = context.trend === "up";
  const from = Math.max(0, i - p.pullbackBars + 1);
  const touched = bars.slice(from, i + 1).some((item, offset) => (long ? item.low <= ema[from + offset] + p.pullbackTouchAtr * atr[from + offset] : item.high >= ema[from + offset] - p.pullbackTouchAtr * atr[from + offset]));
  if (!touched) return null;
  const body = Math.abs(bar.close - bar.open) / range;
  const closeAt = (bar.close - bar.low) / range;
  const trendBar = long ? bar.close > bar.open && closeAt >= 1 - p.signalCloseZone && bar.close > ema[i] : bar.close < bar.open && closeAt <= p.signalCloseZone && bar.close < ema[i];
  if (!trendBar || body < p.signalBodyMin || range > p.signalMaxRangeAtr * a) return null;
  const tick = tickOf(rules, bar.close);
  const trigger = long ? toTick(bar.high + tick, rules?.tickSize, "up") : toTick(bar.low - tick, rules?.tickSize, "down");
  const stop = long ? toTick(bar.low - p.stopBufferAtr * a, rules?.tickSize, "down") : toTick(bar.high + p.stopBufferAtr * a, rules?.tickSize, "up");
  return {
    direction: long ? "LONG" : "SHORT",
    trigger,
    stop,
    reasons: [
      context.reason,
      `${p.execInterval} 回调到 20 均线附近`,
      `信号K：${long ? "阳线收在上" : "阴线收在下"} ${Math.round(p.signalCloseZone * 100)}% 以内，实体 ${Math.round(body * 100)}%，K 线 ${fmt(range / a)} 个 ATR`,
      `${p.entryBars} 根内${long ? "突破信号K高点" : "跌破信号K低点"} ${trigger} 才进场，止损 ${stop}`,
    ],
  };
};

// 这个标的的手续费率：TradFi 合约填了自己的费率就用它，没填（null）就和加密一样
export const feeRates = (p, rules) => {
  const tradfi = rules?.kind === "tradfi";
  const own = (value, base) => (tradfi && value != null && value !== "" ? Number(value) : base);
  return { taker: own(p.feeTakerTradfi, p.feeTaker), maker: own(p.feeMakerTradfi, p.feeMaker) };
};

// ── 仓位：按你的规则
// 1. 打到止损最多亏 riskPct% 的账户（不含手续费）；2. 名义金额不超过账户的 maxNotionalMult 倍；
// 3. 数量按交易所的数量步长往下取整；4. 至少达到交易所的最小下单金额——做不到 1、2 就不做这笔
export const sizePosition = ({ entry, stop, equity, rules = null }, p) => {
  const distance = Math.abs(entry - stop);
  if (!(equity > 0) || !(distance > 0) || !(entry > 0)) return { skip: "账户权益或止损距离不对，算不了仓位" };
  // 按「止损再远一点（滑点预留）」算，真打到止损、成交差一点也不超过上限
  const perUnit = distance + entry * (p.slippageReserve || 0);
  const maxRisk = (equity * p.riskPct) / 100;
  const maxNotional = equity * p.maxNotionalMult;
  const step = Number(rules?.stepSize) || 0;
  const floorStep = (qty) => (step ? Number((Math.floor(qty / step + 1e-9) * step).toFixed(decimals(step))) : qty);
  let qty = floorStep(Math.min(maxRisk / perUnit, maxNotional / entry));
  const minNotional = Number(rules?.minNotional) || 0;
  const minQty = Number(rules?.minQty) || 0;
  // 最小仓位：每笔都只开交易所允许的最小一手（名义刚好够最小下单额）；风险上限只用来判断这笔亏不亏得起
  if (p.sizing === "min") {
    const raw = Math.max(minNotional / entry, minQty);
    qty = step ? Number((Math.ceil(raw / step - 1e-9) * step).toFixed(decimals(step))) : raw;
    if (!(qty > 0)) return { skip: "拿不到交易所的最小下单规则，算不了最小仓位" };
    if (qty * perUnit > maxRisk + 1e-12) return { skip: `止损太远：最小仓位 ${fmt(qty * entry, 2)}U 打到止损要亏 ${fmt(qty * perUnit, 2)}U，超过上限 ${fmt(maxRisk, 2)}U（${p.riskPct}%）` };
    if (qty * entry > maxNotional + 1e-9) return { skip: `最小仓位 ${fmt(qty * entry, 2)}U 超过了名义上限 ${fmt(maxNotional, 2)}U（余额的 ${p.maxNotionalMult} 倍）` };
  }
  if (qty * entry < minNotional || qty < minQty || !(qty > 0)) {
    // 按风险算出来太小：试试刚好满足最小下单额，看会不会超出风险或名义上限
    const raw = Math.max(minNotional / entry, minQty);
    const neededQty = step ? Number((Math.ceil(raw / step - 1e-9) * step).toFixed(decimals(step))) : raw;
    if (neededQty * perUnit > maxRisk + 1e-12) return { skip: `止损太远：最小下单额 ${minNotional}U 打到止损就要亏 ${fmt(neededQty * perUnit, 2)}U，超过上限 ${fmt(maxRisk, 2)}U（${p.riskPct}%）` };
    if (neededQty * entry > maxNotional + 1e-9) return { skip: `最小下单额 ${minNotional}U 超过了名义上限 ${fmt(maxNotional, 2)}U（账户的 ${p.maxNotionalMult} 倍）` };
    qty = neededQty;
  }
  const notional = qty * entry;
  // worstRisk：真打到止损时最多亏多少——滑点预留 + 进出两次吃单手续费（扣返佣）。护栏按它预估，保证回撤不会被手续费一点点推过线
  const fees = notional * (feeRates(p, rules).taker || 0) * 2 * (1 - (p.rebate || 0));
  return { qty, notional, risk: qty * distance, worstRisk: qty * perUnit + fees, margin: notional / p.leverage, maxRisk, maxNotional };
};

// 每个标的自己的状态：处理到哪根、有没有挂单、有没有持仓
export const createState = () => ({ lastBar: 0, pending: null, position: null });

// 账户：护栏是整个账户一起算的（所有标的共用），仓位按当前余额算——亏了仓位自动变小
// pending：已挂还没成交的单数；openRiskPct：所有挂单和持仓如果同时打到止损，一共会亏账户的百分之几
export const createAccount = (equity) => ({ equity, start: equity, peak: equity, day: null, dayLossPct: 0, tradesToday: 0, week: null, weekLossPct: 0, cooldownUntil: 0, halted: null, pending: 0, openRiskPct: 0 });
// 北京时间的周（周一开始）
const weekOf = (seconds) => {
  const date = new Date((seconds + 8 * 3600) * 1000);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
};
// 挂单撤掉、持仓平掉时把占用的风险还回去。浮点数一加一减会剩下 1e-15 这种残值——当成 0，
// 否则护栏会一直以为「手里还有单子」，回撤到线边上时既不熔断也不恢复，之后一笔都开不了
export const releaseRisk = (account, riskPct) => {
  const left = (account.openRiskPct || 0) - (riskPct || 0);
  account.openRiskPct = left > 1e-9 ? left : 0;
};
const rollCalendar = (account, seconds) => {
  const day = dayOf(seconds);
  if (day !== account.day) Object.assign(account, { day, dayLossPct: 0, tradesToday: 0 });
  const week = weekOf(seconds);
  if (week !== account.week) Object.assign(account, { week, weekLossPct: 0 });
};
// 开新仓前：按「这笔要是打到止损」预估，超过任何一条就不开。回撤那条一触发就熔断，之后一笔都不做，直到你手动恢复
// 已经挂着的单和持仓也算进去：它们要是一起打到止损，再加上这一笔，也不能超过上限
const guard = (account, riskPct, time, p) => {
  if (account.halted) return `已熔断（账户从最高点回撤到 ${p.maxDrawdownPct}% 的边上），今天不再开新仓（模拟盘第二天自动恢复）`;
  if (account.tradesToday + account.pending >= p.maxTradesPerDay) return `今天已经做了 ${account.tradesToday} 笔${account.pending ? `、挂着 ${account.pending} 笔` : ""}，到上限了`;
  if (time < account.cooldownUntil) return `上一笔亏损后的冷静期，还剩 ${Math.ceil((account.cooldownUntil - time) / 60)} 分钟`;
  const holding = account.openRiskPct > 1e-9;
  const exposure = (holding ? account.openRiskPct : 0) + riskPct;
  const withOpen = holding ? `（加上手里的单子）` : "";
  if (p.maxOpenRiskPct > 0 && exposure > p.maxOpenRiskPct + 1e-9) return `手里和挂单的风险加上这笔有 ${fmt(exposure)}%，超过同时持仓风险上限 ${p.maxOpenRiskPct}%`;
  if (account.dayLossPct + exposure > p.dailyLossPct + 1e-9) return `今天已经亏了 ${fmt(account.dayLossPct)}%，再打止损${withOpen}就超过当天上限 ${p.dailyLossPct}%`;
  if (account.weekLossPct + exposure > p.weeklyLossPct + 1e-9) return `本周已经亏了 ${fmt(account.weekLossPct)}%，再打止损${withOpen}就超过本周上限 ${p.weeklyLossPct}%`;
  const drawdown = (1 - account.equity / account.peak) * 100;
  if (drawdown + exposure > p.maxDrawdownPct + 1e-9) {
    // 手里还有单子时先不熔断，等它们走完再看
    if (holding) return `账户回撤 ${fmt(drawdown)}%，加上手里的单子再打止损就超过熔断线 ${p.maxDrawdownPct}%`;
    account.halted = { time, drawdown };
    return `账户已经从最高点回撤 ${fmt(drawdown)}%，再打一次止损就超过熔断线 ${p.maxDrawdownPct}%——熔断，全部停下`;
  }
  return null;
};

// 一笔交易的结果：盈亏（U，已扣手续费、返佣和资金费）以及换成计划风险的 R
// 资金费每 8 小时结算一次（北京时间 0 / 8 / 16 点）：持仓跨过几次就算几次，多头付、空头收
const settle = (position, exit, reason, p, exitTime = position.entryTime, rules = null) => {
  const sign = position.direction === "LONG" ? 1 : -1;
  const rate = feeRates(p, rules);
  const exitRate = reason === "止盈" ? rate.maker : rate.taker;
  const fees = (position.qty * position.entry * rate.taker + position.qty * exit * exitRate) * (1 - p.rebate);
  const settlements = Math.max(0, Math.floor(exitTime / 28800) - Math.floor(position.entryTime / 28800));
  const funding = sign * settlements * (p.fundingPer8h || 0) * position.qty * position.entry;
  const pnl = sign * position.qty * (exit - position.entry) - fees - funding;
  const plannedRisk = position.qty * Math.abs(position.entry - position.stop);
  return { pnl, fees, funding, r: pnl / plannedRisk };
};

// 平仓记账：两种执行方式共用（余额、最高点、当天 / 本周亏损、冷静期、手里的风险）
const closeTrade = (state, account, p, bar, emit, exit, reason, rules = null) => {
  const result = settle(state.position, exit, reason, p, bar.end, rules);
  const before = account.equity;
  account.equity += result.pnl;
  account.peak = Math.max(account.peak, account.equity);
  if (result.pnl < 0) {
    const lossPct = (-result.pnl / before) * 100;
    account.dayLossPct += lossPct;
    account.weekLossPct += lossPct;
    account.cooldownUntil = bar.end + p.cooldownMinutes * 60;
  }
  releaseRisk(account, state.position.riskPct);
  emit("exit", { reason, exit, ...result, equity: account.equity, trade: { ...state.position, exit, exitTime: bar.end, exitReason: reason, ...result, equityAfter: account.equity } });
  state.position = null;
};

// 止损在这根 K 线里碰没碰到：K 线带了 path（美股日线：两次判断之间合约 7×24 的小时线）就按时间一段段看，没带就看这根的最高最低价。
// 盘中止损（stopMode = intrabar）和保命止损（hardStopAtr）谁先碰到算谁；跳空越过按那一段的开盘价
const stopHit = (position, bar, p) => {
  const long = position.direction === "LONG";
  const levels = [];
  if (p.stopMode !== "close") levels.push({ level: position.stop, reason: "止损" });
  if (position.hard != null) levels.push({ level: position.hard, reason: "保命止损" });
  if (!levels.length) return null;
  for (const seg of bar.path?.length ? bar.path : [bar]) {
    const touched = levels.filter(({ level }) => (long ? seg.low <= level : seg.high >= level));
    if (!touched.length) continue;
    // 同一段里两条都碰到：离价格近的那条先碰到
    const first = touched.reduce((a, b) => ((long ? b.level > a.level : b.level < a.level) ? b : a));
    return { price: long ? Math.min(first.level, seg.open) : Math.max(first.level, seg.open), reason: first.reason, end: seg.end ?? bar.end };
  }
  return null;
};

// 美股日线（barSource = stock）：信号看股票本身的交易日 K 线；每根收盘后的下一个 00:00 UTC（北京时间早上 8 点）按合约当时的价格成交（fill），
// 两次判断之间合约 7×24 的小时线（path）拿来检查止损。合约上线之前、或者缺那一刻的数据，就按股票本身的 K 线算（收盘价成交、止损看当天最高最低价）
export const withPerpExecution = (bars, hourly) => {
  if (!hourly.length) return bars;
  const byEnd = new Map(hourly.map((bar, k) => [bar.end, k]));
  let k = 0;
  return bars.map((bar, j) => {
    const from = j ? bars[j - 1].end : bar.start;
    const at = byEnd.get(bar.end);
    if (at == null || from < hourly[0].start) return bar;
    while (k < hourly.length && hourly[k].end <= from) k += 1;
    const path = [];
    for (let m = k; m < hourly.length && hourly[m].end <= bar.end; m += 1) path.push({ open: hourly[m].open, high: hourly[m].high, low: hourly[m].low, end: hourly[m].end });
    return { ...bar, fill: hourly[at].close, path };
  });
};

// ── 形态三：通道突破趋势（海龟交易法）。和二次突破不一样：
// 收盘确认突破就按收盘价市价进场（不挂突破单，插针刺破但收不上去的不算）；止损按 ATR 放、进场就挂好；
// 离场看收盘有没有跌破前 exitN 根的最低价，不设止盈。
// 做空可以单独收紧：shortMode = regime 时，只在日线收在 regimePeriod 日均线下方才做，仓位风险乘 shortRiskMult
const createChannelRunner = (bars, ctxBars, p, rules) => {
  const atr = atrSeries(bars, p.atrPeriod);
  const regimeOn = p.shortMode === "regime";
  const ctxSma = regimeOn ? smaSeries(ctxBars.map((bar) => bar.close), p.regimePeriod) : null;
  let ctxEnd = 0;
  // 做多看大方向（longRegime = trend）：日线收在 regimePeriod 日均线上方、50 日均线比 10 天前高。执行周期是日线就用它本身（这根收完才判断），否则用大周期日线
  const longRegimeOn = p.longRegime === "trend";
  const daily = longRegimeOn ? (p.execInterval === "1D" ? bars : p.contextInterval === "1D" ? ctxBars : null) : null;
  const dailySma = daily ? smaSeries(daily.map((bar) => bar.close), p.regimePeriod) : null;
  const dailySma50 = daily ? smaSeries(daily.map((bar) => bar.close), 50) : null;
  let dailyEnd = 0;
  const longTrendAt = (i, barEnd) => {
    if (!daily) return { ok: false, reason: "做多要看大方向，但没有日线：执行周期或大周期要设成 1D" };
    let k = i;
    if (daily !== bars) { while (dailyEnd < daily.length && daily[dailyEnd].end <= barEnd) dailyEnd += 1; k = dailyEnd - 1; }
    const sma = k >= 0 ? dailySma[k] : null;
    const fast = k >= 0 ? dailySma50[k] : null;
    const fastBefore = k >= 10 ? dailySma50[k - 10] : null;
    if (sma == null || fast == null || fastBefore == null) return { ok: false, reason: `日线不够 ${Math.max(p.regimePeriod, 60)} 根，判断不了大方向，不做多` };
    const close = daily[k].close;
    if (!(close > sma)) return { ok: false, reason: `突破了通道，但日线收在 ${p.regimePeriod} 日均线下方（${num(close, 6)} < ${num(sma, 6)}），大方向不向上，不做多` };
    if (!(fast > fastBefore)) return { ok: false, reason: `突破了通道，但 50 日均线比 10 天前低（${num(fast, 6)} < ${num(fastBefore, 6)}），大方向还没转上去，不做多` };
    return { ok: true, reason: `大方向向上：日线收在 ${p.regimePeriod} 日均线上方（${num(close, 6)} > ${num(sma, 6)}），50 日均线比 10 天前高（${num(fast, 6)} > ${num(fastBefore, 6)}）` };
  };
  const channel = (i, n) => {
    let high = -Infinity;
    let low = Infinity;
    for (let k = i - n; k < i; k += 1) { high = Math.max(high, bars[k].high); low = Math.min(low, bars[k].low); }
    return { high, low };
  };
  const num = (value, digits = 8) => Number(Number(value).toPrecision(digits));
  const step = (i, state, account, events) => {
    const bar = bars[i];
    if (bar.start <= state.lastBar) return;
    if (regimeOn) while (ctxEnd < ctxBars.length && ctxBars[ctxEnd].end <= bar.end) ctxEnd += 1;
    rollCalendar(account, bar.end);
    const emit = (type, data = {}) => events.push({ type, time: bar.end, ...data });
    const inSession = barInSession(bar, p.session, rules?.kind);
    const hadPosition = Boolean(state.position);
    if (state.position && !inSession && p.flattenAtSessionEnd) closeTrade(state, account, p, bar, emit, bar.open, "收盘平仓", rules);
    // 市价成交的价格：K 线带了 fill（美股日线：收盘后北京时间 8 点合约的价格）就按它，否则按收盘价
    const fillPrice = bar.fill ?? bar.close;
    if (state.position) {
      const position = state.position;
      const long = position.direction === "LONG";
      const sign = long ? 1 : -1;
      const hit = stopHit(position, bar, p);
      if (hit) closeTrade(state, account, p, { ...bar, end: hit.end }, emit, hit.price * (1 - sign * p.slipStop), hit.reason, rules);
      else {
        // stopMode = close：收盘收在止损线外才走
        const pastStop = p.stopMode === "close" && (long ? bar.close <= position.stop : bar.close >= position.stop);
        const { high, low } = i >= p.exitN ? channel(i, p.exitN) : { high: Infinity, low: -Infinity };
        if (pastStop) closeTrade(state, account, p, bar, emit, fillPrice * (1 - sign * p.slipMarket), long ? "收盘跌破止损线" : "收盘涨破止损线", rules);
        else if (long ? bar.close < low : bar.close > high) closeTrade(state, account, p, bar, emit, fillPrice * (1 - sign * p.slipMarket), long ? `收盘跌破前 ${p.exitN} 根最低价` : `收盘涨破前 ${p.exitN} 根最高价`, rules);
      }
    }
    // 刚平仓的这根不再开新仓
    if (!hadPosition && inSession && i >= p.entryN && atr[i] > 0) {
      const { high, low } = channel(i, p.entryN);
      let direction = bar.close > high ? "LONG" : bar.close < low ? "SHORT" : null;
      const extra = [];
      if (direction === "SHORT" && p.shortMode === "off") direction = null;
      if (direction === "SHORT" && regimeOn) {
        const k = ctxEnd - 1;
        const sma = k >= 0 ? ctxSma[k] : null;
        if (sma == null) {
          emit("filtered", { direction, reason: `日线不够 ${p.regimePeriod} 根，判断不了大趋势，不做空` });
          direction = null;
        } else if (!(ctxBars[k].close < sma)) {
          emit("filtered", { direction, reason: `跌破了通道，但日线收在 ${p.regimePeriod} 日均线上方（${num(ctxBars[k].close, 6)} > ${num(sma, 6)}），大趋势不向下，不做空` });
          direction = null;
        } else {
          extra.push(`日线收在 ${p.regimePeriod} 日均线下方（${num(ctxBars[k].close, 6)} < ${num(sma, 6)}），大趋势向下，允许做空；仓位风险是做多的 ${Math.round(p.shortRiskMult * 100)}%`);
        }
      }
      if (direction === "LONG" && longRegimeOn) {
        const trend = longTrendAt(i, bar.end);
        if (!trend.ok) {
          emit("filtered", { direction, reason: trend.reason });
          direction = null;
        } else extra.push(trend.reason);
      }
      if (direction) {
        const long = direction === "LONG";
        const sign = long ? 1 : -1;
        const entry = fillPrice * (1 + sign * p.slipMarket);
        const stop = toTick(entry - sign * p.stopAtr * atr[i], rules?.tickSize, long ? "down" : "up");
        const hard = p.hardStopAtr > 0 ? toTick(entry - sign * p.hardStopAtr * atr[i], rules?.tickSize, long ? "down" : "up") : null;
        const sized = long ? p : { ...p, riskPct: p.riskPct * p.shortRiskMult };
        const size = sizePosition({ entry, stop, equity: account.equity, rules }, sized);
        const riskPct = ((size.worstRisk ?? 0) / account.equity) * 100;
        const wasHalted = Boolean(account.halted);
        const blocked = size.skip || guard(account, riskPct, bar.end, p);
        if (!wasHalted && account.halted) emit("halt", { reason: blocked, equity: account.equity, peak: account.peak });
        const reasons = [
          `${p.execInterval} 收盘 ${num(bar.close)} ${long ? `突破了前 ${p.entryN} 根的最高价 ${num(high)}` : `跌破了前 ${p.entryN} 根的最低价 ${num(low)}`}`,
          ...extra,
          `${bar.fill != null ? `按合约当时的价格 ${num(bar.fill)} 市价${long ? "买入" : "卖出"}（信号看股票本身的收盘，成交在收盘后北京时间早上 8 点）` : `按收盘价市价${long ? "买入" : "卖出"}`}；${p.stopMode === "close" ? "止损线" : "止损"} ${p.stopAtr} 倍 ATR（${num(atr[i], 4)}）：${stop}，离进场 ${fmt((Math.abs(entry - stop) / entry) * 100, 2)}%${p.stopMode === "close" ? `，收盘收在${long ? "下面" : "上面"}才走，下一次判断时按市价平` : ""}`,
          ...(hard != null ? [`保命止损 ${p.hardStopAtr} 倍 ATR：${hard}，7×24 挂在交易所（按标记价格触发），防盘后、夜盘、周末出大事`] : []),
          `不设止盈：收盘${long ? `跌破前 ${p.exitN} 根最低价` : `涨破前 ${p.exitN} 根最高价`}才走`,
        ];
        if (blocked) emit("blocked", { direction, reason: blocked, reasons });
        else {
          state.position = { direction, trigger: entry, entry, stop, hard, target: null, qty: size.qty, notional: size.notional, plannedRisk: size.risk, riskPct, entryTime: bar.end, signalTime: bar.end, reasons };
          account.tradesToday += 1;
          account.openRiskPct += riskPct;
          emit("signal", { direction, trigger: entry, stop, hard, target: null, qty: size.qty, notional: size.notional, risk: size.risk, reasons, market: true });
          emit("entry", { direction, entry, stop, target: null, qty: size.qty });
        }
      }
    }
    state.lastBar = bar.start;
  };
  return { bars, step };
};

// ── 形态四：推动后反转（你自己的 SPCX、AVGO、SPY 那种单子。做空为例，做多完全对称）
// 推动：从一根同向K 开始连续同向（中间最多夹一根小反向K），至少 3 根、其中 2 根大K（实体 ≥ 推动前 10 根平均的 pushBig 倍）。
// 推动结束后还可以接着创新高（极点跟着挪），但离推动结束超过 pushExtendBars 根还在磨新高，就不算这段推动了。
// 第一次尝试 = 极点之后第一根反向K，本身够格就直接做（收盘破前 firstBreakBars 根）；
// 第二次尝试 = 价格回去（出现一根顺推动方向的K）之后，一根够格的反向K，收盘破前 sigBreakBars 根（从一小段横盘里砸出来）。
// 够格：收在 K 线下 signalCloseZone 以内、实体 ≥ 最近几根平均的 sigBodyMult 倍、≥ 前 sigEngulf 根实体之和。
// 跌穿推动起点、推动结束后过了 pushMaxBars 根、这段推动已经成交过一笔，就不再看；纽约时间 lastEntryMinute 以后不出新信号。
// sb 只有美股正式时段的 K 线，from–to 是其中一个交易日。每个信号只用到它自己和之前的 K 线，所以一次算完一整天和逐根算结果一样
const hhmm = (seconds) => new Date((seconds + 8 * 3600) * 1000).toISOString().slice(11, 16);
const pushSignalsOfDay = (sb, from, to, et, p, rules, found, trendAt = null) => {
  const tick = tickOf(rules, sb[to].close);
  const num = (value) => Number(Number(value).toPrecision(8));
  for (const s of [1, -1]) {
    // s = 1：先涨一段 → 做空；s = -1：先跌一段 → 做多（价格取负，统一按「先涨后空」处理）
    // 只做一个方向（pushSide）：另一边的形态不找
    if ((p.pushSide === "short" && s < 0) || (p.pushSide === "long" && s > 0)) continue;
    const H = (b) => (s > 0 ? b.high : -b.low);
    const L = (b) => (s > 0 ? b.low : -b.high);
    const C = (b) => s * b.close;
    const up = (b) => s * (b.close - b.open) > 0;
    const down = (b) => s * (b.close - b.open) < 0;
    const body = (b) => Math.abs(b.close - b.open);
    const avgBody = (a, b) => {
      let sum = 0;
      let n = 0;
      for (let k = Math.max(0, a); k < b; k += 1) { sum += body(sb[k]); n += 1; }
      return n ? sum / n : 0;
    };
    const long = s < 0;
    // 顺势单（11-09，MU 那种：左边是强趋势，这段推动只是里面的反弹，这笔顺着大方向做）：第一次尝试放宽
    const withTrend = (m) => p.wtBody > 0 && trendAt != null && trendAt(m) != null && trendAt(m) * (long ? 1 : -1) >= p.trendStrong;
    // 顺势单里，极点附近实体不到平均 wtDoji 倍的反向小K（十字星）不算一次尝试
    const doji = (m, b) => withTrend(m) && body(b) < p.wtDoji * avgBody(m - 10, m);
    for (let k = from; k <= to; k += 1) {
      if (!up(sb[k]) || (k > from && up(sb[k - 1]))) continue;
      const ref = avgBody(k - 10, k);
      if (!(ref > 0)) continue;
      // ① 推动
      let j = k;
      let ups = 0;
      let bigs = 0;
      let opp = 0;
      let upBody = 0;
      while (j <= to) {
        const b = sb[j];
        if (up(b)) { ups += 1; upBody += body(b); if (body(b) >= p.pushBig * ref) bigs += 1; }
        else if (opp === 0 && ups > 0 && body(b) <= 0.5 * (upBody / ups) && L(b) > L(sb[k])) opp += 1;
        else break;
        j += 1;
      }
      const runEnd = j - 1;
      if (ups < 3 || bigs < 2) continue;
      const S = Math.min(L(sb[k]), k > from ? L(sb[k - 1]) : Infinity);
      let E = -Infinity;
      let eIdx = k;
      for (let m = k; m <= runEnd; m += 1) if (H(sb[m]) > E) { E = H(sb[m]); eIdx = m; }
      // ② 从极点开始：第一次尝试 → 价格回去 → 第二次尝试
      let first = -1;
      let backIdx = -1;
      let pending = null;
      const qualifies = (m, b, refFrom, breakBars, bodyMult = p.sigBodyMult) => {
        const range = H(b) - L(b);
        if (!down(b) || !(range > 0) || (C(b) - L(b)) / range > p.signalCloseZone || et[m].minutes >= p.lastEntryMinute) return false;
        let prior = 0;
        for (let n = m - p.sigEngulf; n < m; n += 1) prior += n >= 0 ? body(sb[n]) : 0;
        if (body(b) < bodyMult * avgBody(refFrom, m) || body(b) < prior) return false;
        let floor = Infinity;
        for (let n = Math.max(from, m - breakBars); n < m; n += 1) floor = Math.min(floor, L(sb[n]));
        return C(b) < floor;
      };
      // 第一次尝试以来那段的低点（做空时是下方的支撑）：收盘已经跌破了，或者离进场还有 sigRoomR 倍风险以上的空间，才做
      const hasRoom = (m, b) => {
        if (!p.sigRoomR || first < 0) return true;
        let stage = Infinity;
        for (let n = first; n < m; n += 1) stage = Math.min(stage, L(sb[n]));
        if (C(b) < stage) return true;
        const trigger = L(b) - tick;
        return trigger - stage >= p.sigRoomR * (E + tick - trigger);
      };
      const signalAt = (m, b, attempt) => {
        let prior = 0;
        for (let n = m - p.sigEngulf; n < m; n += 1) prior += n >= 0 ? body(sb[n]) : 0;
        const average = avgBody(attempt === 1 ? m - 10 : Math.max(backIdx, m - 10), m);
        const trigger = long ? toTick(b.high + tick, rules?.tickSize, "up") : toTick(b.low - tick, rules?.tickSize, "down");
        const stop = long ? toTick(-E - tick, rules?.tickSize, "down") : toTick(E + tick, rules?.tickSize, "up");
        const closeAt = (C(b) - L(b)) / (H(b) - L(b));
        const bar = long ? "阳" : "阴";
        const shape = `${hhmm(b.start)} 这根${bar}线实体是前 ${p.sigEngulf} 根加起来的 ${fmt(body(b) / (prior || body(b)))} 倍、最近平均的 ${fmt(body(b) / (average || body(b)))} 倍，收在${long ? "最高" : "最低"}点附近（K 线的 ${Math.round(closeAt * 100)}% 以内），收盘${long ? "突破" : "跌破"}前 ${attempt === 1 ? p.firstBreakBars : p.sigBreakBars} 根的${long ? "最高" : "最低"}价`;
        return {
          direction: long ? "LONG" : "SHORT",
          trigger,
          stop,
          attempt,
          pushStart: sb[k].start,
          // 推动的起点和极点（真实价格），逆势单的 50% 回撤位用；左边趋势（信号K 这一刻）
          pushFrom: num(s * S),
          pushTo: num(s * E),
          trendScore: trendAt ? trendAt(m) : null,
          until: m + p.entryBars,
          reasons: [
            `推动：${hhmm(sb[k].start)} 起 ${ups} 根${long ? "阴" : "阳"}线（其中 ${bigs} 根大K）一口气${long ? "跌" : "涨"}到 ${num(s * E)}（${hhmm(sb[eIdx].start)}），起点 ${num(s * S)}`,
            attempt === 1 ? `${withTrend(m) && p.wtBody !== p.sigBodyMult ? `顺势单，第一次尝试放宽到实体 ≥ 平均 ${p.wtBody} 倍：` : "第一次反转尝试就够大："}${shape}` : `第一次反转尝试在 ${hhmm(sb[first].start)}，价格又回到那一带；第二次尝试：${shape}${long ? "（从一小段横盘里拉出来）" : "（从一小段横盘里砸出来）"}`,
            `${long ? "高点上方" : "低点下方"}一个价位 ${trigger} 挂条件单，${p.entryBars} 根内触发才进；止损在推动极点 ${num(s * E)} 外一个价位：${stop}`,
          ],
        };
      };
      for (let m = eIdx; m <= to && m <= runEnd + p.pushMaxBars; m += 1) {
        const b = sb[m];
        if (pending) {
          if (H(b) > E) pending = null; // 又创新高：作废
          else if (long ? b.high >= pending.trigger : b.low <= pending.trigger) break; // 这段推动成交过一笔了
          else if (m >= pending.until) pending = null;
        }
        if (m > eIdx && H(b) > E) {
          if (m - runEnd > p.pushExtendBars) break; // 推动结束后还在慢慢磨新高：不算原来那段推动了
          E = H(b);
          eIdx = m;
          first = down(b) && !doji(m, b) ? m : -1;
          backIdx = -1;
          pending = null;
          continue;
        }
        if (L(b) < S) break; // 跌穿推动起点，行情走完了
        if (first < 0) {
          if (down(b) && !doji(m, b)) {
            first = m;
            if (p.allowFirst && !pending && qualifies(m, b, m - 10, p.firstBreakBars, withTrend(m) ? p.wtBody : p.sigBodyMult)) { pending = signalAt(m, b, 1); found(m, pending); }
          }
          continue;
        }
        if (backIdx < 0) { if (up(b)) backIdx = m; continue; }
        if (!pending && qualifies(m, b, Math.max(backIdx, m - 10), p.sigBreakBars) && hasRoom(m, b)) { pending = signalAt(m, b, 2); found(m, pending); }
      }
    }
  }
};

// 左边趋势（11-09）：每根盘中K 收盘时，前 trendHours 小时涨跌了多少（合约 7×24 都有价，开盘前的也算），是前两个交易日盘中K 平均振幅
// （最高 − 最低）的几倍，带方向（涨为正）。只用这根和之前的K；前两个交易日要完整（≥ 60 根盘中K），不完整就当没有。
// 模拟盘每次拿最近 10 天的 5 分钟K（engine.mjs 的 trendDays），碰上节假日前两个交易日也完整在里面，和用全部历史算的一样
const trendSeries = (bars, sb, et, p, step) => {
  if (!(p.trendHours > 0)) return null;
  // 回看多远按K 线周期取整（1.1 小时 = 13 根 5 分钟K），不然对不上K 线的开始时间
  const back = Math.max(1, Math.round((p.trendHours * 3600) / step)) * step;
  const at = new Map(bars.map((bar, i) => [bar.start, i]));
  const closeBefore = (t) => {
    for (let k = 0; k < 12; k += 1) {
      const i = at.get(t - k * step);
      if (i != null) return bars[i].close;
    }
    return null;
  };
  const days = [];
  const dayOf = new Array(sb.length);
  for (let n = 0; n < sb.length; n += 1) {
    if (!days.length || days[days.length - 1].date !== et[n].date) days.push({ date: et[n].date, sum: 0, count: 0 });
    const day = days[days.length - 1];
    day.sum += sb[n].high - sb[n].low;
    day.count += 1;
    dayOf[n] = days.length - 1;
  }
  return sb.map((bar, n) => {
    const d = dayOf[n];
    if (d < 2 || days[d - 1].count < 60 || days[d - 2].count < 60) return null;
    const typical = (days[d - 1].sum + days[d - 2].sum) / (days[d - 1].count + days[d - 2].count);
    const before = closeBefore(bar.start - back);
    return typical > 0 && before != null ? (bar.close - before) / typical : null;
  });
};

// 推动后反转的逐根推进器：信号整段先算好（只用盘中 K 线），进场后按你的出法管仓位——
// 第一目标（t1R 倍风险）挂限价单出 t1Part；还没到第一目标、浮盈先到 beAtR 倍就把止损挪到保本；
// 出过第一部分后剩下的止损在保本，出现反向大K 就在它外面一个价位走（比保本差就按保本）；收盘全平。一笔交易只记一次（R 按整笔算）
const createPushRunner = (bars, p, rules) => {
  const kind = rules?.kind;
  const rate = feeRates(p, rules);
  const sessIdx = [];
  bars.forEach((bar, i) => { if (barInSession(bar, p.session, kind)) sessIdx.push(i); });
  const sb = sessIdx.map((i) => bars[i]);
  const sessPos = new Map(sessIdx.map((i, n) => [i, n]));
  const et = sb.map((bar) => localParts(bar.start, "America/New_York"));
  // 看背景（K线阅读）：和找信号一样只用盘中K；不看就不算
  const barSeconds = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 14400, "1D": 86400 }[p.execInterval] || 300;
  const background = p.bzzbFilter && p.bzzbFilter !== "off" ? readContext(sb, { step: barSeconds }) : null;
  // 左边趋势（11-09）：逆势单 = 这笔和左边强趋势反向（大跌后抄底）；顺势单 = 同向（大跌后的反弹里做空）
  const trend = trendSeries(bars, sb, et, p, barSeconds);
  const trendClass = (score, direction) => {
    if (score == null) return null;
    const v = score * (direction === "LONG" ? 1 : -1);
    return v <= -p.trendStrong ? "counter" : v >= p.trendStrong ? "with" : null;
  };
  const contextVeto = (c, direction) => {
    if (p.bzzbFilter === "verdict") {
      const verdict = judgeContext(c, direction);
      return verdict.ok ? null : `K线阅读说不做：${verdict.why}`;
    }
    const d = direction === "LONG" ? 1 : -1;
    return c.htf === d ? null : `K线阅读：${htfLabelOf(barSeconds)}始终在场${DIR_TXT[c.htf]}，和这笔${c.htf ? "反向" : "不同向"}，不做`;
  };
  const signals = new Map();
  for (let from = 0, n = 1; n <= sb.length; n += 1) {
    if (n < sb.length && et[n].date === et[n - 1].date) continue;
    pushSignalsOfDay(sb, from, n - 1, et, p, rules, (m, signal) => { if (!signals.has(sessIdx[m])) signals.set(sessIdx[m], signal); }, trend ? (m) => trend[m] : null);
    from = n;
  }
  const step = Number(rules?.stepSize) || 0;
  const floorStep = (qty) => (step ? Number((Math.floor(qty / step + 1e-9) * step).toFixed(decimals(step))) : qty);
  // 反向K：实体 ≥ 前 10 根盘中K 平均实体的 mult 倍；zone < 1 时还要收在 K 线最外侧 zone 以内（做多看收在低点附近，做空看收在高点附近）
  const against = (i, long, mult, zone = 1) => {
    const n = sessPos.get(i);
    if (n == null || n < 10) return false;
    const bar = sb[n];
    if (long ? bar.close >= bar.open : bar.close <= bar.open) return false;
    let sum = 0;
    for (let k = n - 10; k < n; k += 1) sum += Math.abs(sb[k].close - sb[k].open);
    if (Math.abs(bar.close - bar.open) < (mult * sum) / 10) return false;
    const range = bar.high - bar.low;
    return zone >= 1 || (range > 0 && (long ? bar.close - bar.low : bar.high - bar.close) / range <= zone);
  };
  // 反向大K：实体 ≥ 前 10 根盘中K 平均实体的 bigExitMult 倍
  const bigAgainst = (i, long) => against(i, long, p.bigExitMult);

  const run = (i, state, account, events) => {
    const bar = bars[i];
    if (bar.start <= state.lastBar) return;
    rollCalendar(account, bar.end);
    const emit = (type, data = {}) => events.push({ type, time: bar.end, ...data });
    const inSession = barInSession(bar, p.session, kind);
    const tick = tickOf(rules, bar.close);
    // 整笔平掉：剩下的仓位按 price 出，和出过的部分一起结算。fill：stop = 止损类条件单（止损、保本、跟踪、反向大K 外）、
    // market = 收盘市价平、maker = 限价单
    const finish = (price, reason, fill = "stop") => {
      const position = state.position;
      const long = position.direction === "LONG";
      const sign = long ? 1 : -1;
      const parts = [...position.parts, { qty: position.qtyLeft, price, maker: fill === "maker", fill, time: bar.end, reason }];
      const gross = parts.reduce((sum, part) => sum + sign * part.qty * (part.price - position.entry), 0);
      const fees = (position.qty * position.entry * rate.taker + parts.reduce((sum, part) => sum + part.qty * part.price * (part.maker ? rate.maker : rate.taker), 0)) * (1 - p.rebate);
      // 滑点只扣钱：进场条件单按市价滑点；离场限价单不算，收盘平仓按市价滑点，其余按止损滑点
      const slipOf = (part) => (part.maker ? 0 : part.fill === "market" ? p.slipMarket || 0 : p.slipStop || 0);
      const slippage = position.qty * position.entry * (p.slipMarket || 0) + parts.reduce((sum, part) => sum + part.qty * part.price * slipOf(part), 0);
      const settlements = Math.max(0, Math.floor(bar.end / 28800) - Math.floor(position.entryTime / 28800));
      const funding = sign * settlements * (p.fundingPer8h || 0) * position.qty * position.entry;
      const pnl = gross - fees - funding - slippage;
      const r = pnl / (position.qty * Math.abs(position.entry - position.stop0));
      const before = account.equity;
      account.equity += pnl;
      account.peak = Math.max(account.peak, account.equity);
      if (pnl < 0) {
        const lossPct = (-pnl / before) * 100;
        account.dayLossPct += lossPct;
        account.weekLossPct += lossPct;
        account.cooldownUntil = bar.end + p.cooldownMinutes * 60;
      }
      releaseRisk(account, position.riskPct);
      const exitReason = parts.map((part) => part.reason).filter(Boolean).join(" → ");
      const { parts: _parts, qtyLeft: _left, exitAt: _exitAt, stop0, ...rest } = position;
      const trade = { ...rest, stop: stop0, exit: price, exitTime: bar.end, exitReason, exits: parts.map((part) => ({ qty: part.qty, price: part.price, time: part.time, reason: part.reason })), pnl, fees, slippage, funding, r, equityAfter: account.equity };
      emit("exit", { reason: exitReason, exit: price, pnl, fees, slippage, funding, r, equity: account.equity, trade });
      state.position = null;
      state.lastExit = bar.start;
    };
    // 持仓中的这根 K 线
    const manage = () => {
      const position = state.position;
      const long = position.direction === "LONG";
      const risk = Math.abs(position.entry - position.stop0);
      // ① 止损（或保本线）和「反向大K 外一个价位」：哪条离价格近，先碰到哪条；跳空越过按开盘价
      const level = position.exitAt != null ? (long ? Math.max(position.stop, position.exitAt) : Math.min(position.stop, position.exitAt)) : position.stop;
      if (long ? bar.low <= level : bar.high >= level) {
        const reason = level !== position.stop ? position.exitWhy || `反向大K ${long ? "下方" : "上方"}一个价位走` : position.trailing ? `跟踪止损（最近 ${p.trailN} 根K 外）` : position.parts.length ? "剩下的保本出" : position.stop !== position.stop0 ? "浮盈过后保本出" : "止损";
        return finish(long ? Math.min(level, bar.open) : Math.max(level, bar.open), reason);
      }
      // 逆势单跑得快（④b）：有过浮盈以后，第一根像样的反向K 就在它外面一个价位走。出一半的那根也要看
      const counterExit = () => {
        if (position.trend !== "counter" || !(p.ctExitBody > 0) || !(position.best > 0) || bar.end <= position.entryTime || !against(i, long, p.ctExitBody, p.ctExitZone)) return;
        const at = long ? toTick(bar.low - tick, rules?.tickSize, "down") : toTick(bar.high + tick, rules?.tickSize, "up");
        if (position.exitAt == null || (long ? at > position.exitAt : at < position.exitAt)) {
          position.exitAt = at;
          position.exitWhy = `逆势单：反向K ${long ? "下方" : "上方"}一个价位走`;
        }
      };
      // ② 第一目标：限价单出 t1Part，剩下的止损挪到保本
      if (position.target != null && !position.parts.length && (long ? bar.high >= position.target : bar.low <= position.target)) {
        const qty = floorStep(position.qty * p.t1Part);
        // 第一目标叫什么：普通单是 t1R 倍风险，逆势单可能是 50% 回撤位或 1R
        const name = position.t1Name || `${p.t1R}R`;
        const label = `${name} 出${Math.round(p.t1Part * 100)}%`;
        // 只有一手、分不开：在第一目标整笔走
        if (!(qty > 0) || qty >= position.qty) return finish(position.target, `${name} 全走（数量分不开）`, "maker");
        position.parts.push({ qty, price: position.target, maker: true, fill: "maker", time: bar.end, reason: label });
        position.qtyLeft = Number((position.qty - qty).toFixed(step ? decimals(step) : 12));
        if (long ? position.stop < position.entry : position.stop > position.entry) position.stop = position.entry;
        releaseRisk(account, position.riskPct);
        position.riskPct = 0;
        emit("partial", { direction: position.direction, price: position.target, qty, reason: `${label}，剩下的止损挪到保本 ${position.entry}`, stop: position.stop });
        if (position.trend === "counter") {
          position.best = Math.max(position.best || 0, long ? bar.high - position.entry : position.entry - bar.low);
          counterExit();
        }
        return;
      }
      // ③ 还没到第一目标、浮盈先到 beAtR 倍：止损挪到保本（下一根起生效）
      if (!position.parts.length && p.beAtR > 0 && (long ? position.stop < position.entry : position.stop > position.entry) && (long ? bar.high - position.entry : position.entry - bar.low) >= p.beAtR * risk) {
        position.stop = position.entry;
        releaseRisk(account, position.riskPct);
        position.riskPct = 0;
        emit("protect", { direction: position.direction, stop: position.entry, reason: `浮盈到 ${p.beAtR}R，止损挪到保本 ${position.entry}` });
      }
      // ④ 出过第一部分以后：出现反向大K，下一根破它一个价位就走
      if (position.parts.length && bar.end > position.parts[0].time && bigAgainst(i, long)) {
        position.exitAt = long ? toTick(bar.low - tick, rules?.tickSize, "down") : toTick(bar.high + tick, rules?.tickSize, "up");
        position.exitWhy = null;
      }
      // 浮盈最好到过多少（价格差，含这根）：下面两条和跟踪止损都用
      position.best = Math.max(position.best || 0, long ? bar.high - position.entry : position.entry - bar.low);
      const beyond = long ? toTick(bar.low - tick, rules?.tickSize, "down") : toTick(bar.high + tick, rules?.tickSize, "up");
      const tighten = (at, why) => {
        if (position.exitAt == null || (long ? at > position.exitAt : at < position.exitAt)) {
          position.exitAt = at;
          position.exitWhy = why;
        }
      };
      // ④a 浮盈到过 strongExitAfterR 倍、还没出第一部分：出现反向强K（实体大、收在极端），离场单挂到它外面一个价位（只紧不松）
      if (p.strongExitMult > 0 && !position.parts.length && position.best >= p.strongExitAfterR * risk && against(i, long, p.strongExitMult, p.strongExitZone)) {
        tighten(beyond, `浮盈过后出现反向强K，在它${long ? "下方" : "上方"}一个价位走`);
      }
      counterExit();
      // ⑤ 你的跟踪出法：浮盈到过 trailAtR 倍风险以后，止损跟到最近 trailN 根K 外一个价位（这根收盘挪，下一根起生效）
      if (p.trailAtR > 0) {
        position.best = Math.max(position.best || 0, long ? bar.high - position.entry : position.entry - bar.low);
        if (position.best >= p.trailAtR * risk) {
          let edge = long ? Infinity : -Infinity;
          for (let k = Math.max(0, i - p.trailN + 1); k <= i; k += 1) edge = long ? Math.min(edge, bars[k].low) : Math.max(edge, bars[k].high);
          const trail = long ? toTick(edge - tick, rules?.tickSize, "down") : toTick(edge + tick, rules?.tickSize, "up");
          if (long ? trail > position.stop : trail < position.stop) {
            if (!position.trailing) {
              releaseRisk(account, position.riskPct);
              position.riskPct = 0;
              emit("protect", { direction: position.direction, stop: trail, reason: `浮盈到过 ${p.trailAtR}R，止损开始跟着最近 ${p.trailN} 根K 走：${trail}` });
            }
            position.stop = trail;
            position.trailing = true;
          }
        }
      }
    };
    // 休市：撤掉挂单；收盘那一刻把持仓平掉（按收盘后第一根的开盘价）
    if (!inSession) {
      if (state.pending) {
        account.pending = Math.max(0, account.pending - 1);
        releaseRisk(account, state.pending.riskPct);
        state.pending = null;
        emit("cancel", { reason: "休市，撤掉挂单" });
      }
      if (state.position && p.flattenAtSessionEnd) finish(bar.open, "收盘平仓", "market");
    }

    if (state.position) manage();
    else if (state.pending) {
      const order = state.pending;
      const long = order.direction === "LONG";
      if (long ? bar.high >= order.trigger : bar.low <= order.trigger) {
        const entry = long ? Math.max(order.trigger, bar.open) : Math.min(order.trigger, bar.open);
        // 第一目标按实际成交价算（跳空成交得差，目标也跟着挪）；逆势单的 50% 回撤位是固定价，跳空越过了就改成 1R
        const t1R = order.t1R ?? p.t1R;
        const fixedOk = order.t1Level != null && (long ? order.t1Level > entry : order.t1Level < entry);
        const fromEntry = (mult) => toTick(entry + (long ? 1 : -1) * mult * Math.abs(entry - order.stop), rules?.tickSize, long ? "down" : "up");
        const target = fixedOk ? order.t1Level : order.t1Level != null ? fromEntry(1) : t1R > 0 ? fromEntry(t1R) : null;
        const t1Name = order.t1Level != null && !fixedOk ? "1R" : order.t1Name;
        state.pending = null;
        state.position = { ...order, t1Name, entry, entryTime: bar.end, stop0: order.stop, target, qtyLeft: order.qty, parts: [], exitAt: null };
        account.pending = Math.max(0, account.pending - 1);
        account.tradesToday += 1;
        emit("entry", { direction: order.direction, entry, stop: order.stop, target, qty: order.qty });
        manage();
      } else if ((long ? bar.low <= order.stop : bar.high >= order.stop) || bar.end >= order.expiresAt) {
        const reason = (long ? bar.low <= order.stop : bar.high >= order.stop) ? "还没进场就打到了止损位（又创了新的极点），信号作废" : `${p.entryBars} 根内没有触发，作废`;
        state.pending = null;
        account.pending = Math.max(0, account.pending - 1);
        releaseRisk(account, order.riskPct);
        emit("cancel", { reason });
      }
    }

    // 上一笔平仓之前就开始的推动不再做（同一段行情不来回做，也不在平仓那根马上反手）
    const candidate = !state.position && !state.pending && inSession ? signals.get(i) : null;
    const signal = candidate && !(state.lastExit != null && candidate.pushStart <= state.lastExit) ? candidate : null;
    if (signal) {
      const long = signal.direction === "LONG";
      const stopPct = (Math.abs(signal.trigger - signal.stop) / signal.trigger) * 100;
      // 左边趋势分类（11-09）和逆势单的第一目标：half50 = 推动的 50% 回撤位；r1 = 1R
      const trendKind = trend ? trendClass(signal.trendScore, signal.direction) : null;
      const risk0 = Math.abs(signal.trigger - signal.stop);
      const ct = trendKind === "counter" && p.ctTarget !== "off" ? p.ctTarget : null;
      const t1Level = ct === "half50" ? toTick((signal.pushFrom + signal.pushTo) / 2, rules?.tickSize, long ? "down" : "up") : null;
      const roomR = t1Level != null ? ((long ? 1 : -1) * (t1Level - signal.trigger)) / risk0 : null;
      const t1Name = ct === "half50" ? "50% 回撤位" : ct === "r1" ? "1R" : null;
      const t1R = ct === "r1" ? 1 : p.t1R;
      const trendText = trend && signal.trendScore != null
        ? `左边趋势：前 ${p.trendHours} 小时${signal.trendScore >= 0 ? "涨" : "跌"}了平常一根K 振幅的 ${fmt(Math.abs(signal.trendScore), 1)} 倍（${p.trendStrong} 倍以上算强）→ ${trendKind === "counter" ? "逆势单（和强趋势反向）" : trendKind === "with" ? "顺势单（和强趋势同向）" : "普通单"}`
        : null;
      const plan = [
        ct ? `${t1Name}${t1Level != null ? ` ${t1Level}` : ""} 先出 ${Math.round(p.t1Part * 100)}%（限价单）` : p.t1R > 0 ? `${p.t1R}R 先出 ${Math.round(p.t1Part * 100)}%（限价单）` : "不设固定目标",
        p.beAtR > 0 ? `浮盈先到 ${p.beAtR}R 就把止损挪到保本` : null,
        p.strongExitMult > 0 ? `浮盈到过 ${p.strongExitAfterR}R 以后、出第一部分之前，出现反向强K（实体 ≥ 前 10 根平均 ${p.strongExitMult} 倍、收在 K 线最外侧 ${Math.round(p.strongExitZone * 100)}%）就在它${long ? "下方" : "上方"}一个价位走` : null,
        trendKind === "counter" && p.ctExitBody > 0 ? `逆势单跑得快：有过浮盈以后，第一根像样的反向K（实体 ≥ 前 10 根平均 ${p.ctExitBody} 倍、收在最外侧 ${Math.round(p.ctExitZone * 100)}%）就在它${long ? "下方" : "上方"}一个价位走` : null,
        p.trailAtR > 0 ? `浮盈到过 ${p.trailAtR}R 以后，止损跟着最近 ${p.trailN} 根K 走（${long ? "低点下方" : "高点上方"}一个价位）` : null,
        ct || p.t1R > 0 ? `出过一半后剩下的最差保本出，出现反向大K 就在它${long ? "下方" : "上方"}一个价位走` : null,
        "收盘前全平",
      ].filter(Boolean).join("；");
      const context = background ? background[sessPos.get(i)] : null;
      const veto = context ? contextVeto(context, signal.direction) : null;
      const reasons = [...signal.reasons, ...(trendText ? [trendText] : []), ...(context ? [`背景（K线阅读）：${describeContext(context, barSeconds)}`] : []), plan];
      if (stopPct < p.minStopPct) emit("filtered", { direction: signal.direction, attempt: signal.attempt, reason: `止损离进场只有 ${fmt(stopPct, 2)}%，不到 ${p.minStopPct}%：手续费占风险的比例太大，不做`, reasons });
      else if (veto) emit("filtered", { direction: signal.direction, attempt: signal.attempt, reason: veto, reasons });
      else if (trendKind === "counter" && (p.trendFilter === "skipCounter" || p.trendFilter === "withOnly")) emit("filtered", { direction: signal.direction, attempt: signal.attempt, reason: "逆势单（和左边的强趋势反向），不做", reasons });
      else if (p.trendFilter === "withOnly" && trend && trendKind !== "with") emit("filtered", { direction: signal.direction, attempt: signal.attempt, reason: "只做顺势单：左边没有够强的趋势，不做", reasons });
      else if (roomR != null && roomR < p.ctMinRoomR) emit("filtered", { direction: signal.direction, attempt: signal.attempt, reason: roomR <= 0 ? `逆势单：推动的 50% 回撤位 ${t1Level} 已经过了进场价，反弹多半到一半就回去，没有空间，不做` : `逆势单：推动的 50% 回撤位 ${t1Level} 离进场只有 ${fmt(roomR, 2)}R，不到 ${p.ctMinRoomR}R——反弹多半到一半就回去，空间不够，不做`, reasons });
      else {
        const size = sizePosition({ entry: signal.trigger, stop: signal.stop, equity: account.equity, rules }, p);
        const riskPct = ((size.worstRisk ?? 0) / account.equity) * 100;
        const wasHalted = Boolean(account.halted);
        const blocked = size.skip || guard(account, riskPct, bar.end, p);
        if (!wasHalted && account.halted) emit("halt", { reason: blocked, equity: account.equity, peak: account.peak });
        if (blocked) emit("blocked", { direction: signal.direction, attempt: signal.attempt, reason: blocked, reasons });
        else {
          const target = t1Level != null ? t1Level : t1R > 0 ? toTick(signal.trigger + (long ? 1 : -1) * t1R * risk0, rules?.tickSize, long ? "down" : "up") : null;
          state.pending = { direction: signal.direction, trigger: signal.trigger, stop: signal.stop, target, attempt: signal.attempt, ...(trend ? { trend: trendKind, trendScore: signal.trendScore ?? null } : {}), ...(ct ? { t1Level, t1Name, t1R } : {}), qty: size.qty, notional: size.notional, plannedRisk: size.risk, riskPct, expiresAt: bar.end + p.entryBars * (bar.end - bar.start), signalTime: bar.end, reasons };
          account.pending += 1;
          account.openRiskPct += riskPct;
          emit("signal", { direction: signal.direction, trigger: signal.trigger, stop: signal.stop, target, partial: p.t1Part, attempt: signal.attempt, qty: size.qty, notional: size.notional, risk: size.risk, reasons });
        }
      }
    }
    state.lastBar = bar.start;
  };
  return { bars, step: run };
};

// ── 形态五、六共用：只做多。进出都按吃单算费，滑点和推动后反转一样只扣钱、不改成交价；R 的分母永远是进场时的初始止损（stop0）
const openLong = (state, account, p, bar, emit, { trigger, entry, stop, reasons, market }, rules) => {
  const size = sizePosition({ entry, stop, equity: account.equity, rules }, p);
  const riskPct = ((size.worstRisk ?? 0) / account.equity) * 100;
  const wasHalted = Boolean(account.halted);
  const blocked = size.skip || guard(account, riskPct, bar.end, p);
  if (!wasHalted && account.halted) emit("halt", { reason: blocked, equity: account.equity, peak: account.peak });
  if (blocked) {
    emit("blocked", { direction: "LONG", reason: blocked, reasons });
    return false;
  }
  state.position = { direction: "LONG", trigger, entry, stop, stop0: stop, hard: null, target: null, qty: size.qty, notional: size.notional, plannedRisk: size.risk, riskPct, entryTime: bar.end, signalTime: bar.end, reasons };
  account.tradesToday += 1;
  account.openRiskPct += riskPct;
  emit("signal", { direction: "LONG", trigger, stop, target: null, qty: size.qty, notional: size.notional, risk: size.risk, reasons, market });
  emit("entry", { direction: "LONG", entry, stop, target: null, qty: size.qty });
  return true;
};
// fill：stop = 止损类条件单；market = 收盘市价
const closeLong = (state, account, p, bar, emit, exit, reason, fill, rules) => {
  const position = state.position;
  const rate = feeRates(p, rules);
  const fees = position.qty * (position.entry + exit) * rate.taker * (1 - p.rebate);
  const slippage = position.qty * (position.entry * (p.slipMarket || 0) + exit * (fill === "market" ? p.slipMarket || 0 : p.slipStop || 0));
  const settlements = Math.max(0, Math.floor(bar.end / 28800) - Math.floor(position.entryTime / 28800));
  const funding = settlements * (p.fundingPer8h || 0) * position.qty * position.entry;
  const pnl = position.qty * (exit - position.entry) - fees - funding - slippage;
  const r = pnl / (position.qty * (position.entry - position.stop0));
  const before = account.equity;
  account.equity += pnl;
  account.peak = Math.max(account.peak, account.equity);
  if (pnl < 0) {
    const lossPct = (-pnl / before) * 100;
    account.dayLossPct += lossPct;
    account.weekLossPct += lossPct;
    account.cooldownUntil = bar.end + p.cooldownMinutes * 60;
  }
  releaseRisk(account, position.riskPct);
  const { stop0, ...rest } = position;
  const trade = { ...rest, stop: stop0, exit, exitTime: bar.end, exitReason: reason, pnl, fees, slippage, funding, r, equityAfter: account.equity };
  emit("exit", { reason, exit, pnl, fees, slippage, funding, r, equity: account.equity, trade });
  state.position = null;
};

// ── 形态五：大级别破框（只做多）。用户的原话：「K 线级别太大了，我会在箱体突破那里找小级别进」。
// 框：前 boxBars 根大周期K 的最高价，只用这根 execInterval K 开盘时已经收完的大周期K。
// 进场：这根K 碰到框外约 0.1% 就成交（挂好的突破单，跳空按开盘价）；碰过一次后 boxCooldownBars 根大周期K 内不再进。
// 止损：前 boxStopBars 根 execInterval K 的最低价外。进场那根K 碰到止损一律算止损。
// 出场：先看止损（跳空按开盘价）；浮盈到 beAtR 倍风险挪保本；每收完一根大周期反向大K，离场单挂到它最低价外，只紧不松，碰到才走；最多拿 boxMaxHold 根大周期K。
// 这个 runner 每次都可能拿到不同窗口的K 线，所以要记住的东西（冷却）都放在 state 里，能存能续
const createBoxRunner = (bars, ctxBars, p, rules) => {
  const tick = rules?.tickSize;
  const ctxStep = ctxBars.length > 1 ? ctxBars[1].end - ctxBars[1].start : 14400;
  const sumRange = [0];
  const sumBody = [0];
  ctxBars.forEach((bar, k) => {
    sumRange.push(sumRange[k] + bar.high - bar.low);
    sumBody.push(sumBody[k] + Math.abs(bar.close - bar.open));
  });
  // count：已经收完的大周期K 有几根。需要多一根，和研究里「最后一根的序号 ≥ boxBars」一致
  const boxOf = (count) => {
    if (count < p.boxBars + 1) return null;
    let high = -Infinity;
    let low = Infinity;
    for (let k = count - p.boxBars; k < count; k += 1) {
      if (ctxBars[k].high > high) high = ctxBars[k].high;
      if (ctxBars[k].low < low) low = ctxBars[k].low;
    }
    if (p.boxTightMult > 0 && high - low > p.boxTightMult * Math.sqrt(p.boxBars / 12) * ((sumRange[count] - sumRange[count - p.boxBars]) / p.boxBars)) return null;
    return { high, low, end: ctxBars[count - 1].end };
  };
  let ctxEnd = 0;
  let ctxSeen = 0;
  let box = null;
  let boxCount = -1;
  const lowOfPrior = (i) => {
    let low = Infinity;
    for (let k = i - p.boxStopBars; k < i; k += 1) if (bars[k].low < low) low = bars[k].low;
    return low;
  };
  const num = (value, digits = 8) => Number(Number(value).toPrecision(digits));

  const step = (i, state, account, events) => {
    const bar = bars[i];
    if (bar.start <= state.lastBar) return;
    rollCalendar(account, bar.end);
    const emit = (type, data = {}) => events.push({ type, time: bar.end, ...data });
    while (ctxEnd < ctxBars.length && ctxBars[ctxEnd].end <= bar.start) ctxEnd += 1;
    if (ctxEnd !== boxCount) { box = boxOf(ctxEnd); boxCount = ctxEnd; }

    if (state.position) {
      const position = state.position;
      if (bar.low <= position.stop) {
        const reason = position.stop === position.stop0 ? "止损" : position.stop === position.entry ? "浮盈过后保本出" : "反向大K下方走";
        closeLong(state, account, p, bar, emit, Math.min(position.stop, bar.open), reason, "stop", rules);
      } else {
        const risk = position.entry - position.stop0;
        if (position.stop < position.entry && p.beAtR > 0 && bar.high - position.entry >= p.beAtR * risk) {
          position.stop = position.entry;
          releaseRisk(account, position.riskPct);
          position.riskPct = 0;
          emit("protect", { direction: "LONG", stop: position.stop, reason: `浮盈到 ${p.beAtR}R，止损挪到保本 ${num(position.entry)}` });
        }
        // 这根K 收盘时收完的大周期K（补算时可能一次过好几根）。只紧不松，重复算一次也不会变
        while (ctxSeen < ctxBars.length && ctxBars[ctxSeen].end <= bar.end) {
          const x = ctxSeen;
          ctxSeen += 1;
          const big = ctxBars[x];
          if (big.end <= position.entryTime || x < p.boxExitLookback || big.close >= big.open) continue;
          if (Math.abs(big.close - big.open) < (p.boxExitBody * (sumBody[x] - sumBody[x - p.boxExitLookback])) / p.boxExitLookback) continue;
          const level = toTick(big.low * (1 - p.boxBuffer), tick, "down");
          if (level > position.stop) {
            position.stop = level;
            if (position.stop >= position.entry && position.riskPct) {
              releaseRisk(account, position.riskPct);
              position.riskPct = 0;
            }
            emit("protect", { direction: "LONG", stop: level, reason: `${p.contextInterval} 反向大K，离场单挂到它下方 ${num(level)}，碰到才走` });
          }
        }
        if (bar.end - position.entryTime >= p.boxMaxHold * ctxStep) closeLong(state, account, p, bar, emit, bar.close, `拿满 ${p.boxMaxHold} 根 ${p.contextInterval}`, "market", rules);
      }
    } else if (box && i >= p.boxStopBars) {
      const trigger = toTick(box.high * (1 + p.boxBuffer), tick, "up");
      const cooled = state.boxLastEnd == null || (box.end - state.boxLastEnd) / ctxStep > p.boxCooldownBars;
      if (bar.high >= trigger && cooled) {
        state.boxLastEnd = box.end;
        const entry = Math.max(trigger, bar.open);
        const stop = toTick(lowOfPrior(i) * (1 - p.boxBuffer), tick, "down");
        const stopPct = ((entry - stop) / entry) * 100;
        const reasons = [
          `碰到前 ${p.boxBars} 根 ${p.contextInterval} 的最高价 ${num(box.high)} 外约 ${fmt(p.boxBuffer * 100, 2)}%：${num(trigger)}，${num(entry)} 成交`,
          `止损在前 ${p.boxStopBars} 根 ${p.execInterval} 的最低价外：${num(stop)}，离进场 ${fmt(stopPct, 2)}%`,
          `浮盈到 ${p.beAtR}R 保本；之后每收完一根 ${p.contextInterval} 反向大K，离场单挂到它下方，碰到才走；不设止盈，最多拿 ${p.boxMaxHold} 根 ${p.contextInterval}`,
        ];
        if (!(stop < entry) || stopPct < p.minStopPct) emit("filtered", { direction: "LONG", reason: `止损离进场只有 ${fmt(stopPct, 2)}%，不到 ${p.minStopPct}%：手续费占风险的比例太大，不做`, reasons });
        else if (openLong(state, account, p, bar, emit, { trigger, entry, stop, reasons, market: false }, rules) && bar.low <= stop) {
          closeLong(state, account, p, bar, emit, stop, "止损", "stop", rules);
        }
      }
    }

    state.mark = { time: bar.end, close: bar.close };
    // 现在盯着的价位（只是给页面看的）：下一根K 用的框和止损
    if (state.position) state.watch = null;
    else {
      let count = ctxEnd;
      while (count < ctxBars.length && ctxBars[count].end <= bar.end) count += 1;
      const next = boxOf(count);
      if (next && i + 1 >= p.boxStopBars) {
        let low = bar.low;
        for (let k = Math.max(0, i - p.boxStopBars + 1); k < i; k += 1) if (bars[k].low < low) low = bars[k].low;
        const coolingBars = state.boxLastEnd == null ? null : (next.end - state.boxLastEnd) / ctxStep;
        state.watch = { trigger: toTick(next.high * (1 + p.boxBuffer), tick, "up"), stop: toTick(low * (1 - p.boxBuffer), tick, "down"), boxHigh: next.high, boxLow: next.low, cooling: coolingBars != null && coolingBars <= p.boxCooldownBars };
      } else state.watch = null;
    }
    state.lastBar = bar.start;
  };
  return { bars, step };
};

// ── 形态六：放量大K跟进（只做多）。这根K 涨幅 ≥ 前 strongLookback 根平均涨跌幅的 strongRetMult 倍、量 ≥ 平均的 strongVolMult 倍、收在最高 strongCloseZone 以内，
// 收盘按收盘价买；之后哪根收盘跌破这根K 的最低价就按收盘价走（盘中刺穿不算），最多拿 strongMaxBars 根。
// 量优先用成交额（实时K 线带 quoteVolume，和研究口径一样）；本地存的历史K 线只有成交量
const createStrongBarRunner = (bars, p, rules) => {
  const volOf = (bar) => bar.quoteVolume ?? bar.volume ?? 0;
  const num = (value, digits = 8) => Number(Number(value).toPrecision(digits));
  const regimeOn = p.strongRegime === "sma";
  const dailySma = regimeOn && p.execInterval === "1D" ? smaSeries(bars.map((bar) => bar.close), p.regimePeriod) : null;
  const step = (i, state, account, events) => {
    const bar = bars[i];
    if (bar.start <= state.lastBar) return;
    rollCalendar(account, bar.end);
    const emit = (type, data = {}) => events.push({ type, time: bar.end, ...data });
    if (state.position) {
      const position = state.position;
      if (bar.close < position.stop0) closeLong(state, account, p, bar, emit, bar.close, `收盘跌破信号K 最低价 ${num(position.stop0)}`, "market", rules);
      else if (bar.end - position.entryTime >= p.strongMaxBars * (bar.end - bar.start)) closeLong(state, account, p, bar, emit, bar.close, `拿满 ${p.strongMaxBars} 根`, "market", rules);
    } else if (i > p.strongLookback && bars[i - 1].close > 0) {
      const ret = bar.close / bars[i - 1].close - 1;
      if (ret > 0) {
        let avg = 0;
        let vol = 0;
        for (let k = i - p.strongLookback; k < i; k += 1) {
          avg += Math.abs(bars[k].close / bars[k - 1].close - 1);
          vol += volOf(bars[k]);
        }
        avg /= p.strongLookback;
        vol /= p.strongLookback;
        const pos = (bar.close - bar.low) / (bar.high - bar.low || 1);
        if (ret >= p.strongRetMult * avg && volOf(bar) >= p.strongVolMult * vol && pos >= 1 - p.strongCloseZone) {
          const entry = bar.close;
          const stop = bar.low;
          const stopPct = ((entry - stop) / entry) * 100;
          const reasons = [
            `这根 ${p.execInterval} 涨 ${fmt(ret * 100, 2)}%，是前 ${p.strongLookback} 根平均的 ${fmt(ret / avg)} 倍；量是平均的 ${fmt(volOf(bar) / vol)} 倍；收在最高 ${fmt((1 - pos) * 100, 0)}% 以内`,
            `按收盘价 ${num(entry)} 买入；止损线是这根K 的最低价 ${num(stop)}，离进场 ${fmt(stopPct, 2)}%，收盘跌破才走，盘中刺穿不算`,
            `不设止盈，最多拿 ${p.strongMaxBars} 根`,
          ];
          if (regimeOn) {
            if (p.execInterval !== "1D") {
              emit("filtered", { direction: "LONG", reason: "200 日均线开关只支持日线", reasons });
              state.mark = { time: bar.end, close: bar.close };
              state.lastBar = bar.start;
              return;
            }
            const sma = dailySma[i];
            if (sma == null) {
              emit("filtered", { direction: "LONG", reason: `日线不够 ${p.regimePeriod} 根，算不出 ${p.regimePeriod} 日均线，不做多`, reasons });
              state.mark = { time: bar.end, close: bar.close };
              state.lastBar = bar.start;
              return;
            }
            if (!(bar.close > sma)) {
              emit("filtered", { direction: "LONG", reason: `出了放量大K，但日线收在 ${p.regimePeriod} 日均线下方（${num(bar.close, 6)} ${bar.close < sma ? "<" : "≤"} ${num(sma, 6)}），不做多`, reasons });
              state.mark = { time: bar.end, close: bar.close };
              state.lastBar = bar.start;
              return;
            }
            reasons.splice(1, 0, `大方向向上：日线收在 ${p.regimePeriod} 日均线上方（${num(bar.close, 6)} > ${num(sma, 6)}）`);
          }
          if (stopPct < p.minStopPct) emit("filtered", { direction: "LONG", reason: `止损离进场只有 ${fmt(stopPct, 2)}%，不到 ${p.minStopPct}%，不做`, reasons });
          else openLong(state, account, p, bar, emit, { trigger: entry, entry, stop, reasons, market: true }, rules);
        }
      }
    }
    state.mark = { time: bar.end, close: bar.close };
    state.lastBar = bar.start;
  };
  return { bars, step };
};

// ── 形态七：上升趋势里的 RSI(2) 超跌反弹（只做多）。
// 进场：日线收在 regimePeriod 日均线上方，且 Wilder RSI(rsiPeriod) < rsiEntry，按收盘价（美股 stock 模式按合约 08:00 价格）市价买。
// 保命止损：进场价 − stopAtr × ATR(atrPeriod)，盘中碰到就走（照通道突破 stopHit 成交，含美股 7×24 小时线 path 和跳空处理）。
// 离场：收盘越过前一根最高价（prevHigh）或站上 rsiExitSma 日均线（sma），或者拿满 rsiMaxBars 根，按收盘价走。
const createRsiDipRunner = (bars, p, rules) => {
  const closes = bars.map((bar) => bar.close);
  const smaRegime = smaSeries(closes, p.regimePeriod);
  const smaExit = p.rsiExit === "sma" ? smaSeries(closes, p.rsiExitSma) : null;
  const rsi = rsiSeries(closes, p.rsiPeriod);
  const atr = atrSeries(bars, p.atrPeriod);
  const num = (value, digits = 8) => Number(Number(value).toPrecision(digits));
  const stopParams = { ...p, stopMode: "intrabar" };
  const step = (i, state, account, events) => {
    const bar = bars[i];
    if (bar.start <= state.lastBar) return;
    rollCalendar(account, bar.end);
    const emit = (type, data = {}) => events.push({ type, time: bar.end, ...data });
    const inSession = barInSession(bar, p.session, rules?.kind);
    const hadPosition = Boolean(state.position);
    if (state.position && !inSession && p.flattenAtSessionEnd) closeTrade(state, account, p, bar, emit, bar.open, "收盘平仓", rules);
    const fillPrice = bar.fill ?? bar.close;
    if (state.position) {
      const position = state.position;
      const hit = stopHit(position, bar, stopParams);
      if (hit) closeTrade(state, account, p, { ...bar, end: hit.end }, emit, hit.price * (1 - p.slipStop), "保命止损", rules);
      else {
        position.barsHeld = (position.barsHeld || 0) + 1;
        if (p.rsiExit === "prevHigh" && i > 0 && bar.close > bars[i - 1].high) {
          closeTrade(state, account, p, bar, emit, fillPrice * (1 - p.slipMarket), `收盘越过前一根最高价 ${num(bars[i - 1].high)}`, rules);
        } else if (p.rsiExit === "sma" && smaExit[i] != null && bar.close > smaExit[i]) {
          closeTrade(state, account, p, bar, emit, fillPrice * (1 - p.slipMarket), `收盘站上 ${p.rsiExitSma} 日均线 ${num(smaExit[i])}`, rules);
        } else if (position.barsHeld >= p.rsiMaxBars) {
          closeTrade(state, account, p, bar, emit, fillPrice * (1 - p.slipMarket), `拿满 ${p.rsiMaxBars} 根`, rules);
        }
      }
    }
    if (!hadPosition && inSession && rsi[i] != null && rsi[i] < p.rsiEntry) {
      const sma = smaRegime[i];
      if (sma == null) {
        emit("filtered", { direction: "LONG", reason: `日线不够 ${p.regimePeriod} 根，算不出 ${p.regimePeriod} 日均线，不做多` });
      } else if (!(bar.close > sma)) {
        emit("filtered", { direction: "LONG", reason: `RSI(${p.rsiPeriod}) 到 ${fmt(rsi[i], 1)}，但日线收在 ${p.regimePeriod} 日均线下方（${num(bar.close, 6)} ${bar.close < sma ? "<" : "≤"} ${num(sma, 6)}），不做多` });
      } else if (atr[i] > 0) {
        const entry = fillPrice * (1 + p.slipMarket);
        const stop = toTick(entry - p.stopAtr * atr[i], rules?.tickSize, "down");
        const size = sizePosition({ entry, stop, equity: account.equity, rules }, p);
        const riskPct = ((size.worstRisk ?? 0) / account.equity) * 100;
        const wasHalted = Boolean(account.halted);
        const blocked = size.skip || guard(account, riskPct, bar.end, p);
        if (!wasHalted && account.halted) emit("halt", { reason: blocked, equity: account.equity, peak: account.peak });
        const exitRule = p.rsiExit === "sma" ? `收盘站上 ${p.rsiExitSma} 日均线` : "收盘越过前一根最高价";
        const reasons = [
          `上升趋势：日线收在 ${p.regimePeriod} 日均线上方（${num(bar.close, 6)} > ${num(sma, 6)}）`,
          `超跌：Wilder RSI(${p.rsiPeriod}) = ${fmt(rsi[i], 2)} < ${p.rsiEntry}`,
          `${bar.fill != null ? `按合约当时的价格 ${num(bar.fill)} 市价买入（信号看股票本身的收盘，成交在收盘后北京时间早上 8 点）` : `按收盘价 ${num(bar.close)} 市价买入`}；保命止损 ${p.stopAtr} 倍 ATR（${num(atr[i], 4)}）：${stop}，离进场 ${fmt((Math.abs(entry - stop) / entry) * 100, 2)}%`,
          `离场：${exitRule}就按收盘价走，最多拿 ${p.rsiMaxBars} 根`,
        ];
        if (blocked) emit("blocked", { direction: "LONG", reason: blocked, reasons });
        else {
          state.position = { direction: "LONG", trigger: entry, entry, stop, hard: null, target: null, qty: size.qty, notional: size.notional, plannedRisk: size.risk, riskPct, barsHeld: 0, entryTime: bar.end, signalTime: bar.end, reasons };
          account.tradesToday += 1;
          account.openRiskPct += riskPct;
          emit("signal", { direction: "LONG", trigger: entry, stop, target: null, qty: size.qty, notional: size.notional, risk: size.risk, reasons, market: true });
          emit("entry", { direction: "LONG", entry, stop, target: null, qty: size.qty });
        }
      }
    }
    state.mark = { time: bar.end, close: bar.close };
    state.lastBar = bar.start;
  };
  return { bars, step };
};

// 一个标的的「逐根推进器」：指标只算一次，step(i) 处理第 i 根已收盘的 K 线。
// 单个标的（模拟盘、测试）和整个账户一起回测（多个标的按时间交错）都用它
export const createRunner = (bars, ctxBars, p, rules = null) => {
  if (p.setup === "donchian") return createChannelRunner(bars, ctxBars, p, rules);
  if (p.setup === "push-reversal") return createPushRunner(bars, p, rules);
  if (p.setup === "box-breakout") return createBoxRunner(bars, ctxBars, p, rules);
  if (p.setup === "strong-bar") return createStrongBarRunner(bars, p, rules);
  if (p.setup === "rsi2-dip") return createRsiDipRunner(bars, p, rules);
  const indicators = { ema: emaSeries(bars.map((bar) => bar.close), p.emaPeriod), atr: atrSeries(bars, p.atrPeriod) };
  const htfOn = p.setup === "ema-reversal" && p.htfFilter === "aligned";
  const needsContext = p.setup === "trend-pullback" || htfOn;
  const ctxIndicators = needsContext ? contextIndicators(ctxBars, p) : null;
  let ctxEnd = 0;

  const step = (i, state, account, events) => {
    const bar = bars[i];
    if (bar.start <= state.lastBar) return;
    if (needsContext) while (ctxEnd < ctxBars.length && ctxBars[ctxEnd].end <= bar.end) ctxEnd += 1;
    rollCalendar(account, bar.end);
    const emit = (type, data = {}) => events.push({ type, time: bar.end, ...data });
    // 这根 K 线是不是完整落在交易时段里（开盘前最后一根、收盘后第一根都不算）
    const inSession = barInSession(bar, p.session, rules?.kind);
    const closePosition = (exit, reason) => closeTrade(state, account, p, bar, emit, exit, reason, rules);
    // 持仓中的这根 K 线：先看止损（跳空按开盘价），再看固定止盈，最后看跟踪离场（看收盘）
    const checkExit = (justFilled) => {
      const position = state.position;
      const long = position.direction === "LONG";
      if (long ? bar.low <= position.stop : bar.high >= position.stop) return closePosition(long ? Math.min(position.stop, bar.open) : Math.max(position.stop, bar.open), "止损");
      if (position.target != null && (long ? bar.high >= position.target : bar.low <= position.target)) return closePosition(position.target, "止盈");
      if (p.exitMode !== "trail" || justFilled || i < p.trailBars) return;
      // 一有浮盈才跟踪：收盘跌破前 trailBars 根的最低点（做空：涨破最高点）= 形成下降（上升）结构，出局
      if (!(long ? bar.close > position.entry : bar.close < position.entry)) return;
      const recent = bars.slice(i - p.trailBars, i);
      const edge = long ? Math.min(...recent.map((item) => item.low)) : Math.max(...recent.map((item) => item.high));
      if (long ? bar.close < edge : bar.close > edge) closePosition(bar.close, long ? `盈利后跌破前 ${p.trailBars} 根低点` : `盈利后涨破前 ${p.trailBars} 根高点`);
    };

    // 休市：撤掉挂单；要求收盘平仓的，按收盘后第一根的开盘价（≈ 收盘价）平掉
    if (!inSession) {
      if (state.pending) {
        account.pending = Math.max(0, account.pending - 1);
        releaseRisk(account, state.pending.riskPct);
        state.pending = null;
        emit("cancel", { reason: "休市，撤掉挂单" });
      }
      if (state.position && p.flattenAtSessionEnd) closePosition(bar.open, "收盘平仓");
    }

    if (state.position) {
      checkExit(false);
    } else if (state.pending) {
      const order = state.pending;
      const long = order.direction === "LONG";
      if (long ? bar.high >= order.trigger : bar.low <= order.trigger) {
        const entry = long ? Math.max(order.trigger, bar.open) : Math.min(order.trigger, bar.open);
        state.pending = null;
        state.position = { ...order, entry, entryTime: bar.end };
        account.pending = Math.max(0, account.pending - 1);
        account.tradesToday += 1;
        emit("entry", { direction: order.direction, entry, stop: order.stop, target: order.target, qty: order.qty });
        checkExit(true);
      } else if ((long ? bar.low <= order.stop : bar.high >= order.stop) || bar.end >= order.expiresAt) {
        const reason = (long ? bar.low <= order.stop : bar.high >= order.stop) ? "还没进场就打到了止损位，信号失效" : `${p.entryBars} 根内没有触发，作废`;
        state.pending = null;
        account.pending = Math.max(0, account.pending - 1);
        releaseRisk(account, order.riskPct);
        emit("cancel", { reason });
      }
    }

    if (!state.position && !state.pending && inSession) {
      let signal = p.setup === "trend-pullback"
        ? findSignal(bars, i, indicators, contextTrendAt(ctxBars, ctxIndicators, ctxEnd, p), p, rules)
        : emaReversalSignal(bars, i, indicators, p, rules);
      // 只做顺着大趋势的反转：逆着 1h 趋势、或者 1h 没方向，形态再好也不做
      if (signal && htfOn) {
        const htf = htfAlignment(ctxBars, ctxIndicators, ctxEnd, signal.direction, p);
        signal = htf.ok ? { ...signal, htfSlope: htf.slope, reasons: [htf.reason, ...signal.reasons] } : null;
      }
      if (signal) {
        const size = sizePosition({ entry: signal.trigger, stop: signal.stop, equity: account.equity, rules }, p);
        const risk = Math.abs(signal.trigger - signal.stop);
        const target = p.exitMode === "target" ? signal.trigger + (signal.direction === "LONG" ? 1 : -1) * p.takeProfitR * risk : null;
        const wasHalted = Boolean(account.halted);
        const riskPct = ((size.worstRisk ?? 0) / account.equity) * 100;
        const blocked = size.skip || guard(account, riskPct, bar.end, p);
        if (!wasHalted && account.halted) emit("halt", { reason: blocked, equity: account.equity, peak: account.peak });
        if (blocked) emit("blocked", { direction: signal.direction, reason: blocked, reasons: signal.reasons });
        else {
          // 有效期按时间算（信号K 之后第 entryBars 根收盘为止），实盘每次拿到的 K 线窗口不同也不受影响
          state.pending = { ...signal, target, qty: size.qty, notional: size.notional, plannedRisk: size.risk, riskPct, expiresAt: bar.end + p.entryBars * (bar.end - bar.start), signalTime: bar.end };
          account.pending += 1;
          account.openRiskPct += riskPct;
          emit("signal", { direction: signal.direction, trigger: signal.trigger, stop: signal.stop, target, qty: size.qty, notional: size.notional, risk: size.risk, reasons: signal.reasons });
        }
      }
    }
    state.lastBar = bar.start;
  };
  return { bars, step };
};

// 单个标的：依次处理已收盘的 K 线（从 state.lastBar 之后开始）。
// env：{ rules, account（共用的账户，多个标的一起跑时传同一个）, equity（没传 account 时新建账户用）}
export const evaluate = (bars, ctxBars, p, state, env = {}) => {
  const events = [];
  if (!bars.length) return events;
  const account = env.account || (state.account ||= createAccount(env.equity ?? p.equity));
  const runner = createRunner(bars, ctxBars, p, env.rules || null);
  for (let i = 0; i < bars.length; i += 1) runner.step(i, state, account, events);
  return events;
};

// 整个账户一起回测：所有标的的 K 线按收盘时间交错推进，共用一个账户（余额、护栏、熔断都是一份）。
// series：[{ symbol, bars, ctxBars, rules, startAfter }]，返回每个标的的事件和账户最终状态。
// autoResume：熔断后第二天自动恢复（和模拟盘一样）；halts 记下每一次熔断
export const simulatePortfolio = (series, p, { equity, autoResume = false }) => {
  const account = createAccount(equity);
  // 每个标的可以带自己的参数（组合账户：几个策略各按自己的规则和单笔风险，共用一个账户）
  const lanes = series.map((item) => ({ ...item, runner: createRunner(item.bars, item.ctxBars || [], item.p || p, item.rules || null), state: { ...createState(), lastBar: item.startAfter ?? 0 }, events: [] }));
  // 按时间交错走：每次挑收盘时间最早的那根（同一时间按标的顺序）。各标的自己的K 已经按时间排好，
  // 所以用每个标的一个游标做归并，不再为每根K 建一个 [时间, 标的, 序号] 再整体排序（上百万根时省一两百 MB）
  const cursor = lanes.map((lane) => { let i = 0; while (i < lane.bars.length && !(lane.bars[i].start > lane.state.lastBar)) i += 1; return i; });
  const curve = [];
  const halts = [];
  for (;;) {
    let laneIndex = -1;
    let time = Infinity;
    for (let k = 0; k < lanes.length; k += 1) {
      const bar = lanes[k].bars[cursor[k]];
      if (bar && bar.end < time) { time = bar.end; laneIndex = k; }
    }
    if (laneIndex < 0) break;
    const i = cursor[laneIndex];
    cursor[laneIndex] += 1;
    if (account.halted && !halts.includes(account.halted)) halts.push(account.halted);
    if (autoResume && account.halted && dayOf(time) !== dayOf(account.halted.time)) Object.assign(account, { halted: null, peak: account.equity });
    const lane = lanes[laneIndex];
    const before = lane.events.length;
    lane.runner.step(i, lane.state, account, lane.events);
    for (let k = before; k < lane.events.length; k += 1) if (lane.events[k].type === "exit") curve.push({ time: lane.events[k].time, equity: account.equity });
  }
  if (account.halted && !halts.includes(account.halted)) halts.push(account.halted);
  return { account, curve, halts, lanes: lanes.map(({ symbol, events, state }) => ({ symbol, events, state })) };
};

// 一组交易的成绩：R 和账户金额（U）都给
export const summarizeTrades = (trades) => {
  let equity = 0;
  let peak = 0;
  let maxDrawdown = 0;
  let cash = 0;
  let cashPeak = 0;
  let cashDrawdown = 0;
  for (const trade of trades) {
    equity += trade.r;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.min(maxDrawdown, equity - peak);
    cash += trade.pnl ?? 0;
    cashPeak = Math.max(cashPeak, cash);
    cashDrawdown = Math.min(cashDrawdown, cash - cashPeak);
  }
  const wins = trades.filter((trade) => trade.r > 0);
  const losses = trades.filter((trade) => trade.r <= 0);
  const mean = (items) => (items.length ? items.reduce((sum, trade) => sum + trade.r, 0) / items.length : null);
  const avgWinR = mean(wins);
  const avgLossR = mean(losses);
  return {
    count: trades.length,
    winRate: trades.length ? wins.length / trades.length : null,
    avgR: trades.length ? equity / trades.length : null,
    totalR: equity,
    maxDrawdownR: maxDrawdown,
    avgWinR,
    avgLossR,
    // 按这组交易的平均盈亏，胜率要到多少才打平（已含手续费）
    breakevenWinRate: avgWinR != null && avgLossR != null ? -avgLossR / (avgWinR - avgLossR) : null,
    pnl: cash,
    fees: trades.reduce((sum, trade) => sum + (trade.fees ?? 0), 0),
    // 推动后反转另外记的滑点（只扣钱、不改成交价；通道突破的滑点已经算在成交价里，这里是 0）
    slippage: trades.reduce((sum, trade) => sum + (trade.slippage ?? 0), 0),
    // 账户从最高点回撤最多百分之几（和熔断线同一个口径；要有每笔之后的余额）
    maxDrawdownPct: (() => {
      let top = 0;
      let worst = 0;
      for (const trade of trades) {
        if (trade.equityAfter == null) return null;
        top = Math.max(top, trade.equityAfter - (trade.pnl ?? 0), trade.equityAfter);
        worst = Math.max(worst, (1 - trade.equityAfter / top) * 100);
      }
      return worst;
    })(),
    // 单笔最大亏损（不含手续费，U）和它占当时账户的百分比
    maxLossU: Math.max(0, ...trades.map((trade) => -((trade.pnl ?? 0) + (trade.fees ?? 0)))),
    maxLossPct: Math.max(0, ...trades.map((trade) => (trade.equityAfter != null ? (-((trade.pnl ?? 0) + (trade.fees ?? 0)) / (trade.equityAfter - (trade.pnl ?? 0))) * 100 : 0))),
    maxDrawdownU: cashDrawdown,
  };
};
