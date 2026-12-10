import { useEffect, useState } from "react";
import { api, type Playbook, type RuleStat } from "../api";
import { navigate, useApp } from "../App";
import { dateTime, tone, yuan } from "../format";
import { PatternsPage } from "./Patterns";

// 经验：你从复盘里沉淀下来的规则。
// 每次复盘勾选「这笔违反了哪条」，规则下面就攒起违反次数、代价和你当时写的原话；
// 「做对 / 做错」只看过程，和赚没赚钱分开——做错却赚了的，是运气单。

const keywordsText = (words: string[]) => words.join("、");
const parseKeywords = (text: string) => text.split(/[,，、\s]+/).map((word) => word.trim()).filter(Boolean);

function Trend({ rule, days }: { rule: RuleStat; days: string }) {
  if (rule.previousCount == null || days === "all") return null;
  const diff = rule.count - rule.previousCount;
  if (!rule.count && !rule.previousCount) return null;
  const label = diff === 0 ? "和之前持平" : diff < 0 ? `比之前少 ${-diff} 次` : `比之前多 ${diff} 次`;
  return <span className={diff < 0 ? "trend is-better" : diff > 0 ? "trend is-worse" : "trend"} data-tip={`之前 ${days} 天违反了 ${rule.previousCount} 次`}>{label}</span>;
}

function RuleCard({ rule, days, onChanged }: { rule: RuleStat; days: string; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ text: rule.text, why: rule.why, keywords: keywordsText(rule.keywords) });
  const save = async () => {
    await api.updateRule(rule.id, { text: draft.text, why: draft.why, keywords: parseKeywords(draft.keywords) });
    setEditing(false);
    onChanged();
  };
  const toggleArchive = async () => { await api.updateRule(rule.id, { archived: !rule.archived }); onChanged(); };

  if (editing) {
    return (
      <article className="rule is-editing">
        <label>规则<input value={draft.text} onChange={(event) => setDraft({ ...draft, text: event.target.value })} /></label>
        <label>为什么<input value={draft.why} placeholder="一句话：这条规则是从什么教训里来的" onChange={(event) => setDraft({ ...draft, why: event.target.value })} /></label>
        <label>提示词<input value={draft.keywords} placeholder="心得里出现这些词时，复盘页会提示「可能违反了这条」，用顿号或逗号隔开" onChange={(event) => setDraft({ ...draft, keywords: event.target.value })} /></label>
        <div className="rule-actions">
          <button className="button primary" onClick={() => void save()} disabled={!draft.text.trim()}>保存</button>
          <button className="button" onClick={() => setEditing(false)}>取消</button>
        </div>
      </article>
    );
  }
  return (
    <article className={`rule ${rule.archived ? "is-archived" : ""}`}>
      <div className="rule-count"><b>{rule.count}</b><span>次</span></div>
      <div className="rule-body">
        <h2>{rule.text}</h2>
        {rule.why && <p className="rule-why">{rule.why}</p>}
        {rule.count > 0 ? (
          <p className="rule-meta">
            这些交易合计 <b className={tone(rule.net)}>{yuan(rule.net)}</b>
            {rule.last && <> · 最近一次 {dateTime(rule.last)}</>}
            <Trend rule={rule} days={days} />
          </p>
        ) : <p className="rule-meta">这段时间没有违反过。</p>}
        {rule.quotes.length > 0 && (
          <div className="quotes">
            {rule.quotes.map((quote) => (
              <button key={quote.roundId} className="quote" onClick={() => navigate("review", { id: quote.roundId })}>
                <p>{quote.note}</p>
                <small>{quote.name} · {quote.direction === "SHORT" ? "空" : "多"} · {dateTime(quote.entryTime)} · <span className={tone(quote.netCny)}>{yuan(quote.netCny)}</span></small>
              </button>
            ))}
          </div>
        )}
        <div className="rule-actions">
          {rule.count > 0 && <button className="link" onClick={() => navigate("review", { rule: String(rule.id) })}>逐笔看这 {rule.count} 笔 →</button>}
          <button className="link quiet-link" onClick={() => setEditing(true)}>编辑</button>
          <button className="link quiet-link" onClick={() => void toggleArchive()}>{rule.archived ? "重新启用" : "停用"}</button>
        </div>
      </div>
    </article>
  );
}

