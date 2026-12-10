import { useEffect, useState } from "react";
import { api, type AutoBacktest, type AutoStatus, type AutoStrategy, type AutoSummary } from "../../api";
import { dateTime, pct, tone } from "../../format";
import { Replay } from "../../components/Replay";
import { Panel, STEP, Stat, StrategyPicker, Verdict, annualized, r, span, usd, type WithSlippage } from "./shared";

// 回测：每个策略按自己的参数、标的、起始金额，用历史 K 线逐根走一遍——和模拟盘是同一套代码

type Props = { data: AutoStatus; onChange: (next: AutoStatus) => void; onError: (message: string) => void };
const fail = (onError: (message: string) => void) => (error: unknown) => onError(error instanceof Error ? error.message : "回测失败");
// 周期越长，要看的时间越长才有足够的笔数
const dayOptions = (interval: string) => ((STEP[interval] || 300) >= 14400 ? [365, 730, 1825] : (STEP[interval] || 300) >= 3600 ? [180, 365, 730] : [90, 180, 365]);


// 前后两半分开看：两半都赚，才说明不是运气
function Halves({ halves }: { halves: (AutoSummary & { from: number; to: number })[] }) {
  const day = (seconds: number) => new Date((seconds + 8 * 3600) * 1000).toISOString().slice(0, 10);
  return (
    <div className="halves">
      {halves.map((item, index) => (
        <div key={index}>
          <span>{index ? "后半段" : "前半段"}（{day(item.from)} — {day(item.to)}）</span>
          <b className={tone(item.avgR)}>{r(item.avgR)}</b>
          <small>{item.count} 笔 · 胜率 {pct((item.winRate ?? 0) * 100, 0)} · {usd(item.pnl)}</small>
        </div>
      ))}
    </div>
  );
}

