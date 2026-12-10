// 复盘标签体系（完整说明见 docs/review-framework.md）。
// auto = 能从成交和 K 线数据自动判定；其余在复盘时手动勾选。polarity：mistake 记错误、good 记做对的。

export const CATEGORIES = [
  { id: "plan", label: "计划" },
  { id: "entry", label: "入场" },
  { id: "risk", label: "风险" },
  { id: "exit", label: "出场" },
  { id: "rhythm", label: "节奏与纪律" },
  { id: "cost", label: "成本" },
  { id: "mind", label: "心理" },
  { id: "execution", label: "执行" },
  { id: "good", label: "做对的" },
];

export const TAGS = [
  { id: "no-plan", label: "计划外交易", category: "plan", polarity: "mistake", auto: false, hint: "开仓前没有写下入场、止损、目标" },
  { id: "off-list", label: "不在关注范围", category: "plan", polarity: "mistake", auto: false, hint: "临时起意交易平时不看的标的" },

  { id: "chase", label: "追涨杀跌", category: "entry", polarity: "mistake", auto: true, hint: "在当日区间的极端位置、远离均线时追进去" },
  { id: "counter-trend", label: "逆势交易", category: "entry", polarity: "mistake", auto: true, hint: "15 分钟级别趋势向下时做多（或反之）" },
  { id: "churn", label: "反复进出同一标的", category: "entry", polarity: "mistake", auto: true, hint: "刚平仓就又进同一个标的" },
  { id: "early-entry", label: "没等确认就进", category: "entry", polarity: "mistake", auto: false, hint: "信号还没走完就先进场" },
  { id: "mid-range", label: "区间中部开仓", category: "entry", polarity: "mistake", auto: false, hint: "价格在区间中间、上下都没有依托时开仓" },

  { id: "oversize", label: "仓位过重", category: "risk", polarity: "mistake", auto: true, hint: "仓位明显大于自己的常用仓位" },
  { id: "hold-loser", label: "扛单不止损", category: "risk", polarity: "mistake", auto: true, hint: "浮亏远超正常波动仍不走" },
  { id: "average-down", label: "亏损加仓", category: "risk", polarity: "mistake", auto: true, hint: "浮亏时以更差的价格加仓" },
  { id: "liquidation", label: "强平", category: "risk", polarity: "mistake", auto: true, hint: "被交易所强制平仓" },

  { id: "cut-winner", label: "拿不住盈利", category: "exit", polarity: "mistake", auto: true, hint: "盈利单只拿到了很小一部分浮盈" },
  { id: "round-trip", label: "浮盈变亏损", category: "exit", polarity: "mistake", auto: true, hint: "曾经浮盈，最后亏着出来" },
  { id: "panic-exit", label: "恐慌离场", category: "exit", polarity: "mistake", auto: false, hint: "没到止损就因为害怕先跑了" },

  { id: "revenge", label: "报复性交易", category: "rhythm", polarity: "mistake", auto: true, hint: "亏损后马上又开仓想赚回来" },
  { id: "tilt", label: "连亏后还在做", category: "rhythm", polarity: "mistake", auto: true, hint: "当日已连亏 3 笔以上还在做" },
  { id: "overtrading", label: "过度交易", category: "rhythm", polarity: "mistake", auto: true, hint: "当日笔数远超自己的常态" },
  { id: "noise-scalp", label: "1 分钟内进出", category: "rhythm", polarity: "mistake", auto: true, hint: "持仓不到 1 分钟" },

  { id: "fee-drag", label: "手续费吃掉利润", category: "cost", polarity: "mistake", auto: true, hint: "费用吃掉了大部分毛利" },

  { id: "impulsive", label: "冲动 / 上头", category: "mind", polarity: "mistake", auto: false, hint: "" },
  { id: "boredom", label: "无聊交易", category: "mind", polarity: "mistake", auto: false, hint: "没有机会时为了交易而交易" },
  { id: "overconfident", label: "过度自信", category: "mind", polarity: "mistake", auto: false, hint: "连赢后放大仓位或放松标准" },
  { id: "hesitation", label: "恐惧犹豫", category: "mind", polarity: "mistake", auto: false, hint: "该进不敢进、该走不敢走" },
  { id: "fatigue", label: "疲劳状态", category: "mind", polarity: "mistake", auto: false, hint: "" },

  { id: "wrong-order", label: "下错单", category: "execution", polarity: "mistake", auto: false, hint: "方向、数量或标的下错" },
  { id: "slippage", label: "滑点过大", category: "execution", polarity: "mistake", auto: false, hint: "" },
  { id: "illiquid", label: "流动性不足", category: "execution", polarity: "mistake", auto: false, hint: "" },

  { id: "clean-stop", label: "果断止损", category: "good", polarity: "good", auto: true, hint: "亏损和浮亏都控制在正常范围内" },
  { id: "held-winner", label: "拿住了利润", category: "good", polarity: "good", auto: true, hint: "捕获了大部分浮盈" },
  { id: "followed-plan", label: "按计划执行", category: "good", polarity: "good", auto: false, hint: "" },
  { id: "patient", label: "耐心等待", category: "good", polarity: "good", auto: false, hint: "" },
  { id: "skipped-bad", label: "放弃了不合格的机会", category: "good", polarity: "good", auto: false, hint: "" },
];

export const TAG_BY_ID = Object.fromEntries(TAGS.map((tag) => [tag.id, tag]));

export const SETUPS = [
  { id: "trend-pullback", label: "顺势回调" },
  { id: "breakout-pullback", label: "突破回踩" },
  { id: "breakout", label: "直接突破" },
  { id: "second-entry", label: "二次入场" },
  { id: "failed-breakout", label: "假突破反转" },
  { id: "range-fade", label: "区间边缘" },
  { id: "wedge", label: "楔形 / 三推" },
  { id: "double-top-bottom", label: "双顶 / 双底" },
  { id: "news", label: "消息 / 事件" },
  { id: "other", label: "其他" },
];
