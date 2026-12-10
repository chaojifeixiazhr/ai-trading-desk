import { useCallback, useEffect, useRef, useState } from "react";
import { api, type AutoStatus } from "../../api";
import { useApp } from "../../App";
import { OverviewTab } from "./OverviewTab";
import { StrategyTab } from "./StrategyTab";
import { SymbolsTab } from "./SymbolsTab";
import { BacktestTab } from "./BacktestTab";
import { LogTab } from "./LogTab";
import { go } from "./shared";

// 自动：好几个策略同时跑模拟盘，互相对照。概览是首页（总开关、各策略的成绩对比、手里的单、最近动态）；
// 策略、标的、回测、记录各占一页。现在只有模拟盘——按实时 K 线走策略、记录进出场，不下真单；回测和模拟盘是同一套规则。

const TABS = [
  { id: "overview", label: "概览" },
  { id: "strategy", label: "策略" },
  { id: "symbols", label: "标的" },
  { id: "backtest", label: "回测" },
  { id: "log", label: "记录" },
];

export function AutoPage({ params }: { params: URLSearchParams }) {
  const { refreshKey } = useApp();
  const [data, setData] = useState<AutoStatus | null>(null);
  const [message, setMessage] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const tab = TABS.find((item) => item.id === params.get("tab"))?.id || "overview";
  const selected = params.get("s") || "";
  const load = useCallback(() => api.auto().then(setData).catch((error) => setMessage(error instanceof Error ? error.message : "加载失败")), []);
  useEffect(() => { void load(); }, [load, refreshKey]);
  // 回测进行中 1.5 秒刷一次；有策略在跑时 20 秒刷一次（hooks 都要放在提前 return 之前）
  const running = Boolean(data?.job.running);
  const live = Boolean(data?.enabled && data.strategies.some((item) => item.enabled));
  useEffect(() => {
    if (!running && !live) return;
    const timer = window.setInterval(() => void load(), running ? 1500 : 20_000);
    return () => window.clearInterval(timer);
  }, [running, live, load]);
  // 换子页：清掉上一页的提示，回到顶上
  useEffect(() => {
    setMessage("");
    root.current?.closest("main")?.scrollTo({ top: 0 });
  }, [tab]);

  if (!data) return <div className="empty">{message || "加载中…"}</div>;
  // 没选或者选的策略不在了：用第一个
  const isGroup = data.groups.some((item) => item.id === selected);
  const current = selected === "new" || selected === "all" || isGroup || data.strategies.some((item) => item.id === selected) ? selected : data.strategies[0]?.id || "new";
  const pick = (id: string) => go(tab, id);
  const props = { data, onChange: setData, onError: setMessage };
  return (
    <div className="auto" ref={root}>
      <header className="page-head">
        <h1>自动</h1>
        <span className="mode-badge">模拟盘 · 不会下真单{data.host === "cloud" ? " · 跑在云服务器上" : ""}</span>
        <nav className="segmented subnav">
          {TABS.map((item) => (
            <button key={item.id} className={tab === item.id ? "active" : ""} onClick={() => go(item.id, item.id === "symbols" || item.id === "overview" ? undefined : current === "new" ? undefined : current)}>
              {item.label}{item.id === "backtest" && data.job.running ? ` ${data.job.done}/${data.job.total}` : ""}
            </button>
          ))}
        </nav>
      </header>
      {message && <p className="page-message">{message}<button className="link small-link" onClick={() => setMessage("")}>知道了</button></p>}
      {tab === "overview" && <OverviewTab {...props} />}
      {tab === "strategy" && <StrategyTab {...props} selected={isGroup ? data.strategies.find((item) => item.group === current)?.id || "new" : current} onPick={pick} />}
      {tab === "symbols" && <SymbolsTab {...props} />}
      {tab === "backtest" && <BacktestTab {...props} selected={current === "new" || current === "all" ? data.strategies[0]?.id || "" : current} onPick={pick} />}
      {tab === "log" && <LogTab data={data} selected={selected ? current : "all"} onPick={pick} />}
    </div>
  );
}
