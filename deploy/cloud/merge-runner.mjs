// 一次性：把原来只跑引擎的云端库（runner.db：4 条在跑的策略、组合账户、成交、事件、K 线）并进从本机搬上来的整库，
// 之后整套棋谱都用这一个库。在服务器上跑（先停掉引擎，复制一份 runner.db 再并，不碰原文件）：
//   node deploy/cloud/merge-runner.mjs <本机搬来的库> <runner.db 的副本>
// 本机库里的策略全是收起来的旧策略（id 不会和云上的撞）；云上的策略、组合、标的状态、事件按原样带过来，事件按原来的先后顺序重新编号。
import { openDatabase } from "../../server/db.mjs";

const [baseFile, runnerFile] = process.argv.slice(2);
if (!baseFile || !runnerFile) { console.error("用法：node merge-runner.mjs <整库> <runner.db 副本>"); process.exit(1); }
// 两边都先用同一份代码打开一次，表结构升级到一样
openDatabase(runnerFile).close();
const db = openDatabase(baseFile);
db.exec(`attach database '${runnerFile.replace(/'/g, "''")}' as r`);
const columns = (schema, table) => db.prepare(`pragma ${schema}.table_info(${table})`).all().map((row) => row.name);
const common = (table, skip = []) => {
  const theirs = new Set(columns("r", table));
  return columns("main", table).filter((name) => theirs.has(name) && !skip.includes(name));
};
const copy = (table, verb, { skip = [], order = "" } = {}) => {
  const list = common(table, skip).map((name) => `"${name}"`).join(", ");
  return db.prepare(`${verb} into main.${table} (${list}) select ${list} from r.${table} ${order}`).run().changes;
};
const count = (schema, table, where = "") => db.prepare(`select count(*) as n from ${schema}.${table} ${where}`).get().n;
const clash = db.prepare("select count(*) as n from main.bot_strategies where id in (select id from r.bot_strategies)").get().n;
if (clash) throw new Error(`有 ${clash} 条策略 id 两边都有，停下来人工看`);
const report = {};
db.exec("begin");
try {
  report.strategies = copy("bot_strategies", "insert");
  report.groups = copy("bot_groups", "insert or replace");
  report.lanes = copy("bot_lanes", "insert or replace");
  report.labels = copy("bot_labels", "insert or ignore");
  report.universe = copy("bot_universe", "insert or replace");
  report.events = copy("bot_events", "insert", { skip: ["id"], order: "order by id" });
  report.candles = copy("candles", "insert or replace");
  report.meta = db.prepare("insert or replace into main.meta (key, value) select key, value from r.meta where key like 'auto.%' or key like 'runner.%' or key = 'binance.symbolRules'").run().changes;
  db.exec("commit");
} catch (error) {
  db.exec("rollback");
  throw error;
}
report.check = {
  enabledStrategies: count("main", "bot_strategies", "where archived = 0"),
  runnerStrategies: count("r", "bot_strategies", "where archived = 0"),
  runnerExits: count("r", "bot_events", "where type = 'exit'"),
  mergedRunnerExits: db.prepare("select count(*) as n from main.bot_events where type = 'exit' and strategy in (select id from r.bot_strategies)").get().n,
};
db.exec("detach database r");
db.close();
console.log(JSON.stringify(report));
