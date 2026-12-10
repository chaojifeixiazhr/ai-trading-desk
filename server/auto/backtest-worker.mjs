// 回测子线程：只读库里的 K 线（主线程已经补好），算完把结果发回去，由主线程写库。
// 子线程有自己的内存上限（resourceLimits），回测太大只会让这次回测失败，不会把整个服务撑爆。
import { parentPort, workerData } from "node:worker_threads";
import { openDatabase } from "../db.mjs";
import { createCandleStore } from "../market/candles.mjs";
import { createAutoTrader } from "./engine.mjs";

const { dbFile, kind, id, days } = workerData;
const db = openDatabase(dbFile);
try {
  const auto = createAutoTrader(db, createCandleStore(db), { offline: true });
  parentPort.postMessage({ result: await auto.computeBacktest(kind, id, days) });
} catch (error) {
  parentPort.postMessage({ error: String(error?.message || error) });
} finally {
  db.close();
}
