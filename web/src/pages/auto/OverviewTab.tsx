import { useEffect, useMemo, useState } from "react";
import { api, type AutoStatus, type AutoStrategy } from "../../api";
import { dateTime, pct, price, tone } from "../../format";
import { EventRow, Panel, annualized, go, kindText, nameMap, r, sessionLine, stateOf, usd } from "./shared";

// 概览：每天打开先看这一页——总开关、几个策略谁跑得好、现在手里有什么、刚发生了什么

function Hero({ data, onChange, onError }: { data: AutoStatus; onChange: (next: AutoStatus) => void; onError: (message: string) => void }) {
  const running = data.strategies.filter((item) => item.enabled).length;
  // 组合里的策略共用组合的余额，不是各一份：分开说
  const grouped = data.strategies.filter((item) => item.enabled && item.group);
  const solo = running - grouped.length;
  const groupNames = [...new Set(grouped.map((item) => data.groups.find((group) => group.id === item.group)?.name).filter(Boolean))];
  const accounts = grouped.length
    ? `：${grouped.length} 个在组合「${groupNames.join("」「")}」里共用一份余额${solo ? `，另外 ${solo} 个各一份 ${data.paperEquity}U 模拟账户` : ""}`
    : `，每个策略一份 ${data.paperEquity}U 模拟账户，互不影响`;
  const toggle = () => api.autoEnabled(!data.enabled).then(onChange).catch((error) => onError(error instanceof Error ? error.message : "操作失败"));
  // 有策略按美股时段跑，就把美股开没开摆出来
  const us = data.strategies.find((item) => item.params.session === "us");
  const session = us ? sessionLine("us", us.sessionNow, data.sessions) : null;
  return (
    <section className={`hero-status ${data.enabled ? "is-on" : ""}`}>
      <button className={`switch ${data.enabled ? "is-on" : ""}`} onClick={() => void toggle()} aria-pressed={data.enabled} title={data.enabled ? "所有策略一起暂停" : "所有策略一起继续"}><i /></button>
      <div className="hero-status-text">
        <b>{data.enabled ? "自动交易运行中" : "自动交易已暂停"}</b>
        <span>
          {running} 个策略在跑{accounts}
          <button className="link small-link" onClick={() => go("strategy", "new")}>新建策略</button>
        </span>
      </div>
      {session && (
        <div className={`session-chip ${session.open ? "is-open" : ""}`}>
          <b>{session.label}</b>
          <span>{session.text}</span>
        </div>
      )}
    </section>
  );
}

