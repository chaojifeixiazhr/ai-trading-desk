import { Fragment, useEffect, useState } from "react";
import { api, type GateAccount, type GateFills, type GateSync } from "../api";
import { fullDateTime } from "../format";

// 北京时间的日期 → 当天 0 点到 24 点的 Unix 秒
const bjDay = (offsetDays: number) => new Date(Date.now() + 8 * 3600_000 + offsetDays * 86400_000).toISOString().slice(0, 10);
const dayRange = (from: string, to: string) => ({ from: Date.parse(`${from}T00:00:00+08:00`) / 1000, to: Date.parse(`${to}T00:00:00+08:00`) / 1000 + 86400 });
const usd = (value: number | null | undefined, digits = 4) => (value == null || !Number.isFinite(value) ? "—" : value.toFixed(digits));
const pct = (rate: number | null | undefined) => (rate == null || !Number.isFinite(rate) ? "—" : `${(rate * 100).toFixed(4)}%`);
const BOOK_NAMES: Record<string, string> = { fee: "手续费", refr: "推荐返佣", pnl: "已实现盈亏", fund: "资金费", point_fee: "点卡手续费", point_refr: "点卡返佣", dnw: "转入转出", point_dnw: "点卡转入转出", bonus_offset: "体验金抵扣" };

// form：null = 不显示；"new" = 加一个号；其他 = 换这个号的 Key
type FormTarget = null | "new" | string;

