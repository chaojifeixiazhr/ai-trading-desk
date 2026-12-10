import { useState } from "react";
import type { AutoStatus } from "../../api";
import { pct, tone } from "../../format";
import { Replay } from "../../components/Replay";
import { EVENT_GROUPS, EventRow, Panel, Stat, StrategyPicker, nameMap, r, usd } from "./shared";

// 记录：模拟盘真实发生的每一笔，和每一条信号、撤单、没做的、开关。可以只看一个策略

export function LogTab({ data, selected, onPick }: { data: AutoStatus; selected: string; onPick: (id: string) => void }) {
  const [group, setGroup] = useState("all");
  const strategy = data.strategies.find((item) => item.id === selected) || null;
  const names = nameMap(data);
  const events = data.events.filter((event) => event.mode !== "backtest" && (strategy ? event.strategy === strategy.id : !event.strategy || names[event.strategy]));
  const typesOf = (id: string) => EVENT_GROUPS.find((item) => item.id === id)?.types || [];
  const count = (id: string) => (typesOf(id).length ? events.filter((event) => typesOf(id).includes(event.type)).length : events.length);
  const shown = typesOf(group).length ? events.filter((event) => typesOf(group).includes(event.type)) : events;
  const paper = strategy?.paper.summary;
  return (
    <div className="auto-tab">
      <StrategyPicker data={data} current={strategy ? strategy.id : "all"} onPick={onPick} all />

      {strategy && paper && (
        <Panel title={`模拟成绩 · ${strategy.name}`} hint="打开以来真实走出来的单，已扣手续费、返佣和资金费">
          {paper.count > 0
            ? (
              <dl className="metrics">
                <Stat label="平均每笔" value={r(paper.avgR)} className={tone(paper.avgR)} />
                <Stat label="笔数" value={String(paper.count)} />
                <Stat label="胜率" value={pct((paper.winRate ?? 0) * 100, 0)} sub={paper.breakevenWinRate == null ? undefined : `打平要 ${pct(paper.breakevenWinRate * 100, 0)}`} />
                <Stat label="盈亏" value={usd(paper.pnl)} className={tone(paper.pnl)} />
                <Stat label="单笔最多亏" value={`${paper.maxLossPct.toFixed(1)}%`} sub={`${paper.maxLossU.toFixed(2)}U`} />
              </dl>
            )
            : <p className="note">还没有平仓的单。</p>}
        </Panel>
      )}

      {strategy && strategy.paper.trades.length > 0 && (
        <section className="panel">
          <Replay trades={strategy.paper.trades} interval={String(strategy.params.execInterval)} />
        </section>
      )}

      <Panel title="事件" hint="最近 300 条；鼠标停在一行上能看到当时的理由">
        <div className="segmented filter-row">
          {EVENT_GROUPS.map((item) => <button key={item.id} className={group === item.id ? "active" : ""} onClick={() => setGroup(item.id)}>{item.label} {count(item.id)}</button>)}
        </div>
        <div className="auto-events is-tall">
          {shown.map((event, index) => <EventRow key={`${event.time}-${event.symbol}-${index}`} event={event} strategy={strategy ? undefined : event.strategy ? names[event.strategy] : "全部"} />)}
          {!shown.length && <p className="note">{events.length ? "这一类还没有记录。" : "还没有记录。策略跑起来后，这里会记下每一个信号、进场、离场，以及没做的原因。"}</p>}
        </div>
      </Panel>
    </div>
  );
}
