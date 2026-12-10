// 本机加密存 Key（Gate、币安）。明文只在内存里用，从不写日志、不发回页面。
// Windows（本机）：DPAPI，绑当前 Windows 账户，明文只经过 PowerShell 的标准输入输出，不进命令行参数。
// Linux（云服务器）：AES-256-GCM，主密钥是单独一个只有服务账户能读的文件（QIPU_SECRET_KEY_FILE，默认数据目录旁边的 secret/master.key），
// 第一次用时自动生成。数据库或 Key 文件单独被拷走也解不开；整台机器被攻破则挡不住——所以云上只放必要的 Key。
import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const WINDOWS = process.platform === "win32";

const PS = (script, input) => new Promise((resolve, reject) => {
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true });
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  child.stderr.on("data", (chunk) => { err += chunk; });
  child.on("error", reject);
  child.on("close", (code) => code === 0 ? resolve(out.trim()) : reject(new Error(`DPAPI 失败：${err.trim().slice(0, 200) || code}`)));
  child.stdin.end(input, "utf8");
});
const PROTECT = "Add-Type -AssemblyName System.Security; $t=[Console]::In.ReadToEnd(); $b=[Text.Encoding]::UTF8.GetBytes($t); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser'))";
const UNPROTECT = "Add-Type -AssemblyName System.Security; $t=[Console]::In.ReadToEnd().Trim(); $b=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($t),$null,'CurrentUser'); [Console]::Out.Write([Text.Encoding]::UTF8.GetString($b))";

export const createSecretBox = ({ dir }) => {
  const keyFile = process.env.QIPU_SECRET_KEY_FILE || path.join(dir, "..", "secret", "master.key");
  const master = () => {
    if (!existsSync(keyFile)) {
      mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
      writeFileSync(keyFile, randomBytes(32).toString("base64"), { mode: 0o600, flag: "wx" });
    }
    const key = Buffer.from(readFileSync(keyFile, "utf8").trim(), "base64");
    if (key.length !== 32) throw new Error("主密钥文件损坏");
    return key;
  };
  const sealSync = (text) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", master(), iv);
    const body = Buffer.concat([cipher.update(String(text), "utf8"), cipher.final()]);
    return `aes1:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64")}`;
  };
  const openSync = (blob) => {
    const raw = Buffer.from(String(blob).trim().replace(/^aes1:/, ""), "base64");
    const decipher = createDecipheriv("aes-256-gcm", master(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  };
  return {
    // 加密文件的扩展名：Windows 沿用以前的 .dpapi
    ext: WINDOWS ? ".dpapi" : ".key",
    protect: async (text) => (WINDOWS ? PS(PROTECT, text) : sealSync(text)),
    unprotect: async (blob) => (WINDOWS ? PS(UNPROTECT, blob) : openSync(blob)),
    // 同步版只在 Linux 上有（币安 Key 的读取是同步的）
    unprotectSync: (blob) => { if (WINDOWS) throw new Error("Windows 上请用 .env 配币安 Key"); return openSync(blob); },
    protectSync: (text) => { if (WINDOWS) throw new Error("Windows 上请用 .env 配币安 Key"); return sealSync(text); },
  };
};