export function GatePanel() {
  const [accounts, setAccounts] = useState<GateAccount[] | null>(null);
  const [current, setCurrent] = useState("");
  const [form, setForm] = useState<FormTarget>(null);
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [secret, setSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [fromDay, setFromDay] = useState(bjDay(-1));
  const [toDay, setToDay] = useState(bjDay(0));
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<GateFills | null>(null);
  const [error, setError] = useState("");
  const [sync, setSync] = useState<GateSync | null>(null);
  const [syncing, setSyncing] = useState(false);
  // 名单里有、但这台机器上还没填 Key 的号（搬到云服务器后要重新填一次）
  const [pending, setPending] = useState<GateAccount[]>([]);

  const applyAccounts = (list: GateAccount[], pick?: string, waiting: GateAccount[] = []) => {
    setAccounts(list);
    setPending(waiting);
    setCurrent((old) => (pick && list.some((a) => a.id === pick) ? pick : list.some((a) => a.id === old) ? old : list[0]?.id || ""));
    if (!list.length && !waiting.length) setForm("new");
  };
  useEffect(() => { api.gate().then((s) => { applyAccounts(s.accounts, undefined, s.pending || []); setSync(s.sync || null); }).catch(() => applyAccounts([])); }, []);
  // 把所有号的成交拉进本地库，总览 / 复盘里就能看到（后台每 5 分钟也会自动拉一次）
  const syncNow = async () => {
    setSyncing(true);
    try { setSync((await api.gateSync()).sync || null); }
    catch (err) { setSync((old) => ({ ...(old || { running: false, last: null, unmatchedRebate: 0 }), error: err instanceof Error ? err.message : "同步失败" })); }
    finally { setSyncing(false); }
  };

  const openForm = (target: FormTarget) => {
    setForm(target);
    setName(target && target !== "new" ? [...(accounts || []), ...pending].find((a) => a.id === target)?.name || "" : "");
    setKey("");
    setSecret("");
    setMessage("");
  };
  const save = async () => {
    setSaving(true);
    setMessage("");
    try {
      const result = await api.gateSave({ id: form && form !== "new" ? form : undefined, name, key, secret });
      applyAccounts(result.accounts, result.saved?.id, result.pending || []);
      setForm(null);
      setResult(null);
      const total = result.saved?.account?.total;
      setMessage(`已验证并加密保存${total != null ? `（合约账户余额 ${Number(total).toFixed(2)} ${result.saved?.account?.currency || "USDT"}）` : ""}${result.saved?.spot ? "" : "；这个 Key 没开现货只读，看不到打进现货的返佣"}`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "保存失败");
    } finally {
      // 无论成功失败，明文都不留在页面里
      setKey("");
      setSecret("");
      setSaving(false);
    }
  };
  const remove = async () => {
    const target = accounts?.find((a) => a.id === current);
    if (!target || !window.confirm(`删除本机保存的「${target.name}」的 Key？之后要查询需要重新输入。`)) return;
    const left = await api.gateRemove(target.id);
    applyAccounts(left.accounts, undefined, left.pending || []);
    setResult(null);
    setMessage("已删除");
  };
  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const { from, to } = dayRange(fromDay, toDay);
      setResult(await api.gateFills(current, from, to));
    } catch (err) {
      setError(err instanceof Error ? err.message : "查询失败");
    } finally {
      setLoading(false);
    }
  };

  const t = result?.totals;
  const userRates = result && !("error" in result.rates.user) ? result.rates.user as Record<string, { taker: number; maker: number }> : null;
  const spotBook = result && Array.isArray(result.spot.book) ? result.spot.book : null;
  // 返佣（pu_rebate）：从查询起点到现在打进现货的合计
  const rebate = spotBook ? spotBook.filter((e) => e.type === "pu_rebate").reduce((sum, e) => sum + e.change, 0) : 0;
  return (
    <section className="panel">
      <header><h2>Gate 合约（只读查询）</h2><span>按日期查 USDT 合约的逐笔成交、手续费和资金流水，可以存好几个号；只发 GET 请求，没有下单代码</span></header>
      {!accounts ? <p className="muted">…</p> : (
        <>
          {pending.length > 0 && (
            <p className="gate-sync">
              这些号以前的成交都在，但这台机器上还没有它们的 Key，填了才会继续同步：
              {pending.map((a) => <Fragment key={a.id}>{" "}<button className="link" onClick={() => openForm(a.id)}>给「{a.name}」填 Key</button></Fragment>)}
            </p>
          )}
          {accounts.length > 0 && (
            <>
              <div className="segmented gate-accounts" role="tablist" aria-label="Gate 账号">
                {accounts.map((a) => <button key={a.id} role="tab" aria-selected={a.id === current} className={a.id === current ? "active" : ""} onClick={() => { setCurrent(a.id); setResult(null); setError(""); }}>{a.name}</button>)}
                <button className="ghost-tab" onClick={() => openForm("new")}>+ 添加账号</button>
              </div>
              <div className="actions">
                <input type="date" value={fromDay} max={toDay} onChange={(event) => setFromDay(event.target.value)} aria-label="从（北京时间）" />
                <span className="muted">到</span>
                <input type="date" value={toDay} min={fromDay} max={bjDay(0)} onChange={(event) => setToDay(event.target.value)} aria-label="到（北京时间）" />
                <button className="primary" onClick={load} disabled={loading || !current || !fromDay || !toDay}>{loading ? "查询中…" : "查询"}</button>
                <button className="ghost" onClick={() => openForm(current)}>换 Key</button>
                <button className="ghost" onClick={remove}>删除</button>
              </div>
              <p className="muted gate-sync">
                进总览：{sync?.last ? `所有号的成交已同步到 ${fullDateTime(sync.last.at)}（每 5 分钟自动同步，返佣按到账时间往前推 2 小时分到对应成交上${sync.unmatchedRebate > 0.0001 ? `；还有 ${sync.unmatchedRebate.toFixed(4)} U 返佣没对上成交` : ""}）` : "还没同步过"}
                {" "}<button className="link" onClick={syncNow} disabled={syncing}>{syncing ? "同步中…" : "现在同步"}</button>
                {sync?.error && <span className="down"> · {sync.error}</span>}
              </p>
              {!form && message && <p className="muted">{message}</p>}
              {error && <p className="down">{error}</p>}
            </>
          )}

          {form && (
            <form className="gate-form" autoComplete="off" onSubmit={(event) => { event.preventDefault(); void save(); }}>
              <h3>{form === "new" ? "添加 Gate 账号" : `${accounts.some((a) => a.id === form) ? "换" : "填"}「${[...accounts, ...pending].find((a) => a.id === form)?.name}」的 Key`}</h3>
              <label><span>名字</span><input type="text" value={name} onChange={(event) => setName(event.target.value)} maxLength={30} placeholder="比如：80% 返佣号" /></label>
              <label><span>API Key</span><input type="password" value={key} onChange={(event) => setKey(event.target.value)} autoComplete="off" spellCheck={false} placeholder="粘贴 Key" /></label>
              <label><span>Secret</span><input type="password" value={secret} onChange={(event) => setSecret(event.target.value)} autoComplete="new-password" spellCheck={false} placeholder="粘贴 Secret" /></label>
              <p className="muted">建 Key 时只勾「合约 · 只读」和「现货 · 只读」（返佣打在现货里，开了才算得出返佣后的实际费率）。保存前会先用它读一次合约账户，读得通才加密存起来（本机用 Windows 账户加密，云服务器用单独的主密钥文件），页面之后不会再显示明文。</p>
              <div className="actions">
                <button className="primary" type="submit" disabled={saving || !key.trim() || !secret.trim()}>{saving ? "验证中…" : "验证并保存"}</button>
                {(accounts.length > 0 || pending.length > 0) && <button className="ghost" type="button" onClick={() => openForm(null)}>取消</button>}
                {message && <span className="muted">{message}</span>}
              </div>
            </form>
          )}
        </>
      )}

      {result && t && (
        <div className="gate-result">
          {t.count === 0 ? <p className="muted">这段时间（北京时间）没有合约成交。</p> : (
            <>
              <dl className="kv">
                <dt>成交</dt><dd>{t.count} 笔 · 名义价值 {usd(t.notional, 2)} USDT</dd>
                <dt>手续费</dt><dd>{usd(t.fee)} USDT{t.pointFee ? ` + 点卡 ${usd(t.pointFee)}` : ""} · 占名义价值 {pct(t.notional ? t.fee / t.notional : null)}</dd>
                {(["taker", "maker"] as const).map((role) => t.byRole[role].count > 0 && (
                  <Fragment key={role}><dt>{role === "taker" ? "吃单 taker" : "挂单 maker"}</dt><dd>{t.byRole[role].count} 笔 · {usd(t.byRole[role].fee)} USDT · 实际费率 {pct(t.byRole[role].rate)}</dd></Fragment>
                ))}
                <dt>账户费率</dt><dd>{userRates ? Object.entries(userRates).map(([contract, rate]) => `${contract} taker ${pct(rate.taker)} / maker ${pct(rate.maker)}`).join("；") : `读不到：${(result.rates.user as { error: string }).error}`}</dd>
                <dt>合约流水</dt><dd>{"error" in result.book ? `读不到：${result.book.error}` : Object.entries(result.book.totals).map(([type, item]) => `${BOOK_NAMES[type] || type} ${usd(item.change)}（${item.count} 条）`).join(" · ") || "无"}</dd>
                <dt>现货流水</dt><dd>{spotBook ? (spotBook.length ? `${spotBook.length} 条，见下表（查到现在为止，返佣大约成交后 1–2 小时到账）` : "这段时间到现在没有 USDT 变动") : "这个 Key 没开现货只读，看不到返佣"}</dd>
                {rebate > 0 && <><dt>返佣到账</dt><dd>{usd(rebate)} USDT · 是手续费的 {(rebate / t.fee * 100).toFixed(1)}% · 扣掉后实付 {usd(t.fee - rebate)}，实际费率 {pct((t.fee - rebate) / t.notional)}<small>最近 1–2 小时的成交返佣可能还没到，比例会偏低</small></dd></>}
              </dl>
              <div className="table-wrap gate-table">
                <table className="table">
                  <thead><tr><th>时间</th><th>合约</th><th>动作</th><th>角色</th><th>价格</th><th>张数</th><th>名义价值</th><th>手续费</th><th>费率</th></tr></thead>
                  <tbody>{result.rows.map((row) => (
                    <tr key={row.id}><td>{fullDateTime(row.time)}</td><td>{row.contract}</td><td><b>{row.action}</b></td><td>{row.role}</td><td>{row.price}</td><td>{Math.abs(row.size)}</td><td>{usd(row.notional, 2)}</td><td>{usd(row.fee)}</td><td>{pct(row.feeRate)}</td></tr>
                  ))}</tbody>
                </table>
              </div>
              {!("error" in result.closes) && result.closes.length > 0 && (
                <div className="table-wrap gate-table">
                  <table className="table">
                    <thead><tr><th>平仓时间</th><th>合约</th><th>方向</th><th>开 / 平均价</th><th>价差盈亏</th><th>手续费</th><th>资金费</th><th>净盈亏</th></tr></thead>
                    <tbody>{result.closes.map((c, index) => (
                      <tr key={index}><td>{fullDateTime(c.time)}</td><td>{c.contract}</td><td>{c.side === "long" ? "多" : "空"}</td><td>{c.longPrice || "—"} / {c.shortPrice || "—"}</td><td className={c.pnlPnl >= 0 ? "up" : "down"}>{usd(c.pnlPnl)}</td><td>{usd(c.pnlFee)}</td><td>{usd(c.pnlFund)}</td><td className={c.pnl >= 0 ? "up" : "down"}>{usd(c.pnl)}</td></tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
              {spotBook && spotBook.length > 0 && (
                <div className="table-wrap gate-table">
                  <table className="table">
                    <thead><tr><th>现货时间</th><th>类型</th><th>变动</th><th>余额</th><th>说明</th></tr></thead>
                    <tbody>{spotBook.map((e, index) => (
                      <tr key={index}><td>{fullDateTime(e.time)}</td><td>{e.type}</td><td>{usd(e.change, 6)}</td><td>{usd(e.balance, 6)}</td><td>{e.text}</td></tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
