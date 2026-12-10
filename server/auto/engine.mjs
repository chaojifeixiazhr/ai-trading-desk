// 半自动交易引擎：好几个策略同时跑模拟盘，互相对照。
// 每个策略 = 一组固定的参数 + 自己的标的 + 自己的模拟账户（默认 100U），互不影响。参数建好就不改——想换参数就复制成新策略，原来的留着当对照。
// 标的库（bot_universe）是所有策略共用的候选清单，每个策略从里面挑自己要做的。
// 模拟盘：按实时 K 线走策略，记录信号、进出场和盈亏，不下任何真单。实盘（live）没有实现：需要你单独建一个只开合约交易权限的 API Key，
// 并且模拟盘跑出可信的结果之后再接。回测、模拟盘调用的是同一个 strategy.evaluate。
import { Worker } from "node:worker_threads";
import { getMeta, setMeta } from "../db.mjs";
import { binanceBars, binanceLatestBars, fetchText, STEP } from "../market/candles.mjs";
import { DEFAULT_PARAMS, PAPER_EQUITY, PUSH_PRESET, REFERENCE, SETUPS, TEMPLATES, TREND_PRESETS, TREND_REFS, createAccount, createState, evaluate, releaseRisk, simulatePortfolio, summarizeTrades, trendRefOf, withPerpExecution } from "./strategy.mjs";
import { SESSIONS, sessionNow } from "./session.mjs";

// 默认标的列表：加密只用你自选里的 4 个（ETH、BNB、ZEC、LSK），其余是美股时段最活跃的非加密合约（指数、科技股、黄金白银原油）。
// 韩股、港股不在美股时段交易，不放进默认列表。之后可以在「自动」页自己加、删
const DEFAULT_LIST = ["ETHUSDT", "BNBUSDT", "ZECUSDT", "LSKUSDT", "QQQUSDT", "NVDAUSDT", "TSLAUSDT", "MSTRUSDT", "MUUSDT", "SNDKUSDT", "SOXLUSDT", "XAUUSDT", "XAGUSDT", "CLUSDT"];
export const LIST_VERSION = 1;
// 第一次用多策略版本：把原来那一套搬成第一个策略，再建好对照用的几个
export const STRATEGIES_VERSION = 1;
const KIND_LABEL = { COIN: "加密", INDEX: "加密指数", EQUITY: "美股", HK_EQUITY: "港股", KR_EQUITY: "韩股", CN_EQUITY: "A股", COMMODITY: "商品", FX: "外汇", PREMARKET: "上市前" };

const parseJson = (text, fallback) => { try { return JSON.parse(text); } catch { return fallback; } };
// 参数的合法范围：新建、复制策略时检查，防止手滑填出离谱的数（比如风险 50%、杠杆 100 倍）
const LIMITS = {
  emaPeriod: [5, 100], atrPeriod: [5, 50],
  baseBelowBars: [3, 200], maxFirstBreakBars: [1, 50], maxPullbackBars: [1, 50], bigBodyMult: [1, 5], bodyLookback: [5, 100], recoverPullback: [0, 1], trailBars: [1, 20],
  trendLookback: [3, 50], trendSideShare: [0.5, 1], slopeMinAtr: [0, 5], pullbackBars: [1, 30], pullbackTouchAtr: [0, 3], signalBodyMin: [0, 1],
  signalCloseZone: [0.1, 0.5], signalMaxRangeAtr: [0.5, 20], entryBars: [1, 10], stopBufferAtr: [0, 2], takeProfitR: [0.5, 10],
  // regimePeriod 上限 250：模拟盘每次只拿最近 300 根合约日线、400 个自然日（约 275 根）的股票日线，再长就永远算不出均线
  entryN: [5, 300], exitN: [2, 200], stopAtr: [0.5, 10], shortRiskMult: [0.1, 1], regimePeriod: [20, 250], hardStopAtr: [0, 10],
  riskPct: [0.1, 5], maxNotionalMult: [0.1, 5], leverage: [1, 20], equity: [10, 1_000_000],
  htfSlopeMinAtr: [0, 5],
  pushBig: [1, 5], pushExtendBars: [0, 96], pushMaxBars: [6, 156], sigBodyMult: [0.5, 5], sigEngulf: [0, 5], sigBreakBars: [0, 30], firstBreakBars: [0, 10], allowFirst: [0, 1], sigRoomR: [0, 99],
  lastEntryMinute: [600, 960], minStopPct: [0, 3], t1R: [0, 5], t1Part: [0.1, 1], beAtR: [0, 3], bigExitMult: [1, 5], trailAtR: [0, 5], trailN: [1, 10],
  trendHours: [0, 6], trendStrong: [1, 100], ctMinRoomR: [0, 5], ctExitBody: [0, 5], ctExitZone: [0.05, 1], wtBody: [0, 5], wtDoji: [0, 2], strongExitMult: [0, 10], strongExitZone: [0.05, 1], strongExitAfterR: [0, 5],
  flattenAtSessionEnd: [0, 1],
  boxBars: [12, 300], boxTightMult: [0, 20], boxBuffer: [0, 0.01], boxStopBars: [2, 200], boxCooldownBars: [0, 96], boxExitBody: [1, 5], boxExitLookback: [5, 50], boxMaxHold: [6, 300],
  strongRetMult: [1, 10], strongVolMult: [1, 10], strongCloseZone: [0.05, 0.5], strongLookback: [5, 100], strongMaxBars: [2, 100],
  rsiPeriod: [2, 30], rsiEntry: [1, 50], rsiExitSma: [2, 50], rsiMaxBars: [1, 60],
  maxTradesPerDay: [1, 20], maxOpenRiskPct: [0, 50], dailyLossPct: [1, 30], weeklyLossPct: [1, 50], maxDrawdownPct: [3, 60], cooldownMinutes: [0, 1440], slippageReserve: [0, 0.01],
  slipMarket: [0, 0.005], slipStop: [0, 0.01], fundingPer8h: [-0.001, 0.003],
  feeTaker: [0, 0.002], feeMaker: [0, 0.002], feeTakerTradfi: [0, 0.002], feeMakerTradfi: [0, 0.002], rebate: [0, 0.9],
};
// 可以空着的参数：空着（null）= 跟着别的参数走（TradFi 费率空着就和加密一样）
const NULLABLE = new Set(["feeTakerTradfi", "feeMakerTradfi"]);
const CHOICES = {
  setup: SETUPS.filter((item) => item.ready).map((item) => item.id),
  exitMode: ["trail", "target"],
  htfFilter: ["aligned", "off"],
  shortMode: ["off", "regime", "all"],
  sizing: ["risk", "min"],
  stopMode: ["intrabar", "close"],
  barSource: ["perp", "stock"],
  session: SESSIONS.map((item) => item.id),
  execInterval: ["1m", "5m", "15m", "1h", "4h", "1D"],
  contextInterval: ["15m", "1h", "4h", "1D"],
  bzzbFilter: ["off", "verdict", "htf"],
  ctTarget: ["off", "half50", "r1"],
  trendFilter: ["off", "skipCounter", "withOnly"],
  longRegime: ["off", "trend"],
  strongRegime: ["off", "sma"],
  rsiExit: ["prevHigh", "sma"],
  pushSide: ["both", "short", "long"],
};
// 这套参数要不要大周期 K 线：趋势回调要看背景，二次突破反转打开了「只做顺势」要看，通道突破的严格做空要看日线
const needsContext = (p) => p.setup === "trend-pullback" || p.setup === "box-breakout" || (p.setup === "ema-reversal" && p.htfFilter === "aligned") || (p.setup === "donchian" && (p.shortMode === "regime" || (p.longRegime === "trend" && p.execInterval !== "1D")));
// 回测默认看多久：周期越长，要的时间越长才有足够的笔数
const defaultDays = (p) => (p.setup === "box-breakout" ? 730 : STEP[p.execInterval] >= 14400 ? 1825 : STEP[p.execInterval] >= 3600 ? 365 : 180);

