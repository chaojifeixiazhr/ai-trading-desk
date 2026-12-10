// 本地数据库：Node 自带的 SQLite，一个文件 data/trade-desk.db。备份就是复制这个文件。
// 原始数据（交易所给的逐笔成交、资金流水、银河导出）原样存进来；回合、统计都由它们现算，规则改了随时重算。
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
create table if not exists binance_trades (id text primary key, symbol text not null, time integer not null, raw text not null);
create index if not exists binance_trades_symbol_time on binance_trades(symbol, time);
create table if not exists binance_income (key text primary key, type text not null, symbol text, time integer not null, raw text not null);
create index if not exists binance_income_time on binance_income(time);
create table if not exists gate_trades (key text primary key, account text not null, time integer not null, raw text not null);
create table if not exists gate_income (key text primary key, account text not null, type text not null, time integer not null, raw text not null);
create table if not exists asset_prices (asset text not null, time integer not null, price real not null, primary key (asset, time));
create table if not exists galaxy_trades (key text primary key, date text not null, raw text not null);
create table if not exists galaxy_settlement (key text primary key, date text not null, raw text not null);
create table if not exists reviews (round_id text primary key, dismissed text not null default '[]', tags text not null default '[]', setup text, note text, reviewed_at integer);
create table if not exists analyses (round_id text primary key, data text not null, computed_at integer not null);
create table if not exists candles (market text not null, symbol text not null, interval text not null, start integer not null, end_time integer not null,
  open real, high real, low real, close real, volume real, primary key (market, symbol, interval, start));
create table if not exists watchlist (market text not null, symbol text not null, name text, added_at integer not null, primary key (market, symbol));
create table if not exists meta (key text primary key, value text);
-- 半自动交易：哪些标的打开了自动（off / paper）、每个标的的策略状态、发生过的事件（信号、进出场、被护栏拦下）
create table if not exists bot_symbols (symbol text primary key, mode text not null default 'off', updated_at integer not null);
-- 策略标的池：自选之外、为自动交易加进来的合约（比如按成交额筛出来的非加密合约），不出现在「看盘」的自选里
create table if not exists bot_universe (symbol text primary key, name text, kind text, note text, added_at integer not null);
create table if not exists bot_state (symbol text primary key, state text not null, updated_at integer not null);
create table if not exists bot_events (id integer primary key autoincrement, symbol text not null, mode text not null, type text not null, time integer not null, data text not null);
create index if not exists bot_events_time on bot_events (time);
-- 多个策略同时跑模拟盘：每个策略 = 一组固定参数 + 自己的标的 + 自己的模拟账户；lanes 是「某个策略在某个标的上」的状态
create table if not exists bot_strategies (id text primary key, name text not null, params text not null, symbols text not null default '[]', enabled integer not null default 1,
  archived integer not null default 0, origin text not null default '{}', account text, sort integer not null default 0, created_at integer not null, updated_at integer not null);
create table if not exists bot_lanes (strategy text not null, symbol text not null, state text not null, updated_at integer not null, primary key (strategy, symbol));
-- 组合账户：几个策略共用一份模拟余额和护栏（每个策略按自己的单笔风险开仓）。params 里是起始金额和护栏
create table if not exists bot_groups (id text primary key, name text not null, params text not null, account text, enabled integer not null default 1,
  archived integer not null default 0, created_at integer not null, updated_at integer not null);
-- 标注：策略每晚出的信号，你看了图标「会做 / 不会做」和理由（先盖住结果），用来看你挑出来的那部分到底赚不赚。按策略 + 标的 + 信号K 收盘时间对上
create table if not exists bot_labels (strategy text not null, symbol text not null, signal_time integer not null, decision text not null, reason text not null default '',
  updated_at integer not null, primary key (strategy, symbol, signal_time));
-- 经验库：你自己的交易规则。keywords 用来在你写心得时提示「这条可能被违反了」
create table if not exists rules (id integer primary key autoincrement, text text not null, why text, keywords text not null default '[]',
  position integer not null default 0, archived integer not null default 0, created_at integer not null);
