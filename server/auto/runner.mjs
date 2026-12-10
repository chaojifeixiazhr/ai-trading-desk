// 云端入口：只跑引擎，不带页面、复盘、币安 Key，也不下真单（现在的引擎里根本没有下单代码）。
// 只依赖这几个文件和 Node 自带的 SQLite：db.mjs、market/candles.mjs、market/binance-gate.mjs、auto/{engine,strategy,session,context}.mjs。
// 每 20 秒走一轮引擎；每分钟把成绩写一份 status.json，本地棋谱用 SSH 把这个文件拉回去看。服务器上不开端口。
//   QIPU_DATA=/opt/qipu/data node --max-old-space-size=128 server/auto/runner.mjs
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getMeta, openDatabase, setMeta } from "../db.mjs";
import { binanceBlockedUntil } from "../market/binance-gate.mjs";
import { createCandleStore } from "../market/candles.mjs";
import { LIST_VERSION, STRATEGIES_VERSION, createAutoTrader } from "./engine.mjs";

const DATA = process.env.QIPU_DATA || path.resolve("runner-data");
const COMMIT = process.env.QIPU_COMMIT || null;
const TICK_MS = 20_000;
const STATUS_MS = 60_000;
const MAJORS = ["BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT", "XRPUSDT"];
// 云上跑哪些策略。key 定了就不改：参数要换就加一条新的，老的留着当对照
export const CLOUD_STRATEGIES = [
  { key: "box-16d", preset: "box-breakout", name: "16 天突破 · 5 个主流币", summary: "碰到前 16 天（96 根 4 小时K）最高价外约 0.1% 就买，止损在前 6 小时最低价外，1R 保本，4 小时反向大K外挂离场单", reference: "2020 年起：每笔 +0.34R，胜率约 34%，每周约 2.2 笔，平均拿 39 小时", symbols: MAJORS, params: { equity: 1000 } },
  { key: "strong-1d", preset: "strong-bar-1d", name: "日线放量大K · 5 个主流币", summary: "日线涨幅 ≥ 平时 2 倍、量 ≥ 2 倍、收在最高 30% 以内就收盘买，收盘跌破这根日线最低价走，最多拿 20 天", reference: "2020 年起：每笔 +1.46R，每年约 18 笔，平均拿 17 天，止损平均约 12%", symbols: MAJORS, params: { equity: 1000 } },
];

// 11-14 重构：三条过了研究验收的规则放进一个组合账户（1000U；每笔风险 0.5%；当天亏损 + 手里单子都打止损合计不超过 5%）。
// 建好这个组合的时候，把上面那两条收起来（记录保留）。参数和本地的组合 gmwf7x7qojua 一样，研究和验收见 qipu-research/rebuild-plan-1114.md
const STOCKS23 = ["SNDKUSDT", "MUUSDT", "NVDAUSDT", "TSLAUSDT", "QQQUSDT", "SOXLUSDT", "MSTRUSDT", "SNXXUSDT", "KORUUSDT", "SPCXUSDT", "NBISUSDT", "AAPLUSDT", "AMZNUSDT", "METAUSDT", "GOOGLUSDT", "AMDUSDT", "AVGOUSDT", "PLTRUSDT", "COINUSDT", "INTCUSDT", "SPYUSDT", "HOODUSDT", "TSMUSDT"];
const STOCKS30 = [...STOCKS23, "SOXSUSDT", "SKHYUSDT", "TQQQUSDT", "EWYUSDT", "MUUUSDT", "DRAMUSDT", "CRCLUSDT"];
export const CLOUD_GROUP = {
  key: "rebuild-1114",
  name: "重构 · 多空组合（1000U）",
  params: { equity: 1000, dailyLossPct: 5, weeklyLossPct: 12.5, maxDrawdownPct: 25, maxTradesPerDay: 20, cooldownMinutes: 0 },
  replaces: ["box-16d", "strong-1d"],
  members: [
    { key: "crypto-1d", kind: "trend", preset: "trend-long", name: "A · 加密主流币日线做多（大方向向上）", symbols: MAJORS,
      summary: "日线收盘突破前 55 天最高价就买，止损 2 倍 ATR，收盘跌破前 20 天最低价走；只在大方向向上时做（收在 200 日均线上、50 日均线比 10 天前高）",
      reference: "研究：2020–2023 每笔 +6.0R，2024 年起（没用来定参数）+1.1R；应用里 5 年回测 45 笔、每笔 +1.8R",
      params: { execInterval: "1D", atrPeriod: 14, longRegime: "trend", riskPct: 0.5, rebate: 0.18 } },
    { key: "stocks-1d", kind: "trend", preset: "trend-long", name: "B · 美股日线做多（按美股收盘）", symbols: STOCKS23,
      summary: "股票收盘突破前 55 个交易日最高价，收盘后北京时间 8 点在合约上买；收盘跌破止损线（2 倍 ATR）或前 20 天最低价走，另挂 4 倍 ATR 保命止损；大方向向上才做",
      reference: "研究（股票本身 2015 起）：样本内每笔 +0.96R、样本外 +0.61R；应用里 5 年回测 146 笔、每笔 +0.69R",
      params: { execInterval: "1D", atrPeriod: 14, longRegime: "trend", stopMode: "close", hardStopAtr: 4, barSource: "stock", riskPct: 0.5, feeTakerTradfi: 0.00036, feeMakerTradfi: 0, rebate: 0.18 } },
    { key: "push-short", kind: "push", name: "C · 美股 5 分钟顺势做空", symbols: STOCKS30,
      summary: "美股正式时段，推动后反转里和左边 2 小时强趋势同向的空单（先涨一段反弹、再砸下来），2R 先出一半、1R 保本，收盘全平",
      reference: "研究：30 只合起来 59 笔、胜率 64%、每笔 +0.43R（样本内 +0.32R、样本外 +0.52R），单子还少",
      params: { sigRoomR: 2, trailAtR: 2, trendHours: 2, trendStrong: 4, trendFilter: "withOnly", pushSide: "short", wtBody: 1, strongExitMult: 1.5, slipMarket: 0.0002, slipStop: 0.0005, riskPct: 0.5, feeMaker: 0.00018, feeTakerTradfi: 0.00036, feeMakerTradfi: 0, rebate: 0.18 } },
  ],
};