// 组合：几个策略共用一份余额。成绩按整个组合算；回测给年化和最深回撤
function Groups({ data, onChange, onError }: { data: AutoStatus; onChange: (next: AutoStatus) => void; onError: (message: string) => void }) {
  if (!data.groups.length) return null;
  const toggle = (id: string, on: boolean) => api.autoGroupUpdate(id, { enabled: on }).then(onChange).catch((error) => onError(error instanceof Error ? error.message : "操作失败"));
  return (
    <Panel title="组合" hint="几个策略共用一份模拟余额：每个策略按自己的单笔风险开仓，护栏按整个组合算">
      <div className="table-wrap">
        <table className="table compare-table">
          <thead><tr><th>组合（成员 · 单笔风险）</th><th>状态</th><th>模拟余额</th><th>成交</th><th>平均每笔</th><th>最深回撤</th><th title="最近一次回测：年化 · 最深回撤">回测</th></tr></thead>
          <tbody>
            {data.groups.map((group) => {
              const members = data.strategies.filter((item) => item.group === group.id);
              const start = group.account.start ?? Number(group.params.equity);
              const change = ((group.account.equity - start) / start) * 100;
              const paper = group.paper.summary;
              const bt = group.backtest;
              const cagr = bt ? annualized(bt.summary.finalEquity, Number(group.params.equity), bt.days) : null;
              const state = !data.enabled ? { text: "总开关关着", tone: "muted" } : !group.enabled ? { text: "已暂停", tone: "muted" } : group.account.halted ? { text: "熔断中", tone: "warn-text" } : { text: "运行中", tone: "is-running" };
              return (
                <tr key={group.id}>
                  <td>
                    <b>{group.name}</b>
                    <small className="tag-line">{members.map((item) => <button key={item.id} className="link small-link member-link" onClick={() => go("strategy", item.id)}>{item.name.replace(/^.*? · /, "")} {String(item.params.riskPct)}%</button>)}</small>
                  </td>
                  <td>
                    <span className="state-toggle">
                      <button className={`switch small ${group.enabled ? "is-on" : ""}`} onClick={() => void toggle(group.id, !group.enabled)} aria-pressed={group.enabled} title={group.enabled ? "暂停整个组合" : "继续跑"}><i /></button>
                      <span className={state.tone}>{state.text}</span>
                    </span>
                  </td>
                  <td>{group.account.equity.toFixed(2)}U<small className={`tag-line ${tone(change)}`}>{pct(change, 1, true)}</small></td>
                  <td>{paper.count ? `${paper.count} 笔` : "—"}<small className="tag-line">{paper.count ? `胜率 ${pct((paper.winRate ?? 0) * 100, 0)}` : "还没有平仓的单"}</small></td>
                  <td className={tone(paper.avgR)}>{paper.count ? r(paper.avgR) : "—"}</td>
                  <td>{paper.count && paper.maxDrawdownPct != null ? pct(paper.maxDrawdownPct, 1) : "—"}</td>
                  <td className={bt ? tone(cagr) : "muted"}>
                    {bt ? <button className="link" onClick={() => go("backtest", group.id)}>年化 {cagr == null ? "—" : pct(cagr, 0, true)}</button> : "没回测"}
                    <small className="tag-line">{bt ? `最深回撤 ${pct(bt.summary.maxDrawdownPct ?? 0, 0)} · 近 ${bt.days >= 365 ? `${Math.round(bt.days / 365)} 年` : `${bt.days} 天`}` : ""}</small>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

// 策略对比：模拟成绩放前面，回测当参照；点一行进策略详情
function Compare({ data, onChange, onError }: { data: AutoStatus; onChange: (next: AutoStatus) => void; onError: (message: string) => void }) {
  const toggle = (item: AutoStrategy) => api.autoUpdate(item.id, { enabled: !item.enabled }).then(onChange).catch((error) => onError(error instanceof Error ? error.message : "操作失败"));
  return (
    <Panel title="策略对比" hint="模拟成绩是打开以来真实走出来的；回测是同一套规则在历史上的表现，当参照" actions={<button className="ghost" onClick={() => go("backtest")}>看回测</button>}>
      <div className="table-wrap">
        <table className="table compare-table">
          <thead>
            <tr><th>策略</th><th>状态</th><th>模拟余额</th><th>成交</th><th>平均每笔</th><th>最深回撤</th><th>手里</th><th title="最近一次回测：平均每笔 · 每周几笔">回测</th></tr>
          </thead>
          <tbody>
            {data.strategies.map((item) => {
              const state = stateOf(item, data);
              const start = item.account.start ?? Number(item.params.equity);
              const change = ((item.account.equity - start) / start) * 100;
              const paper = item.paper.summary;
              const holding = item.lanes.filter((lane) => lane.position).length;
              const pending = item.lanes.filter((lane) => lane.pending && !lane.position).length;
              const bt = item.backtest;
              const stable = bt?.halves?.length === 2 && bt.halves.every((half) => (half.avgR ?? 0) > 0);
              return (
                <tr key={item.id} className="clickable" onClick={() => go("strategy", item.id)}>
                  <td><b>{item.name}</b><small className="tag-line">{kindText(item, data)} · {item.symbols.length} 个标的</small></td>
                  <td onClick={(event) => event.stopPropagation()}>
                    <span className="state-toggle">
                      <button className={`switch small ${item.enabled ? "is-on" : ""}`} onClick={() => void toggle(item)} aria-pressed={item.enabled} title={item.enabled ? "暂停这个策略" : "继续跑"}><i /></button>
                      <span className={state.tone}>{state.text}</span>
                    </span>
                  </td>
                  {item.group
                    ? <td className="muted">共用「{data.groups.find((group) => group.id === item.group)?.name}」<small className={`tag-line ${tone(paper.pnl)}`}>{paper.count ? `贡献 ${usd(paper.pnl)}` : ""}</small></td>
                    : <td>{item.account.equity.toFixed(2)}U<small className={`tag-line ${tone(change)}`}>{pct(change, 1, true)}</small></td>}
                  <td>{paper.count ? `${paper.count} 笔` : "—"}<small className="tag-line">{paper.count ? `胜率 ${pct((paper.winRate ?? 0) * 100, 0)}` : item.lastSignal ? `上次信号 ${dateTime(item.lastSignal * 1000)}` : "还没出过信号"}</small></td>
                  <td className={tone(paper.avgR)}>{paper.count ? r(paper.avgR) : "—"}</td>
                  <td>{paper.maxDrawdownPct != null && paper.count ? pct(paper.maxDrawdownPct, 1) : "—"}</td>
                  <td>{holding || pending ? `${holding ? `持仓 ${holding}` : ""}${holding && pending ? " · " : ""}${pending ? `挂单 ${pending}` : ""}` : "—"}</td>
                  <td className={bt ? tone(bt.summary.avgR) : "muted"}>{bt ? r(bt.summary.avgR) : "没回测"}<small className="tag-line">{bt ? `每周 ${(bt.summary.count / (bt.days / 7)).toFixed(1)} 笔${stable ? " · 前后都正" : ""}` : ""}</small></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!data.strategies.length && <p className="note">还没有策略。<button className="link small-link" onClick={() => go("strategy", "new")}>新建一个</button></p>}
    </Panel>
  );
}

// 现在：所有策略手里的持仓（按实时价算浮动）和挂着的单；都没有时不显示
function Now({ data }: { data: AutoStatus }) {
  const rows = data.strategies.flatMap((strategy) => strategy.lanes.filter((lane) => lane.position || lane.pending).map((lane) => ({ strategy, lane })));
  const holding = rows.filter((row) => row.lane.position);
  const [quotes, setQuotes] = useState<Record<string, { price: number }>>({});
  const symbols = [...new Set(holding.map((row) => row.lane.symbol))];
  const watch = useMemo(() => symbols.map((symbol) => ({ market: "binance" as const, symbol, name: symbol })), [symbols.join(",")]);
  useEffect(() => {
    if (!watch.length) return;
    const load = () => api.quotes(watch).then(setQuotes).catch(() => {});
    void load();
    const timer = window.setInterval(load, 10_000);
    return () => window.clearInterval(timer);
  }, [watch]);
  if (!rows.length) return null;
  return (
    <Panel title="现在" hint={`${holding.length} 笔持仓 · ${rows.length - holding.length} 笔挂单`}>
      <div className="now-list">
        {rows.map(({ strategy, lane }) => {
          const position = lane.position;
          const order = lane.pending;
          const direction = (position || order)!.direction;
          const long = direction === "LONG";
          const last = quotes[`binance:${lane.symbol}`]?.price;
          const risk = position ? Math.abs(position.entry - position.stop) : 0;
          const floatingR = position && last != null && risk ? (long ? last - position.entry : position.entry - last) / risk : null;
          const floatingU = position && last != null && position.qty ? (long ? last - position.entry : position.entry - last) * position.qty : null;
          return (
            <div key={`${strategy.id}-${lane.symbol}`} className={`now-row ${position ? "is-holding" : ""}`}>
              <b>{lane.name}</b>
              <span className={long ? "up" : "down"}>{long ? "多" : "空"}</span>
              <span>
                {position
                  ? `${dateTime(position.entryTime * 1000)} 进 ${price(position.entry)} · 止损 ${price(position.stop)} · ${position.target != null ? `止盈 ${price(position.target)}` : "跟踪离场"}`
                  : `挂单：突破 ${price(order!.trigger)} 才进 · 止损 ${price(order!.stop)}`}
                <small className="now-strategy">{strategy.name}</small>
              </span>
              <em className={position ? tone(floatingR) : "muted"}>{position ? (floatingR == null ? "—" : `${r(floatingR)} · ${usd(floatingU)}`) : order?.expiresAt ? `${dateTime(order.expiresAt * 1000)} 前有效` : ""}</em>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

export function OverviewTab({ data, onChange, onError }: { data: AutoStatus; onChange: (next: AutoStatus) => void; onError: (message: string) => void }) {
  // 动态只放真正发生的事：进出场、信号、撤单、熔断、开关；被拦下的、条件不符的去「记录」里看
  const names = nameMap(data);
  const recent = data.events.filter((event) => ["entry", "exit", "signal", "cancel", "halt", "resume", "switch", "toggle"].includes(event.type) && (!event.strategy || names[event.strategy])).slice(0, 10);
  return (
    <div className="auto-tab">
      <Hero data={data} onChange={onChange} onError={onError} />
      <Groups data={data} onChange={onChange} onError={onError} />
      <Compare data={data} onChange={onChange} onError={onError} />
      <Now data={data} />
      <Panel title="最近动态" actions={<button className="link" onClick={() => go("log")}>全部记录 →</button>}>
        <div className="auto-events">
          {recent.map((event, index) => <EventRow key={`${event.time}-${event.symbol}-${index}`} event={event} strategy={event.strategy ? names[event.strategy] : "全部"} />)}
          {!recent.length && <p className="note">还没有动静。信号、进场、离场会出现在这里。</p>}
        </div>
      </Panel>
    </div>
  );
}
