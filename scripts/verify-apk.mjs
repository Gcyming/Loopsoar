/**
 * APK 载荷校验：确认打进 assets 的运行时与源目录逐字节一致，且条目名没有反斜杠。
 * 为什么需要：Windows 版 aapt2 会把 -A 的路径分隔符写进 zip 条目名，
 * Android 的 AssetManager.list() 因此拿不到子目录，首启解压会静默失败。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const apk = process.argv[2];
const runtime = process.argv[3];
if (!apk || !runtime) {
  console.error("用法: node scripts/verify-apk.mjs <apk> <runtimeDir>");
  process.exit(2);
}

const buf = fs.readFileSync(apk);
let eocd = -1;
for (let i = buf.length - 22; i >= 0 && i > buf.length - 70_000; i -= 1) {
  if (buf.readUInt32LE(i) === 0x06054b50) {
    eocd = i;
    break;
  }
}
if (eocd < 0) throw new Error("找不到 EOCD 记录，文件可能不是 zip");

const total = buf.readUInt16LE(eocd + 10);
const cdOffset = buf.readUInt32LE(eocd + 16);
const entries = [];
let p = cdOffset;
for (let i = 0; i < total; i += 1) {
  if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("中央目录损坏 @" + p);
  const method = buf.readUInt16LE(p + 10);
  const csize = buf.readUInt32LE(p + 20);
  const usize = buf.readUInt32LE(p + 24);
  const nameLen = buf.readUInt16LE(p + 28);
  const extraLen = buf.readUInt16LE(p + 30);
  const commentLen = buf.readUInt16LE(p + 32);
  const lho = buf.readUInt32LE(p + 42);
  const name = buf.slice(p + 46, p + 46 + nameLen).toString("utf8");
  entries.push({ name, method, csize, usize, lho });
  p += 46 + nameLen + extraLen + commentLen;
}

function readEntry(entry) {
  const nameLen = buf.readUInt16LE(entry.lho + 26);
  const extraLen = buf.readUInt16LE(entry.lho + 28);
  const start = entry.lho + 30 + nameLen + extraLen;
  const raw = buf.subarray(start, start + entry.csize);
  return entry.method === 8 ? zlib.inflateRawSync(raw) : raw;
}

const sha = (data) => crypto.createHash("sha256").update(data).digest("hex");
const report = { apk: path.basename(apk), bytes: buf.length, entries: total, assets: 0, backslashNames: [], mismatches: [], checked: 0 };

for (const entry of entries) {
  if (!entry.name.startsWith("assets/")) continue;
  report.assets += 1;
  if (entry.name.includes("\\")) report.backslashNames.push(entry.name);
}

// 逐字节对比 assets/runtime 与 runtime 源目录
for (const entry of entries) {
  if (!entry.name.startsWith("assets/runtime/")) continue;
  const relative = entry.name.slice("assets/runtime/".length);
  const source = path.join(runtime, relative.split("/").join(path.sep));
  if (!fs.existsSync(source)) {
    report.mismatches.push({ file: entry.name, reason: "源目录缺少该文件" });
    continue;
  }
  const packed = readEntry(entry);
  const original = fs.readFileSync(source);
  report.checked += 1;
  if (sha(packed) !== sha(original)) {
    report.mismatches.push({ file: entry.name, reason: "内容不一致", packed: packed.length, original: original.length });
  }
}

const dex = entries.find((entry) => entry.name === "classes.dex");
report.classesDexBytes = dex ? dex.usize : 0;

console.log(JSON.stringify(report, null, 2));
process.exit(report.mismatches.length === 0 && report.backslashNames.length === 0 && report.classesDexBytes > 0 ? 0 : 1);