// 11-27 从本地搬上来的单独策略（不进组合账户，自己 1000U）。和组合里的 C 进场一样，只是出场不同：1R 全走，不保本、不跟踪、没有反向大K离场。
// 参数和本地 smwgjmbknyer 逐项一样；上云跑稳后本地那条收起来
const S1_EXITS = { t1R: 1, t1Part: 1, beAtR: 0, trailAtR: 0, strongExitMult: 0 };
const SOLO_GUARDS = { equity: 1000, dailyLossPct: 5, weeklyLossPct: 12.5, maxDrawdownPct: 25, maxTradesPerDay: 20, cooldownMinutes: 0 };
export const CLOUD_SOLO = [
  { key: "push-short-1r", kind: "push", name: "S1 · 美股 5 分钟顺势空 scalp（1R 全走）", symbols: STOCKS30,
    summary: "和 C 同样的进场（美股正式时段、跟左边 2 小时强趋势同向的空单），出场改成到 1R 全平，不保本、不跟踪，收盘全平",
    reference: "11-14 起在本地模拟盘跑了约两周，和 C 的成交逐笔对得上；11-27 搬到云端，本地那条收起来",
    params: { ...CLOUD_GROUP.members.find((item) => item.key === "push-short").params, ...S1_EXITS, ...SOLO_GUARDS } },
];

const log = (...items) => console.log(new Date().toISOString(), ...items);

// 建好账户和策略。引擎第一次跑会自己放默认标的、建一堆老策略，云上不要，所以先把这两步标成做过了。
// 现在只建新组合；原来那两条要是建过，建组合时收起来（记录保留）
export const seedRunner = (db, auto) => {
  setMeta(db, "auto.listVersion", LIST_VERSION);
  setMeta(db, "auto.strategiesVersion", STRATEGIES_VERSION);
  const add = db.prepare("insert or ignore into bot_universe (symbol, name, kind, note, added_at) values (?, ?, ?, ?, ?)");
  for (const symbol of new Set(CLOUD_GROUP.members.flatMap((item) => item.symbols))) add.run(symbol, symbol.replace(/USDT$/, ""), MAJORS.includes(symbol) ? "加密" : "美股", "云端", Date.now());
  const seeded = getMeta(db, "runner.seeded", {});
  if (!seeded[CLOUD_GROUP.key]) {
    for (const key of CLOUD_GROUP.replaces) {
      if (!seeded[key]) continue;
      try { auto.archiveStrategy(seeded[key]); log("收起旧策略", key, seeded[key]); } catch (error) { log("旧策略收不起来", key, String(error?.message || error)); }
    }
    const members = CLOUD_GROUP.members.map(({ kind, preset, name, symbols, params }) => ({ kind, preset, name, symbols, params }));
    const groupId = auto.createGroup({ name: CLOUD_GROUP.name, params: CLOUD_GROUP.params, members });
    const rows = db.prepare("select id, name from bot_strategies where group_id = ?").all(groupId);
    seeded[CLOUD_GROUP.key] = groupId;
    for (const item of CLOUD_GROUP.members) seeded[item.key] = rows.find((row) => row.name === item.name)?.id || null;
    setMeta(db, "runner.seeded", seeded);
    log("建好组合", CLOUD_GROUP.name, groupId);
  }
  for (const item of CLOUD_SOLO) {
    if (seeded[item.key]) continue;
    seeded[item.key] = auto.createStrategy({ kind: item.kind, name: item.name, symbols: item.symbols, params: item.params });
    setMeta(db, "runner.seeded", seeded);
    log("建好单独策略", item.name, seeded[item.key]);
  }
  return seeded;
};

