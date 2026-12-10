import { useEffect, useState } from "react";
import { api, type Patterns, type Slice } from "../api";
import { useApp } from "../App";
import { pct, tone, yuan } from "../format";

// 规律：把交易按不同角度分组，比较每组「平均每笔」赚亏。
// 只有每组样本够多时才写一句结论；样本少的组画淡，只作参考。

function Dimension({ slice, minSample }: { slice: Slice; minSample: number }) {
  const scale = Math.max(1, ...slice.rows.map((row) => Math.abs(row.expectancy ?? 0)));
  const rowOf = (label: string) => slice.rows.find((row) => row.label === label);
  const worst = slice.finding ? rowOf(slice.finding.worst) : null;
  const best = slice.finding ? rowOf(slice.finding.best) : null;
  return (
    <section className="dimension">
      <h2>{slice.title}</h2>
      {worst && best
        ? <p className="finding">「{worst.label}」平均每笔 <b className={tone(worst.expectancy)}>{yuan(worst.expectancy, 1)}</b>，「{best.label}」平均每笔 <b className={tone(best.expectancy)}>{yuan(best.expectancy, 1)}</b>。</p>
        : <p className="finding quiet">还看不出明显差别。</p>}
      <div className="bars">
        {slice.rows.map((row) => {
          const value = row.expectancy ?? 0;
          const width = (Math.abs(value) / scale) * 50;
          return (
            <div key={row.label} className={`bar-row ${row.count < minSample ? "is-thin" : ""}`} title={`${row.count} 笔 · 胜率 ${pct((row.winRate ?? 0) * 100, 0)} · 合计 ${yuan(row.net)}`}>
              <span className="bar-label">{row.label}</span>
              <span className="bar-track">
                <i className={value >= 0 ? "is-up" : "is-down"} style={value >= 0 ? { left: "50%", width: `${width}%` } : { right: "50%", width: `${width}%` }} />
              </span>
              <span className={`bar-value ${tone(value)}`}>{yuan(value, 1)}</span>
              <span className="bar-count">{row.count} 笔</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// embedded：嵌在「守则」页的「数据里的规律」标签下，不再单独显示页面标题
export function PatternsPage({ embedded = false }: { embedded?: boolean }) {
  const { filters, refreshKey } = useApp();
  const [data, setData] = useState<Patterns | null>(null);
  useEffect(() => { api.patterns(filters).then(setData).catch(() => setData(null)); }, [filters, refreshKey]);
  if (!data) return <div className="empty">正在分组…</div>;
  if (!data.count) return <div className="empty">所选范围内没有已平仓的交易。</div>;
  return (
    <div className={embedded ? "" : "patterns"}>
      {embedded
        ? <p className="lead">同样是你，在不同情况下的表现可能差很多。每一行是一组交易的平均每笔赚亏；少于 {data.minSample} 笔的组颜色变淡，只作参考。</p>
        : <header className="page-head"><h1>规律</h1><p>同样是你，在不同情况下的表现可能差很多。下面每一行是一组交易的平均每笔赚亏；少于 {data.minSample} 笔的组颜色变淡，只作参考。</p></header>}
      <div className="dimensions">
        {data.slices.map((slice) => <Dimension key={slice.title} slice={slice} minSample={data.minSample} />)}
      </div>
    </div>
  );
}
