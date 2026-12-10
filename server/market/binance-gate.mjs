// 币安限流的统一闸门。所有发往币安的请求（K 线、行情、成交同步）都先过这里：
// - 任何一个请求收到 429（限流）或 418（IP 被临时封禁），所有币安请求都暂停到 retry-after 给的时间，
//   因为封禁期间继续请求会让封禁时间越来越长；
// - 按币安响应头里「这一分钟已经用掉的权重」放慢节奏，快到上限就等到下一分钟（回测一次要拉几百页 K 线）。
const SAFE_WEIGHT = 1600; // 币安合约每分钟上限 2400，留出余量给图表和同步
let blockedUntil = 0;
let usedWeight = 0;
let weightMinute = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const isBinanceUrl = (url) => { try { return /(^|\.)binance\.com$/.test(new URL(url).hostname); } catch { return false; } };
export const binanceBlockedUntil = () => (Date.now() < blockedUntil ? blockedUntil : 0);

export class BinanceBlockedError extends Error {
  constructor() {
    super(`币安限流中，约 ${Math.ceil((blockedUntil - Date.now()) / 60_000)} 分钟后恢复`);
    this.code = "BINANCE_BLOCKED";
  }
}

export const beforeBinanceRequest = async () => {
  if (Date.now() < blockedUntil) throw new BinanceBlockedError();
  const minute = Math.floor(Date.now() / 60_000);
  if (minute === weightMinute && usedWeight >= SAFE_WEIGHT) {
    await sleep((minute + 1) * 60_000 - Date.now() + 500);
    if (Date.now() < blockedUntil) throw new BinanceBlockedError();
  }
};

export const afterBinanceResponse = (response) => {
  const header = (name) => response.headers?.get?.(name) ?? null;
  const weight = Number(header("x-mbx-used-weight-1m"));
  if (Number.isFinite(weight) && weight > 0) {
    usedWeight = weight;
    weightMinute = Math.floor(Date.now() / 60_000);
  }
  if (response.status === 429 || response.status === 418) {
    const retryAfter = Number(header("retry-after"));
    blockedUntil = Math.max(blockedUntil, Date.now() + (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 120) * 1000);
    return false;
  }
  return true;
};
