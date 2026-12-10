// Gate.io 合约（USDT 本位）只读查询：逐笔成交、手续费、资金流水、平仓记录。
// Key 和 Secret 加密后存在 data/ 下（见 createGate、secrets.mjs：本机用 Windows DPAPI，云服务器用 AES 加主密钥文件），
// 接口只回答「有没有存」，从不把明文发回页面。
// 这里只有 GET 请求，没有任何下单、撤单、划转的代码。
import { createHash, createHmac } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createSecretBox } from "./secrets.mjs";

const BASE = "https://api.gateio.ws";
const PREFIX = "/api/v4";

// ── 签名：SIGN = HMAC-SHA512(secret, METHOD\nPATH\nQUERY\nSHA512(body)\nTIMESTAMP)
export const gateSign = ({ secret, method, path, query, body = "", timestamp }) => {
  const bodyHash = createHash("sha512").update(body).digest("hex");
  return createHmac("sha512", secret).update(`${method}\n${path}\n${query}\n${bodyHash}\n${timestamp}`).digest("hex");
};

export const createGateClient = ({ key, secret, fetchImpl = fetch }) => {
  const get = async (path, params = {}, signed = true) => {
    const query = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== "").map(([k, v]) => [k, String(v)])).toString();
    const fullPath = `${PREFIX}${path}`;
    // 小数张合约（如 ETH 能下 0.1 张）不带这个头时 size 会被截成整数
    const headers = { Accept: "application/json", "X-Gate-Size-Decimal": "1" };
    if (signed) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      Object.assign(headers, { KEY: key, Timestamp: timestamp, SIGN: gateSign({ secret, method: "GET", path: fullPath, query, timestamp }) });
    }
    const response = await fetchImpl(`${BASE}${fullPath}${query ? `?${query}` : ""}`, { headers, signal: AbortSignal.timeout(15_000) });
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch { data = null; }
    if (!response.ok) {
      const label = data?.label ? `${data.label}${data.message ? `：${data.message}` : ""}` : text.slice(0, 160);
      throw new Error(`Gate ${path} ${response.status} ${label}`);
    }
    return data;
  };
  // 分页拉完（每页最多 1000 条，最多 20 页）
  const all = async (path, params, limit = 1000) => {
    const rows = [];
    for (let page = 0; page < 20; page += 1) {
      const batch = await get(path, { ...params, limit, offset: page * limit });
      if (!Array.isArray(batch)) break;
      rows.push(...batch);
      if (batch.length < limit) break;
    }
    return rows;
  };
  return { get, all };
};

const num = (value) => (value == null || value === "" ? 0 : Number(value));

