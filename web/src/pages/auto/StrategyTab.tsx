import { useState } from "react";
import { api, type AutoParams, type AutoReferenceCell, type AutoStatus, type AutoStrategy } from "../../api";
import { dateTime, pct, price, tone } from "../../format";
import { GROUPS, Panel, Stat, StrategyPicker, describe, go, kindText, minutesLeft, r, stateOf, usd } from "./shared";

// 策略：每个策略 = 一组固定参数 + 自己的标的 + 自己的模拟账户。参数建好就不改——想换参数就「复制并修改」成新策略，原来的留着当对照

type Props = { data: AutoStatus; onChange: (next: AutoStatus) => void; onError: (message: string) => void };
const fail = (onError: (message: string) => void) => (error: unknown) => onError(error instanceof Error ? error.message : "操作失败");

// 频次参考：模板 × 趋势参照（二次突破反转，按交易时段那张表）
function Reference({ data, session, template, trendRef }: { data: AutoStatus; session: string; template: string; trendRef: string }) {
  const key = session === "24x7" ? "24x7" : "us";
  const table = data.reference[key];
  const fmt = (cell?: AutoReferenceCell) => {
    if (!cell) return "—";
    const [perWeek, avg, stable] = cell;
    if (!perWeek) return "几乎不出单";
    return `每周 ${perWeek} 笔 · ${avg == null ? "—" : r(avg)}${stable ? " · 前后都正" : ""}`;
  };
  return (
    <div className="reference">
      <table className="table">
        <thead><tr><th>{key === "24x7" ? "7×24" : "美股交易时段"}</th>{data.trendRefs.map((ref) => <th key={ref.id}>{ref.label}</th>)}</tr></thead>
        <tbody>
          {data.templates.map((item) => (
            <tr key={item.id}>
              <td>{item.label}</td>
              {data.trendRefs.map((ref) => {
                const cell = table?.[item.id]?.[ref.id];
                return <td key={ref.id} className={`${item.id === template && ref.id === trendRef ? "is-current" : ""} ${cell?.[1] != null ? tone(cell[1]) : ""}`}>{fmt(cell)}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="note">{data.reference.note}（{data.reference.measuredAt} 测）。样本都不大，只用来比较频次和大致方向。</p>
    </div>
  );
}

// 新建：推动后反转、趋势突破（4 小时）或二次突破反转（5 分钟），选好预设就建
function CreateForm({ data, onChange, onError }: Props) {
  const [kind, setKind] = useState<"push" | "trend" | "reversal">("push");
  const [preset, setPreset] = useState(data.trendPresets[0]?.id || "");
  const [template, setTemplate] = useState("steady");
  const [trendRef, setTrendRef] = useState("1h");
  const [session, setSession] = useState("us");
  const [flatten, setFlatten] = useState(true);
  const [name, setName] = useState("");
  const create = () => api.autoCreate(kind === "push" ? { kind, name: name || undefined } : kind === "trend" ? { kind, preset, name: name || undefined } : { kind, template, trendRef, session, flatten, name: name || undefined })
    .then(({ id, status }) => { onChange(status); go("strategy", id); onError("建好了，已经开始跑。要做哪些标的，去「标的」里勾。"); })
    .catch(fail(onError));
  return (
    <Panel title="新建策略" hint={`每个策略一份 ${data.paperEquity}U 模拟账户；参数建好就固定，想改就复制成新的，原来的留着当对照`}>
      <div className="segmented create-kind">
        <button className={kind === "push" ? "active" : ""} onClick={() => setKind("push")}>推动后反转（5 分钟）</button>
        <button className={kind === "trend" ? "active" : ""} onClick={() => setKind("trend")}>趋势突破（4 小时）</button>
        <button className={kind === "reversal" ? "active" : ""} onClick={() => setKind("reversal")}>二次突破反转（5 分钟）</button>
      </div>
      {kind === "push" ? (
        <div className="templates two">
          <div className="template is-current">
            <b>定稿那版（热身标注之后）</b>
            <span>{data.setups.find((item) => item.id === "push-reversal")?.summary}</span>
          </div>
        </div>
      ) : kind === "trend" ? (
        <div className="templates two">
          {data.trendPresets.map((item) => (
            <button key={item.id} className={`template ${preset === item.id ? "is-current" : ""}`} onClick={() => setPreset(item.id)}>
              <b>{item.label}</b>
              <span>{item.summary}</span>
            </button>
          ))}
        </div>
      ) : (
        <>
          <div className="templates">
            {data.templates.map((item) => (
              <button key={item.id} className={`template ${template === item.id ? "is-current" : ""}`} onClick={() => setTemplate(item.id)}>
                <b>{item.label}</b>
                <span>{item.summary}</span>
              </button>
            ))}
          </div>
          <div className="option-rows">
            <div className="option-row">
              <span className="option-label">趋势参照</span>
              <div>
                <div className="segmented">{data.trendRefs.map((item) => <button key={item.id} className={trendRef === item.id ? "active" : ""} onClick={() => setTrendRef(item.id)}>{item.label}</button>)}</div>
                <p className="option-hint">{data.trendRefs.find((item) => item.id === trendRef)?.summary}</p>
              </div>
            </div>
            <div className="option-row">
              <span className="option-label">交易时段</span>
              <div>
                <div className="segmented">{data.sessions.map((item) => <button key={item.id} className={session === item.id ? "active" : ""} onClick={() => setSession(item.id)}>{item.label}</button>)}</div>
                <label className="check"><input type="checkbox" checked={flatten} onChange={(event) => setFlatten(event.target.checked)} />收盘平仓（不带着仓位过休市）</label>
                <p className="option-hint">{data.sessions.find((item) => item.id === session)?.summary}</p>
              </div>
            </div>
          </div>
          <Reference data={data} session={session} template={template} trendRef={trendRef} />
        </>
      )}
      <label className="name-field">
        <span>名字</span>
        <input value={name} maxLength={40} placeholder="不填就按参数起名" onChange={(event) => setName(event.target.value)} />
      </label>
      <p className="note">{kind === "push" ? "默认不带标的，建好后去「标的」里勾要做的美股合约。" : kind === "trend" ? "默认只做 ETH（成交最大、插针少）。建好后可以在「标的」里改。" : "默认做标的库里的默认列表。建好后可以在「标的」里改。"}</p>
      <div className="actions">
        <button onClick={() => void create()}>建好并开始跑</button>
        {data.strategies[0] && <button className="ghost" onClick={() => go("strategy", data.strategies[0].id)}>取消</button>}
      </div>
    </Panel>
  );
}

// 复制并修改：在这个策略的参数上改，存成一个新策略
function CloneEditor({ data, strategy, onChange, onError, onClose }: Props & { strategy: AutoStrategy; onClose: () => void }) {
  const [draft, setDraft] = useState<AutoParams>(strategy.params);
  const [name, setName] = useState(`${strategy.name}（改）`);
  const save = () => api.autoCreate({ from: strategy.id, name, params: draft })
    .then(({ id, status }) => { onChange(status); onClose(); go("strategy", id); onError(`「${name}」建好了，已经开始跑；「${strategy.name}」没动，接着当对照。`); })
    .catch(fail(onError));
  // 可以空着的参数（TradFi 费率）：空着和 null 算同一个值
  const blank = (value: unknown) => value == null || value === "";
  const same = (left: unknown, right: unknown) => (blank(left) && blank(right)) || String(left) === String(right);
  const changed = Object.keys(draft).filter((key) => !same(draft[key], strategy.params[key]));
  return (
    <Panel title={`复制「${strategy.name}」并修改`} hint="改完存成新策略，从零开始跑；原来的策略和它的记录都不动">
      <label className="name-field">
        <span>新策略的名字</span>
        <input value={name} maxLength={40} onChange={(event) => setName(event.target.value)} />
      </label>
      <div className="param-groups">
        {GROUPS.filter((group) => !group.only || group.only.includes(String(draft.setup))).map((group) => (
          <fieldset key={group.title}>
            <legend>{group.title}</legend>
            {group.fields.map((field) => (
              <label key={field.key} title={field.hint} className={!same(draft[field.key], strategy.params[field.key]) ? "is-changed" : ""}>
                <span>{field.label}</span>
                {field.options
                  ? <select value={String(draft[field.key])} onChange={(event) => setDraft({ ...draft, [field.key]: field.numeric ? Number(event.target.value) : event.target.value })}>{field.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
                  : <input type="number" step={field.step} value={blank(draft[field.key]) ? "" : String(draft[field.key])} placeholder={field.nullable ? "空着" : undefined} onChange={(event) => setDraft({ ...draft, [field.key]: event.target.value })} />}
                <small>{field.hint}{!same(draft[field.key], strategy.params[field.key]) ? ` · 原来 ${blank(strategy.params[field.key]) ? "空着" : strategy.params[field.key]}` : ""}</small>
              </label>
            ))}
          </fieldset>
        ))}
      </div>
      <div className="actions">
        <button onClick={() => void save()} disabled={!changed.length || !name.trim()}>{changed.length ? `存成新策略（改了 ${changed.length} 项）` : "还没改参数"}</button>
        <button className="ghost" onClick={onClose}>取消</button>
      </div>
    </Panel>
  );
}

function Account({ data, strategy, onChange, onError }: { data: AutoStatus; strategy: AutoStrategy; onChange: (next: AutoStatus) => void; onError: (message: string) => void }) {
  const account = strategy.account;
  const p = strategy.params;
  const start = account.start ?? Number(p.equity);
  const change = ((account.equity - start) / start) * 100;
  const drawdown = (1 - account.equity / account.peak) * 100;
  const paper = strategy.paper.summary;
  const group = data.groups.find((item) => item.id === strategy.group);
  const partners = group ? data.strategies.filter((item) => item.group === group.id && item.id !== strategy.id).map((item) => `「${item.name}」`).join("、") : "";
  return (
    <Panel title={group ? `模拟账户（组合「${group.name}」共用）` : "模拟账户"} hint={group ? `和 ${partners || "组合里的其他策略"} 共用这份余额和护栏，从 ${start.toFixed(2)}U 开始；下面的成交和平均只算这个策略自己的单` : `这个策略自己的一份，从 ${start.toFixed(2)}U 开始；它的所有标的共用这份余额和护栏`}>
      <dl className="metrics">
        <Stat label="余额" value={`${account.equity.toFixed(2)}U`} sub={<span className={tone(change)}>{pct(change, 1, true)}</span>} />
        <Stat label="成交" value={paper.count ? `${paper.count} 笔` : "—"} sub={paper.count ? `胜率 ${pct((paper.winRate ?? 0) * 100, 0)}` : "还没有平仓的单"} />
        <Stat label="平均每笔" value={paper.count ? r(paper.avgR) : "—"} className={tone(paper.avgR)} sub={paper.count ? usd(paper.pnl) : undefined} />
        <Stat label="今天" value={`${account.tradesToday} 笔`} sub={`亏损 ${account.dayLossPct.toFixed(1)}% / ${p.dailyLossPct}%`} />
        <Stat label="从最高点回撤" value={`${drawdown.toFixed(1)}%`} sub={`熔断线 ${p.maxDrawdownPct}%`} />
      </dl>
      {account.cooldownUntil * 1000 > Date.now() && <p className="note">亏损后的冷静期，还剩 {minutesLeft(account.cooldownUntil)} 分钟。</p>}
      {account.halted && (
        <p className="verdict is-bad">
          已熔断：{dateTime(account.halted.time * 1000)} 从最高点回撤 {account.halted.drawdown.toFixed(1)}%，这个策略停了（别的策略不受影响）。模拟盘第二天自动恢复。
          <button className="link small-link" onClick={() => void api.autoResume(strategy.id).then(onChange).catch(fail(onError))}>现在恢复</button>
        </p>
      )}
    </Panel>
  );
}

// 标的：这个策略在做哪些，每个现在什么状态
function Lanes({ strategy }: { strategy: AutoStrategy }) {
  return (
    <Panel title="标的" hint={`${strategy.symbols.length} 个`} actions={<button className="ghost" onClick={() => go("symbols")}>改标的</button>}>
      <div className="lane-list">
        {strategy.lanes.map((lane) => {
          const side = (direction: string) => (direction === "SHORT" ? "空" : "多");
          const text = lane.position ? `持仓 · ${side(lane.position.direction)} ${price(lane.position.entry)}，止损 ${price(lane.position.stop)}`
            : lane.pending ? `挂单 · ${side(lane.pending.direction)}，突破 ${price(lane.pending.trigger)} 才进`
            : "等信号";
          return (
            <span key={lane.symbol} className={lane.position ? "is-holding" : lane.pending ? "is-pending" : ""} title={lane.error || undefined}>
              <b>{lane.name}</b>{text}{lane.error && <em className="warn-text"> · 拉不到行情</em>}
            </span>
          );
        })}
        {!strategy.lanes.length && <span className="muted">还没有标的，去「标的」里勾。</span>}
      </div>
    </Panel>
  );
}

// 离实盘还差什么：几条硬条件，自动打勾
function Readiness({ data, strategy }: { data: AutoStatus; strategy: AutoStrategy }) {
  const bt = strategy.backtest;
  const paper = strategy.paper.summary;
  const p = strategy.params;
  const btOk = Boolean(bt && (bt.summary.avgR ?? 0) > 0 && bt.halves?.length === 2 && bt.halves.every((half) => (half.avgR ?? 0) > 0));
  // 实盘要多少钱：这个策略的标的里最小下单额最大的那个，按回测里常见的止损距离、每笔风险上限反推
  const minNotional = Math.max(0, ...strategy.symbols.map((symbol) => data.universe.find((item) => item.symbol === symbol)?.minNotional ?? 5));
  const stopPct = bt?.summary.medianStopPct;
  const needed = stopPct ? (minNotional * (stopPct / 100 + Number(p.slippageReserve))) / (Number(p.riskPct) / 100) : null;
  const wallet = data.wallet.equity;
  const items = [
    { ok: btOk, text: "回测扣完成本为正，而且前后两半都赚", now: bt ? `现在：${r(bt.summary.avgR)}${bt.halves ? `，前后 ${bt.halves.map((half) => r(half.avgR)).join(" / ")}` : ""}` : "还没回测", tab: "backtest" },
    { ok: paper.count >= 30, text: "模拟盘至少 30 笔", now: `现在 ${paper.count} 笔`, tab: "log" },
    { ok: paper.count >= 30 && (paper.avgR ?? 0) > 0, text: "模拟盘平均每笔为正，和回测大体对得上", now: paper.count ? `现在 ${r(paper.avgR)}` : "还没有平仓的单", tab: "log" },
    { ok: Boolean(needed && wallet != null && wallet >= needed), text: "真实余额够下这个策略的单", now: needed ? `按回测里常见的止损 ${stopPct!.toFixed(1)}%、最小下单额 ${minNotional}U，至少要约 ${Math.ceil(needed)}U；现在 ${wallet == null ? "—" : `${wallet.toFixed(2)}U`}` : "回测之后才算得出来", tab: "" },
    { ok: false, text: "单独建一个只开「合约交易」、不开提现、绑定本机 IP 的 API Key", now: "实盘还没开放", tab: "" },
  ];
  const done = items.filter((item) => item.ok).length;
  return (
    <Panel title="离实盘还差什么" hint={`${done} / ${items.length} 条满足`}>
      <ul className="checklist">
        {items.map((item) => (
          <li key={item.text} className={item.ok ? "is-ok" : ""}>
            <i>{item.ok ? "✓" : ""}</i>
            <span>{item.text}<small>{item.now}{item.tab && <button className="link small-link" onClick={() => go(item.tab, strategy.id)}>去看</button>}</small></span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function Detail({ data, strategy, onChange, onError }: Props & { strategy: AutoStrategy }) {
  const [cloning, setCloning] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const state = stateOf(strategy, data);
  const update = (patch: { name?: string; enabled?: boolean }) => api.autoUpdate(strategy.id, patch).then(onChange).catch(fail(onError));
  const remove = () => {
    const open = strategy.lanes.some((lane) => lane.position);
    if (!window.confirm(`删除「${strategy.name}」？${open ? "它手里还有模拟持仓，删除后不再管理。" : ""}它的模拟记录会保留，但不再显示、不再跑。`)) return;
    void api.autoDelete(strategy.id).then((next) => { onChange(next); go("strategy", next.strategies[0]?.id || "new"); }).catch(fail(onError));
  };
  const sizing = { risk: (strategy.account.equity * Number(strategy.params.riskPct)) / 100, notional: strategy.account.equity * Number(strategy.params.maxNotionalMult) };
  // 最小一手：名义按交易所最小下单额，杠杆决定保证金和爆仓线，止损决定亏多少
  const lev = Number(strategy.params.leverage);
  const minNotional = Math.max(5, ...strategy.symbols.map((symbol) => data.universe.find((item) => item.symbol === symbol)?.minNotional ?? 5));
  const stopPct = strategy.backtest?.summary.medianStopPct ?? null;
  const minLoss = stopPct != null ? minNotional * (stopPct / 100 + Number(strategy.params.slippageReserve)) : null;
  if (cloning) return <CloneEditor data={data} strategy={strategy} onChange={onChange} onError={onError} onClose={() => setCloning(false)} />;
  return (
    <>
      <Panel
        title={renaming == null ? strategy.name : (
          <span className="rename">
            <input value={renaming} maxLength={40} autoFocus onChange={(event) => setRenaming(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void update({ name: renaming }).then(() => setRenaming(null)); if (event.key === "Escape") setRenaming(null); }} />
            <button className="link small-link" onClick={() => void update({ name: renaming }).then(() => setRenaming(null))}>保存</button>
            <button className="link quiet-link small-link" onClick={() => setRenaming(null)}>取消</button>
          </span>
        )}
        hint={<>{kindText(strategy, data)} · <span className={state.tone}>{state.text}</span></>}
        actions={<>
          <button className={`switch small ${strategy.enabled ? "is-on" : ""}`} onClick={() => void update({ enabled: !strategy.enabled })} aria-pressed={strategy.enabled} title={strategy.enabled ? "暂停这个策略" : "继续跑"}><i /></button>
          <button className="ghost" onClick={() => setCloning(true)}>复制并修改</button>
          <button className="ghost" onClick={() => setRenaming(strategy.name)}>改名</button>
          <button className="ghost danger" onClick={remove}>删除</button>
        </>}
      >
        <ol className="auto-rules">{describe(strategy.params, data.sessions).map((line) => <li key={line}>{line}</li>)}</ol>
        {strategy.params.sizing === "min"
          ? <p className="note">每笔开最小一手：名义约 {minNotional}U 起（按数量步长取整会略多一点），{lev} 倍逐仓保证金约 {(minNotional / lev).toFixed(1)}U，爆仓大约在跌 {((1 / lev - 0.005) * 100).toFixed(1)}% 处；{minLoss != null ? <>按回测里常见的止损 {stopPct!.toFixed(1)}%，打到止损约亏 {minLoss.toFixed(2)}U（现在余额的 {((minLoss / strategy.account.equity) * 100).toFixed(1)}%）。</> : "回测之后能算出一般一笔亏多少。"}参数固定不改，想换参数用「复制并修改」。</p>
          : <p className="note">按现在的模拟余额：每笔最多亏 {sizing.risk.toFixed(2)}U，名义最多 {sizing.notional.toFixed(2)}U，{lev} 倍逐仓保证金最多 {(sizing.notional / lev).toFixed(2)}U，爆仓大约在反向 {((1 / lev - 0.005) * 100).toFixed(1)}% 处。参数固定不改，想换参数用「复制并修改」。</p>}
      </Panel>
      <Account data={data} strategy={strategy} onChange={onChange} onError={onError} />
      <Lanes strategy={strategy} />
      <Readiness data={data} strategy={strategy} />
    </>
  );
}

export function StrategyTab({ data, selected, onPick, onChange, onError }: Props & { selected: string; onPick: (id: string) => void }) {
  const strategy = data.strategies.find((item) => item.id === selected);
  return (
    <div className="auto-tab">
      <StrategyPicker data={data} current={selected} onPick={onPick} extra={<button className={`add ${selected === "new" ? "active" : ""}`} onClick={() => onPick("new")}>+ 新建</button>} />
      {selected === "new" || !strategy
        ? <CreateForm data={data} onChange={onChange} onError={onError} />
        : <Detail key={strategy.id} data={data} strategy={strategy} onChange={onChange} onError={onError} />}
    </div>
  );
}
