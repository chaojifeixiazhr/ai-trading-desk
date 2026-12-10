import { useEffect, useMemo, useState } from "react";
import { api, type AutoTrade, type Bar, type Fill } from "../api";
import { dateTime, fullDateTime, price, tone } from "../format";
import { CandleChart, type PriceLine } from "./Chart";

// 逐笔看回测：点一笔，把它画在 K 线上（信号K 前后一段），标出进场、离场、止损、等距目标和当时的理由。
// 用来判断「程序认出来的，是不是我说的那种机会」。

const STEP: Record<string, number> = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 14400, "1D": 86400 };
const r = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(2)}R`;

export function Replay({ trades, interval }: { trades: AutoTrade[]; interval: string }) {
  const [filter, setFilter] = useState<"all" | "win" | "loss" | "big">("all");
  const [picked, setPicked] = useState<AutoTrade | null>(null);
  const [bars, setBars] = useState<Bar[] | null>(null);
  const [error, setError] = useState("");
  // 跨年的回测（趋势策略看 5 年）：时间带上年份
  const multiYear = useMemo(() => new Set(trades.map((trade) => new Date((trade.entryTime + 8 * 3600) * 1000).getUTCFullYear())).size > 1, [trades]);
  const when = (seconds: number) => (multiYear ? fullDateTime(seconds * 1000).slice(2, 16) : dateTime(seconds * 1000));
  const list = useMemo(() => {
    const sorted = [...trades].sort((left, right) => right.entryTime - left.entryTime);
    if (filter === "win") return sorted.filter((trade) => trade.r > 0);
    if (filter === "loss") return sorted.filter((trade) => trade.r <= 0);
    if (filter === "big") return [...trades].sort((left, right) => Math.abs(right.r) - Math.abs(left.r)).slice(0, 30);
    return sorted;
  }, [trades, filter]);

  useEffect(() => {
    if (!picked) return;
    const step = STEP[interval] || 300;
    const start = (picked.signalTime ?? picked.entryTime) - 80 * step;
    const end = picked.exitTime + 30 * step;
    setBars(null);
    setError("");
    api.autoChart(picked.symbol, interval, start, end).then((data) => setBars(data.bars)).catch((reason) => setError(reason.message));
  }, [picked, interval]);

  const fills = useMemo<Fill[]>(() => {
    if (!picked) return [];
    const long = picked.direction === "LONG";
    const fill = (id: string, time: number, buy: boolean, at: number, qty = picked.qty ?? 0): Fill => ({ id, time: time * 1000 - 1000, side: buy ? "BUY" : "SELL", positionSide: picked.direction, price: at, qty, fee: 0, rebate: 0, feeEstimated: false });
    // 分批出场：每一部分各画一个离场点
    const exits = picked.exits?.length ? picked.exits.map((part, index) => fill(`exit-${index}`, part.time, !long, part.price, part.qty)) : [fill("exit", picked.exitTime, !long, picked.exit)];
    return [fill("entry", picked.entryTime, long, picked.entry), ...exits];
  }, [picked]);
  const lines = useMemo<PriceLine[]>(() => {
    if (!picked) return [];
    const out: PriceLine[] = [{ price: picked.stop, color: "#8f877a", title: "止损", dashed: true }];
    if (picked.mmTarget != null) out.push({ price: picked.mmTarget, color: "#d4a24c", title: "等距目标", dashed: true });
    if (picked.exits?.length && picked.target != null) out.push({ price: picked.target, color: "#d4a24c", title: "第一目标", dashed: true });
    return out;
  }, [picked]);
  const focus = useMemo(() => (picked ? { from: picked.signalTime ?? picked.entryTime, to: picked.exitTime } : null), [picked]);

  return (
    <div className="replay">
      <div className="replay-head">
        <h3>逐笔看</h3>
        <div className="segmented small">
          {([["all", "全部"], ["win", "赚的"], ["loss", "亏的"], ["big", "盈亏最大的"]] as const).map(([value, label]) => <button key={value} className={filter === value ? "active" : ""} onClick={() => setFilter(value)}>{label}</button>)}
        </div>
        <small>最近 {trades.length} 笔。点一笔，看程序认出来的是不是你说的那种机会</small>
      </div>
      {picked && (
        <div className="replay-chart">
          <div className="replay-title">
            <b>{picked.name || picked.symbol.replace(/USDT$/, "")}</b>
            <span className={picked.direction === "SHORT" ? "down" : "up"}>{picked.direction === "SHORT" ? "做空" : "做多"}</span>
            <span>{when(picked.entryTime)} 进 {price(picked.entry)} → {when(picked.exitTime)} {picked.exitReason} {price(picked.exit)}</span>
            <b className={tone(picked.r)}>{r(picked.r)}</b>
            <button className="link quiet-link" onClick={() => setPicked(null)}>收起</button>
          </div>
          {bars && bars.length > 0 && <CandleChart bars={bars} fills={fills} priceLines={lines} focus={focus} height={360} viewKey={`${picked.symbol}:${picked.entryTime}`} legend />}
          {!bars && !error && <div className="empty small">加载 K 线…</div>}
          {error && <div className="empty small">K 线取不到：{error}</div>}
          {picked.reasons?.length > 0 && <ol className="auto-rules replay-reasons">{picked.reasons.map((line) => <li key={line}>{line}</li>)}</ol>}
        </div>
      )}
      <div className="replay-list">
        {list.map((trade) => (
          <button key={`${trade.symbol}:${trade.entryTime}`} className={`replay-row ${picked === trade ? "active" : ""}`} onClick={() => setPicked(trade)}>
            <span>{when(trade.entryTime)}</span>
            <b>{trade.name || trade.symbol.replace(/USDT$/, "")}</b>
            <span className={trade.direction === "SHORT" ? "down" : "up"}>{trade.direction === "SHORT" ? "空" : "多"}</span>
            <span className="muted">{trade.exitReason}</span>
            <em className={tone(trade.r)}>{r(trade.r)}</em>
          </button>
        ))}
      </div>
    </div>
  );
}
