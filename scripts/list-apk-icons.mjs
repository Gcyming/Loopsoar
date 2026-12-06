import fs from 'node:fs';
import zlib from 'node:zlib';
const apk = process.argv[2];
const buf = fs.readFileSync(apk);
let eocd = -1;
for (let i = buf.length - 22; i >= 0 && i > buf.length - 70000; i -= 1) {
  if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
}
const total = buf.readUInt16LE(eocd + 10);
const cdOff = buf.readUInt32LE(eocd + 16);
const names = [];
let p = cdOff;
for (let i = 0; i < total; i += 1) {
  const nameLen = buf.readUInt16LE(p + 28);
  const extraLen = buf.readUInt16LE(p + 30);
  const cmtLen = buf.readUInt16LE(p + 32);
  names.push(buf.slice(p + 46, p + 46 + nameLen).toString('utf8'));
  p += 46 + nameLen + extraLen + cmtLen;
}
const icons = names.filter((n) => /^res\/mipmap/.test(n));
const web = names.filter((n) => /^assets\/runtime\/web\//.test(n));
console.log(JSON.stringify({ total: names.length, icons: icons.length, iconSample: icons.slice(0, 8), web: web.slice(0, 6) }, null, 1));
