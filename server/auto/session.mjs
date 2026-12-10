// 交易时段：自动交易在什么时候可以开新仓。
// us：美股正式交易时段——纽约时间周一到周五 09:30–16:00（北京时间夏令时 21:30–次日 04:00，冬令时 22:30–次日 05:00），
//     美股休市日不做，提前收盘日 13:00 收；用纽约当地时间判断，夏令时自动切换。
// weekdays：工作日连续——北京时间周一 09:30 开始，一直到周五美股收盘（北京时间周六凌晨）。
// 24x7：全天候。
// 纯函数，回测、模拟盘、界面都用它。

export const SESSIONS = [
  { id: "us", label: "美股交易时段", summary: "周一到周五美股正式开盘时（北京时间夏令时 21:30–次日 04:00，冬令时 22:30–05:00），休市日不做" },
  { id: "weekdays", label: "工作日连续", summary: "北京时间周一 09:30 一直到周五美股收盘（周六凌晨），周末不做" },
  { id: "24x7", label: "7×24 小时", summary: "全天候" },
  { id: "mixed", label: "按品种", summary: "股票、商品等非加密合约按美股交易时段，加密货币 7×24" },
];
// 按品种：非加密合约（币安标成 TRADIFI_PERPETUAL）按美股时段，加密货币全天候
export const effectiveSession = (session, kind) => (session === "mixed" ? (kind === "tradfi" ? "us" : "24x7") : session);

// 纽交所全天休市日和 13:00 提前收盘日（纽约日期）。维护到 2027 年底，之后要补
const HOLIDAYS = new Set([
  "2025-01-01", "2025-01-09", "2025-01-20", "2025-02-17", "2025-04-18", "2025-05-26", "2025-06-19", "2025-07-04", "2025-09-01", "2025-11-27", "2025-12-25",
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
]);
const EARLY_CLOSE = new Set(["2025-07-03", "2025-11-28", "2025-12-24", "2026-11-27", "2026-12-24", "2027-11-26"]);

const WEEKDAY = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const formatters = {};
const formatterOf = (timeZone) => (formatters[timeZone] ||= new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" }));
// 某个时区里的「星期几、日期、几点几分（换成分钟）」
// 时区偏移都是 15 分钟的整数倍，所以同一个 15 分钟格子里日期、星期都一样，只有分钟数不同：缓存按格子存（数字作键、日期字符串复用），
// 5 分钟线的缓存条数是原来的 1/3、1 分钟线是 1/15，键也不再是一长串字符串——回测上百万根K 时省下几十 MB
const BLOCK = 900;
const partsCache = {};
const dateStrings = new Map();
const blockParts = (block, timeZone) => {
  const cache = (partsCache[timeZone] ||= new Map());
  const cached = cache.get(block);
  if (cached) return cached;
  const parts = Object.fromEntries(formatterOf(timeZone).formatToParts(new Date(block * 1000)).map((part) => [part.type, part.value]));
  const text = `${parts.year}-${parts.month}-${parts.day}`;
  let date = dateStrings.get(text);
  if (!date) { date = text; if (dateStrings.size > 20_000) dateStrings.clear(); dateStrings.set(text, date); }
  const result = { dow: WEEKDAY[parts.weekday], date, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
  if (cache.size > 200_000) cache.clear();
  cache.set(block, result);
  return result;
};
export const localParts = (seconds, timeZone) => {
  const block = Math.floor(seconds / BLOCK) * BLOCK;
  const base = blockParts(block, timeZone);
  const extra = Math.floor((seconds - block) / 60);
  return extra ? { dow: base.dow, date: base.date, minutes: base.minutes + extra } : base;
};

const OPEN = 9 * 60 + 30;
const CLOSE = 16 * 60;
const EARLY = 13 * 60;
const usOpenAt = (seconds) => {
  const ny = localParts(seconds, "America/New_York");
  if (ny.dow === 0 || ny.dow === 6 || HOLIDAYS.has(ny.date)) return false;
  return ny.minutes >= OPEN && ny.minutes < (EARLY_CLOSE.has(ny.date) ? EARLY : CLOSE);
};
const weekdaysOpenAt = (seconds) => {
  const ny = localParts(seconds, "America/New_York");
  const bj = localParts(seconds, "Asia/Shanghai");
  // 关着的那一段：纽约周五 16:00 收盘之后 → 北京时间周一 09:30
  if (ny.dow === 6) return false;
  if (ny.dow === 5 && ny.minutes >= CLOSE) return false;
  if (ny.dow === 0 && !(bj.dow === 1 && bj.minutes >= OPEN)) return false;
  return true;
};

// 这一刻（秒）在不在交易时段里
export const isOpenAt = (seconds, session) => (session === "us" ? usOpenAt(seconds) : session === "weekdays" ? weekdaysOpenAt(seconds) : true);
// 一根 K 线是不是完整落在交易时段里（开盘前那根、收盘后那根都不算）
export const barInSession = (bar, session, kind = "crypto") => {
  const effective = effectiveSession(session, kind);
  return effective === "24x7" || !effective || (isOpenAt(bar.start, effective) && isOpenAt(bar.end - 1, effective));
};

// 一段时间里的美股正式交易时段：[{ date（纽约日期）, open, close（秒；还没收盘为 null）}]，按 5 分钟往后找，休市日、提前收盘都算进去了
export const usSessions = (from, to) => {
  const out = [];
  let current = null;
  for (let t = from - (from % 300); t <= to; t += 300) {
    const open = isOpenAt(t, "us");
    if (open && !current) current = { date: localParts(t, "America/New_York").date, open: t, close: null };
    if (!open && current) { out.push({ ...current, close: t }); current = null; }
  }
  if (current) out.push(current);
  return out;
};
// 某个纽约日期的那一个交易时段；不是交易日就是 null
export const usSessionOn = (date) => {
  const noon = Date.parse(`${date}T16:00:00Z`) / 1000;
  return usSessions(noon - 12 * 3600, noon + 12 * 3600).find((item) => item.date === date) || null;
};

// 界面用：现在开没开、下一次开 / 关在什么时候（按 5 分钟往后找，最多找 10 天）
export const sessionNow = (session, now = Math.floor(Date.now() / 1000)) => {
  if (session === "24x7" || !session) return { open: true, next: null };
  const open = isOpenAt(now, session);
  const step = 300;
  let t = now - (now % step) + step;
  for (let i = 0; i < 10 * 288; i += 1, t += step) if (isOpenAt(t, session) !== open) return { open, next: t };
  return { open, next: null };
};