// 可以存好几个 Gate 账号：每个账号一个加密文件 data/gate-key-<id>.dpapi（云服务器上是 .key），
// 账号名单（只有 id、名字、保存时间，不含 Key）在 data/gate-accounts.json。
// 最早只存一个号时的 data/gate-key.dpapi 自动当成「Gate 主号」。
export const createGate = ({ dir }) => {
  const box = createSecretBox({ dir });
  const indexFile = path.join(dir, "gate-accounts.json");
  const keyFile = (id) => path.join(dir, id === "main" ? `gate-key${box.ext}` : `gate-key-${id}${box.ext}`);
  // 名单里的所有号（包括还没填 Key 的：比如整个搬到云服务器后，成交记录都在，Key 要在云上重新填一次）
  const rawIndex = () => {
    let list = existsSync(indexFile) ? JSON.parse(readFileSync(indexFile, "utf8")) : [];
    if (!list.some((a) => a.id === "main") && existsSync(keyFile("main"))) list = [{ id: "main", name: "Gate 主号" }, ...list];
    return list.map((a) => ({ id: a.id, name: a.name }));
  };
  const readIndex = () => rawIndex().filter((a) => existsSync(keyFile(a.id))).map((a) => ({ ...a, savedAt: statSync(keyFile(a.id)).mtimeMs }));
  const pending = () => rawIndex().filter((a) => !existsSync(keyFile(a.id)));
  const writeIndex = (list) => writeFileSync(indexFile, JSON.stringify(list.map(({ id, name }) => ({ id, name })), null, 2), "utf8");
  const load = async (id) => {
    id = String(id || readIndex()[0]?.id || "");
    if (!/^[a-z0-9]{1,24}$/.test(id) || !existsSync(keyFile(id))) throw new Error("没找到这个 Gate 账号的 Key");
    const parsed = JSON.parse(await box.unprotect(readFileSync(keyFile(id), "utf8")));
    return createGateClient({ key: parsed.key, secret: parsed.secret });
  };
  const contractCache = new Map();
  const contract = async (client, name) => {
    if (!contractCache.has(name)) contractCache.set(name, await client.get(`/futures/usdt/contracts/${encodeURIComponent(name)}`, {}, false));
    return contractCache.get(name);
  };
  // 某一项失败不影响其他项，把错误原样带回去
  const attempt = async (work) => { try { return { ok: true, data: await work() }; } catch (error) { return { ok: false, error: String(error.message || error) }; } };

  return {
    status: () => ({ accounts: readIndex(), pending: pending() }),
    // 总览按账号名显示：没填 Key 的号以前的成交也要有名字
    allAccounts: () => rawIndex(),
    // 先用这对 Key 读一次合约账户，读得通才加密保存；带 id 是换这个号的 Key，不带是新加一个号
    save: async ({ id, name, key, secret }) => {
      key = String(key || "").trim();
      secret = String(secret || "").trim();
      name = String(name || "").trim().slice(0, 30);
      if (!/^[0-9a-zA-Z]{16,128}$/.test(key) || !/^[0-9a-zA-Z]{16,256}$/.test(secret)) throw new Error("Key 或 Secret 格式不对（应该是一串字母和数字）");
      const list = rawIndex();
      const existing = id ? list.find((a) => a.id === id) : null;
      if (id && !existing) throw new Error("没找到这个 Gate 账号");
      const client = createGateClient({ key, secret });
      const account = await client.get("/futures/usdt/accounts");
      const spot = await client.get("/spot/accounts", { currency: "USDT" }).then(() => true, () => false);
      const newId = existing?.id || Date.now().toString(36);
      writeFileSync(keyFile(newId), await box.protect(JSON.stringify({ key, secret })), { encoding: "utf8", mode: 0o600 });
      writeIndex(existing ? list.map((a) => (a.id === newId ? { ...a, name: name || a.name } : a)) : [...list, { id: newId, name: name || `Gate 账号 ${list.length + 1}` }]);
      return { accounts: readIndex(), pending: pending(), saved: { id: newId, spot, account: { currency: account?.currency, total: account?.total } } };
    },
    remove: (id) => {
      const list = rawIndex();
      if (!list.some((a) => a.id === id)) throw new Error("没找到这个 Gate 账号");
      if (existsSync(keyFile(id))) rmSync(keyFile(id));
      writeIndex(list.filter((a) => a.id !== id));
      return { accounts: readIndex(), pending: pending() };
    },
    // 给总览用：拉某个号 [from, to] 的逐笔成交 + 资金费 + 返佣流水，按 7 天一段分开请求。
    // 返回的都是拼回合要用的最小字段（张数已乘合约乘数折成币数），由调用方存进本地库。
    history: async ({ account: accountId, from, to }) => {
      const client = await load(accountId);
      const account = String(accountId);
      const trades = [];
      const incomes = [];
      const WEEK = 7 * 86400;
      for (let start = Math.floor(from); start < to; start += WEEK) {
        const end = Math.min(to, start + WEEK);
        const batch = await client.all("/futures/usdt/my_trades_timerange", { from: start, to: end });
        for (const t of batch) {
          const multiplier = num((await contract(client, t.contract).catch(() => null))?.quanto_multiplier);
          if (!multiplier) continue;
          trades.push({
            account, id: String(t.trade_id ?? t.id), time: Math.round(num(t.create_time) * 1000), contract: t.contract, orderId: String(t.order_id ?? ""),
            size: num(t.size), closeSize: num(t.close_size), price: num(t.price), multiplier, fee: num(t.fee), pointFee: num(t.point_fee), role: t.role || "",
          });
        }
        // 合约流水里的资金费（fund）和打在合约账户的返佣（refr / point_refr）
        for (const e of await client.all("/futures/usdt/account_book", { from: start, to: end }, 1000)) {
          if (!["fund", "refr", "point_refr"].includes(e.type)) continue;
          incomes.push({ account, key: `fut:${e.id ?? `${e.time}:${e.type}:${e.contract}:${e.change}`}`, type: e.type === "fund" ? "fund" : "rebate", time: Math.round(num(e.time) * 1000), contract: e.contract || "", amount: num(e.change) });
        }
        // 打进现货的返佣（pu_rebate）：现货流水的时间本身就是毫秒
        try {
          for (let page = 1; page <= 20; page += 1) {
            const rows = await client.get("/spot/account_book", { currency: "USDT", from: start, to: end, page, limit: 1000 });
            if (!Array.isArray(rows)) break;
            for (const e of rows) if (e.type === "pu_rebate") incomes.push({ account, key: `spot:${e.id}`, type: "rebate", time: num(e.time), contract: "", amount: num(e.change) });
            if (rows.length < 1000) break;
          }
        } catch { /* Key 没开现货只读：返佣记 0 */ }
      }
      return { trades, incomes };
    },
    // from / to：Unix 秒；account：账号 id，不填用第一个
    fills: async ({ account: accountId, from, to }) => {
      from = Math.floor(Number(from));
      to = Math.floor(Number(to));
      if (!(from > 0 && to > from)) throw new Error("时间范围不对");
      const client = await load(accountId);
      const trades = await client.all("/futures/usdt/my_trades_timerange", { from, to });
      const names = [...new Set(trades.map((t) => t.contract))];
      const contracts = Object.fromEntries(await Promise.all(names.map(async (name) => [name, await contract(client, name).catch(() => null)])));
      const [userFees, walletFee, book, closes] = await Promise.all([
        attempt(async () => Object.assign({}, ...(await Promise.all(names.map((name) => client.get("/futures/usdt/fee", { contract: name })))))),
        attempt(() => client.get("/wallet/fee", { settle: "usdt" })),
        attempt(() => client.all("/futures/usdt/account_book", { from, to }, 1000)),
        attempt(() => client.all("/futures/usdt/position_close", { from, to }, 1000)),
      ]);
      // 返佣打进现货账户：从查询起点一直看到现在（返佣可能隔一阵才到账）
      const [spotBook, spotAccount] = await Promise.all([
        attempt(async () => {
          const rows = [];
          for (let page = 1; page <= 20; page += 1) {
            const batch = await client.get("/spot/account_book", { currency: "USDT", from, to: Math.floor(Date.now() / 1000), page, limit: 1000 });
            if (!Array.isArray(batch)) break;
            rows.push(...batch);
            if (batch.length < 1000) break;
          }
          return rows;
        }),
        attempt(() => client.get("/spot/accounts", { currency: "USDT" })),
      ]);
      const rows = trades.map((t) => {
        const size = num(t.size);
        const closeSize = num(t.close_size);
        const multiplier = num(contracts[t.contract]?.quanto_multiplier) || null;
        const price = num(t.price);
        const notional = multiplier ? Math.abs(size) * multiplier * price : null;
        const fee = num(t.fee);
        const action = closeSize === 0 ? (size > 0 ? "开多" : "开空") : closeSize === size ? (size > 0 ? "平空" : "平多") : (size > 0 ? "平空+开多" : "平多+开空");
        return {
          id: String(t.trade_id ?? t.id), time: num(t.create_time) * 1000, contract: t.contract, orderId: String(t.order_id), text: t.text || "",
          size, closeSize, action, role: t.role, price, multiplier, notional, fee, pointFee: num(t.point_fee),
          feeRate: notional ? fee / notional : null,
        };
      }).sort((a, b) => a.time - b.time);
      const sum = (list, key) => list.reduce((total, row) => total + (row[key] || 0), 0);
      const byRole = Object.fromEntries(["taker", "maker"].map((role) => {
        const list = rows.filter((row) => row.role === role);
        const notional = sum(list, "notional");
        return [role, { count: list.length, notional, fee: sum(list, "fee"), pointFee: sum(list, "pointFee"), rate: notional ? sum(list, "fee") / notional : null }];
      }));
      const bookTotals = {};
      if (book.ok) for (const entry of book.data) {
        const type = entry.type || "other";
        bookTotals[type] = bookTotals[type] || { count: 0, change: 0 };
        bookTotals[type].count += 1;
        bookTotals[type].change += num(entry.change);
      }
      return {
        from, to, rows,
        totals: { count: rows.length, notional: sum(rows, "notional"), fee: sum(rows, "fee"), pointFee: sum(rows, "pointFee"), byRole },
        rates: {
          contract: Object.fromEntries(names.map((name) => [name, contracts[name] ? { taker: num(contracts[name].taker_fee_rate), maker: num(contracts[name].maker_fee_rate), multiplier: num(contracts[name].quanto_multiplier) } : null])),
          user: userFees.ok ? Object.fromEntries(Object.entries(userFees.data).map(([name, r]) => [name, { taker: num(r.taker_fee), maker: num(r.maker_fee) }])) : { error: userFees.error },
          wallet: walletFee.ok ? walletFee.data : { error: walletFee.error },
        },
        book: book.ok ? { totals: bookTotals, entries: book.data.map((e) => ({ time: num(e.time) * 1000, type: e.type, change: num(e.change), contract: e.contract || "", text: e.text || "" })) } : { error: book.error },
        spot: {
          account: spotAccount.ok ? spotAccount.data : { error: spotAccount.error },
          book: spotBook.ok ? spotBook.data.map((e) => ({ time: num(e.time), type: e.type, change: num(e.change), balance: num(e.balance), text: e.text || "" })) : { error: spotBook.error },
        },
        closes: closes.ok ? closes.data.map((c) => ({ time: num(c.time) * 1000, contract: c.contract, side: c.side, pnl: num(c.pnl), pnlPnl: num(c.pnl_pnl), pnlFee: num(c.pnl_fee), pnlFund: num(c.pnl_fund), maxSize: num(c.max_size), longPrice: num(c.long_price), shortPrice: num(c.short_price), firstOpen: num(c.first_open_time) * 1000 })) : { error: closes.error },
      };
    },
  };
};
