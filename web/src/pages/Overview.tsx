import { useEffect, useState } from "react";
import { api, type Cost, type Overview, type Playbook, type Summary } from "../api";
import { navigate, useApp } from "../App";
import { EquityChart } from "../components/Chart";
import { dateTime, pct, tone, yuan } from "../format";

// 总览只回答三件事：这段时间做得怎么样、最该改哪一件事、复盘做到哪了。
// 按时段 / 持仓时长等维度的切片放在「守则」页的「数据里的规律」，不在这里下零散的结论。

const RANGE_LABEL: Record<string, string> = { "7": "近 7 天", "30": "近 30 天", "90": "近 90 天", all: "全部时间" };
const MARKET_LABEL: Record<string, string> = { all: "全部市场", cn: "A股", binance: "币安", gate: "Gate" };
// 某种错误至少出现这么多次，才算「反复出现」，值得单独拎出来
const FOCUS_MIN = 3;

const verdict = (s: Summary) => {
  if (s.count < 10) return "样本还少，先看个大概。";
  if ((s.expectancy ?? 0) >= 0) return "整体是赚钱的。";
  if ((s.winRate ?? 0) >= 0.5) return "赢的次数不少，但赚得少、亏得多——问题多半出在止损和出场。";
  if ((s.payoff ?? 0) >= 1.5) return "赚的单够大，但赢得太少——问题多半出在入场。";
  return "平均每笔在亏钱。";
};

function Metric({ label, tip, children }: { label: string; tip: string; children: React.ReactNode }) {
  return <div><dt data-tip={tip}>{label}</dt><dd>{children}</dd></div>;
}

// 错误按亏掉的钱排；做对的按次数排——果断止损本来就是小亏，给它标「−¥42」只会误导
function LedgerRow({ item, scale, onOpen }: { item: Cost; scale: number; onOpen: () => void }) {
  const good = item.polarity === "good";
  const size = good ? item.count : Math.abs(Math.min(0, item.net));
  const tip = !good && item.expectancyWithout != null
    ? `少做这类交易，平均每笔会从 ${yuan(item.expectancyAll, 1)} 变成 ${yuan(item.expectancyWithout, 1)}`
    : `这些交易合计 ${yuan(item.net)}`;
  return (
    <button className={`ledger-row ${good ? "is-good" : ""}`} onClick={onOpen} title={tip}>
      <span className="ledger-label">{item.label}</span>
      <span className="ledger-bar"><i style={{ width: `${(size / scale) * 100}%` }} /></span>
      {!good && <span className={`ledger-amount ${tone(item.net)}`}>{yuan(item.net)}</span>}
      <span className="ledger-count">{item.count} 笔</span>
    </button>
  );
}

