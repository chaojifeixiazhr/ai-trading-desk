import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type Bar, type Excursion, type Fill, type Round, type RoundDetail, type Rule } from "../api";
import { navigate, useApp } from "../App";
import { CandleChart, type PriceLine } from "../components/Chart";
import { dateTime, duration, fullDateTime, marketLabel, money, pct, price, tone, yuan } from "../format";

const INTERVALS = ["1m", "5m", "15m", "1h", "1D"];
const TREND = { up: "向上", down: "向下", flat: "走平" } as const;
const small = (value: number) => (Math.abs(value) >= 1 ? value.toFixed(2) : value.toFixed(4));
const signed = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${small(Math.abs(value))}`;
// 同一天平仓只写时分：「10-15 10:46 → 13:47」
const span = (from: number, to: number) => {
  const [start, end] = [dateTime(from), dateTime(to)];
  return `${start} → ${start.slice(0, 5) === end.slice(0, 5) ? end.slice(6) : end}`;
};
const readOpen = () => { try { return localStorage.getItem("td-tags-open") === "1"; } catch { return false; } };

// 这笔交易走过的路：左边是最多浮亏，右边是最多浮盈，竖线是最后离场的位置
function Trip({ excursion, exit }: { excursion: Excursion; exit: number }) {
  const total = excursion.maePct + excursion.mfePct || 1;
  const zero = (excursion.maePct / total) * 100;
  const exitAt = Math.min(100, Math.max(0, ((excursion.maePct + exit) / total) * 100));
  return (
    <div className="trip">
      <div className="trip-track">
        <i className="trip-loss" style={{ width: `${zero}%` }} />
        <i className="trip-gain" style={{ left: `${zero}%`, width: `${100 - zero}%` }} />
        <span className="trip-zero" style={{ left: `${zero}%` }} />
        <span className="trip-exit" style={{ left: `${exitAt}%` }} />
      </div>
      <div className="trip-legend">
        <span>最多浮亏 <b className="down">−{pct(excursion.maePct, 2)}</b></span>
        <span>离场 <b className={tone(exit)}>{pct(exit, 2, true)}</b></span>
        <span>最多浮盈 <b className="up">+{pct(excursion.mfePct, 2)}</b></span>
      </div>
      {(excursion.capture != null || excursion.coarse) && (
        <p className="note">{excursion.capture != null ? `拿住了最大浮盈的 ${pct(excursion.capture * 100, 0)}。` : ""}{excursion.coarse ? "持仓太短，K 线不够细，仅供参考。" : ""}</p>
      )}
    </div>
  );
}

export function ReviewPage({ params }: { params: URLSearchParams }) {
  const { taxonomy, filters, refreshKey, refresh } = useApp();
  const selectedId = params.get("id");
  // 从总览「最该改的一件事」或守则页「逐笔看」进来时，队列只包含这一类 / 违反这条规则的交易
  const focusTag = params.get("tag");
  const focusRule = params.get("rule");
  const focused = Boolean(focusTag || focusRule);
  const [scope, setScope] = useState<"pending" | "all">(selectedId || params.get("scope") === "all" ? "all" : "pending");
  const [queue, setQueue] = useState<Round[] | null>(null);
  const [detail, setDetail] = useState<RoundDetail | null>(null);
  const [chart, setChart] = useState<{ interval: string; bars: Bar[]; fills: Fill[] } | null>(null);
  const [interval, setInterval] = useState<string | null>(null);
  const [draft, setDraft] = useState({ dismissed: [] as string[], tags: [] as string[], rules: [] as number[], setup: "", note: "" });
  const [saving, setSaving] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(readOpen);
  const [rules, setRules] = useState<Rule[]>([]);
  const [addingRule, setAddingRule] = useState(false);
  const [newRule, setNewRule] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => { api.rules().then(setRules).catch(() => setRules([])); }, [refreshKey]);
  useEffect(() => {
    const range = { days: filters.days === "all" ? undefined : filters.days, market: filters.market };
    const request = focusTag ? api.rounds({ tag: focusTag, ...range })
      : focusRule ? api.rounds({ rule: focusRule, ...range })
      : api.rounds(scope === "pending" ? { reviewed: "no" } : {});
    request.then(setQueue).catch(() => setQueue([]));
  }, [scope, focusTag, focusRule, filters, refreshKey]);

  const currentId = selectedId || queue?.[0]?.id || null;
  useEffect(() => {
    if (!currentId) { setDetail(null); return; }
    setDetail(null);
    setChart(null);
    api.round(currentId).then((next) => {
      setDetail(next);
      setDraft({ dismissed: next.review?.dismissed || [], tags: next.review?.tags || [], rules: next.review?.rules || [], setup: next.review?.setup || "", note: next.review?.note || "" });
      setAddingRule(false);
    }).catch(() => setDetail(null));
  }, [currentId]);
  useEffect(() => {
    if (!currentId) return;
    api.roundCandles(currentId, interval || undefined).then(setChart).catch(() => setChart({ interval: interval || "", bars: [], fills: [] }));
  }, [currentId, interval]);
  useEffect(() => { setInterval(null); }, [currentId]);
  // 选中项滚进可视区域
  useEffect(() => { listRef.current?.querySelector(".queue-item.active")?.scrollIntoView({ block: "nearest" }); }, [currentId, queue]);

  const open = useCallback((id: string) => navigate("review", focusTag ? { tag: focusTag, id } : focusRule ? { rule: focusRule, id } : { id }), [focusTag, focusRule]);
  const position = queue ? queue.findIndex((round) => round.id === currentId) : -1;
  const go = useCallback((offset: number) => {
    if (!queue?.length) return;
    const next = queue[Math.min(queue.length - 1, Math.max(0, (position < 0 ? 0 : position) + offset))];
    if (next) open(next.id);
  }, [queue, position, open]);

  const save = useCallback(async (advance: boolean) => {
    if (!detail) return;
    setSaving(true);
    try {
      await api.saveReview(detail.id, draft);
      refresh();
      if (advance) {
        // 「待复盘」队列里存完这一笔它就不在了，直接跳到原位置的下一笔
        const rest = (queue || []).filter((round) => round.id !== detail.id);
        const next = !focused && scope === "pending" ? rest[Math.max(0, position)] : queue?.[position + 1];
        if (next) open(next.id);
      }
    } finally {
      setSaving(false);
    }
  }, [detail, draft, queue, scope, focused, position, refresh, open]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement)?.tagName || "");
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); void save(true); return; }
      if (typing) return;
      if (event.key === "ArrowDown") { event.preventDefault(); go(1); }
      if (event.key === "ArrowUp") { event.preventDefault(); go(-1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, save]);

  const priceLines = useMemo<PriceLine[]>(() => detail ? [
    { price: detail.entryPrice, color: "#d4a24c", title: "入", dashed: true },
    { price: detail.exitPrice, color: "#c4bcad", title: "出", dashed: true },
  ] : [], [detail]);
  const focus = useMemo(() => detail ? { from: detail.entryTime / 1000, to: detail.exitTime / 1000 } : null, [detail]);

  // 经验库里的规则：勾选这笔违反了哪几条；心得里出现了规则的提示词，就提示「可能违反」
  const activeRules = rules.filter((rule) => !rule.archived || draft.rules.includes(rule.id));
  const suggested = useMemo(() => {
    const text = draft.note.toLowerCase();
    return text.trim() ? rules.filter((rule) => !rule.archived && rule.keywords.some((word) => word && text.includes(word.toLowerCase()))).map((rule) => rule.id) : [];
  }, [draft.note, rules]);
  const toggleRule = (id: number) => setDraft((current) => ({ ...current, rules: current.rules.includes(id) ? current.rules.filter((item) => item !== id) : [...current.rules, id] }));
  const createRule = async () => {
    if (!newRule.trim()) return;
    const rule = await api.addRule({ text: newRule });
    setRules((current) => [...current, rule]);
    setDraft((current) => ({ ...current, rules: [...current.rules, rule.id] }));
    setNewRule("");
    setAddingRule(false);
  };

  const toggle = (list: "dismissed" | "tags", id: string) => setDraft((current) => ({ ...current, [list]: current[list].includes(id) ? current[list].filter((item) => item !== id) : [...current[list], id] }));
  const tagOf = (id: string) => taxonomy?.tags.find((tag) => tag.id === id);
  const flipTags = () => { const next = !tagsOpen; setTagsOpen(next); try { localStorage.setItem("td-tags-open", next ? "1" : "0"); } catch { /* 无所谓 */ } };
  const mistakeCount = (round: Round) => round.flags.filter((flag) => tagOf(flag.tag)?.polarity === "mistake").length;

  const ctx = detail?.analysis?.context;
  const fees = detail ? [`手续费 −${small(Math.abs(detail.fees))}`, detail.rebates ? `返佣 +${small(detail.rebates)}` : "", detail.funding ? `资金费 ${signed(detail.funding)}` : "", detail.liquidationFee ? `强平 ${signed(detail.liquidationFee)}` : ""].filter(Boolean).join(" · ") : "";

  return (
    <div className="review">
      <aside className="queue">
        <div className="queue-head">
          {focused ? (
            <span className="queue-focus">只看「{focusTag ? tagOf(focusTag)?.label || focusTag : rules.find((rule) => String(rule.id) === focusRule)?.text || "这条规则"}」<button className="link" onClick={() => navigate("review")} title="回到全部">×</button></span>
          ) : (
            <div className="segmented small">
              <button className={scope === "pending" ? "active" : ""} onClick={() => setScope("pending")}>待复盘</button>
              <button className={scope === "all" ? "active" : ""} onClick={() => setScope("all")}>全部</button>
              <button onClick={() => navigate("review", { view: "table" })}>表格</button>
            </div>
          )}
          <span>{queue ? `${queue.length} 笔` : "…"}</span>
        </div>
        <div className="queue-list" ref={listRef}>
          {queue?.map((round) => (
            <button key={round.id} className={`queue-item ${round.id === currentId ? "active" : ""}`} onClick={() => open(round.id)}>
              <span className="queue-line"><b>{round.name}</b><em className={tone(round.netCny)}>{yuan(round.netCny)}</em></span>
              <span className="queue-line">
                <small>{dateTime(round.entryTime)} · {round.direction === "SHORT" ? "空" : "多"} · {duration(round.holdingMs)}</small>
                {round.review?.reviewedAt ? <i className="done">已复盘</i> : mistakeCount(round) ? <i className="warn">{mistakeCount(round)} 处存疑</i> : null}
              </span>
            </button>
          ))}
          {queue && !queue.length && <div className="empty small">{scope === "pending" && !focused ? "全部复盘完了" : "没有交易"}</div>}
        </div>
      </aside>

      <section className="review-chart">
        {detail && (
          <div className="chart-toolbar">
            <b>{detail.name}</b><span className="chip">{marketLabel(detail.market)}</span><span className={`chip ${detail.direction === "SHORT" ? "down" : "up"}`}>{detail.direction === "SHORT" ? "做空" : "做多"}</span>
            <span className="muted">{span(detail.entryTime, detail.exitTime)}</span>
            <div className="segmented small right">{INTERVALS.map((value) => <button key={value} className={(interval || chart?.interval) === value ? "active" : ""} onClick={() => setInterval(value)}>{value}</button>)}</div>
          </div>
        )}
        {chart && chart.bars.length > 0 && <CandleChart bars={chart.bars} fills={chart.fills} priceLines={priceLines} focus={focus} viewKey={`${currentId}:${chart.interval}`} />}
        {chart && !chart.bars.length && <div className="empty">这个周期拿不到这段时间的 K 线（A 股分钟线只能取到最近一段），换粗一点的周期试试。</div>}
        {!chart && currentId && <div className="empty">加载 K 线…</div>}
        {!currentId && <div className="empty">没有可复盘的交易</div>}
      </section>

      <aside className="review-panel">
        {!detail && currentId && <div className="empty small">加载中…</div>}
        {detail && (
          <>
            <section className="result">
              <p className="eyebrow">{detail.direction === "SHORT" ? "做空" : "做多"} · 持有 {duration(detail.holdingMs)}{detail.averagedDown ? ` · 加仓 ${detail.averagedDown} 次` : ""}</p>
              <p className="result-figure"><b className={tone(detail.net)}>{money(detail.net, detail.currency)}</b>{detail.currency === "USDT" && <small>≈ {yuan(detail.netCny)}</small>}</p>
              {detail.analysis?.excursion ? <Trip excursion={detail.analysis.excursion} exit={detail.movePct} /> : <p className="note">{detail.analysis ? "拿不到这段时间的 K 线，算不了浮亏浮盈。" : "后台还在计算浮亏浮盈…"}</p>}
            </section>

            <dl className="facts">
              <dt>价格</dt><dd>{price(detail.entryPrice)} → {price(detail.exitPrice)}</dd>
              {ctx && <><dt>入场时</dt><dd className="plain">{detail.analysis?.contextInterval} 趋势{TREND[ctx.trend]}，离 20 均线 {Math.abs(ctx.distanceAtr).toFixed(1)} 倍波幅，在今天区间的 {pct(ctx.dayPosition * 100, 0)} 位置</dd></>}
              <dt>费用</dt><dd>{fees}{detail.feeEstimated ? "（估算）" : ""}</dd>
            </dl>
            <details className="more">
              <summary>更多明细</summary>
              <dl className="facts">
                <dt>数量</dt><dd>{detail.qty} · 名义 {detail.entryNotional.toFixed(2)}</dd>
                <dt>操作</dt><dd>{detail.fillCount} 次（同一单拆开的成交已合并）</dd>
                <dt>毛盈亏</dt><dd className={tone(detail.gross)}>{money(detail.gross, detail.currency, 4)}</dd>
              </dl>
            </details>

            <section>
              <div className="section-head"><h3>系统看到的</h3><small>依据成交和 K 线判断，不对就点「不是」</small></div>
              {detail.flags.length === 0 && <p className="note">没看出明显的问题或亮点。</p>}
              {detail.flags.map((flag) => {
                const dismissed = draft.dismissed.includes(flag.tag);
                const good = tagOf(flag.tag)?.polarity === "good";
                return (
                  <div key={flag.tag} className={`flag ${good ? "is-good" : ""} ${dismissed ? "is-dismissed" : ""}`}>
                    <div><b>{tagOf(flag.tag)?.label || flag.tag}</b><p>{flag.evidence}</p></div>
                    <div className="flag-actions">
                      <button className={!dismissed ? "active" : ""} onClick={() => dismissed && toggle("dismissed", flag.tag)}>是</button>
                      <button className={dismissed ? "active" : ""} onClick={() => !dismissed && toggle("dismissed", flag.tag)}>不是</button>
                    </div>
                  </div>
                );
              })}
            </section>

            <section className="note-field">
              <label>心得
                <textarea rows={4} value={draft.note} placeholder="这笔为什么进、为什么出，哪里对、哪里错，下次怎么做……" onChange={(event) => setDraft({ ...draft, note: event.target.value })} />
              </label>
            </section>

            <section>
              <div className="section-head"><h3>违反了我的哪条规则</h3><button className="link quiet-link" onClick={() => navigate("playbook")}>管理规则</button></div>
              {activeRules.map((rule) => {
                const on = draft.rules.includes(rule.id);
                const hinted = !on && suggested.includes(rule.id);
                return (
                  <button key={rule.id} className={`rule-pick ${on ? "active" : ""} ${hinted ? "is-hinted" : ""}`} onClick={() => toggleRule(rule.id)} title={hinted ? "心得里提到了相关的词" : rule.why}>
                    <i />{rule.text}{hinted && <small>心得里提到了</small>}
                  </button>
                );
              })}
              <p className="note">{draft.rules.length ? `违反了 ${draft.rules.length} 条，这笔算「做错」。` : activeRules.length ? "一条都没违反，这笔算「做对」——不管赚没赚钱。" : "还没有规则。"}</p>
              {addingRule ? (
                <div className="add-rule inline">
                  <input autoFocus value={newRule} placeholder="写成一句以后要遵守的话" onChange={(event) => setNewRule(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void createRule(); if (event.key === "Escape") setAddingRule(false); }} />
                  <button className="button" onClick={() => void createRule()} disabled={!newRule.trim()}>添加并勾选</button>
                </div>
              ) : <button className="link" onClick={() => setAddingRule(true)}>+ 把这条教训写成新规则</button>}
            </section>

            <section>
              <div className="section-head"><h3>其他标签</h3><button className="link quiet-link" onClick={flipTags}>{tagsOpen ? "收起" : "展开"}</button></div>
              {!tagsOpen && (draft.tags.length
                ? <div>{draft.tags.map((id) => <button key={id} className={`tag active ${tagOf(id)?.polarity === "good" ? "is-good" : ""}`} onClick={() => toggle("tags", id)} title="点一下去掉">{tagOf(id)?.label || id} ×</button>)}</div>
                : <p className="note">通用的错误分类（冲动、计划外、按计划执行等），需要时再用。</p>)}
              {tagsOpen && taxonomy?.categories.map((category) => {
                const tags = taxonomy.tags.filter((tag) => tag.category === category.id && !detail.flags.some((flag) => flag.tag === tag.id));
                if (!tags.length) return null;
                return (
                  <div key={category.id} className="tag-group">
                    <span>{category.label}</span>
                    <div>{tags.map((tag) => <button key={tag.id} title={tag.hint} className={`tag ${tag.polarity === "good" ? "is-good" : ""} ${draft.tags.includes(tag.id) ? "active" : ""}`} onClick={() => toggle("tags", tag.id)}>{tag.label}</button>)}</div>
                  </div>
                );
              })}
            </section>

            <section className="review-note">
              <label>入场形态
                <select value={draft.setup} onChange={(event) => setDraft({ ...draft, setup: event.target.value })}>
                  <option value="">未选择</option>
                  {taxonomy?.setups.map((setup) => <option key={setup.id} value={setup.id}>{setup.label}</option>)}
                </select>
              </label>
              <div className="review-actions">
                <button className="button" onClick={() => go(-1)} disabled={position <= 0}>上一笔</button>
                <button className="button" onClick={() => void save(false)} disabled={saving}>保存</button>
                <button className="button primary" onClick={() => void save(true)} disabled={saving}>保存并下一笔 <kbd>Ctrl ↵</kbd></button>
              </div>
              {detail.review?.reviewedAt && <p className="note">上次复盘：{fullDateTime(detail.review.reviewedAt)}</p>}
            </section>
          </>
        )}
      </aside>
    </div>
  );
}
