// 前端与本地服务之间的类型和请求。
export type Flag = { tag: string; evidence: string };
export type Review = { dismissed: string[]; tags: string[]; rules: number[]; setup: string | null; note: string | null; reviewedAt: number | null };
// 经验库里的一条规则：你自己的交易原则
export type Rule = { id: number; text: string; why: string; keywords: string[]; position: number; archived: boolean; createdAt: number };
type Group = { count: number; net: number; avg: number | null };
export type RuleStat = Rule & Group & { previousCount: number | null; last: number | null; roundIds: string[]; quotes: { roundId: string; name: string; direction: string; entryTime: number; netCny: number; note: string }[] };
export type Playbook = { reviewed: number; total: number; previousReviewed: number; right: Group & { win: Group; loss: Group }; wrong: Group & { win: Group; loss: Group }; rules: RuleStat[] };
export type Excursion = { maePct: number; mfePct: number; capture: number | null; bars: number; coarse: boolean };
export type Context = { ema20: number; atr: number; trend: "up" | "down" | "flat"; distanceAtr: number; dayPosition: number };
export type Analysis = { excursion: Excursion | null; execInterval: string | null; context: Context | null; contextInterval: string | null };
// parts：这一笔由几笔原始成交合并而来（同一次下单吃了几档价格）
export type Fill = { id: string; time: number; side: "BUY" | "SELL"; positionSide: "LONG" | "SHORT"; price: number; qty: number; fee: number; rebate: number; feeEstimated: boolean; parts?: number };
export type Round = {
  id: string;
  market: "cn" | "binance" | "gate";
  symbol: string;
  name: string;
  currency: "CNY" | "USDT";
  direction: "LONG" | "SHORT";
  entryTime: number;
  exitTime: number;
  holdingMs: number;
  entryPrice: number;
  exitPrice: number;
  qty: number;
  entryNotional: number;
  gross: number;
  fees: number;
  rebates: number;
  funding: number;
  liquidationFee: number;
  net: number;
  netCny: number;
  movePct: number;
  feeEstimated: boolean;
  liquidated: boolean;
  averagedDown: number;
  fillCount: number;
  analysis: Analysis | null;
  flags: Flag[];
  review: Review | null;
  tags: string[];
  tagSource: "auto" | "reviewed";
};
export type RoundDetail = Round & { fills: Fill[]; baseline: Record<string, number | null> | null };
export type Summary = {
  count: number; net: number; winRate: number | null; avgWin: number; avgLoss: number; payoff: number | null;
  expectancy: number | null; profitFactor: number | null; maxDrawdown: number; fees: number; avgHoldingMs: number | null;
};
export type Cost = { tag: string; label: string; category: string; polarity: "mistake" | "good"; count: number; unconfirmed: number; net: number; avg: number; winRate: number; lossShare: number; expectancyWithout: number | null; expectancyAll: number | null };
export type Slice = { title: string; rows: (Summary & { label: string })[]; finding: { worst: string; best: string } | null };
export type Overview = { summary: Summary; equity: { day: string; net: number; total: number }[]; costs: Cost[]; reviewed: number; fx: number };
export type Patterns = { count: number; minSample: number; slices: Slice[] };
export type Position = { market: "cn" | "binance" | "gate"; symbol: string; name: string; direction: "LONG" | "SHORT"; since: number; position: number; averagePrice: number };
export type Tag = { id: string; label: string; category: string; polarity: "mistake" | "good"; auto: boolean; hint: string };
export type Taxonomy = { categories: { id: string; label: string }[]; tags: Tag[]; setups: { id: string; label: string }[] };
export type Bar = { start: number; end: number; open: number; high: number; low: number; close: number; volume: number };
// Gate 合约只读查询
export type GateAccount = { id: string; name: string; savedAt?: number };
export type GateSync = { running: boolean; last: { at: number; byAccount: Record<string, number>; added: { trades: number; incomes: number } } | null; error: string | null; unmatchedRebate: number };
export type GateStatus = { accounts: GateAccount[]; pending?: GateAccount[]; sync?: GateSync; saved?: { id: string; spot: boolean; account: { currency?: string; total?: string } } };
export type GateFillRow = { id: string; time: number; contract: string; orderId: string; text: string; size: number; closeSize: number; action: string; role: string; price: number; multiplier: number | null; notional: number | null; fee: number; pointFee: number; feeRate: number | null };
type GateRole = { count: number; notional: number; fee: number; pointFee: number; rate: number | null };
export type GateFills = {
  from: number; to: number; rows: GateFillRow[];
  totals: { count: number; notional: number; fee: number; pointFee: number; byRole: { taker: GateRole; maker: GateRole } };
  rates: { contract: Record<string, { taker: number; maker: number; multiplier: number } | null>; user: Record<string, { taker: number; maker: number }> | { error: string }; wallet: unknown };
  book: { totals: Record<string, { count: number; change: number }>; entries: { time: number; type: string; change: number; contract: string; text: string }[] } | { error: string };
  spot: { account: unknown; book: { time: number; type: string; change: number; balance: number; text: string }[] | { error: string } };
  closes: { time: number; contract: string; side: string; pnl: number; pnlPnl: number; pnlFee: number; pnlFund: number; maxSize: number; longPrice: number; shortPrice: number; firstOpen: number }[] | { error: string };
};
export type Status = {
  binance: { configured: boolean; canSaveKey?: boolean; keySource: string | null; syncing: boolean; last: { at: number; addedTrades: number; addedIncome: number; symbols: string[] } | null; error: string | null; blockedUntil: number | null };
  counts: Record<string, number>;
  analysis: { running: boolean; done: number; total: number };
  fx: { rate: number; at: number; source: string };
};
// 半自动交易（目前只有模拟盘）：好几个策略同时跑，每个策略一组固定参数 + 自己的标的 + 自己的模拟账户
export type AutoParams = Record<string, number | string>;
export type AutoHalt = { time: number; drawdown: number };
export type AutoSummary = { count: number; winRate: number | null; avgR: number | null; totalR: number; maxDrawdownR: number; avgWinR: number | null; avgLossR: number | null; breakevenWinRate: number | null; pnl: number; fees: number; maxDrawdownU: number; maxLossU: number; maxLossPct: number; maxDrawdownPct: number | null; finalEquity?: number; halts?: AutoHalt[]; medianStopPct?: number | null; exits?: Record<string, number>; missing?: number };
export type AutoSetup = { id: string; label: string; ready: boolean; summary: string };
// exits：分批出场时每一部分（推动后反转：第一目标出一半，剩下的另外走）
export type AutoTrade = { symbol: string; name?: string; direction: "LONG" | "SHORT"; entry: number; stop: number; target: number | null; mmTarget?: number; trigger?: number; signalTime?: number; qty?: number; pnl?: number; fees?: number; funding?: number; equityAfter?: number; entryTime: number; exit: number; exitTime: number; exitReason: string; r: number; reasons: string[]; exits?: { qty: number; price: number; time: number; reason: string }[] };
export type AutoOrder = { direction: "LONG" | "SHORT"; trigger: number; stop: number; target: number | null; expiresAt: number; reasons: string[] };
export type AutoPosition = { direction: "LONG" | "SHORT"; entry: number; stop: number; target: number | null; qty?: number; entryTime: number; reasons: string[] };
export type AutoScreenRow = { symbol: string; name: string; kind: string; avg7d: number; listedDays: number };
// 模拟账户（每个策略一份，这个策略的所有标的共用）：余额、最高点、当天 / 本周亏损、熔断
export type AutoAccount = { equity: number; start?: number; peak: number; day: string | null; dayLossPct: number; tradesToday: number; week: string | null; weekLossPct: number; cooldownUntil: number; halted: AutoHalt | null; pending: number; openRiskPct: number };
export type AutoEvent = { strategy?: string | null; symbol: string; mode: string; type: string; time: number; reason?: string; direction?: string; trigger?: number; entry?: number; exit?: number; stop?: number; target?: number | null; r?: number; reasons?: string[]; previous?: string; on?: boolean; auto?: boolean; market?: boolean; price?: number; qty?: number; partial?: number };
export type AutoBacktest = { at: number; strategy?: string; group?: string; stockData?: string[]; byStrategy?: (AutoSummary & { id: string; name: string })[]; days: number; equity: number; params: AutoParams; summary: AutoSummary; perSymbol: (AutoSummary & { symbol: string; name: string; bars: number; signals: number; blocked: number; unsized: number; filtered: number; error?: string })[]; trades: AutoTrade[]; halves?: (AutoSummary & { from: number; to: number })[] };
export type AutoTemplate = { id: string; label: string; summary: string; params: AutoParams };
export type AutoSession = { id: string; label: string; summary: string };
export type AutoTrendRef = { id: string; label: string; summary: string; params: AutoParams };
export type AutoPreset = { id: string; label: string; summary: string; params: AutoParams };
export type AutoReferenceCell = [number, number | null, boolean];
export type AutoReference = { measuredAt: string; note: string; us: Record<string, Record<string, AutoReferenceCell>>; "24x7": Record<string, Record<string, AutoReferenceCell>> };
// 某个策略在某个标的上：挂单、持仓、处理到哪根
export type AutoLane = { symbol: string; name: string; pending: AutoOrder | null; position: AutoPosition | null; lastBar: number | null; error: string | null };
export type AutoStrategy = {
  id: string; name: string; enabled: boolean; params: AutoParams; symbols: string[];
  origin: { kind?: "reversal" | "trend" | "push"; template?: string; trendRef?: string; preset?: string; from?: string };
  account: AutoAccount; createdAt: number; lanes: AutoLane[]; lastSignal: number | null; sessionNow: { open: boolean; next: number | null };
  paper: { summary: AutoSummary; trades: AutoTrade[] };
  backtest: { at: number; days: number; summary: AutoSummary; halves?: (AutoSummary & { from: number; to: number })[]; stockData?: string[] } | null;
  // 属于哪个组合（共用余额）；为空就是自己一份账户
  group: string | null;
};
// 组合账户：几个策略共用一份模拟余额和护栏
export type AutoGroup = {
  id: string; name: string; enabled: boolean; params: AutoParams; account: AutoAccount; createdAt: number; members: string[];
  paper: { summary: AutoSummary };
  backtest: { at: number; days: number; summary: AutoSummary; halves?: (AutoSummary & { from: number; to: number })[]; byStrategy?: (AutoSummary & { id: string; name: string })[]; stockData?: string[] } | null;
};
// 标的库：所有策略共用的候选清单。source：watchlist = 你的自选；pool = 为自动交易加进来的
export type AutoUniverseItem = { symbol: string; name: string; kind?: string; note?: string; source: "watchlist" | "pool"; isDefault?: boolean; minNotional: number | null };
export type AutoStatus = {
  // 这份数据是哪台机器上的引擎：cloud = 云服务器本身（就不再显示「云端」页）
  host?: "cloud" | "local";
  enabled: boolean; strategies: AutoStrategy[]; groups: AutoGroup[]; templates: AutoTemplate[]; trendRefs: AutoTrendRef[]; trendPresets: AutoPreset[]; reference: AutoReference; sessions: AutoSession[]; setups: AutoSetup[]; defaults: AutoParams; paperEquity: number;
  universe: AutoUniverseItem[]; fromWatchlist: { symbol: string; name: string }[]; screen: { at: number; minAvg: number; rows: AutoScreenRow[] } | null; events: AutoEvent[];
  job: { running: boolean; done: number; total: number; error: string | null; strategy: string | null }; wallet: { equity: number | null; at: number | null }; autoResume: boolean; live: boolean;
};
// 新建策略：按预设建（趋势突破 / 二次突破反转），或者复制一个已有的、在它的参数上改
// 标注：某个策略某一夜的信号（先盖住结果）和你的「会做 / 不会做」
// 标注时看大级别：截到信号那一刻的 1 小时 / 日线 / 周线
export type AutoCreate = { from?: string; kind?: "reversal" | "trend" | "push"; preset?: string; template?: string; trendRef?: string; session?: string; flatten?: boolean; name?: string; params?: AutoParams; symbols?: string[] };
export type WatchItem = { market: "cn" | "binance" | "gate"; symbol: string; name: string };
// K 线回放练习：平掉的一笔练习单（r 为空 = 没设止损）和总成绩

