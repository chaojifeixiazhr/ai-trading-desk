// 数据流水线：原始记录 → 统一成交 → 回合 → K 线分析 → 自动标签 → 统计。
// 回合和标签每次现算（几千笔也只要几十毫秒），K 线分析慢，算一次存库。
import { priceSeries, readAll } from "./db.mjs";
import { entryContext, excursion } from "./domain/analysis.mjs";
import { detectFlags } from "./domain/flags.mjs";
import { playbook } from "./domain/playbook.mjs";
import { buildRounds, mergeOrderFills } from "./domain/rounds.mjs";
import { MIN_SAMPLE, costByTag, effectiveTags, equityCurve, slices, summarize } from "./domain/stats.mjs";
import { parseBinanceArchives } from "./importers/binance.mjs";
import { galaxyFills } from "./importers/galaxy.mjs";
import { parseGateArchives } from "./importers/gate.mjs";
import { STEP } from "./market/candles.mjs";

const parseJson = (text, fallback) => { try { return JSON.parse(text); } catch { return fallback; } };

export const createPipeline = (db, candles, { fxRate, gateAccounts = () => [] }) => {
  let state = null;
  const analysisRows = () => Object.fromEntries(db.prepare("select round_id, data from analyses").all().map((row) => [row.round_id, parseJson(row.data, {})]));
  const reviewRows = () => Object.fromEntries(db.prepare("select * from reviews").all().map((row) => [row.round_id, {
    dismissed: parseJson(row.dismissed, []), tags: parseJson(row.tags, []), rules: parseJson(row.rules, []), setup: row.setup, note: row.note, reviewedAt: row.reviewed_at,
  }]));
  const ruleRows = () => db.prepare("select * from rules order by position, id").all().map((row) => ({
    id: row.id, text: row.text, why: row.why || "", keywords: parseJson(row.keywords, []), position: row.position, archived: Boolean(row.archived), createdAt: row.created_at,
  }));

  const build = () => {
    const binance = parseBinanceArchives({ trades: readAll(db, "binance_trades"), incomes: readAll(db, "binance_income"), priceSeries: priceSeries(db) });
    // 同一次下单拆成的多笔成交先合并成一笔（均价），之后的回合、加仓判断、图上标记都按「一次操作」算
    const gate = parseGateArchives({ trades: readAll(db, "gate_trades"), incomes: readAll(db, "gate_income"), accounts: gateAccounts() });
    const fills = mergeOrderFills([...galaxyFills(readAll(db, "galaxy_trades"), readAll(db, "galaxy_settlement")), ...binance.fills, ...gate.fills]);
    const { rounds, open } = buildRounds(fills, { fundings: [...binance.fundings, ...gate.fundings], liquidations: binance.liquidations });
    const fx = fxRate();
    for (const round of rounds) {
      const rate = round.currency === "USDT" ? fx : 1;
      round.netCny = round.net * rate;
      round.grossCny = round.gross * rate;
      round.feesCny = (round.fees - round.rebates) * rate;
    }
    const analyses = analysisRows();
    const { flags, baselines } = detectFlags(rounds, analyses);
    state = { fills, fillsById: new Map(fills.map((fill) => [fill.id, fill])), rounds, open, analyses, flags, baselines, fx, unconverted: binance.unconverted, gateUnmatchedRebate: gate.unmatchedRebate };
    return state;
  };
  const current = () => state || build();

  const decorate = (round, reviews) => {
    const { analyses, flags } = current();
    const review = reviews[round.id] || null;
    const effective = effectiveTags(round, flags[round.id] || [], review);
    const { fillIds: _fillIds, ...rest } = round;
    return { ...rest, analysis: analyses[round.id] || null, flags: flags[round.id] || [], review, tags: effective.tags, tagSource: effective.source };
  };

  const filterRounds = ({ days, market, from, to } = {}) => {
    const now = Date.now();
    const start = from ? Date.parse(`${from}T00:00:00+08:00`) : days ? now - Number(days) * 86_400_000 : 0;
    const end = to ? Date.parse(`${to}T23:59:59+08:00`) : Infinity;
    return current().rounds.filter((round) => (!market || market === "all" || round.market === market) && round.exitTime >= start && round.exitTime <= end);
  };

  // ── 后台：给还没分析过的回合补 K 线分析
  let analyzing = false;
  const analyzeOne = async (round) => {
    const entrySec = Math.floor(round.entryTime / 1000);
    const exitSec = Math.ceil(round.exitTime / 1000);
    const holdMinutes = (exitSec - entrySec) / 60;
    const execOrder = round.market === "binance" || round.market === "gate"
      ? [holdMinutes <= 1000 ? "1m" : holdMinutes <= 5000 ? "5m" : holdMinutes <= 15000 ? "15m" : "1h"]
      : ["1m", "5m", "15m", "1h", "1D"];
    let ex = null;
    let execInterval = null;
    for (const interval of execOrder) {
      const bars = await candles.ensure(round.market, round.symbol, interval, entrySec - STEP[interval], exitSec + STEP[interval]);
      if (!bars.length || bars[0].start > entrySec) continue;
      ex = excursion(round, bars);
      if (ex) { execInterval = interval; break; }
    }
    let context = null;
    let contextInterval = null;
    for (const interval of ["15m", "1h"]) {
      const bars = await candles.ensure(round.market, round.symbol, interval, entrySec - 90 * STEP[interval], entrySec);
      context = entryContext(round, bars);
      if (context) { contextInterval = interval; break; }
    }
    const data = { excursion: ex, execInterval, context, contextInterval };
    db.prepare("insert into analyses (round_id, data, computed_at) values (?, ?, ?) on conflict(round_id) do update set data = excluded.data, computed_at = excluded.computed_at")
      .run(round.id, JSON.stringify(data), Date.now());
    return data;
  };
  const analyzePending = async ({ limit = 400, onProgress } = {}) => {
    if (analyzing) return { skipped: true };
    analyzing = true;
    try {
      const { rounds, analyses } = current();
      // 新的优先：最近的交易最需要复盘，也最可能拿得到分钟线
      const pending = rounds.filter((round) => !analyses[round.id]).sort((left, right) => right.entryTime - left.entryTime).slice(0, limit);
      let done = 0;
      for (const round of pending) {
        try { await analyzeOne(round); } catch { /* 这一笔下次再试 */ }
        done += 1;
        onProgress?.(done, pending.length);
        if (done % 25 === 0) build();
      }
      if (pending.length) build();
      return { analyzed: done, remaining: current().rounds.filter((round) => !current().analyses[round.id]).length };
    } finally {
      analyzing = false;
    }
  };

  return {
    rebuild: build,
    state: current,
    analyzePending,
    isAnalyzing: () => analyzing,
    overview(query) {
      const rounds = filterRounds(query);
      const reviews = reviewRows();
      const tagsOf = (round) => decorate(round, reviews).tags;
      const reviewed = (round) => Boolean(reviews[round.id]?.reviewedAt);
      return {
        summary: summarize(rounds),
        equity: equityCurve(rounds),
        costs: costByTag(rounds, tagsOf, reviewed),
        reviewed: rounds.filter(reviewed).length,
        fx: current().fx,
      };
    },
    // 规律：按时段、持仓时长、当日第几笔等维度切开看，样本不够的分组不下结论
    patterns(query) {
      const rounds = filterRounds(query);
      return { count: rounds.length, minSample: MIN_SAMPLE, slices: slices(rounds) };
    },
    positions: () => current().open,
    // 经验库：规则 + 每条规则被违反的次数、代价、原话；做对 / 做错 × 赚 / 亏
    playbook(query) {
      const rounds = filterRounds(query);
      let previous = null;
      if (query.days) {
        const span = Number(query.days) * 86_400_000;
        const now = Date.now();
        previous = current().rounds.filter((round) => (!query.market || query.market === "all" || round.market === query.market) && round.exitTime >= now - 2 * span && round.exitTime < now - span);
      }
      return playbook({ rounds, previous, reviews: reviewRows(), rules: ruleRows() });
    },
    rules: ruleRows,
    saveRule(id, rule) {
      // 只改其中几项时（比如只停用），没传的字段保持原样
      const keywords = rule.keywords ? JSON.stringify(rule.keywords.map((word) => String(word).trim()).filter(Boolean)) : null;
      if (id) {
        db.prepare("update rules set text = coalesce(?, text), why = coalesce(?, why), keywords = coalesce(?, keywords), archived = coalesce(?, archived) where id = ?")
          .run(rule.text?.trim() || null, rule.why ?? null, keywords, rule.archived == null ? null : Number(Boolean(rule.archived)), id);
        return ruleRows().find((item) => item.id === Number(id));
      }
      const position = (db.prepare("select max(position) as n from rules").get().n ?? -1) + 1;
      const result = db.prepare("insert into rules (text, why, keywords, position, created_at) values (?, ?, ?, ?, ?)").run(String(rule.text || "").trim(), rule.why || "", keywords || "[]", position, Date.now());
      return ruleRows().find((item) => item.id === Number(result.lastInsertRowid));
    },
    list(query) {
      const reviews = reviewRows();
      let rounds = filterRounds(query).map((round) => decorate(round, reviews));
      if (query.tag) rounds = rounds.filter((round) => round.tags.includes(query.tag));
      if (query.rule) rounds = rounds.filter((round) => (round.review?.rules || []).includes(Number(query.rule)));
      if (query.reviewed === "no") rounds = rounds.filter((round) => !round.review?.reviewedAt);
      if (query.reviewed === "yes") rounds = rounds.filter((round) => round.review?.reviewedAt);
      if (query.symbol) rounds = rounds.filter((round) => round.symbol === query.symbol);
      return rounds.sort((left, right) => right.entryTime - left.entryTime);
    },
    detail(id) {
      const { rounds, fillsById, baselines } = current();
      const round = rounds.find((item) => item.id === id);
      if (!round) return null;
      return { ...decorate(round, reviewRows()), fills: round.fillIds.map((fillId) => fillsById.get(fillId)).filter(Boolean), baseline: baselines[round.market] || null };
    },
    saveReview(id, review) {
      db.prepare(`insert into reviews (round_id, dismissed, tags, rules, setup, note, reviewed_at) values (?, ?, ?, ?, ?, ?, ?)
        on conflict(round_id) do update set dismissed = excluded.dismissed, tags = excluded.tags, rules = excluded.rules, setup = excluded.setup, note = excluded.note, reviewed_at = excluded.reviewed_at`)
        .run(id, JSON.stringify(review.dismissed || []), JSON.stringify(review.tags || []), JSON.stringify((review.rules || []).map(Number)), review.setup || null, review.note || null, Date.now());
    },
    // 交易明细里的成交点，图表标记用
    fillsFor(market, symbol, fromMs, toMs) {
      return current().fills.filter((fill) => fill.market === market && fill.symbol === symbol && fill.time >= fromMs && fill.time <= toMs);
    },
  };
};