// 各策略、各组合最近一次回测放一张表里比
function Compare({ data, onChange, onError, onPick }: Props & { onPick: (id: string) => void }) {
  const runAll = () => api.autoBacktest("all").then(() => api.auto()).then(onChange).catch(fail(onError));
  const rows = [
    ...data.groups.map((group) => ({ id: group.id, name: `组合 · ${group.name}`, bt: group.backtest, equity: Number(group.params.equity), isGroup: true })),
    ...data.strategies.map((item) => ({ id: item.id, name: item.name, bt: item.backtest, equity: Number(item.params.equity), isGroup: false })),
  ];
  return (
    <Panel title="各策略的回测" hint="每个策略按自己的参数、标的、起始金额跑；组合是几个策略共用一份余额一起跑。5 分钟的默认看半年，4 小时、日线的看 5 年。熔断后第二天自动恢复，和模拟盘一样" actions={<button className="ghost" onClick={() => void runAll()} disabled={data.job.running}>{data.job.running ? `回测中 ${data.job.done}/${data.job.total}` : "全部重新回测"}</button>}>
      <div className="table-wrap">
        <table className="table compare-table">
          <thead><tr><th>策略</th><th>区间</th><th>笔数</th><th>胜率</th><th>平均每笔</th><th>前后两半</th><th>期末余额</th><th>年化</th><th>最深回撤</th></tr></thead>
          <tbody>
            {rows.map(({ id, name, bt, equity, isGroup }) => {
              const stable = bt?.halves?.length === 2 && bt.halves.every((half) => (half.avgR ?? 0) > 0);
              const cagr = bt ? annualized(bt.summary.finalEquity, equity, bt.days) : null;
              return (
                <tr key={id} className={`clickable ${isGroup ? "is-group" : ""}`} onClick={() => onPick(id)}>
                  <td><b>{name}</b>{data.job.strategy === id && <small className="tag-line warn-text">正在回测…</small>}</td>
                  {bt ? (
                    <>
                      <td>{span(bt.days)}<small className="tag-line">{dateTime(bt.at)} 跑的</small></td>
                      <td>{bt.summary.count}<small className="tag-line">每周 {(bt.summary.count / (bt.days / 7)).toFixed(1)} 笔</small></td>
                      <td>{bt.summary.count ? pct((bt.summary.winRate ?? 0) * 100, 0) : "—"}</td>
                      <td className={tone(bt.summary.avgR)}>{r(bt.summary.avgR)}</td>
                      <td className={stable ? "up" : "muted"}>{bt.halves?.map((half) => r(half.avgR)).join(" / ") || "—"}</td>
                      <td className={tone((bt.summary.finalEquity ?? equity) - equity)}>{bt.summary.finalEquity != null ? `${bt.summary.finalEquity.toFixed(1)}U` : "—"}<small className="tag-line">从 {equity}U</small></td>
                      <td className={tone(cagr)}>{cagr == null ? "—" : pct(cagr, 1, true)}</td>
                      <td>{bt.summary.maxDrawdownPct != null ? pct(bt.summary.maxDrawdownPct, 1) : "—"}</td>
                    </>
                  ) : <td colSpan={8} className="muted">还没回测</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {data.job.error && <p className="note warn-text">{data.job.error}</p>}
    </Panel>
  );
}

// 组合的回测：整体成绩 + 每个成员贡献多少（逐笔看到各成员策略里看）
function GroupDetail({ data, group, onChange, onError }: Props & { group: AutoStatus["groups"][number] }) {
  const bt = group.backtest;
  const equity = Number(group.params.equity);
  const start = () => api.autoBacktest(group.id).then(() => api.auto()).then(onChange).catch(fail(onError));
  const busy = data.job.running;
  const cagr = bt ? annualized(bt.summary.finalEquity, equity, bt.days) : null;
  return (
    <>
      <Panel title={`回测 · 组合 · ${group.name}`} hint="成员按各自的规则和单笔风险，共用一份余额一起跑；护栏按整个组合算">
        <div className="actions">
          <button onClick={() => void start()} disabled={busy}>{busy ? (data.job.strategy === group.id ? `回测中 ${data.job.done}/${data.job.total}` : "别的在回测…") : "开始回测"}</button>
        </div>
        {!bt && !busy && <p className="note">还没回测过。</p>}
        {bt && <Verdict summary={bt.summary} days={bt.days} halves={bt.halves} />}
      </Panel>
      {bt && bt.summary.count > 0 && (
        <Panel title="成绩" hint={`近 ${span(bt.days)} · 从 ${equity}U 开始 · ${dateTime(bt.at)} 跑的${bt.stockData?.length ? `。美股 ${bt.stockData.length} 只用的是股票本身的日线（Yahoo，和纳斯达克官网对过数）——币安合约才上线几个月；模拟盘实际在币安合约上下单` : ""}`}>
          <dl className="metrics">
            <Stat label="年化" value={cagr == null ? "—" : pct(cagr, 1, true)} className={tone(cagr)} sub={bt.summary.finalEquity != null ? `${equity}U → ${bt.summary.finalEquity.toFixed(1)}U` : undefined} />
            <Stat label="最深回撤" value={bt.summary.maxDrawdownPct != null ? pct(bt.summary.maxDrawdownPct, 1) : "—"} sub="从最高点算，按平仓时" />
            <Stat label="平均每笔" value={r(bt.summary.avgR)} className={tone(bt.summary.avgR)} />
            <Stat label="笔数" value={String(bt.summary.count)} sub={`每周约 ${(bt.summary.count / (bt.days / 7)).toFixed(1)} 笔`} />
            <Stat label="单笔最多亏" value={`${bt.summary.maxLossPct.toFixed(1)}%`} sub={`${bt.summary.maxLossU.toFixed(2)}U`} />
          </dl>
          {bt.halves && <Halves halves={bt.halves} />}
          {bt.byStrategy && (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>成员</th><th>笔数</th><th>胜率</th><th>平均每笔</th><th>贡献</th></tr></thead>
                <tbody>
                  {bt.byStrategy.map((row) => (
                    <tr key={row.id}>
                      <td><b>{row.name}</b></td>
                      <td>{row.count}</td>
                      <td>{row.count ? pct((row.winRate ?? 0) * 100, 0) : "—"}</td>
                      <td className={tone(row.avgR)}>{r(row.avgR)}</td>
                      <td className={tone(row.pnl)}>{row.count ? usd(row.pnl) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {bt.summary.halts && bt.summary.halts.length > 0 && <p className="verdict is-bad">回测里熔断了 {bt.summary.halts.length} 次；和模拟盘一样，第二天自动恢复。</p>}
        </Panel>
      )}
    </>
  );
}

function Detail({ data, strategy, onChange, onError }: Props & { strategy: AutoStrategy }) {
  const brief = strategy.backtest;
  const options = dayOptions(String(strategy.params.execInterval));
  const [days, setDays] = useState(brief?.days && options.includes(brief.days) ? brief.days : options.at(-1)!);
  const [full, setFull] = useState<AutoBacktest | null>(null);
  // 完整结果（逐笔、按标的）比较大，选中这个策略时才去拿
  useEffect(() => {
    setFull(null);
    if (!brief) return;
    let alive = true;
    void api.autoBacktestResult(strategy.id).then((result) => { if (alive) setFull(result); }).catch(() => {});
    return () => { alive = false; };
  }, [strategy.id, brief?.at]);
  const start = () => api.autoBacktest(strategy.id, days).then(() => api.auto()).then(onChange).catch(fail(onError));
  const busy = data.job.running;
  const bt = full;
  const equity = Number(strategy.params.equity);
  return (
    <>
      <Panel title={`回测 · ${strategy.name}`} hint="同一根 K 线里既碰到止损又碰到止盈，一律按止损算；手续费、返佣、滑点、资金费都按这个策略的参数算进去">
        <div className="actions">
          <div className="segmented">{options.map((value) => <button key={value} className={days === value ? "active" : ""} onClick={() => setDays(value)}>近 {span(value)}</button>)}</div>
          <button onClick={() => void start()} disabled={busy}>{busy ? (data.job.strategy === strategy.id ? `回测中 ${data.job.done}/${data.job.total}` : "别的策略在回测…") : "开始回测"}</button>
        </div>
        {!brief && !busy && <p className="note">还没回测过。</p>}
        {brief && <Verdict summary={brief.summary} days={brief.days} halves={brief.halves} />}
      </Panel>

      {brief && brief.summary.count > 0 && (
        <Panel title="成绩" hint={`${strategy.symbols.length} 个标的 · 近 ${span(brief.days)} · 从 ${equity}U 开始 · ${dateTime(brief.at)} 跑的${brief.stockData?.length ? `。其中 ${brief.stockData.length} 只股票用的是股票本身的日线（Yahoo，和纳斯达克官网对过数）——币安合约才上线几个月；模拟盘实际在币安合约上下单` : ""}`}>
          <dl className="metrics">
            <Stat label="平均每笔" value={r(brief.summary.avgR)} className={tone(brief.summary.avgR)} sub="1R = 一笔打到止损亏的钱" />
            <Stat label="笔数" value={String(brief.summary.count)} sub={`每周约 ${(brief.summary.count / (brief.days / 7)).toFixed(1)} 笔`} />
            <Stat label="胜率" value={pct((brief.summary.winRate ?? 0) * 100, 0)} sub={brief.summary.breakevenWinRate == null ? undefined : `打平要 ${pct(brief.summary.breakevenWinRate * 100, 0)}`} />
            <Stat label="期末余额" value={brief.summary.finalEquity != null ? `${brief.summary.finalEquity.toFixed(2)}U` : "—"} className={tone((brief.summary.finalEquity ?? equity) - equity)} sub={brief.summary.finalEquity != null ? pct(((brief.summary.finalEquity - equity) / equity) * 100, 1, true) : undefined} />
            <Stat label="最深回撤" value={brief.summary.maxDrawdownPct != null ? pct(brief.summary.maxDrawdownPct, 1) : "—"} sub="从最高点算，按平仓时" />
            <Stat label="单笔最多亏" value={`${brief.summary.maxLossPct.toFixed(1)}%`} sub={`${brief.summary.maxLossU.toFixed(2)}U，不含手续费`} />
          </dl>
          {brief.halves && <Halves halves={brief.halves} />}
          {brief.summary.halts && brief.summary.halts.length > 0 && <p className="verdict is-bad">回测里熔断了 {brief.summary.halts.length} 次（第一次在 {dateTime(brief.summary.halts[0].time * 1000)}，从最高点回撤 {brief.summary.halts[0].drawdown.toFixed(1)}%）；和模拟盘一样，第二天自动恢复。</p>}
          <p className="note">手续费共 {brief.summary.fees.toFixed(2)}U{(brief.summary as WithSlippage).slippage ? ` · 滑点 ${(brief.summary as WithSlippage).slippage!.toFixed(2)}U` : ""}{brief.summary.medianStopPct != null ? ` · 止损一般离进场 ${brief.summary.medianStopPct.toFixed(2)}%` : ""}{brief.summary.missing ? ` · 有 ${brief.summary.missing} 个标的没拿到 K 线，没参与` : ""}。</p>
          {bt && (
            <details className="fold">
              <summary>按标的看</summary>
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>标的</th><th>信号</th><th title="被账户护栏拦下（当天 / 本周亏损、每天笔数、冷静期）">被拦下</th><th title="止损太远，按风险上限算出来的仓位不够交易所最小下单额">仓位太小</th><th title="比如严格做空：日线不在 200 日均线下方">条件不符</th><th>成交</th><th>胜率</th><th>平均</th><th>盈亏</th></tr></thead>
                  <tbody>
                    {bt.perSymbol.map((row) => (
                      <tr key={row.symbol}>
                        <td><b>{row.name}</b></td>
                        {row.error ? <td colSpan={8} className="muted">{row.error}</td> : <>
                          <td>{row.signals}</td><td>{row.blocked - row.unsized}</td><td>{row.unsized}</td><td>{row.filtered ?? 0}</td><td>{row.count}</td>
                          <td>{row.count ? pct((row.winRate ?? 0) * 100, 0) : "—"}</td>
                          <td className={tone(row.avgR)}>{r(row.avgR)}</td>
                          <td className={tone(row.pnl)}>{row.count ? usd(row.pnl) : "—"}</td>
                        </>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </Panel>
      )}

      {bt && bt.trades.length > 0 && (
        <section className="panel">
          <Replay trades={bt.trades} interval={String(bt.params.execInterval)} />
        </section>
      )}
    </>
  );
}

export function BacktestTab({ data, selected, onPick, onChange, onError }: Props & { selected: string; onPick: (id: string) => void }) {
  const group = data.groups.find((item) => item.id === selected);
  const strategy = data.strategies.find((item) => item.id === selected) || data.strategies[0];
  return (
    <div className="auto-tab">
      <Compare data={data} onChange={onChange} onError={onError} onPick={onPick} />
      {group && <GroupDetail key={group.id} data={data} group={group} onChange={onChange} onError={onError} />}
      {!group && strategy && (
        <>
          <StrategyPicker data={data} current={strategy.id} onPick={onPick} />
          <Detail key={strategy.id} data={data} strategy={strategy} onChange={onChange} onError={onError} />
        </>
      )}
    </div>
  );
}