// 给本地看的那一份。成交全带上（本地不存库，服务器没了也还有最后一份），事件只带最近的
export const buildStatus = (db, auto, { startedAt, lastTick, seeded, memory = process.memoryUsage() }) => {
  const data = auto.status();
  const keyOf = Object.fromEntries(Object.entries(seeded).filter(([, id]) => id).map(([key, id]) => [id, key]));
  const configOf = Object.fromEntries([...CLOUD_STRATEGIES, ...CLOUD_GROUP.members, ...CLOUD_SOLO].map((item) => [item.key, item]));
  const exits = db.prepare("select symbol, data from bot_events where strategy = ? and mode = 'paper' and type = 'exit' order by time, id");
  const strategies = data.strategies.map((item) => ({
    id: item.id,
    key: keyOf[item.id] || null,
    name: item.name,
    summary: configOf[keyOf[item.id]]?.summary || "",
    reference: configOf[keyOf[item.id]]?.reference || "",
    enabled: item.enabled,
    createdAt: item.createdAt,
    setup: item.params.setup,
    execInterval: item.params.execInterval,
    contextInterval: item.params.contextInterval,
    riskPct: item.params.riskPct,
    equity: item.params.equity,
    account: item.account,
    lastSignal: item.lastSignal,
    stats: item.paper.summary,
    lanes: item.lanes,
    trades: exits.all(item.id).map((row) => {
      const trade = JSON.parse(row.data).trade;
      return { symbol: row.symbol, entryTime: trade.entryTime, exitTime: trade.exitTime, entry: trade.entry, stop: trade.stop, exit: trade.exit, qty: trade.qty, r: trade.r, pnl: trade.pnl, fees: trade.fees, slippage: trade.slippage, funding: trade.funding, exitReason: trade.exitReason, equityAfter: trade.equityAfter };
    }),
  }));
  const names = Object.fromEntries(strategies.map((item) => [item.id, item.name]));
  return {
    version: 1,
    at: Date.now(),
    commit: COMMIT,
    startedAt,
    lastTick,
    enabled: data.enabled,
    blockedUntil: binanceBlockedUntil() || null,
    memoryMB: { rss: Math.round(memory.rss / 1048576), heap: Math.round(memory.heapUsed / 1048576) },
    strategies,
    // 组合账户：几条策略共用一份余额，成员各自的成绩在 strategies 里
    groups: (data.groups || []).map((group) => ({ id: group.id, key: keyOf[group.id] || null, name: group.name, equity: group.params?.equity ?? null, account: group.account, members: group.members, stats: group.paper?.summary || null })),
    events: data.events.slice(0, 200).map((event) => ({ ...event, strategyName: names[event.strategy] || null })),
  };
};

const main = () => {
  mkdirSync(DATA, { recursive: true });
  const db = openDatabase(path.join(DATA, "runner.db"));
  const auto = createAutoTrader(db, createCandleStore(db), { account: null });
  const seeded = seedRunner(db, auto);
  const startedAt = Date.now();
  const statusFile = path.join(DATA, "status.json");
  const lastTick = { at: null, ms: null, error: null };
  const writeStatus = () => {
    const tmp = `${statusFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(buildStatus(db, auto, { startedAt, lastTick, seeded })));
    renameSync(tmp, statusFile); // 换名是原子的：本地不会读到写了一半的文件
  };
  // 同一时间只跑一轮；上一轮没跑完，这次就跳过（退出时要等的就是这一轮）
  let running = null;
  let stopping = false;
  const tick = () => {
    if (stopping) return running || Promise.resolve();
    running ||= (async () => {
      const began = Date.now();
      try {
        await auto.tick();
        lastTick.error = null;
      } catch (error) {
        lastTick.error = String(error?.message || error);
        log("这一轮出错", lastTick.error);
      }
      lastTick.at = Date.now();
      lastTick.ms = Date.now() - began;
      running = null;
    })();
    return running;
  };
  const report = () => { try { writeStatus(); } catch (error) { log("写状态失败", String(error?.message || error)); } };
  void tick().then(report);
  const timers = [setInterval(() => void tick(), TICK_MS), setInterval(report, STATUS_MS)];
  log(`引擎已启动，数据在 ${DATA}，${COMMIT ? `版本 ${COMMIT}` : "版本未标注"}`);
  const quit = async (signal) => {
    if (stopping) return;
    stopping = true;
    log("收到", signal, "，等这一轮跑完再退出");
    timers.forEach(clearInterval);
    setTimeout(() => { log("等太久，强制退出"); process.exit(1); }, 60_000).unref();
    await running;
    report();
    db.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void quit("SIGTERM"));
  process.on("SIGINT", () => void quit("SIGINT"));
};

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(/[\\/]/).pop())) main();