const request = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(path, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers || {}) } });
  const body = await response.json();
  if (!response.ok) throw new Error(body?.error || `请求失败 ${response.status}`);
  return body as T;
};
const query = (params: Record<string, string | number | undefined | null>) => {
  const entries = Object.entries(params).filter(([, value]) => value != null && value !== "" && value !== "all").map(([key, value]) => [key, String(value)]);
  return entries.length ? `?${new URLSearchParams(entries)}` : "";
};

export type Filters = { days: string; market: string };
export const filterQuery = (filters: Filters) => ({ days: filters.days === "all" ? undefined : filters.days, market: filters.market });

export const api = {
  taxonomy: () => request<Taxonomy>("/api/taxonomy"),
  overview: (filters: Filters) => request<Overview>(`/api/overview${query(filterQuery(filters))}`),
  patterns: (filters: Filters) => request<Patterns>(`/api/patterns${query(filterQuery(filters))}`),
  positions: () => request<Position[]>("/api/positions"),
  playbook: (filters: Filters) => request<Playbook>(`/api/playbook${query(filterQuery(filters))}`),
  rules: () => request<Rule[]>("/api/rules"),
  auto: () => request<AutoStatus>("/api/auto"),
  autoEnabled: (on: boolean) => request<AutoStatus>("/api/auto/enabled", { method: "PUT", body: JSON.stringify({ on }) }),
  autoCreate: (body: AutoCreate) => request<{ id: string; status: AutoStatus }>("/api/auto/strategies", { method: "POST", body: JSON.stringify(body) }),
  autoUpdate: (id: string, patch: { name?: string; enabled?: boolean; symbols?: string[] }) => request<AutoStatus>(`/api/auto/strategies/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(patch) }),
  autoDelete: (id: string) => request<AutoStatus>(`/api/auto/strategies/${encodeURIComponent(id)}`, { method: "DELETE" }),
  autoResume: (id: string) => request<AutoStatus>(`/api/auto/strategies/${encodeURIComponent(id)}/resume`, { method: "POST" }),
  autoGroupUpdate: (id: string, patch: { name?: string; enabled?: boolean }) => request<AutoStatus>(`/api/auto/groups/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(patch) }),
  autoGroupResume: (id: string) => request<AutoStatus>(`/api/auto/groups/${encodeURIComponent(id)}/resume`, { method: "POST" }),
  // 回测：id = 某个策略，或者 "all" 全部按顺序跑；days 不填按各自周期的默认长度
  autoBacktest: (id: string, days?: number) => request<AutoStatus["job"]>("/api/auto/backtest", { method: "POST", body: JSON.stringify({ id, days }) }),
  autoBacktestResult: (id: string) => request<AutoBacktest | null>(`/api/auto/strategies/${encodeURIComponent(id)}/backtest`),
  autoChart: (symbol: string, interval: string, from: number, to: number) => request<{ bars: Bar[] }>(`/api/auto/chart${query({ symbol, interval, from, to })}`),
  autoSearch: (q: string) => request<{ symbol: string; name: string; kind: string }[]>(`/api/auto/search${query({ q })}`),
  autoListAdd: (symbols: string[]) => request<AutoStatus>("/api/auto/list", { method: "POST", body: JSON.stringify({ symbols }) }),
  autoScreen: (force = false) => request<{ at: number; rows: AutoScreenRow[] }>(`/api/auto/screen${force ? "?force=1" : ""}`),
  autoPoolRemove: (symbol: string) => request<AutoStatus>(`/api/auto/pool/${encodeURIComponent(symbol)}`, { method: "DELETE" }),
  addRule: (rule: Partial<Rule>) => request<Rule>("/api/rules", { method: "POST", body: JSON.stringify(rule) }),
  updateRule: (id: number, rule: Partial<Rule>) => request<Rule>(`/api/rules/${id}`, { method: "PUT", body: JSON.stringify(rule) }),
  rounds: (params: Record<string, string | number | undefined>) => request<Round[]>(`/api/rounds${query(params)}`),
  round: (id: string) => request<RoundDetail>(`/api/rounds/${encodeURIComponent(id)}`),
  roundCandles: (id: string, interval?: string) => request<{ interval: string; bars: Bar[]; fills: Fill[] }>(`/api/rounds/${encodeURIComponent(id)}/candles${query({ interval })}`),
  saveReview: (id: string, review: Partial<Review>) => request<RoundDetail>(`/api/rounds/${encodeURIComponent(id)}/review`, { method: "PUT", body: JSON.stringify(review) }),
  candles: (market: string, symbol: string, interval: string) => request<{ bars: Bar[]; fills: Fill[] }>(`/api/candles${query({ market, symbol, interval })}`),
  search: (q: string) => request<WatchItem[]>(`/api/search${query({ q })}`),
  quotes: (items: WatchItem[]) => request<Record<string, { price: number; percent: number }>>(`/api/quotes${query({ items: items.map((item) => `${item.market}:${item.symbol}`).join(",") })}`),
  watchlist: () => request<WatchItem[]>("/api/watchlist"),
  addWatch: (item: WatchItem) => request<WatchItem[]>("/api/watchlist", { method: "POST", body: JSON.stringify(item) }),
  removeWatch: (item: WatchItem) => request<WatchItem[]>(`/api/watchlist/${item.market}/${encodeURIComponent(item.symbol)}`, { method: "DELETE" }),
  status: () => request<Status>("/api/status"),
  gate: () => request<GateStatus>("/api/gate"),
  gateSave: (body: { id?: string; name?: string; key: string; secret: string }) => request<GateStatus>("/api/gate/key", { method: "PUT", body: JSON.stringify(body) }),
  gateSync: () => request<GateStatus>("/api/sync/gate", { method: "POST" }),
  gateRemove: (id: string) => request<GateStatus>(`/api/gate/key/${encodeURIComponent(id)}`, { method: "DELETE" }),
  gateFills: (account: string, from: number, to: number) => request<GateFills>(`/api/gate/fills${query({ account, from, to })}`),
  syncBinance: () => request<unknown>("/api/sync/binance", { method: "POST" }),
  binanceSaveKey: (body: { apiKey: string; apiSecret: string }) => request<{ ok: boolean }>("/api/binance/key", { method: "PUT", body: JSON.stringify(body) }),
  binanceRemoveKey: () => request<{ ok: boolean }>("/api/binance/key", { method: "DELETE" }),
  importGalaxy: (files: { name: string; text: string }[]) => request<{ name: string; type: string; addedTrades?: number; addedSettlement?: number }[]>("/api/import/galaxy", { method: "POST", body: JSON.stringify({ files }) }),
};