const checkParams = (patch) => {
  const out = {};
  for (const [key, value] of Object.entries(patch || {})) {
    if (NULLABLE.has(key) && (value == null || value === "")) out[key] = null;
    else if (CHOICES[key]) {
      if (!CHOICES[key].includes(value)) throw new Error(`${key} 只能是 ${CHOICES[key].join(" / ")}`);
      out[key] = value;
    } else if (LIMITS[key]) {
      const number = Number(value);
      const [min, max] = LIMITS[key];
      if (!Number.isFinite(number) || number < min || number > max) throw new Error(`${key} 要在 ${min} 到 ${max} 之间`);
      out[key] = number;
    }
  }
  return out;
};
// 名字：模板 / 趋势参照 / 预设的简称
const plain = (label = "") => label.replace(/（.*?）/g, "");
const reversalName = (templateId, trendRef, session) => `反转 · ${plain(TEMPLATES.find((item) => item.id === templateId)?.label || "自定义")} × ${trendRef}${session && session !== "us" ? ` · ${SESSIONS.find((item) => item.id === session)?.label || session}` : ""}`;
const trendName = (presetId, interval) => `趋势 ${interval} · ${TREND_PRESETS.find((item) => item.id === presetId)?.label || "自定义"}`;
// 推动后反转要看前一个交易日的盘中K（平均实体、推动前的参照），5 分钟线多拉一些：1000 根约 3.5 天，周一开盘也够得着上周五。
// 看背景（K线阅读）的再多拉到 1500 根（约 5 天，币安单次的上限）：15 分钟始终在场要攒够盘中K 才稳，1000 根时周一只剩一百来根，
// 和用全部历史算的只有 87% 一样，1500 根 99.5%
const pullsContext = (p) => Boolean(p.bzzbFilter && p.bzzbFilter !== "off");
const latestLimit = (p) => (p.setup === "push-reversal" ? (pullsContext(p) ? 1500 : 1000) : 300);
// 分顺势 / 逆势的推动后反转（trendHours > 0）：左边趋势要和前两个交易日比，碰上节假日（周五休市的下周一、感恩节、圣诞）
// 前两个交易日可能在 6 天以前，1500 根（约 5.2 天）会把那天截掉一截。拉最近 10 天（约 2900 根，两页）
const trendDays = (p) => (p.setup === "push-reversal" && p.trendHours > 0 ? 10 : 0);
// 2026-11-06 冻结的两条：停机太久、最近这一段K 线够不着上次处理到的地方时，翻页把中间补齐，不能悄悄跳过那段里的止损和交易。补不齐就报错，这个标的不往前走，下一轮再试。
// 老策略保持原来的做法（够不着就从能拿到的地方接着算）
const backfillsGaps = (p) => p.setup === "box-breakout" || p.setup === "strong-bar";
const backfill = async (symbol, p, lastBar) => {
  const step = STEP[p.execInterval];
  const warm = p.setup === "box-breakout" ? p.boxStopBars : Math.max(p.strongLookback + 1, p.strongRegime === "sma" && p.execInterval === "1D" ? p.regimePeriod : 0);
  const to = Math.floor(Date.now() / 1000);
  const from = lastBar - (warm + 1) * step;
  const closed = (bars) => bars.filter((bar) => bar.end * 1000 <= Date.now());
  const exec = closed(await binanceBars(symbol, p.execInterval, from, to));
  if (!exec.length || exec[0].start > lastBar + step) throw new Error(`停机太久，${p.execInterval} K 线补不齐，这个标的先不往前走`);
  if (!needsContext(p)) return { exec, ctx: [] };
  const ctxStep = STEP[p.contextInterval];
  const ctx = closed(await binanceBars(symbol, p.contextInterval, from - (Math.max(p.boxBars, p.boxExitLookback) + 2) * ctxStep, to));
  if (!ctx.length) throw new Error(`停机太久，${p.contextInterval} K 线补不齐，这个标的先不往前走`);
  return { exec, ctx };
};