function Matrix({ data }: { data: Playbook }) {
  const cell = (label: string, group: { count: number; net: number }, note: string, className = "") => (
    <div className={`cell ${className}`}>
      <span>{label}</span>
      <b>{group.count}<small> 笔</small></b>
      <em className={tone(group.net)}>{group.count ? yuan(group.net) : "—"}</em>
      <small>{note}</small>
    </div>
  );
  const luck = data.wrong.win;
  return (
    <section className="matrix-wrap">
      <header><h2>做对了吗，和赚没赚是两回事</h2><p>「做错」= 违反了至少一条你自己的规则。只统计复盘过的交易</p></header>
      <div className="matrix">
        <span />
        <span className="axis">赚钱</span>
        <span className="axis">亏钱</span>
        <span className="axis side">做对</span>
        {cell("按规则做、赚了", data.right.win, "想要的结果", "is-good")}
        {cell("按规则做、亏了", data.right.loss, "正常成本，不用后悔")}
        <span className="axis side">做错</span>
        {cell("违规、赚了", data.wrong.win, "运气单：同样的做法下次多半亏回去", "is-luck")}
        {cell("违规、亏了", data.wrong.loss, "该改的就在这里", "is-bad")}
      </div>
      {luck.count > 0 && <p className="note">有 {luck.count} 笔（{yuan(luck.net)}）是违规却赚了钱——最容易让人记住「这样也行」，恰恰最该警惕。</p>}
    </section>
  );
}

function AddRule({ onAdded }: { onAdded: () => void }) {
  const [text, setText] = useState("");
  const [keywords, setKeywords] = useState("");
  const add = async () => {
    if (!text.trim()) return;
    await api.addRule({ text, keywords: parseKeywords(keywords) });
    setText("");
    setKeywords("");
    onAdded();
  };
  return (
    <div className="add-rule">
      <input value={text} placeholder="新规则，比如：连亏两笔当天就停手" onChange={(event) => setText(event.target.value)} onKeyDown={(event) => event.key === "Enter" && void add()} />
      <input value={keywords} placeholder="提示词（可选）：连亏、停手" onChange={(event) => setKeywords(event.target.value)} onKeyDown={(event) => event.key === "Enter" && void add()} />
      <button className="button" onClick={() => void add()} disabled={!text.trim()}>添加</button>
    </div>
  );
}

export function PlaybookPage({ params }: { params: URLSearchParams }) {
  const { filters, refreshKey, refresh } = useApp();
  const tab = params.get("tab") === "patterns" ? "patterns" : "rules";
  const [data, setData] = useState<Playbook | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  useEffect(() => { if (tab === "rules") api.playbook(filters).then(setData).catch(() => setData(null)); }, [filters, refreshKey, tab]);
  const active = data?.rules.filter((rule) => !rule.archived) || [];
  const archived = data?.rules.filter((rule) => rule.archived) || [];
  const top = active.find((rule) => rule.count > 0);

  return (
    <div className="playbook">
      <header className="page-head">
        <h1>守则</h1>
        <div className="segmented">
          <button className={tab === "rules" ? "active" : ""} onClick={() => navigate("playbook")}>我的规则</button>
          <button className={tab === "patterns" ? "active" : ""} onClick={() => navigate("playbook", { tab: "patterns" })}>数据里的规律</button>
        </div>
      </header>

      {tab === "patterns" && <PatternsPage embedded />}

      {tab === "rules" && !data && <div className="empty">正在整理…</div>}
      {tab === "rules" && data && (
        <>
          <p className="lead">
            {data.reviewed
              ? <>这段时间复盘了 <b>{data.reviewed}</b> 笔，其中 <b>{data.wrong.count}</b> 笔违反了至少一条规则{top ? <>，最常犯的是「{top.text}」（{top.count} 次）</> : ""}。</>
              : "这段时间还没有复盘过的交易。复盘时勾选「违反了哪条规则」，这里就会攒起每条规则的次数、代价和你当时写的原话。"}
          </p>
          <div className="rules">
            {active.map((rule) => <RuleCard key={rule.id} rule={rule} days={filters.days} onChanged={refresh} />)}
            {!active.length && <p className="note">还没有规则。把复盘里反复写到的教训写成一句话，加在下面。</p>}
          </div>
          <AddRule onAdded={refresh} />
          {archived.length > 0 && (
            <div className="archived">
              <button className="link quiet-link" onClick={() => setShowArchived(!showArchived)}>{showArchived ? "收起" : `已停用 ${archived.length} 条`}</button>
              {showArchived && <div className="rules">{archived.map((rule) => <RuleCard key={rule.id} rule={rule} days={filters.days} onChanged={refresh} />)}</div>}
            </div>
          )}
          {data.reviewed > 0 && <Matrix data={data} />}
        </>
      )}
    </div>
  );
}