export function OverviewPage() {
  const { filters, taxonomy, refreshKey } = useApp();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [book, setBook] = useState<Playbook | null>(null);
  useEffect(() => {
    setError("");
    api.overview(filters).then(setData).catch((reason) => setError(reason.message));
    api.playbook(filters).then(setBook).catch(() => setBook(null));
  }, [filters, refreshKey]);

  if (error) return <div className="empty">读取失败：{error}</div>;
  if (!data) return <div className="empty">正在汇总…</div>;
  const s = data.summary;
  const scope = `${RANGE_LABEL[filters.days] || ""} · ${MARKET_LABEL[filters.market] || ""}`;
  if (!s.count) return <div className="empty">{scope}没有已平仓的交易。</div>;

  const mistakes = data.costs.filter((item) => item.polarity === "mistake");
  const goods = data.costs.filter((item) => item.polarity === "good").sort((left, right) => right.count - left.count);
  // 你自己总结的规则优先：违反最多、且至少 3 次的那条；没有才用系统判定的错误
  const ruleFocus = book?.rules.find((rule) => !rule.archived && rule.count >= FOCUS_MIN) || null;
  const focus = mistakes.find((item) => item.net < 0 && item.count >= FOCUS_MIN);
  const focusHint = focus ? taxonomy?.tags.find((tag) => tag.id === focus.tag)?.hint : "";
  const visibleMistakes = showAll ? mistakes : mistakes.slice(0, 6);
  const mistakeScale = Math.max(1, ...mistakes.map((item) => Math.abs(Math.min(0, item.net))));
  const goodScale = Math.max(1, ...goods.map((item) => item.count));
  const openTag = (tag: string) => navigate("review", { view: "table", tag });
  const pending = s.count - data.reviewed;

  return (
    <div className="overview">
      <section className="hero">
        <div className="hero-text">
          <p className="eyebrow">{scope}</p>
          <h1 className={`hero-number ${tone(s.net)}`}>{yuan(s.net)}</h1>
          <p className="hero-verdict">{s.count} 笔，{verdict(s)}</p>
          <dl className="metrics">
            <Metric label="平均每笔" tip="所有交易的净盈亏 ÷ 笔数。长期为正，方法才是赚钱的"><span className={tone(s.expectancy)}>{yuan(s.expectancy, 1)}</span></Metric>
            <Metric label="胜率" tip="赚钱的笔数占比">{pct((s.winRate ?? 0) * 100, 0)}</Metric>
            <Metric label="赚亏比" tip="平均一笔赚的 ÷ 平均一笔亏的。胜率低时，这个数要更大才能赚钱">{s.payoff == null ? "—" : `${s.payoff.toFixed(1)} : 1`}</Metric>
            <Metric label="最深回撤" tip="资金从最高点往下跌得最多的一段"><span className="down">{yuan(s.maxDrawdown)}</span></Metric>
            <Metric label="手续费" tip="已扣除返佣">{yuan(s.fees).replace("+", "")}</Metric>
          </dl>
        </div>
        <div className="hero-chart"><EquityChart points={data.equity} /></div>
      </section>

      <section className="pair">
        <article className="card focus">
          <p className="eyebrow">最该改的一件事{ruleFocus ? " · 你自己的规则" : ""}</p>
          {ruleFocus ? (
            <>
              <h2>{ruleFocus.text}</h2>
              {ruleFocus.why && <p className="focus-hint">{ruleFocus.why}</p>}
              <p className="focus-figure"><b>{ruleFocus.count} 次</b><span>违反，这些交易合计 <b className={tone(ruleFocus.net)}>{yuan(ruleFocus.net)}</b></span></p>
              {ruleFocus.quotes[0] && <blockquote className="focus-quote"><span>{ruleFocus.quotes[0].note}</span><small>— 你在 {dateTime(ruleFocus.quotes[0].entryTime)} {ruleFocus.quotes[0].name} 那笔的心得</small></blockquote>}
              <div className="card-actions"><button className="button" onClick={() => navigate("review", { rule: String(ruleFocus.id) })}>逐笔看这 {ruleFocus.count} 笔 →</button></div>
            </>
          ) : focus ? (
            <>
              <h2>{focus.label}</h2>
              {focusHint && <p className="focus-hint">{focusHint}</p>}
              <p className="focus-figure"><b className="down">{yuan(focus.net)}</b><span>{focus.count} 笔，占全部亏损的 {pct(focus.lossShare * 100, 0)}</span></p>
              {focus.expectancyWithout != null && <p className="focus-detail">少做这类交易，平均每笔会从 <b className={tone(focus.expectancyAll)}>{yuan(focus.expectancyAll, 1)}</b> 变成 <b className={tone(focus.expectancyWithout)}>{yuan(focus.expectancyWithout, 1)}</b>。</p>}
              {focus.unconfirmed > 0 && <p className="note">其中 {focus.unconfirmed} 笔是系统判定的，还没经你确认。</p>}
              <div className="card-actions"><button className="button" onClick={() => navigate("review", { tag: focus.tag })}>逐笔复盘这 {focus.count} 笔 →</button></div>
            </>
          ) : (
            <>
              <h2 className="quiet">暂时没有反复出现的错误</h2>
              <p className="focus-hint">同一种错误出现 {FOCUS_MIN} 次以上并且在亏钱，才会出现在这里。</p>
            </>
          )}
        </article>

        <article className="card progress">
          <p className="eyebrow">复盘进度</p>
          <p className="progress-figure"><b>{data.reviewed}</b><span>/ {s.count} 笔</span></p>
          <div className="meter"><i style={{ width: `${(data.reviewed / s.count) * 100}%` }} /></div>
          <p className="focus-hint">系统判定只是初筛，经你确认过的交易越多，上面的结论越可靠。</p>
          {pending > 0
            ? <div className="card-actions"><button className="button primary" onClick={() => navigate("review")}>继续复盘 · 还有 {pending} 笔 →</button></div>
            : <p className="note">这段时间的交易都复盘完了。</p>}
        </article>
      </section>

      <section className="ledgers">
        <div className="ledger">
          <header><h2>错误清单</h2><p>每种错误一共让你亏了多少。点开看具体交易</p></header>
          {visibleMistakes.map((item) => <LedgerRow key={item.tag} item={item} scale={mistakeScale} onOpen={() => openTag(item.tag)} />)}
          {!mistakes.length && <p className="note">还没有识别到错误。</p>}
          {mistakes.length > 6 && <button className="link" onClick={() => setShowAll(!showAll)}>{showAll ? "收起" : `其余 ${mistakes.length - 6} 项`}</button>}
        </div>
        <div className="ledger">
          <header><h2>做对的</h2><p>值得固定下来的做法，按出现次数</p></header>
          {goods.map((item) => <LedgerRow key={item.tag} item={item} scale={goodScale} onOpen={() => openTag(item.tag)} />)}
          {!goods.length && <p className="note">复盘时勾选「做对的」标签，这里会记下来。</p>}
        </div>
      </section>
    </div>
  );
}