// account：() => Promise<{ wallet, available }>，读账户余额（只读接口）；没配 Key 时为 null
// offline：只读库里已有的 K 线和下单规则，一个请求都不发（回测的子线程用：子线程有自己的一份币安闸门，让它发请求就等于同一个 IP 上两道闸门）。
// backtestWorker：{ file, dbFile, heapMb, maxBars } —— 回测先在主线程把缺的 K 线补进库，再放到有内存上限的子线程里算；超出上限只是这次回测失败，服务不受影响
export const createAutoTrader = (db, candles, { account = null, offline = false, backtestWorker = null } = {}) => {
  // 交易所下单规则（最小下单额、价格最小变动、数量步长），12 小时刷新一次
  const symbolRules = async () => {
    const cached = getMeta(db, "binance.symbolRules", null);
    if (offline) return cached?.rules || {};
    if (cached && cached.version === 2 && Date.now() - cached.at < 12 * 3600_000) return cached.rules;
    try {
      const info = JSON.parse(await fetchText("https://fapi.binance.com/fapi/v1/exchangeInfo", { timeoutMs: 20_000 }));
      const rules = Object.fromEntries(info.symbols.map((item) => {
        const filter = (type) => item.filters.find((entry) => entry.filterType === type) || {};
        return [item.symbol, {
          tickSize: filter("PRICE_FILTER").tickSize, stepSize: filter("LOT_SIZE").stepSize, minQty: filter("LOT_SIZE").minQty, minNotional: Number(filter("MIN_NOTIONAL").notional) || 5, status: item.status,
          kind: item.contractType === "TRADIFI_PERPETUAL" ? "tradfi" : "crypto", underlying: item.underlyingType, base: item.baseAsset, perpetual: item.contractType === "PERPETUAL" || item.contractType === "TRADIFI_PERPETUAL", quote: item.quoteAsset,
        }];
      }));
      setMeta(db, "binance.symbolRules", { at: Date.now(), version: 2, rules });
      return rules;
    } catch {
      return cached?.rules || {};
    }
  };
  // 真实账户余额：只用来提示「实盘要多少钱才下得了单」，模拟盘不用它（模拟盘每个策略自己从 100U 起）
  const wallet = async () => {
    const cached = getMeta(db, "binance.equity", null);
    if (account && (!cached || Date.now() - cached.at > 10 * 60_000)) {
      try { setMeta(db, "binance.equity", await account()); } catch { /* 用缓存 */ }
    }
  };

  // ── 标的库：所有策略共用的候选清单
  const universeRows = () => {
    const watch = new Set(db.prepare("select symbol from watchlist where market = 'binance'").all().map((row) => row.symbol));
    const rules = getMeta(db, "binance.symbolRules", null)?.rules || {};
    return db.prepare("select symbol, name, kind, note from bot_universe order by added_at").all().map((row) => ({ ...row, source: watch.has(row.symbol) ? "watchlist" : "pool", isDefault: DEFAULT_LIST.includes(row.symbol), minNotional: rules[row.symbol]?.minNotional ?? null }));
  };
  const listed = () => new Set(db.prepare("select symbol from bot_universe").all().map((row) => row.symbol));
  // 第一次用：把默认列表放进标的库
  const seedDefaults = async () => {
    if (getMeta(db, "auto.listVersion") === LIST_VERSION) return;
    const rules = await symbolRules();
    const insert = db.prepare("insert or ignore into bot_universe (symbol, name, kind, note, added_at) values (?, ?, ?, ?, ?)");
    DEFAULT_LIST.forEach((symbol, index) => {
      const rule = rules[symbol];
      insert.run(symbol, rule?.base || symbol.replace(/USDT$/, ""), KIND_LABEL[rule?.underlying] || (rule?.kind === "tradfi" ? "非加密" : "加密"), "默认列表", Date.now() + index);
    });
    setMeta(db, "auto.listVersion", LIST_VERSION);
  };

  // ── 策略
  const rowToStrategy = (row) => {
    const params = { ...DEFAULT_PARAMS, ...parseJson(row.params, {}) };
    return { id: row.id, name: row.name, params, symbols: parseJson(row.symbols, []), enabled: Boolean(row.enabled), archived: Boolean(row.archived), origin: parseJson(row.origin, {}), account: parseJson(row.account, null) || createAccount(params.equity), createdAt: row.created_at, group: row.group_id || null };
  };

  // ── 组合账户：几个策略共用一份模拟余额和护栏，每个策略按自己的规则和单笔风险开仓
  const GROUP_GUARDS = ["dailyLossPct", "weeklyLossPct", "maxDrawdownPct", "maxTradesPerDay", "cooldownMinutes"];
  const rowToGroup = (row) => {
    const params = parseJson(row.params, {});
    return { id: row.id, name: row.name, params, enabled: Boolean(row.enabled), account: parseJson(row.account, null) || createAccount(params.equity), createdAt: row.created_at };
  };
  const listGroups = () => db.prepare("select * from bot_groups where archived = 0 order by created_at").all().map(rowToGroup);
  const getGroup = (id) => {
    const row = db.prepare("select * from bot_groups where id = ?").get(id);
    if (!row) throw new Error("没有这个组合");
    return rowToGroup(row);
  };
  const saveGroupAccount = (id, value) => db.prepare("update bot_groups set account = ?, updated_at = ? where id = ?").run(JSON.stringify(value), Date.now(), id);
  // 组合里的策略：护栏和起始金额用组合的；账户用组合那一份
  const groupParams = (strategy, group) => (group ? { ...strategy.params, ...Object.fromEntries(GROUP_GUARDS.map((key) => [key, group.params[key] ?? strategy.params[key]])), equity: group.params.equity } : strategy.params);
  const accountOf = (strategy) => (strategy.group ? getGroup(strategy.group).account : strategy.account);
  const storeAccount = (strategy, value) => (strategy.group ? saveGroupAccount(strategy.group, value) : saveAccount(strategy.id, value));
  // 读策略之前先确认升级过（seedStrategies 只在第一次真正干活）
  const listStrategies = () => {
    seedStrategies();
    return db.prepare("select * from bot_strategies where archived = 0 order by sort, created_at").all().map(rowToStrategy);
  };
  const getStrategy = (id) => {
    seedStrategies();
    const row = db.prepare("select * from bot_strategies where id = ?").get(id);
    if (!row) throw new Error("没有这个策略");
    return rowToStrategy(row);
  };
  const saveAccount = (id, value) => db.prepare("update bot_strategies set account = ?, updated_at = ? where id = ?").run(JSON.stringify(value), Date.now(), id);
  const insertStrategy = ({ id, name, params, symbols, origin, sort }) => {
    const full = { ...DEFAULT_PARAMS, ...params };
    const now = Date.now();
    db.prepare("insert into bot_strategies (id, name, params, symbols, enabled, archived, origin, account, sort, created_at, updated_at) values (?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?)")
      .run(id, name, JSON.stringify(full), JSON.stringify(symbols), JSON.stringify(origin || {}), JSON.stringify(createAccount(full.equity)), sort, now, now);
  };
  const ensureListed = (symbols) => {
    const insert = db.prepare("insert or ignore into bot_universe (symbol, name, kind, note, added_at) values (?, ?, ?, ?, ?)");
    symbols.forEach((symbol, index) => insert.run(symbol, symbol.replace(/USDT$/, ""), "加密", "默认列表", Date.now() + index));
  };
  // 第一次用多策略版本：原来在跑的那套参数原样搬成第一个策略（模拟账户换成 100U），再建好对照用的三个
  const seedStrategies = () => {
    if (getMeta(db, "auto.strategiesVersion") === STRATEGIES_VERSION) return;
    const universe = db.prepare("select symbol from bot_universe order by added_at").all().map((row) => row.symbol);
    // 全新的库：等默认标的列表放进来再建
    if (!universe.length) return;
    if (!db.prepare("select count(*) as n from bot_strategies").get().n) {
      const paperOn = new Set(db.prepare("select symbol from bot_symbols where mode = 'paper'").all().map((row) => row.symbol));
      const running = universe.filter((symbol) => paperOn.has(symbol));
      const reversalSymbols = running.length ? running : DEFAULT_LIST.filter((symbol) => universe.includes(symbol));
      const legacy = { ...DEFAULT_PARAMS, ...getMeta(db, "auto.params", {}), equity: PAPER_EQUITY };
      const legacyTemplate = getMeta(db, "auto.template", null) || "busy";
      const legacyRef = trendRefOf(legacy);
      insertStrategy({ id: "reversal-1", name: reversalName(legacyTemplate, legacyRef, legacy.session), params: legacy, symbols: reversalSymbols, origin: { kind: "reversal", template: legacyTemplate, trendRef: legacyRef }, sort: 1 });
      // 原来每个标的的进度、记录都归到这个策略下
      db.prepare("insert or ignore into bot_lanes (strategy, symbol, state, updated_at) select 'reversal-1', symbol, state, updated_at from bot_state").run();
      db.prepare("update bot_events set strategy = 'reversal-1' where strategy is null and symbol != 'ACCOUNT'").run();
      // 二次突破反转里唯一前后两段都为正的组合：稳健 × 5m（美股交易时段）
      const steady = { ...DEFAULT_PARAMS, ...TREND_REFS.find((item) => item.id === "5m").params, session: legacy.session, flattenAtSessionEnd: legacy.flattenAtSessionEnd, equity: PAPER_EQUITY };
      insertStrategy({ id: "reversal-2", name: reversalName("steady", "5m", steady.session), params: steady, symbols: reversalSymbols, origin: { kind: "reversal", template: "steady", trendRef: "5m" }, sort: 2 });
      // 4 小时通道突破：只做 ETH（成交最大，插针少）
      ensureListed(["ETHUSDT"]);
      // 只建最早那两个通道突破；后来加的预设要自己新建，不自动跑
      TREND_PRESETS.filter((preset) => preset.params.setup === "donchian").forEach((preset, index) => insertStrategy({ id: `trend-${index + 1}`, name: trendName(preset.id, "4h"), params: { ...preset.params, equity: PAPER_EQUITY }, symbols: ["ETHUSDT"], origin: { kind: "trend", preset: preset.id }, sort: 3 + index }));
    }
    setMeta(db, "auto.strategiesVersion", STRATEGIES_VERSION);
  };

  // ── 每个策略在每个标的上的状态（处理到哪根、挂单、持仓）和事件
  const loadLane = (strategy, symbol) => parseJson(db.prepare("select state from bot_lanes where strategy = ? and symbol = ?").get(strategy, symbol)?.state, null);
  const saveLane = (strategy, symbol, state) => db.prepare("insert into bot_lanes (strategy, symbol, state, updated_at) values (?, ?, ?, ?) on conflict(strategy, symbol) do update set state = excluded.state, updated_at = excluded.updated_at").run(strategy, symbol, JSON.stringify(state), Date.now());
  const dropLane = (strategy, symbol) => db.prepare("delete from bot_lanes where strategy = ? and symbol = ?").run(strategy, symbol);
  const saveEvents = (strategy, symbol, mode, events) => {
    const insert = db.prepare("insert into bot_events (strategy, symbol, mode, type, time, data) values (?, ?, ?, ?, ?, ?)");
    for (const event of events) insert.run(strategy, symbol, mode, event.type, event.time, JSON.stringify(event));
  };
  const now = () => Math.floor(Date.now() / 1000);
  const closedBars = (bars) => bars.filter((bar) => bar.end * 1000 <= Date.now());

  // 撤掉一个标的上的挂单，把占用的风险还给账户
  const cancelPending = (strategy, symbol, acct, reason) => {
    const state = loadLane(strategy, symbol);
    if (!state?.pending) return;
    acct.pending = Math.max(0, acct.pending - 1);
    releaseRisk(acct, state.pending.riskPct);
    state.pending = null;
    saveLane(strategy, symbol, state);
    saveEvents(strategy, symbol, "paper", [{ type: "cancel", time: now(), reason }]);
  };
  // 暂停：撤掉挂单，持仓先冻住；重新跑：没有持仓的标的从现在开始看，不把暂停期间的行情补算成交易，持仓接着管
  const freeze = (strategy, reason) => {
    const acct = accountOf(strategy);
    for (const symbol of strategy.symbols) cancelPending(strategy.id, symbol, acct, reason);
    storeAccount(strategy, acct);
  };
  const thaw = (strategy) => {
    for (const symbol of strategy.symbols) if (!loadLane(strategy.id, symbol)?.position) dropLane(strategy.id, symbol);
  };

  // 总开关：默认开着；关了所有策略都暂停（各自的开关保留）
  const enabled = () => getMeta(db, "auto.enabled", true) !== false;
  const setEnabled = (value) => {
    const on = Boolean(value);
    if (on === enabled()) return;
    for (const strategy of listStrategies()) on ? thaw(strategy) : freeze(strategy, "总开关关了，撤掉挂单");
    setMeta(db, "auto.enabled", on);
    saveEvents(null, "ACCOUNT", "paper", [{ type: "switch", time: now(), on }]);
  };

  // ── 模拟盘：每根执行周期 K 线收盘后跑一次。同一轮里几个策略要同一个标的、同一个周期的 K 线，只拉一次
  let ticking = false;
  const lastError = {};
  const tick = async () => {
    if (ticking) return;
    ticking = true;
    try {
      await seedDefaults();
      seedStrategies();
      if (!enabled()) return;
      const strategies = listStrategies().filter((strategy) => strategy.enabled && strategy.symbols.length);
      if (!strategies.length) return;
      const rules = await symbolRules();
      const fetched = new Map();
      const latest = (symbol, interval, limit = 300) => {
        const key = `${symbol}:${interval}:${limit}`;
        if (!fetched.has(key)) fetched.set(key, binanceLatestBars(symbol, interval, limit).then(closedBars));
        return fetched.get(key);
      };
      // 最近 days 天（翻页拉，走币安闸门）
      const latestDays = (symbol, interval, days) => {
        const key = `${symbol}:${interval}:d${days}`;
        if (!fetched.has(key)) fetched.set(key, binanceBars(symbol, interval, now() - days * 86400, now()).then(closedBars));
        return fetched.get(key);
      };
      // 按美股收盘的日线策略：股票本身最近 400 天的日线（每次都整段重拉，拆股后才接得上）+ 合约最近的小时线（成交价、7×24 止损）
      const stockBars = (ticker, symbol) => {
        const key = `us:${ticker}`;
        if (!fetched.has(key)) fetched.set(key, (async () => withPerpExecution(closedBars(await candles.refresh("us", ticker, "1D", now() - 400 * 86400, now())), await latest(symbol, "1h")))());
        return fetched.get(key);
      };
      // 账户：组合里的几个策略共用一份（这一轮里只读一次、最后存一次）
      const groups = new Map(listGroups().map((group) => [group.id, group]));
      const accounts = new Map();
      const accountFor = (strategy) => {
        const key = strategy.group ? `g:${strategy.group}` : strategy.id;
        if (!accounts.has(key)) {
          const acct = strategy.group ? groups.get(strategy.group).account : strategy.account;
          // 模拟盘熔断后第二天自动恢复（不动真钱，测试要能一直跑下去）；熔断和恢复都记下来
          if (acct.halted && getMeta(db, "auto.paperAutoResume", true) !== false) {
            const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
            const haltedDay = new Date((acct.halted.time + 8 * 3600) * 1000).toISOString().slice(0, 10);
            if (today !== haltedDay) {
              saveEvents(key, "ACCOUNT", "paper", [{ type: "resume", time: now(), equity: acct.equity, auto: true }]);
              Object.assign(acct, { halted: null, peak: acct.equity });
            }
          }
          accounts.set(key, { acct, save: () => (strategy.group ? saveGroupAccount(strategy.group, acct) : saveAccount(strategy.id, acct)) });
        }
        return accounts.get(key).acct;
      };
      for (const strategy of strategies) {
        // 组合暂停或删掉了，里面的策略也不跑
        if (strategy.group && !groups.get(strategy.group)?.enabled) continue;
        const p = groupParams(strategy, groups.get(strategy.group));
        const step = STEP[p.execInterval];
        const acct = accountFor(strategy);
        for (const symbol of strategy.symbols) {
          const state = loadLane(strategy.id, symbol);
          // 下一根 K 线还没收盘就不用去拉
          if (state?.lastBar && Date.now() / 1000 < state.lastBar + 2 * step + 3) continue;
          const ticker = stockTickerOf(rules[symbol], p);
          // 股票日线周末、休市日没有新 K 线：没等到就过一小时再看，别每 20 秒拉一遍
          if (ticker && state?.waitUntil && now() < state.waitUntil) continue;
          const errorKey = `${strategy.id}:${symbol}`;
          try {
            let [exec, ctx] = await Promise.all([ticker ? stockBars(ticker, symbol) : trendDays(p) ? latestDays(symbol, p.execInterval, trendDays(p)) : latest(symbol, p.execInterval, latestLimit(p)), needsContext(p) ? latest(symbol, p.contextInterval) : []]);
            if (backfillsGaps(p) && state?.lastBar && exec.length && exec[0].start > state.lastBar + step) ({ exec, ctx } = await backfill(symbol, p, state.lastBar));
            const next = state || { ...createState(), lastBar: exec.at(-1)?.start || 0 };
            const before = next.lastBar;
            const events = evaluate(exec, ctx, p, next, { rules: rules[symbol], account: acct });
            // 没等到新 K 线：一小时后再看，但 00:00 UTC（北京时间 8 点，前一天的美股日线收完）一过马上看
            if (ticker) next.waitUntil = next.lastBar === before ? Math.min(now() + 3600, Math.ceil(now() / 86400) * 86400 + 5) : null;
            // 事件、这个标的的状态、共用账户一起存：中途断电或重启，也不会出现「持仓存了、余额没存」
            db.exec("begin");
            try {
              saveEvents(strategy.id, symbol, "paper", events);
              saveLane(strategy.id, symbol, next);
              accounts.get(strategy.group ? `g:${strategy.group}` : strategy.id).save();
              db.exec("commit");
            } catch (error) {
              db.exec("rollback");
              throw error;
            }
            delete lastError[errorKey];
          } catch (error) {
            lastError[errorKey] = String(error.message || error);
          }
        }
      }
      for (const { save } of accounts.values()) save();
    } finally {
      ticking = false;
    }
  };

  // ── 新建、复制、改名、开关、换标的、删除
  const defaultName = (params, origin) => (origin.kind === "trend" ? trendName(origin.preset, params.execInterval) : origin.kind === "push" ? `推动后反转 · ${params.execInterval}` : reversalName(origin.template, origin.trendRef, params.session));
  const createStrategy = (body = {}) => {
    let params;
    let origin;
    let symbols = Array.isArray(body.symbols) ? body.symbols : null;
    let name = String(body.name || "").trim().slice(0, 40);
    if (body.from) {
      // 复制：在原策略的参数上改，原策略不动
      const source = getStrategy(body.from);
      params = { ...source.params, ...checkParams(body.params) };
      origin = { ...source.origin, from: source.id };
      symbols ||= source.symbols;
      name ||= `${source.name}（副本）`;
    } else if (body.kind === "push") {
      // 推动后反转：只有一套定稿的参数，默认不带标的（在「标的」里勾）
      params = { ...DEFAULT_PARAMS, ...PUSH_PRESET, equity: PAPER_EQUITY, ...checkParams(body.params) };
      origin = { kind: "push" };
      symbols ||= [];
    } else if (body.kind === "trend") {
      const preset = TREND_PRESETS.find((item) => item.id === body.preset);
      if (!preset) throw new Error("没有这个趋势预设");
      params = { ...DEFAULT_PARAMS, ...preset.params, equity: PAPER_EQUITY, ...checkParams(body.params) };
      origin = { kind: "trend", preset: preset.id };
      symbols ||= preset.symbols || ["ETHUSDT"];
    } else {
      const template = TEMPLATES.find((item) => item.id === body.template);
      const ref = TREND_REFS.find((item) => item.id === body.trendRef);
      if (!template || !ref) throw new Error("要选模板和趋势参照");
      params = { ...DEFAULT_PARAMS, ...template.params, ...ref.params, equity: PAPER_EQUITY, ...checkParams({ session: body.session || "us", flattenAtSessionEnd: body.flatten === false ? 0 : 1, ...(body.params || {}) }) };
      origin = { kind: "reversal", template: template.id, trendRef: ref.id };
      symbols ||= DEFAULT_LIST;
    }
    // 通道突破看日线大方向（做多看大方向、严格做空）但执行周期不是日线：大周期必须是 1D，不然拿不到日线（预设默认的大周期是 1h，页面上也改不了）
    if (params.setup === "donchian" && params.execInterval !== "1D" && (params.longRegime === "trend" || params.shortMode === "regime")) params.contextInterval = "1D";
    const known = listed();
    symbols = [...new Set(symbols)].filter((symbol) => known.has(symbol));
    const id = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const sort = (db.prepare("select max(sort) as n from bot_strategies").get().n || 0) + 1;
    insertStrategy({ id, name: name || defaultName(params, origin), params, symbols, origin, sort });
    void tick();
    return id;
  };
  const updateStrategy = (id, patch = {}) => {
    const strategy = getStrategy(id);
    if (patch.name != null) {
      const name = String(patch.name).trim().slice(0, 40);
      if (!name) throw new Error("名字不能为空");
      db.prepare("update bot_strategies set name = ?, updated_at = ? where id = ?").run(name, Date.now(), id);
    }
    if (Array.isArray(patch.symbols)) {
      const known = listed();
      const next = [...new Set(patch.symbols)].filter((symbol) => known.has(symbol));
      const removed = strategy.symbols.filter((symbol) => !next.includes(symbol));
      const holding = removed.find((symbol) => loadLane(id, symbol)?.position);
      if (holding) throw new Error(`${holding.replace(/USDT$/, "")} 上还有这个策略的模拟持仓，等它平仓了再移出`);
      const acct = accountOf(strategy);
      for (const symbol of removed) {
        cancelPending(id, symbol, acct, "移出这个标的，撤掉挂单");
        dropLane(id, symbol);
      }
      storeAccount(strategy, acct);
      db.prepare("update bot_strategies set symbols = ?, updated_at = ? where id = ?").run(JSON.stringify(next), Date.now(), id);
    }
    if (patch.enabled != null && Boolean(patch.enabled) !== strategy.enabled) {
      const on = Boolean(patch.enabled);
      on ? thaw(strategy) : freeze(strategy, "策略暂停，撤掉挂单");
      db.prepare("update bot_strategies set enabled = ?, updated_at = ? where id = ?").run(on ? 1 : 0, Date.now(), id);
      saveEvents(id, "ACCOUNT", "paper", [{ type: "toggle", time: now(), on }]);
    }
    void tick();
  };
  // 删除 = 收起来：不再跑、不再显示，记录都留着
  const archiveStrategy = (id) => {
    const strategy = getStrategy(id);
    freeze(strategy, "策略删除，撤掉挂单");
    db.prepare("update bot_strategies set archived = 1, enabled = 0, updated_at = ? where id = ?").run(Date.now(), id);
  };
  // 熔断后手动恢复：从当前余额重新算回撤（组合里的策略恢复的是整个组合的账户）
  const resume = (id) => {
    const strategy = getStrategy(id);
    const acct = accountOf(strategy);
    if (!acct.halted) return;
    storeAccount(strategy, { ...acct, halted: null, peak: acct.equity });
    saveEvents(strategy.group ? `g:${strategy.group}` : id, "ACCOUNT", "paper", [{ type: "resume", time: now(), equity: acct.equity }]);
  };

  // 新建组合：建一个共用账户，再把成员一个个建出来（复制已有策略、改参数和标的），原来的策略都不动
  const createGroup = (body = {}) => {
    const name = String(body.name || "").trim().slice(0, 40);
    if (!name) throw new Error("组合要有名字");
    if (!Array.isArray(body.members) || !body.members.length) throw new Error("组合至少要有一个策略");
    const params = { equity: PAPER_EQUITY, dailyLossPct: 6.5, weeklyLossPct: 12.5, maxDrawdownPct: 15, maxTradesPerDay: 6, cooldownMinutes: 0, ...checkParams(body.params) };
    const id = `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const stamp = Date.now();
    db.prepare("insert into bot_groups (id, name, params, account, enabled, archived, created_at, updated_at) values (?, ?, ?, ?, 1, 0, ?, ?)").run(id, name, JSON.stringify(params), JSON.stringify(createAccount(params.equity)), stamp, stamp);
    for (const member of body.members) {
      // 成员的护栏、起始金额跟组合一致（实际运行时也以组合为准）
      const guards = Object.fromEntries(GROUP_GUARDS.map((key) => [key, params[key]]));
      const sid = createStrategy({ ...member, params: { ...(member.params || {}), ...guards, equity: params.equity } });
      db.prepare("update bot_strategies set group_id = ?, updated_at = ? where id = ?").run(id, Date.now(), sid);
    }
    void tick();
    return id;
  };
  const updateGroup = (id, patch = {}) => {
    const group = getGroup(id);
    if (patch.name != null) {
      const name = String(patch.name).trim().slice(0, 40);
      if (!name) throw new Error("名字不能为空");
      db.prepare("update bot_groups set name = ?, updated_at = ? where id = ?").run(name, Date.now(), id);
    }
    if (patch.enabled != null && Boolean(patch.enabled) !== group.enabled) {
      const on = Boolean(patch.enabled);
      for (const strategy of listStrategies().filter((item) => item.group === id)) on ? thaw(strategy) : freeze(strategy, "组合暂停，撤掉挂单");
      db.prepare("update bot_groups set enabled = ?, updated_at = ? where id = ?").run(on ? 1 : 0, Date.now(), id);
      saveEvents(`g:${id}`, "ACCOUNT", "paper", [{ type: "toggle", time: now(), on }]);
    }
    void tick();
  };
  // 删除组合 = 收起来：组合和里面的策略都不再跑、不再显示，记录都留着
  const archiveGroup = (id) => {
    getGroup(id);
    for (const strategy of listStrategies().filter((item) => item.group === id)) archiveStrategy(strategy.id);
    db.prepare("update bot_groups set archived = 1, enabled = 0, updated_at = ? where id = ?").run(Date.now(), id);
  };
  const resumeGroup = (id) => {
    const group = getGroup(id);
    if (!group.account.halted) return;
    saveGroupAccount(id, { ...group.account, halted: null, peak: group.account.equity });
    saveEvents(`g:${id}`, "ACCOUNT", "paper", [{ type: "resume", time: now(), equity: group.account.equity }]);
  };

  // ── 标的库：搜、加、按成交额筛、移出
  // 搜索币安合约（加进标的库用）：USDT 计价的永续，按代码或名称匹配
  const search = async (q) => {
    const text = String(q || "").trim().toUpperCase();
    if (!text) return [];
    const rules = await symbolRules();
    return Object.entries(rules)
      .filter(([symbol, rule]) => rule.perpetual && rule.quote === "USDT" && rule.status === "TRADING" && (symbol.includes(text) || String(rule.base || "").toUpperCase().includes(text)))
      .sort(([left], [right]) => (left.startsWith(text) ? 0 : 1) - (right.startsWith(text) ? 0 : 1) || left.length - right.length)
      .slice(0, 20)
      .map(([symbol, rule]) => ({ symbol, name: rule.base || symbol, kind: KIND_LABEL[rule.underlying] || rule.kind }));
  };
  const addSymbols = async (symbols) => {
    const rules = await symbolRules();
    const screened = Object.fromEntries((getMeta(db, "auto.screen", null)?.rows || []).map((row) => [row.symbol, row]));
    const insert = db.prepare("insert or ignore into bot_universe (symbol, name, kind, note, added_at) values (?, ?, ?, ?, ?)");
    let added = 0;
    symbols.forEach((symbol, index) => {
      const rule = rules[symbol];
      if (!rule || !rule.perpetual || rule.status !== "TRADING") return;
      const note = screened[symbol] ? `近 7 天日均成交 ${(screened[symbol].avg7d / 1e8).toFixed(1)} 亿 U` : "手动加的";
      added += Number(insert.run(symbol, rule.base || symbol.replace(/USDT$/, ""), KIND_LABEL[rule.underlying] || "", note, Date.now() + index).changes);
    });
    return added;
  };
  // 按成交额筛非加密合约（币安标成 TRADIFI_PERPETUAL：股票、商品、外汇等）：先用 24h 成交额粗筛，再拉日线算近 7 天日均。结果缓存 12 小时
  const screen = async ({ minAvg = 1e8, force = false } = {}) => {
    const cached = getMeta(db, "auto.screen", null);
    if (!force && cached && Date.now() - cached.at < 12 * 3600_000 && cached.minAvg === minAvg) return cached;
    const info = JSON.parse(await fetchText("https://fapi.binance.com/fapi/v1/exchangeInfo", { timeoutMs: 20_000 }));
    const tickers = Object.fromEntries(JSON.parse(await fetchText("https://fapi.binance.com/fapi/v1/ticker/24hr", { timeoutMs: 20_000 })).map((item) => [item.symbol, Number(item.quoteVolume)]));
    const tradfi = info.symbols.filter((item) => item.contractType === "TRADIFI_PERPETUAL" && item.status === "TRADING" && item.quoteAsset === "USDT" && (tickers[item.symbol] || 0) >= minAvg * 0.3);
    const rows = [];
    for (const item of tradfi) {
      const klines = JSON.parse(await fetchText(`https://fapi.binance.com/fapi/v1/klines?symbol=${item.symbol}&interval=1d&limit=8`, { timeoutMs: 10_000 }));
      const days = klines.slice(0, -1);
      const avg = days.reduce((sum, row) => sum + Number(row[7]), 0) / (days.length || 1);
      if (avg >= minAvg) rows.push({ symbol: item.symbol, name: item.baseAsset, kind: item.underlyingType, avg7d: avg, listedDays: Math.floor((Date.now() - item.onboardDate) / 86_400_000) });
    }
    rows.sort((left, right) => right.avg7d - left.avg7d);
    const result = { at: Date.now(), minAvg, rows };
    setMeta(db, "auto.screen", result);
    return result;
  };
  // 从标的库移出：所有策略都不再做它；哪个策略在它上面还有持仓就先不让移
  const removeFromPool = (symbol) => {
    for (const strategy of listStrategies()) {
      if (!strategy.symbols.includes(symbol)) continue;
      if (loadLane(strategy.id, symbol)?.position) throw new Error(`「${strategy.name}」在 ${symbol.replace(/USDT$/, "")} 上还有模拟持仓，等它平仓了再移出`);
    }
    for (const strategy of listStrategies()) if (strategy.symbols.includes(symbol)) updateStrategy(strategy.id, { symbols: strategy.symbols.filter((item) => item !== symbol) });
    db.prepare("delete from bot_universe where symbol = ?").run(symbol);
  };

  // 历史 K 线：本地已经存过的就不再拉，只补缺的头（更早的）和尾（最新的）——不每次重拉几个月，也避免触发币安限流
  // load = false：只补库、不读出来（回测在主线程补K 线时用），返回的数组只看长度：有没有这段数据
  const SOME = Object.freeze([null]);
  const history = async (symbol, interval, from, to, load = true) => {
    if (offline) return closedBars(candles.range("binance", symbol, interval, from, to));
    const cover = candles.coverage("binance", symbol, interval);
    if (!cover?.n) await candles.ensure("binance", symbol, interval, from, to);
    else {
      if (from < cover.first) await candles.ensure("binance", symbol, interval, from, cover.first);
      await candles.ensure("binance", symbol, interval, cover.last - STEP[interval], to);
    }
    if (!load) return candles.coverage("binance", symbol, interval)?.n ? SOME : [];
    return closedBars(candles.range("binance", symbol, interval, from, to));
  };

  // 美股本身的日线（按美股收盘的日线策略用）：币安的股票合约才上线几个月，回测前面用股票自己的历史。头部（更早的）每次启动只试一次
  const usHeadTried = new Set();
  const usHistory = async (ticker, from, to, load = true) => {
    if (offline) return closedBars(candles.range("us", ticker, "1D", from, to));
    const cover = candles.coverage("us", ticker, "1D");
    if (!cover?.n) await candles.ensure("us", ticker, "1D", from, to);
    else {
      if (from < cover.first - 7 * 86400 && !usHeadTried.has(ticker)) { usHeadTried.add(ticker); await candles.ensure("us", ticker, "1D", from, cover.first); }
      if (cover.last < to - 3 * 86400) await candles.ensure("us", ticker, "1D", cover.last - 86400, to);
    }
    if (!load) return candles.coverage("us", ticker, "1D")?.n ? SOME : [];
    return closedBars(candles.range("us", ticker, "1D", from, to));
  };
  // 这个标的用不用美股本身的日线：选了「按美股收盘」（barSource = stock）的日线策略 + 币安标成股票的合约（股票、ETF）。
  // 模拟盘和回测一样：信号看股票的收盘，成交、7×24 止损看合约。其余的（包括 barSource = perp 的老策略）模拟盘、回测都只用币安合约自己的 K 线
  const stockTickerOf = (rule, p) => (p.barSource === "stock" && p.execInterval === "1D" && rule?.kind === "tradfi" && rule?.underlying === "EQUITY" && rule.base ? rule.base : null);

  // ── 回测：用和模拟盘完全一样的逻辑，按策略自己的参数、标的、起始金额跑；熔断后第二天自动恢复（和模拟盘一样）
  const job = { running: false, done: 0, total: 0, error: null, strategy: null };
  // 一次回测：members 是 [{ strategy, p }]，都放进同一个账户按时间交错跑（单个策略就是只有一个成员）
  // keep = false：只把要用的 K 线补进库，不留在内存里，也不算（放进子线程之前先在主线程做这一步）
  const backtestRun = async (members, days, equity, { keep = true } = {}) => {
    const rules = await symbolRules();
    const names = Object.fromEntries(universeRows().map((row) => [row.symbol, row.name]));
    const to = now();
    const from = to - days * 86400;
    const series = [];
    const perSymbol = [];
    const stockSources = new Set();
    for (const { strategy, p } of members) {
      const step = STEP[p.execInterval];
      // 做多看大方向（donchian longRegime、strong-bar strongRegime、rsi2-dip）要先有 regimePeriod 根日线，回测开头才不会因为均线算不出来全被挡掉
      // 美股按收盘（股票本身的交易日日线）一年只有约 252 根，自然日要多拉 1.5 倍才够这么多根
      const needsRegimeWarm = (p.setup === "donchian" && p.longRegime === "trend" && p.execInterval === "1D")
        || (p.setup === "strong-bar" && p.strongRegime === "sma" && p.execInterval === "1D")
        || p.setup === "rsi2-dip";
      const regimeWarm = needsRegimeWarm ? Math.ceil((p.regimePeriod + 20) * (p.barSource === "stock" ? 1.5 : 1)) * step : 0;
      const warmup = Math.max(10 * 86400, (Math.max(p.entryN, p.baseBelowBars + p.bodyLookback) + 30) * step, regimeWarm);
      const ctxWarmup = p.setup === "donchian" ? (p.regimePeriod + 10) * 86400 : p.setup === "box-breakout" ? (Math.max(p.boxBars, p.boxExitLookback) + 30) * STEP[p.contextInterval] : warmup;
      const withContext = needsContext(p);
      for (const symbol of strategy.symbols) {
        const name = names[symbol] || symbol.replace(/USDT$/, "");
        const ticker = stockTickerOf(rules[symbol], p);
        let exec = ticker ? await usHistory(ticker, from - warmup, to, keep).catch(() => []) : [];
        // 合约上线以后：成交按收盘后北京时间 8 点合约的价格，止损按合约 7×24 的小时线检查（和模拟盘一样）
        if (ticker && exec.length) {
          stockSources.add(ticker);
          const perp = await history(symbol, "1h", from - warmup, to, keep).catch(() => []);
          if (keep) exec = withPerpExecution(exec, perp);
        }
        // 拿不到股票本身的数据就退回币安合约的历史
        if (!exec.length) exec = p.setup === "strong-bar" && !offline && keep ? closedBars(await binanceBars(symbol, p.execInterval, from - warmup, to)) : await history(symbol, p.execInterval, from - warmup, to, keep);
        const ctx = withContext ? await history(symbol, p.contextInterval, from - ctxWarmup, to, keep) : [];
        job.done += 1;
        if (!keep) continue;
        // 拿不到 K 线就明说，别悄悄算成「0 笔交易」
        if (!exec.length || (withContext && !ctx.length)) {
          perSymbol.push({ symbol, name, strategy: strategy.id, bars: exec.length, signals: 0, blocked: 0, unsized: 0, filtered: 0, error: "拿不到 K 线（网络或币安限流），这个标的没有参与回测", ...summarizeTrades([]) });
          continue;
        }
        // 预热段只用来算指标，不产生交易
        series.push({ symbol, name, strategy: strategy.id, p, bars: exec, ctxBars: ctx, rules: rules[symbol], startAfter: (exec.find((bar) => bar.start >= from)?.start ?? 1) - 1 });
      }
    }
    if (!keep) return null;
    const run = simulatePortfolio(series, members[0].p, { equity, autoResume: getMeta(db, "auto.paperAutoResume", true) !== false });
    const trades = [];
    run.lanes.forEach((lane, index) => {
      const { symbol, name, strategy, bars } = series[index];
      const own = lane.events.filter((event) => event.type === "exit").map((event) => ({ symbol, name, strategy, ...event.trade }));
      trades.push(...own);
      const blockedEvents = lane.events.filter((event) => event.type === "blocked");
      perSymbol.push({
        symbol, name, strategy, bars: bars.filter((bar) => bar.start >= from).length,
        signals: lane.events.filter((event) => event.type === "signal").length,
        blocked: blockedEvents.length,
        // 其中因为仓位规则（最小下单额 / 风险上限）做不了的
        unsized: blockedEvents.filter((event) => /止损太远|名义上限/.test(event.reason)).length,
        filtered: lane.events.filter((event) => event.type === "filtered").length,
        ...summarizeTrades(own),
      });
    });
    trades.sort((left, right) => left.exitTime - right.exitTime);
    const exits = trades.reduce((counts, trade) => ({ ...counts, [trade.exitReason]: (counts[trade.exitReason] || 0) + 1 }), {});
    const stops = trades.map((trade) => Math.abs(trade.entry - trade.stop) / trade.entry).sort((left, right) => left - right);
    return {
      at: Date.now(), days, equity, params: members[0].p,
      // 哪些股票用的是股票本身的日线（Yahoo），而不是币安合约
      stockData: [...stockSources],
      summary: { ...summarizeTrades(trades), exits, missing: perSymbol.filter((row) => row.error).length, finalEquity: run.account.equity, halts: run.halts, medianStopPct: stops.length ? stops[Math.floor(stops.length / 2)] * 100 : null },
      // 前后两半分开看：只在一半里赚钱的，多半是运气
      halves: [0, 1].map((index) => {
        const mid = from + (days / 2) * 86400;
        const items = trades.filter((trade) => (index ? trade.entryTime >= mid : trade.entryTime < mid));
        return { from: index ? mid : from, to: index ? to : mid, ...summarizeTrades(items) };
      }),
      // 组合里每个策略各贡献了多少
      byStrategy: members.map(({ strategy }) => ({ id: strategy.id, name: strategy.name, ...summarizeTrades(trades.filter((trade) => trade.strategy === strategy.id)) })),
      curve: run.curve, perSymbol, trades: trades.slice(-300),
    };
  };
  // 一次回测要装进内存多少根K（执行周期 + 看大方向的周期，含预热）：用来在开跑前判断云服务器装不装得下
  const barsNeeded = (members, days) => members.reduce((sum, { strategy, p }) => {
    const exec = Math.ceil((days * 86400) / STEP[p.execInterval]) + 300;
    const ctx = needsContext(p) ? Math.ceil((days * 86400) / STEP[p.contextInterval]) + 300 : 0;
    return sum + strategy.symbols.length * (exec + ctx);
  }, 0);
  const membersOf = (kind, id) => {
    if (kind === "group") {
      const group = getGroup(id);
      return { members: listStrategies().filter((strategy) => strategy.group === group.id).map((strategy) => ({ strategy, p: groupParams(strategy, group) })), equity: group.params.equity };
    }
    const strategy = getStrategy(id);
    const p = groupParams(strategy, strategy.group ? getGroup(strategy.group) : null);
    return { members: [{ strategy, p }], equity: p.equity };
  };
  // 算一次回测的结果（不写库）。子线程直接调这个
  const computeBacktest = async (kind, id, days) => {
    const { members, equity } = membersOf(kind, id);
    if (!members.length) return null;
    const result = await backtestRun(members, days, equity);
    if (kind !== "group") result.perSymbol.sort((left, right) => members[0].strategy.symbols.indexOf(left.symbol) - members[0].strategy.symbols.indexOf(right.symbol));
    return result;
  };
  const inWorker = (kind, id, days) => new Promise((resolve, reject) => {
    const worker = new Worker(backtestWorker.file, { workerData: { dbFile: backtestWorker.dbFile, kind, id, days }, resourceLimits: { maxOldGenerationSizeMb: backtestWorker.heapMb || 360 } });
    let settled = false;
    const done = (fn, value) => { if (!settled) { settled = true; fn(value); } };
    worker.once("message", (message) => (message?.error ? done(reject, new Error(message.error)) : done(resolve, message?.result ?? null)));
    worker.once("error", (error) => done(reject, error?.code === "ERR_WORKER_OUT_OF_MEMORY" ? new Error("这次回测太大，内存装不下：把天数缩短或者少选几个标的再试") : error));
    worker.once("exit", (code) => done(code ? reject : resolve, code ? new Error(`回测子线程意外退出（${code}）`) : null));
  });
  const runBacktest = async (kind, id, days) => {
    if (!backtestWorker) return computeBacktest(kind, id, days);
    const { members, equity } = membersOf(kind, id);
    if (!members.length) return null;
    const need = barsNeeded(members, days);
    const max = backtestWorker.maxBars || Infinity;
    if (need > max) {
      const fit = Math.max(1, Math.floor((days * max) / need));
      throw new Error(`这次回测要装约 ${Math.round(need / 10000)} 万根K 线，云服务器一次最多 ${Math.round(max / 10000)} 万根：把天数缩到 ${fit} 天以内，或者少选几个标的`);
    }
    // 缺的K 线在主线程补（走同一道币安闸门），子线程只读库
    await backtestRun(members, days, equity, { keep: false });
    return inWorker(kind, id, days);
  };
  const backtestOne = async (strategy, days) => {
    const result = await runBacktest("strategy", strategy.id, days);
    if (result) setMeta(db, `auto.backtest.${strategy.id}`, { ...result, strategy: strategy.id });
  };
  const backtestGroup = async (group, days) => {
    const { members } = membersOf("group", group.id);
    if (!members.length) return;
    const result = await runBacktest("group", group.id, days || Math.max(...members.map(({ p }) => defaultDays(p))));
    if (result) setMeta(db, `auto.backtest.group.${group.id}`, { ...result, group: group.id });
  };
  // ids 为空 = 所有在用的策略和组合按顺序跑；组合的 id 以 g 开头；days 为空 = 按各自周期的默认长度
  const backtest = async (ids = null, days = null) => {
    if (job.running) return;
    const groups = listGroups();
    const isGroup = (id) => groups.some((group) => group.id === id);
    // 找不到策略之类的错只记在这次回测上：别让它变成没人接的异常把整个服务带走
    let strategies;
    try { strategies = ids ? ids.filter((id) => !isGroup(id)).map(getStrategy) : listStrategies(); }
    catch (error) { Object.assign(job, { running: false, done: 0, total: 0, error: String(error.message || error), strategy: null }); return; }
    const groupList = ids ? groups.filter((group) => ids.includes(group.id)) : groups;
    const groupMembers = (group) => listStrategies().filter((strategy) => strategy.group === group.id);
    const total = strategies.reduce((sum, item) => sum + item.symbols.length, 0) + groupList.reduce((sum, group) => sum + groupMembers(group).reduce((n, item) => n + item.symbols.length, 0), 0);
    Object.assign(job, { running: true, done: 0, total, error: null, strategy: null });
    try {
      for (const strategy of strategies) {
        job.strategy = strategy.id;
        await backtestOne(strategy, days || defaultDays(strategy.params));
      }
      for (const group of groupList) {
        job.strategy = group.id;
        await backtestGroup(group, days);
      }
    } catch (error) {
      job.error = String(error.message || error);
    } finally {
      Object.assign(job, { running: false, strategy: null });
    }
  };
  const backtestResult = (id) => getMeta(db, `auto.backtest.${id}`, null) ?? getMeta(db, `auto.backtest.group.${id}`, null);

  const status = () => {
    seedStrategies();
    const universe = universeRows();
    const names = Object.fromEntries(universe.map((row) => [row.symbol, row.name]));
    const nameOf = (symbol) => names[symbol] || symbol.replace(/USDT$/, "");
    const groupRows = listGroups();
    const groupById = new Map(groupRows.map((group) => [group.id, group]));
    const strategies = listStrategies().map((strategy) => ({ ...strategy, params: groupParams(strategy, groupById.get(strategy.group)), account: strategy.group && groupById.get(strategy.group) ? groupById.get(strategy.group).account : strategy.account })).map((strategy) => {
      const trades = db.prepare("select symbol, data from bot_events where strategy = ? and mode = 'paper' and type = 'exit' order by time").all(strategy.id).map((row) => ({ symbol: row.symbol, name: nameOf(row.symbol), ...parseJson(row.data, {}).trade }));
      const lanes = strategy.symbols.map((symbol) => {
        const state = loadLane(strategy.id, symbol);
        return { symbol, name: nameOf(symbol), pending: state?.pending || null, position: state?.position || null, watch: state?.watch || null, mark: state?.mark || null, lastBar: state?.lastBar || null, error: lastError[`${strategy.id}:${symbol}`] || null };
      });
      const bt = getMeta(db, `auto.backtest.${strategy.id}`, null);
      const lastSignal = db.prepare("select time from bot_events where strategy = ? and mode = 'paper' and type = 'signal' order by time desc limit 1").get(strategy.id)?.time ?? null;
      return {
        ...strategy, lanes, lastSignal, sessionNow: sessionNow(strategy.params.session),
        paper: { summary: summarizeTrades(trades), trades: trades.slice(-100).reverse() },
        backtest: bt ? { at: bt.at, days: bt.days, summary: bt.summary, halves: bt.halves, stockData: bt.stockData || [] } : null,
      };
    });
    // 组合：共用的账户、成员、合起来的模拟成绩（按平仓时间排，余额是组合的余额）、最近一次回测
    const groups = groupRows.map((group) => {
      const members = strategies.filter((strategy) => strategy.group === group.id);
      const trades = members.flatMap((strategy) => db.prepare("select symbol, data from bot_events where strategy = ? and mode = 'paper' and type = 'exit'").all(strategy.id).map((row) => ({ symbol: row.symbol, strategy: strategy.id, ...parseJson(row.data, {}).trade }))).sort((a, b) => a.exitTime - b.exitTime);
      const bt = getMeta(db, `auto.backtest.group.${group.id}`, null);
      return { ...group, members: members.map((strategy) => strategy.id), paper: { summary: summarizeTrades(trades) }, backtest: bt ? { at: bt.at, days: bt.days, summary: bt.summary, halves: bt.halves, byStrategy: bt.byStrategy, stockData: bt.stockData || [] } : null };
    });
    // 删掉（收起来）的策略和组合的记录不再出现在记录里
    const events = db.prepare("select strategy, symbol, mode, type, time, data from bot_events where mode != 'backtest' and (strategy is null or strategy in (select id from bot_strategies where archived = 0) or strategy in (select 'g:' || id from bot_groups where archived = 0)) order by time desc, id desc limit 300").all()
      .map((row) => ({ ...parseJson(row.data, {}), strategy: row.strategy, symbol: row.symbol, mode: row.mode }));
    // 自选里还没加进标的库的币安合约：页面上一点就能加
    const known = new Set(universe.map((row) => row.symbol));
    const fromWatchlist = db.prepare("select symbol, name from watchlist where market = 'binance' order by added_at").all().filter((row) => !known.has(row.symbol));
    const balance = getMeta(db, "binance.equity", null);
    return {
      enabled: enabled(), strategies, groups, templates: TEMPLATES, trendRefs: TREND_REFS, trendPresets: TREND_PRESETS, reference: REFERENCE, sessions: SESSIONS, setups: SETUPS, defaults: DEFAULT_PARAMS, paperEquity: PAPER_EQUITY,
      universe, fromWatchlist, screen: getMeta(db, "auto.screen", null), events, job: { ...job }, wallet: { equity: balance?.wallet ?? null, at: balance?.at ?? null },
      autoResume: getMeta(db, "auto.paperAutoResume", true) !== false, live: false,
    };
  };

  // 打开页面时刷新一次下单规则和余额（各自有缓存，不会频繁请求）
  const refresh = async () => { await Promise.all([symbolRules(), wallet()]); await seedDefaults(); seedStrategies(); };
  return { tick, status, refresh, setEnabled, createStrategy, updateStrategy, archiveStrategy, resume, createGroup, updateGroup, archiveGroup, resumeGroup, backtest, backtestResult, computeBacktest, search, addSymbols, screen, removeFromPool };
};
