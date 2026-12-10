import { useEffect, useMemo, useState } from "react";
import { api, type Round } from "../api";
import { navigate, useApp } from "../App";
import { dateTime, duration, marketLabel, pct, tone, yuan } from "../format";

export function TradesPage({ params }: { params: URLSearchParams }) {
  const { filters, taxonomy, refreshKey } = useApp();
  const tag = params.get("tag") || "";
  const [reviewed, setReviewed] = useState("");
  const [symbol, setSymbol] = useState("");
  const [rows, setRows] = useState<Round[] | null>(null);
  useEffect(() => {
    setRows(null);
    api.rounds({ days: filters.days === "all" ? undefined : filters.days, market: filters.market, tag: tag || undefined, reviewed: reviewed || undefined }).then(setRows).catch(() => setRows([]));
  }, [filters, tag, reviewed, refreshKey]);
  const visible = useMemo(() => (rows || []).filter((round) => !symbol || round.name.toUpperCase().includes(symbol.toUpperCase()) || round.symbol.includes(symbol.toUpperCase())), [rows, symbol]);
  const total = visible.reduce((sum, round) => sum + round.netCny, 0);
  const tagLabel = (id: string) => taxonomy?.tags.find((item) => item.id === id);

  return (
    <div className="trades">
      <div className="toolbar">
        <div className="segmented small" role="group" aria-label="复盘视图">
          <button onClick={() => navigate("review")}>待复盘</button>
          <button onClick={() => navigate("review", { scope: "all" })}>全部</button>
          <button className="active">表格</button>
        </div>
        <select value={tag} onChange={(event) => navigate("review", event.target.value ? { view: "table", tag: event.target.value } : { view: "table" })}>
          <option value="">全部标签</option>
          {taxonomy?.categories.map((category) => (
            <optgroup key={category.id} label={category.label}>
              {taxonomy.tags.filter((item) => item.category === category.id).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </optgroup>
          ))}
        </select>
        <select value={reviewed} onChange={(event) => setReviewed(event.target.value)}>
          <option value="">复盘状态：全部</option>
          <option value="no">未复盘</option>
          <option value="yes">已复盘</option>
        </select>
        <input value={symbol} placeholder="筛选标的" onChange={(event) => setSymbol(event.target.value)} />
        <span className="muted">{visible.length} 笔 · 合计 <b className={tone(total)}>{yuan(total)}</b></span>
      </div>
      <div className="table-wrap">
        <table className="table trades-table">
          <thead><tr><th>开仓</th><th>标的</th><th>方向</th><th>持仓</th><th>净盈亏</th><th>涨跌</th><th>浮亏 / 浮盈</th><th>标签</th><th>复盘</th></tr></thead>
          <tbody>
            {visible.map((round) => (
              <tr key={round.id} className="clickable" onClick={() => navigate("review", { id: round.id })}>
                <td>{dateTime(round.entryTime)}</td>
                <td><b>{round.name}</b> <small className="muted">{marketLabel(round.market)}</small></td>
                <td className={round.direction === "SHORT" ? "down" : "up"}>{round.direction === "SHORT" ? "空" : "多"}</td>
                <td>{duration(round.holdingMs)}</td>
                <td className={tone(round.netCny)}>{yuan(round.netCny, 2)}</td>
                <td className={tone(round.movePct)}>{pct(round.movePct, 2, true)}</td>
                <td>{round.analysis?.excursion ? <><span className="down">−{pct(round.analysis.excursion.maePct, 1)}</span> / <span className="up">+{pct(round.analysis.excursion.mfePct, 1)}</span></> : <span className="muted">—</span>}</td>
                <td className="tag-cell">{round.tags.map((id) => { const item = tagLabel(id); return <span key={id} className={`tag-mini ${item?.polarity === "good" ? "is-good" : ""}`}>{item?.label || id}</span>; })}</td>
                <td>{round.review?.reviewedAt ? <span className="done">✓</span> : <span className="muted">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows && !visible.length && <div className="empty small">没有符合条件的交易</div>}
        {!rows && <div className="empty small">加载中…</div>}
      </div>
    </div>
  );
}
