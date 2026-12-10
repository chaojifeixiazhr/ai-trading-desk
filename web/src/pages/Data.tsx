import { useState } from "react";
import { api, type Status } from "../api";
import { ago, fullDateTime } from "../format";
import { GatePanel } from "./GatePanel";

export function DataPage({ status, onChanged }: { status: Status | null; onChanged: () => void }) {
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState("");
  const [importing, setImporting] = useState("");
  // 云服务器上：币安 Key 在这里填，验证读得通才加密存到服务器上
  const [keyForm, setKeyForm] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [savingKey, setSavingKey] = useState(false);
  const saveKey = async () => {
    setSavingKey(true);
    setMessage("");
    try {
      await api.binanceSaveKey({ apiKey, apiSecret });
      setKeyForm(false);
      setMessage("已验证并加密保存，马上开始同步");
      onChanged();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "保存失败");
    } finally {
      setApiKey("");
      setApiSecret("");
      setSavingKey(false);
    }
  };

  const syncNow = async () => {
    setSyncing(true);
    setMessage("");
    try {
      await api.syncBinance();
      setMessage("同步完成");
      onChanged();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "同步失败");
    } finally {
      setSyncing(false);
    }
  };
  // 银河导出的 .xls 实际是 GBK 编码的制表符文本，浏览器直接解码
  const importFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setImporting("导入中…");
    try {
      const payload = await Promise.all([...files].map(async (file) => ({ name: file.name, text: new TextDecoder("gbk").decode(await file.arrayBuffer()) })));
      const results = await api.importGalaxy(payload);
      setImporting(results.map((item) => item.type === "unknown" ? `${item.name}：不是银河的历史成交或交割单` : `${item.name}：新增${item.type === "trades" ? ` ${item.addedTrades} 笔成交` : ` ${item.addedSettlement} 条交割记录`}`).join("；"));
      onChanged();
    } catch (error) {
      setImporting(error instanceof Error ? error.message : "导入失败");
    }
  };

  const b = status?.binance;
  const c = status?.counts || {};
  return (
    <div className="data-page">
      <section className="panel">
        <header><h2>币安合约（实时同步）</h2><span>每 5 分钟自动拉取逐笔成交、手续费、返佣、资金费、强平流水，增量写入本地数据库</span></header>
        <dl className="kv">
          <dt>状态</dt><dd>{!b ? "…" : !b.configured ? "未找到 API Key" : b.syncing ? "同步中…" : b.error ? <span className="down">失败：{b.error}</span> : "正常"}</dd>
          <dt>上次同步</dt><dd>{b?.last ? `${fullDateTime(b.last.at)}（${ago(b.last.at)}）· 新增成交 ${b.last.addedTrades} · 新增流水 ${b.last.addedIncome}` : "还没同步过"}</dd>
          <dt>Key 来源</dt><dd>{b?.keySource || "—"}{!b?.canSaveKey && <small className="muted"> 只读取 BINANCE_API_KEY / BINANCE_API_SECRET；也可以放到棋谱目录下的 .env</small>}</dd>
          <dt>本地记录</dt><dd>成交 {c.binanceTrades ?? "—"} 笔 · 资金流水 {c.binanceIncome ?? "—"} 条{c.unconvertedFees ? ` · ${c.unconvertedFees} 笔手续费币种无法折算` : ""}</dd>
        </dl>
        <div className="actions">
          <button className="primary" onClick={syncNow} disabled={syncing || !b?.configured}>{syncing ? "同步中…" : "立即同步"}</button>
          {b?.canSaveKey && !keyForm && <button className="ghost" onClick={() => { setKeyForm(true); setMessage(""); }}>{b.configured ? "换 Key" : "填 Key"}</button>}
          {message && <span className="muted">{message}</span>}
        </div>
        {keyForm && (
          <form className="gate-form" autoComplete="off" onSubmit={(event) => { event.preventDefault(); void saveKey(); }}>
            <h3>{b?.configured ? "换币安 Key" : "填币安 Key"}</h3>
            <label><span>API Key</span><input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} autoComplete="off" spellCheck={false} placeholder="粘贴 Key" /></label>
            <label><span>Secret</span><input type="password" value={apiSecret} onChange={(event) => setApiSecret(event.target.value)} autoComplete="new-password" spellCheck={false} placeholder="粘贴 Secret" /></label>
            <p className="muted">保存前先用它读一次合约账户，读得通才加密存到服务器上，页面之后不会再显示明文。棋谱只会读记录，没有下单代码。如果这把 Key 绑了 IP 白名单，要把运行棋谱的服务器 IP 加进去。</p>
            <div className="actions">
              <button className="primary" type="submit" disabled={savingKey || !apiKey.trim() || !apiSecret.trim()}>{savingKey ? "验证中…" : "验证并保存"}</button>
              <button className="ghost" type="button" onClick={() => { setKeyForm(false); setApiKey(""); setApiSecret(""); }}>取消</button>
            </div>
          </form>
        )}
      </section>

      <GatePanel />

      <section className="panel">
        <header><h2>银河证券</h2><span>导出「历史成交」和「交割单」后拖进来，可以多选；重复导入会自动去重</span></header>
        <dl className="kv">
          <dt>本地记录</dt><dd>成交 {c.galaxyTrades ?? "—"} 笔</dd>
        </dl>
        <label className="file-drop">
          <input type="file" multiple accept=".xls,.txt,.tsv,.csv" onChange={(event) => { void importFiles(event.target.files); event.target.value = ""; }} />
          <span>选择银河导出的文件（.xls）</span>
        </label>
        {importing && <p className="muted">{importing}</p>}
      </section>

      <section className="panel">
        <header><h2>分析与复盘</h2><span>每笔交易都要拉一次 K 线算浮亏浮盈和入场环境，算一次存起来</span></header>
        <dl className="kv">
          <dt>回合</dt><dd>{c.rounds ?? "—"} 个 · 已分析 {c.analyzed ?? "—"} · 已复盘 {c.reviewed ?? "—"}</dd>
          <dt>后台分析</dt><dd>{status?.analysis.running ? `进行中 ${status.analysis.done}/${status.analysis.total}` : "空闲"}</dd>
          <dt>本地 K 线</dt><dd>{c.candles ?? "—"} 根（看过、分析过的都会存下来，历史越用越全）</dd>
          <dt>汇率</dt><dd>1 USDT ≈ {status?.fx.rate.toFixed(4)} 元 · {status?.fx.source}{status?.fx.at ? `（${ago(status.fx.at)}）` : ""}</dd>
        </dl>
      </section>
    </div>
  );
}
