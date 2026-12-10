import { useState } from "react";
import { api, type AutoScreenRow, type AutoStatus, type AutoStrategy, type AutoUniverseItem } from "../../api";
import { PickerOption, useSearchPicker } from "../../searchPicker";
import { Panel } from "./shared";

// 标的：一张「标的 × 策略」的表——每个策略做哪些标的，在格子里勾；标的库（候选清单）所有策略共用，加和删放在最下面

const SCREEN_KIND: Record<string, string> = { EQUITY: "美股", COMMODITY: "商品", KR_EQUITY: "韩股", HK_EQUITY: "港股", CN_EQUITY: "A股", FX: "外汇", PREMARKET: "上市前" };
type Props = { data: AutoStatus; onChange: (next: AutoStatus) => void; onError: (message: string) => void };

function Matrix({ data, rows, onChange, onError }: Props & { rows: AutoUniverseItem[] }) {
  const run = (work: Promise<AutoStatus>) => work.then(onChange).catch((error) => onError(error instanceof Error ? error.message : "操作失败"));
  const toggle = (strategy: AutoStrategy, symbol: string) => {
    const on = strategy.symbols.includes(symbol);
    void run(api.autoUpdate(strategy.id, { symbols: on ? strategy.symbols.filter((item) => item !== symbol) : [...strategy.symbols, symbol] }));
  };
  const remove = (item: AutoUniverseItem) => {
    const users = data.strategies.filter((strategy) => strategy.symbols.includes(item.symbol));
    if (users.length && !window.confirm(`${item.name} 正在被 ${users.map((strategy) => `「${strategy.name}」`).join("、")} 使用，移出标的库后这些策略都不再做它。确定？`)) return;
    void run(api.autoPoolRemove(item.symbol));
  };
  return (
    <div className="table-wrap">
      <table className="table symbol-matrix">
        <thead>
          <tr>
            <th>标的</th><th>类别</th><th title="交易所最小下单额">最小下单</th>
            {data.strategies.map((strategy) => <th key={strategy.id} className="strategy-col" title={strategy.name}>{strategy.name}<small>{strategy.symbols.length} 个</small></th>)}
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((item) => {
            const tags = [item.isDefault ? "默认" : "", item.source === "watchlist" ? "自选" : ""].filter(Boolean).join(" · ");
            const used = data.strategies.some((strategy) => strategy.symbols.includes(item.symbol));
            return (
              <tr key={item.symbol} className={used ? "" : "is-off"}>
                <td><b>{item.name}</b>{tags && <small className="tag-line">{tags}</small>}</td>
                <td title={item.note && item.note !== "默认列表" ? item.note : undefined}>{item.kind || "—"}</td>
                <td>{item.minNotional != null ? `${item.minNotional}U` : "—"}</td>
                {data.strategies.map((strategy) => {
                  const on = strategy.symbols.includes(item.symbol);
                  const lane = strategy.lanes.find((entry) => entry.symbol === item.symbol);
                  return (
                    <td key={strategy.id} className="cell-toggle">
                      <label className={`cell-check ${on ? "is-on" : ""}`} title={`${strategy.name}：${on ? "在做，点一下不做" : "不做，点一下开始做"}`}>
                        <input type="checkbox" checked={on} onChange={() => toggle(strategy, item.symbol)} />
                        {lane?.position ? <em className="badge is-holding">持仓</em> : lane?.pending ? <em className="badge">挂单</em> : null}
                      </label>
                    </td>
                  );
                })}
                <td><button className="link quiet-link small-link" onClick={() => remove(item)}>移出</button></td>
              </tr>
            );
          })}
          {!rows.length && <tr><td colSpan={4 + data.strategies.length} className="muted">这一类里没有标的。</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

// 往标的库里加：搜代码 / 名称，或者从自选里一点就加
function Search({ fromWatchlist, onAdd }: { fromWatchlist: { symbol: string; name: string }[]; onAdd: (symbols: string[]) => void }) {
  // Enter 直接加，↓ ↑ 选；代码（含不带 USDT 的写法）或名称完全对上的排在默认选中
  const picker = useSearchPicker<{ symbol: string; name: string; kind: string }>({
    search: api.autoSearch,
    onPick: (item) => onAdd([item.symbol]),
    exact: (item, q) => [item.symbol, item.symbol.replace(/USDT$/, ""), item.name].some((text) => text.toUpperCase() === q.toUpperCase()),
  });
  return (
    <div className="add-symbols">
      <div className="search">
        <input {...picker.inputProps} placeholder="搜代码或名称，比如 AAPL、XAU、SOL，Enter 加进去" />
        {picker.results.length > 0 && (
          <div className="search-results" ref={picker.listRef}>
            {picker.results.map((item, index) => (
              <PickerOption key={item.symbol} active={index === picker.active} onHover={() => picker.setActive(index)} onChoose={() => picker.choose(item)}>
                <b>{item.name}</b><small>{item.symbol} · {item.kind}</small>
              </PickerOption>
            ))}
          </div>
        )}
      </div>
      {fromWatchlist.length > 0 && (
        <div className="chip-line">
          <span className="muted">自选里还没加的：</span>
          {fromWatchlist.map((item) => <button key={item.symbol} className="link small-link" onClick={() => onAdd([item.symbol])}>{item.name}</button>)}
        </div>
      )}
    </div>
  );
}

// 按成交额筛选非加密合约（近 7 天日均过 1 亿 U）
function Screen({ listed, onAdd }: { listed: Set<string>; onAdd: (symbols: string[]) => void }) {
  const [rows, setRows] = useState<AutoScreenRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const load = async () => {
    setLoading(true);
    setError("");
    try { setRows((await api.autoScreen()).rows); } catch (reason) { setError(reason instanceof Error ? reason.message : "筛选失败"); } finally { setLoading(false); }
  };
  const missing = (rows || []).filter((row) => !listed.has(row.symbol));
  return (
    <div className="pool-screen">
      <div className="actions">
        <button className="ghost" onClick={() => void load()} disabled={loading}>{loading ? "筛选中…" : "按成交额筛选非加密合约"}</button>
        {rows && missing.length > 0 && <button onClick={() => onAdd(missing.map((row) => row.symbol))}>把没加的 {missing.length} 个都加进来</button>}
        {error && <span className="warn-text">{error}</span>}
      </div>
      {rows && (
        <div className="sizing-list">
          {rows.map((row) => (
            <span key={row.symbol} className={listed.has(row.symbol) ? "" : "is-off"}>
              <b>{row.name}</b> {SCREEN_KIND[row.kind] || row.kind} · 日均 {(row.avg7d / 1e8).toFixed(1)} 亿 · 上线 {row.listedDays} 天{listed.has(row.symbol) ? " · 已在标的库" : ""}
              {!listed.has(row.symbol) && <button className="link small-link" onClick={() => onAdd([row.symbol])}>加入</button>}
            </span>
          ))}
          {!rows.length && <span>没有近 7 天日均成交额过 1 亿 U 的非加密合约</span>}
        </div>
      )}
    </div>
  );
}

export function SymbolsTab({ data, onChange, onError }: Props) {
  const [kind, setKind] = useState("all");
  const add = (symbols: string[]) => void api.autoListAdd(symbols).then(onChange).catch((error) => onError(error instanceof Error ? error.message : "操作失败"));
  const kinds = [...new Set(data.universe.map((item) => item.kind || "其他"))];
  const rows = kind === "all" ? data.universe : data.universe.filter((item) => (item.kind || "其他") === kind);
  return (
    <div className="auto-tab">
      <Panel title="标的 × 策略" hint={`标的库里 ${data.universe.length} 个，所有策略共用；每个策略做哪些，在它那一列里勾。有持仓的不能取消，等它平仓`}>
        {kinds.length > 1 && (
          <div className="segmented filter-row">
            <button className={kind === "all" ? "active" : ""} onClick={() => setKind("all")}>全部 {data.universe.length}</button>
            {kinds.map((item) => <button key={item} className={kind === item ? "active" : ""} onClick={() => setKind(item)}>{item} {data.universe.filter((entry) => (entry.kind || "其他") === item).length}</button>)}
          </div>
        )}
        <Matrix data={data} rows={rows} onChange={onChange} onError={onError} />
        <p className="note">山寨币插针多，止损容易被扫：趋势策略默认只做 ETH。新勾上的标的从现在开始看，不会把过去的行情补算成交易。</p>
      </Panel>

      <Panel title="加标的" hint="任何在币安能交易的 USDT 永续合约都行；加进标的库后，在上面的表里勾给要做它的策略">
        <Search fromWatchlist={data.fromWatchlist} onAdd={add} />
        <Screen listed={new Set(data.universe.map((item) => item.symbol))} onAdd={add} />
      </Panel>
    </div>
  );
}
