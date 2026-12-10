import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api, type Filters, type Status, type Taxonomy } from "./api";
import { ago } from "./format";
import { OverviewPage } from "./pages/Overview";
import { ReviewPage } from "./pages/Review";
import { TradesPage } from "./pages/Trades";
import { MarketPage } from "./pages/Market";
import { DataPage } from "./pages/Data";
import { PlaybookPage } from "./pages/Playbook";
import { AutoPage } from "./pages/auto/AutoPage";

type Page = "overview" | "review" | "playbook" | "market" | "auto" | "data";
type Route = { page: Page; params: URLSearchParams };
// 两个工作台：「我的交易」是自己的实盘（总览、复盘、守则、看盘），「自动策略」是模拟盘和回测，各管各的
type Desk = "mine" | "auto";
const DESKS: { id: Desk; label: string; home: Page }[] = [
  { id: "mine", label: "我的交易", home: "overview" },
  { id: "auto", label: "自动策略", home: "auto" },
];
// 「我的交易」顶上的页面；「数据」不占位置，从右上角的同步状态进
const PAGES: { id: Page; label: string }[] = [
  { id: "overview", label: "总览" },
  { id: "review", label: "复盘" },
  { id: "playbook", label: "守则" },
  { id: "market", label: "看盘" },
];
const KNOWN: Page[] = ["overview", "review", "playbook", "market", "auto", "data"];
const deskOf = (page: Page): Desk => (page === "auto" ? "auto" : "mine");

// 标志：棋盘一角上一白一金两颗子（与桌面图标同一张图）
export const Mark = () => (
  <svg viewBox="0 0 64 64" aria-hidden="true">
    <rect width="64" height="64" rx="14" fill="#14120f" />
    <path d="M6 23H58M6 41H58M23 6V58M41 6V58" stroke="#d4a24c" strokeOpacity=".38" strokeWidth="1.6" />
    <circle cx="41" cy="23" r="8.2" fill="#ece5d6" />
    <circle cx="23" cy="41" r="8.2" fill="#d4a24c" />
  </svg>
);