drop table if exists practice_trades;
`;

export const openDatabase = (file) => {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("pragma journal_mode = wal; pragma synchronous = normal; pragma busy_timeout = 5000;");
  db.exec(SCHEMA);
  // 旧库升级：复盘记录加一列「这笔违反了哪些规则」
  if (!db.prepare("pragma table_info(reviews)").all().some((column) => column.name === "rules")) {
    db.exec("alter table reviews add column rules text not null default '[]'");
  }
  // 自动交易事件记下是哪个策略发生的（总开关这类全局事件为空）
  if (!db.prepare("pragma table_info(bot_events)").all().some((column) => column.name === "strategy")) {
    db.exec("alter table bot_events add column strategy text");
  }
  db.exec("create index if not exists bot_events_strategy on bot_events (strategy, type, time)");
  // 策略可以属于一个组合（共用余额）；为空就是自己一份账户
  if (!db.prepare("pragma table_info(bot_strategies)").all().some((column) => column.name === "group_id")) {
    db.exec("alter table bot_strategies add column group_id text");
  }
  return db;
};

export const getMeta = (db, key, fallback = null) => {
  const row = db.prepare("select value from meta where key = ?").get(key);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch { return fallback; }
};
export const setMeta = (db, key, value) => {
  db.prepare("insert into meta (key, value) values (?, ?) on conflict(key) do update set value = excluded.value").run(key, JSON.stringify(value));
};

// 批量写入放进一个事务，几千行也是瞬间完成
export const transaction = (db, work) => {
  db.exec("begin");
  try {
    const result = work();
    db.exec("commit");
    return result;
  } catch (error) {
    db.exec("rollback");
    throw error;
  }
};

export const upsertBinanceTrades = (db, records) => {
  const statement = db.prepare("insert into binance_trades (id, symbol, time, raw) values (?, ?, ?, ?) on conflict(id) do nothing");
  return transaction(db, () => records.reduce((added, record) => added + Number(statement.run(String(record.id), String(record.symbol), Number(record.time), JSON.stringify(record)).changes), 0));
};
export const incomeKey = (record) => `${record.incomeType}:${record.tranId ?? ""}:${record.time}:${record.symbol ?? ""}:${record.tradeId ?? ""}`;
export const upsertBinanceIncome = (db, records) => {
  const statement = db.prepare("insert into binance_income (key, type, symbol, time, raw) values (?, ?, ?, ?, ?) on conflict(key) do nothing");
  return transaction(db, () => records.reduce((added, record) => added + Number(statement.run(incomeKey(record), String(record.incomeType), record.symbol || null, Number(record.time), JSON.stringify(record)).changes), 0));
};
// Gate：成交按「账号:成交号」去重；资金费 / 返佣流水按「账号:来源:流水号」去重（raw 里带 account、multiplier 这些拼回合要用的字段）
export const upsertGate = (db, { trades = [], incomes = [] }) => transaction(db, () => {
  const tradeStatement = db.prepare("insert into gate_trades (key, account, time, raw) values (?, ?, ?, ?) on conflict(key) do nothing");
  const incomeStatement = db.prepare("insert into gate_income (key, account, type, time, raw) values (?, ?, ?, ?, ?) on conflict(key) do nothing");
  let addedTrades = 0;
  let addedIncome = 0;
  for (const t of trades) addedTrades += Number(tradeStatement.run(`${t.account}:${t.id}`, t.account, t.time, JSON.stringify(t)).changes);
  for (const e of incomes) addedIncome += Number(incomeStatement.run(`${e.account}:${e.key}`, e.account, e.type, e.time, JSON.stringify(e)).changes);
  return { addedTrades, addedIncome };
});
export const upsertAssetPrices = (db, asset, points) => {
  const statement = db.prepare("insert into asset_prices (asset, time, price) values (?, ?, ?) on conflict(asset, time) do nothing");
  return transaction(db, () => points.reduce((added, point) => added + Number(statement.run(asset, Number(point.time), Number(point.price)).changes), 0));
};
export const galaxyTradeKey = (trade) => [trade.date, trade.time, trade.symbol, trade.side, trade.price, trade.quantity, trade.tradeId || ""].join("|");
export const galaxySettlementKey = (row) => Object.keys(row).sort().map((key) => `${key}:${String(row[key] ?? "").replace(/^="|"$/g, "").trim()}`).join("|");
export const upsertGalaxy = (db, { trades = [], settlementRows = [] }) => transaction(db, () => {
  const tradeStatement = db.prepare("insert into galaxy_trades (key, date, raw) values (?, ?, ?) on conflict(key) do nothing");
  const settlementStatement = db.prepare("insert into galaxy_settlement (key, date, raw) values (?, ?, ?) on conflict(key) do nothing");
  let addedTrades = 0;
  let addedSettlement = 0;
  for (const trade of trades) addedTrades += Number(tradeStatement.run(galaxyTradeKey(trade), String(trade.date), JSON.stringify(trade)).changes);
  for (const row of settlementRows) addedSettlement += Number(settlementStatement.run(galaxySettlementKey(row), String(row.交割日期 ?? ""), JSON.stringify(row)).changes);
  return { addedTrades, addedSettlement };
});

export const readAll = (db, table) => db.prepare(`select raw from ${table}`).all().map((row) => JSON.parse(row.raw));

export const priceSeries = (db) => {
  const series = {};
  for (const row of db.prepare("select asset, time, price from asset_prices order by time").all()) {
    (series[row.asset] ||= []).push({ time: row.time, price: row.price });
  }
  return series;
};
