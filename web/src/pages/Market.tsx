import { useEffect, useState } from "react";
import { api, type Bar, type Fill, type Position, type WatchItem } from "../api";
import { CandleChart } from "../components/Chart";
import { marketLabel, pct, price, tone } from "../format";
import { PickerOption, useSearchPicker } from "../searchPicker";

const INTERVALS = ["1m", "5m", "15m", "1h", "1D", "1W"];

export function MarketPage() {
  const [watchlist, setWatchlist] = useState<WatchItem[]>([]);
  const [quotes, setQuotes] = useState<Record<string, { price: number; percent: number }>>({});
  const [current, setCurrent] = useState<WatchItem | null>(null);
  const [interval, setInterval] = useState(() => localStorage.getItem("td-market-interval") || "15m");
  const [data, setData] = useState<{ bars: Bar[]; fills: Fill[] } | null>(null);
  const [error, setError] = useState("");
  const [positions, setPositions] = useState<Position[]>([]);
  const [listFailed, setListFailed] = useState(false);

  useEffect(() => {
    // 有持仓时默认先看持仓
    // 两个列表互不拖累：任何一个取失败，另一个照常显示
    Promise.allSettled([api.watchlist(), api.positions()]).then(([watch, held]) => {
      const items = watch.status === "fulfilled" ? watch.value : [];
      const open = held.status === "fulfilled" ? held.value : [];
      setWatchlist(items);
      setPositions(open);
      setListFailed(watch.status === "rejected");
      setCurrent((value) => value || (open[0] ? { market: open[0].market, symbol: open[0].symbol, name: open[0].name } : items[0]) || null);
    });
  }, []);
  useEffect(() => {
    const items = [...watchlist, ...positions.filter((item) => !watchlist.some((watch) => watch.market === item.market && watch.symbol === item.symbol))];
    if (!items.length) return;
    const load = () => api.quotes(items).then(setQuotes).catch(() => {});
    load();
    const timer = window.setInterval(load, 10_000);
    return () => window.clearInterval(timer);
  }, [watchlist, positions]);
  useEffect(() => {
    if (!current) return;
    let active = true;
    const load = () => api.candles(current.market, current.symbol, interval)
      .then((next) => { if (active) { setData(next); setError(""); } })
      .catch((reason) => { if (active) setError(reason.message); });
    setData(null);
    load();
    const timer = window.setInterval(load, current.market === "binance" ? 15_000 : 10_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [current, interval]);
  // 搜索：Enter 直接进，↓ ↑ 选；代码（含不带 USDT 的写法）或名称完全对上的排在默认选中
  const picker = useSearchPicker<WatchItem>({
    search: api.search,
    onPick: setCurrent,
    exact: (item, q) => [item.symbol, item.symbol.replace(/USDT$/, ""), item.name].some((text) => text.toUpperCase() === q.toUpperCase()),
  });

  const key = (item: WatchItem) => `${item.market}:${item.symbol}`;
  const watched = current && watchlist.some((item) => key(item) === key(current));
  const changeInterval = (value: string) => { setInterval(value); try { localStorage.setItem("td-market-interval", value); } catch { /* 无所谓 */ } };
  const quote = current ? quotes[key(current)] : null;

  return (
    <div className="market">
      <aside className="watchlist">
        <div className="search">
          <input {...picker.inputProps} placeholder="搜索代码 / 名称 / BTC，Enter 进入" />
          {picker.results.length > 0 && (
            <div className="search-results" ref={picker.listRef}>
              {picker.results.map((item, index) => (
                <PickerOption key={key(item)} active={index === picker.active} onHover={() => picker.setActive(index)} onChoose={() => picker.choose(item)}>
                  <b>{item.name}</b><small>{item.symbol} · {marketLabel(item.market)}</small>
                </PickerOption>
              ))}
            </div>
          )}
        </div>
        <div className="watch-items">
          {positions.length > 0 && <p className="watch-section">持仓中</p>}
          {positions.map((item) => {
            const itemQuote = quotes[key(item)];
            const floating = itemQuote ? ((itemQuote.price - item.averagePrice) / item.averagePrice) * 100 * (item.direction === "SHORT" ? -1 : 1) : null;
            return (
              <button key={`open:${key(item)}:${item.direction}`} className={`watch-item ${current && key(current) === key(item) ? "active" : ""}`} onClick={() => setCurrent({ market: item.market, symbol: item.symbol, name: item.name })}>
                <span><b>{item.name}</b><small>{item.direction === "SHORT" ? "空" : "多"} {item.position} @ {price(item.averagePrice)}</small></span>
                <span className="watch-quote"><b>{itemQuote ? price(itemQuote.price) : "—"}</b><small className={tone(floating)}>{floating == null ? "" : `浮动 ${pct(floating, 2, true)}`}</small></span>
              </button>
            );
          })}
          {positions.length > 0 && watchlist.length > 0 && <p className="watch-section">自选</p>}
          {watchlist.map((item) => {
            const itemQuote = quotes[key(item)];
            return (
              <button key={key(item)} className={`watch-item ${current && key(current) === key(item) ? "active" : ""}`} onClick={() => setCurrent(item)}>
                <span><b>{item.name}</b><small>{item.symbol}</small></span>
                <span className="watch-quote"><b>{itemQuote ? price(itemQuote.price) : "—"}</b><small className={tone(itemQuote?.percent)}>{itemQuote ? pct(itemQuote.percent, 2, true) : ""}</small></span>
              </button>
            );
          })}
          {!watchlist.length && <div className="empty small">{listFailed ? "自选列表读取失败，刷新一下试试" : "搜索标的后点「加自选」"}</div>}
        </div>
      </aside>
      <section className="market-main">
        {current && (
          <div className="chart-toolbar">
            <b>{current.name}</b><span className="chip">{marketLabel(current.market)}</span><span className="muted">{current.symbol}</span>
            {quote && <span className={`big-price ${tone(quote.percent)}`}>{price(quote.price)} <small>{pct(quote.percent, 2, true)}</small></span>}
            <button className="link" onClick={() => (watched ? api.removeWatch(current) : api.addWatch(current)).then(setWatchlist)}>{watched ? "移出自选" : "加自选"}</button>
            <div className="segmented small right">{INTERVALS.map((value) => <button key={value} className={interval === value ? "active" : ""} onClick={() => changeInterval(value)}>{value}</button>)}</div>
          </div>
        )}
        {current && data && data.bars.length > 0 && <CandleChart bars={data.bars} fills={data.fills} viewKey={`${key(current)}:${interval}`} />}
        {error && !data && <div className="empty">行情暂时取不到：{error}</div>}
        {!current && <div className="empty">左侧选一个标的</div>}
        {current && !data && !error && <div className="empty">加载行情…</div>}
        <p className="hint">图上的箭头是你在这个标的上的实际成交。</p>
      </section>
    </div>
  );
}