// 路由放在地址栏的 # 后面：刷新、前进后退都能回到原来的页面和筛选
const parseRoute = (): Route => {
  const [page, query] = window.location.hash.replace(/^#\/?/, "").split("?");
  const params = new URLSearchParams(query || "");
  // 旧链接照样能打开：「规律」并进了「守则」页的第二个标签，「交易」并进了「复盘」页的表格
  if (page === "patterns") return { page: "playbook", params: new URLSearchParams("tab=patterns") };
  if (page === "trades") { params.set("view", "table"); return { page: "review", params }; }
  return { page: KNOWN.includes(page as Page) ? (page as Page) : "overview", params };
};
export const navigate = (page: Page, params: Record<string, string> = {}) => {
  const query = new URLSearchParams(params).toString();
  window.location.hash = `/${page}${query ? `?${query}` : ""}`;
};

// 切工作台时回到上次在那边看的页面：按工作台记住地址栏的 #
const LAST_KEY = "td-desk-last";
const readLast = (): Partial<Record<Desk, string>> => {
  try { return JSON.parse(localStorage.getItem(LAST_KEY) || "{}"); } catch { return {}; }
};

type AppContextValue = { taxonomy: Taxonomy | null; filters: Filters; setFilters: (filters: Filters) => void; refreshKey: number; refresh: () => void };
const AppContext = createContext<AppContextValue>({ taxonomy: null, filters: { days: "30", market: "all" }, setFilters: () => {}, refreshKey: 0, refresh: () => {} });
export const useApp = () => useContext(AppContext);

const savedFilters = (): Filters => {
  try { return { days: "30", market: "all", ...JSON.parse(localStorage.getItem("td-filters") || "{}") }; } catch { return { days: "30", market: "all" }; }
};

export function App() {
  const [route, setRoute] = useState(parseRoute);
  const [taxonomy, setTaxonomy] = useState<Taxonomy | null>(null);
  const [filters, setFiltersState] = useState<Filters>(savedFilters);
  const [status, setStatus] = useState<Status | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = useCallback(() => setRefreshKey((value) => value + 1), []);
  const setFilters = (next: Filters) => {
    setFiltersState(next);
    try { localStorage.setItem("td-filters", JSON.stringify(next)); } catch { /* 存不了就算了 */ }
  };

  useEffect(() => {
    const onHash = () => setRoute(parseRoute());
    window.addEventListener("hashchange", onHash);
    api.taxonomy().then(setTaxonomy).catch(() => {});
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    try { localStorage.setItem(LAST_KEY, JSON.stringify({ ...readLast(), [deskOf(route.page)]: window.location.hash })); } catch { /* 记不住就回首页 */ }
  }, [route]);
  // 同步状态：后台每 5 分钟同步一次币安，这里每 30 秒看一眼；同步或分析刚完成就刷新页面数据
  useEffect(() => {
    let previous = "";
    const load = () => api.status().then((next) => {
      const signature = `${next.binance.last?.at}|${next.counts.rounds}|${next.counts.analyzed}`;
      if (previous && signature !== previous) refresh();
      previous = signature;
      setStatus(next);
    }).catch(() => {});
    load();
    const timer = window.setInterval(load, 30_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const syncing = status?.binance.syncing || status?.analysis.running;
  const page = route.page;
  const desk = deskOf(page);
  // 点当前工作台回它的首页；点另一个回到上次在那边看的页面
  const switchDesk = (next: Desk) => {
    const last = next === desk ? "" : readLast()[next];
    if (last) window.location.hash = last;
    else navigate(DESKS.find((item) => item.id === next)?.home || "overview");
  };
  const table = page === "review" && route.params.get("view") === "table";
  const showFilters = page === "overview" || page === "playbook" || table;
  return (
    <AppContext.Provider value={{ taxonomy, filters, setFilters, refreshKey, refresh }}>
      <div className="shell">
        <header className="topbar">
          <a className="brand" href="#/overview"><Mark /><b>棋谱</b></a>
          <div className="segmented desks" role="group" aria-label="工作台">
            {DESKS.map((item) => <button key={item.id} className={desk === item.id ? "active" : ""} onClick={() => switchDesk(item.id)}>{item.label}</button>)}
          </div>
          <nav>
            {desk === "mine" && PAGES.map((item) => <button key={item.id} className={page === item.id ? "active" : ""} onClick={() => navigate(item.id)}>{item.label}</button>)}
          </nav>
          {showFilters && (
            <div className="filters">
              <div className="segmented" role="group" aria-label="时间范围">
                {[["7", "7 天"], ["30", "30 天"], ["90", "90 天"], ["all", "全部"]].map(([value, label]) => (
                  <button key={value} className={filters.days === value ? "active" : ""} onClick={() => setFilters({ ...filters, days: value })}>{label}</button>
                ))}
              </div>
              <div className="segmented" role="group" aria-label="市场">
                {[["all", "全部"], ["cn", "A股"], ["binance", "币安"], ["gate", "Gate"]].map(([value, label]) => (
                  <button key={value} className={filters.market === value ? "active" : ""} onClick={() => setFilters({ ...filters, market: value })}>{label}</button>
                ))}
              </div>
            </div>
          )}
          <button className={`sync ${status?.binance.error ? "is-error" : ""}`} onClick={() => navigate("data")} title={status?.binance.error || "数据状态"}>
            <i className={syncing ? "is-busy" : ""} />
            <span>{!status ? "读取中" : status.binance.syncing ? "同步中" : status.analysis.running ? `分析 ${status.analysis.done}/${status.analysis.total}` : status.binance.blockedUntil ? "币安限流中" : status.binance.error ? "同步失败" : status.binance.configured ? `${ago(status.binance.last?.at)}同步` : "币安未配置"}</span>
          </button>
        </header>
        <main className={`page page-${page}`}>
          {page === "overview" && <OverviewPage />}
          {page === "review" && (table ? <TradesPage params={route.params} /> : <ReviewPage params={route.params} />)}
          {page === "playbook" && <PlaybookPage params={route.params} />}
          {page === "auto" && <AutoPage params={route.params} />}
          {page === "market" && <MarketPage />}
          {page === "data" && <DataPage status={status} onChanged={refresh} />}
        </main>
      </div>
    </AppContext.Provider>
  );
}
