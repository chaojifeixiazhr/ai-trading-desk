// 显示格式。颜色按 A 股习惯：盈利红、亏损绿。
export const tone = (value: number | null | undefined) => {
  const number = Number(value);
  if (!Number.isFinite(number) || Math.abs(number) < 0.005) return "flat";
  return number > 0 ? "up" : "down";
};
export const yuan = (value: number | null | undefined, digits = 0) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  const fixed = Math.abs(number).toFixed(digits);
  return `${number < 0 && Number(fixed) !== 0 ? "−" : number > 0 && Number(fixed) !== 0 ? "+" : ""}¥${Number(fixed).toLocaleString("zh-CN", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
};
export const money = (value: number, currency: "CNY" | "USDT", digits = 2) => {
  const fixed = Math.abs(value).toFixed(digits);
  const sign = value < 0 && Number(fixed) !== 0 ? "−" : value > 0 && Number(fixed) !== 0 ? "+" : "";
  return currency === "USDT" ? `${sign}${fixed} U` : `${sign}¥${fixed}`;
};
export const pct = (value: number | null | undefined, digits = 1, signed = false) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  const fixed = number.toFixed(digits);
  return `${signed && number > 0 && Number(fixed) !== 0 ? "+" : ""}${Number(fixed) === 0 ? (0).toFixed(digits) : fixed}%`;
};
export const ratio = (value: number | null | undefined, digits = 2) => (value == null || !Number.isFinite(value) ? "—" : value.toFixed(digits));
export const duration = (ms: number | null | undefined) => {
  if (ms == null) return "—";
  const minutes = ms / 60_000;
  if (minutes < 1) return `${Math.round(ms / 1000)} 秒`;
  if (minutes < 60) return `${Math.round(minutes)} 分钟`;
  if (minutes < 1440) return `${(minutes / 60).toFixed(1)} 小时`;
  return `${(minutes / 1440).toFixed(1)} 天`;
};
const pad = (value: number) => String(value).padStart(2, "0");
export const dateTime = (ms: number) => {
  const date = new Date(ms + 8 * 3600_000);
  return `${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
};
export const fullDateTime = (ms: number) => {
  const date = new Date(ms + 8 * 3600_000);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
};
export const price = (value: number | null | undefined) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  const digits = number >= 1000 ? 2 : number >= 10 ? 3 : number >= 1 ? 4 : 6;
  return number.toFixed(digits);
};
export const marketLabel = (market: string) => (market === "binance" ? "币安" : market === "gate" ? "Gate" : "A股");
export const ago = (ms: number | null | undefined) => {
  if (!ms) return "从未";
  const seconds = Math.floor((Date.now() - ms) / 1000);
  if (seconds < 60) return "刚刚";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`;
  return `${Math.floor(seconds / 86400)} 天前`;
};
