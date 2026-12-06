#!/usr/bin/env node
/**
 * 从 1024×1024 母图生成 Android 各密度启动图标（纯 Node，零依赖）。
 *
 * 为什么不用 sharp/imagemagick：构建机不一定有它们，而这个脚本要在任何一台
 * 装了 Node 的机器上跑得通（和 build-apk.mjs 同样的约束）。
 *
 * 缩放用 box filter（面积平均）：1024→48 是 21:1 的大幅缩小，双线性会明显振铃，
 * 面积平均对纯色块 + 硬边（这个 logo 就是这样）最稳。
 *
 * 用法：node scripts/make-android-icons.mjs <src1024.png> <resDir>
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const src = process.argv[2];
const resDir = process.argv[3];
if (!src || !resDir) {
  console.error("用法: node scripts/make-android-icons.mjs <src1024.png> <resDir>");
  process.exit(2);
}

/** 极简 PNG 解码（只支持 8bit RGB/RGBA/灰度，无隔行——icon-1024.png 就是 RGBA）。 */
function decodePng(buffer) {
  let p = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  let bitDepth = 8;
  const idat = [];
  let palette = null;
  while (p < buffer.length) {
    const len = buffer.readUInt32BE(p);
    const type = buffer.toString("latin1", p + 4, p + 8);
    const data = buffer.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error("不支持隔行 PNG");
    } else if (type === "PLTE") {
      palette = data;
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    p += 12 + len;
  }
  if (bitDepth !== 8) throw new Error("只支持 8bit PNG（当前 " + bitDepth + "）");
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : colorType === 4 ? 2 : 4;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(height * stride);
  let pos = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[pos];
    pos += 1;
    const line = raw.subarray(pos, pos + stride);
    pos += stride;
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride);
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? cur[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const pp = a + b - c;
        const pa = Math.abs(pp - a);
        const pb = Math.abs(pp - b);
        const pc = Math.abs(pp - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[x] = v & 255;
    }
  }
  // 统一成 RGBA
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    if (channels === 4) {
      rgba[i * 4] = out[i * 4];
      rgba[i * 4 + 1] = out[i * 4 + 1];
      rgba[i * 4 + 2] = out[i * 4 + 2];
      rgba[i * 4 + 3] = out[i * 4 + 3];
    } else if (channels === 3) {
      rgba[i * 4] = out[i * 3];
      rgba[i * 4 + 1] = out[i * 3 + 1];
      rgba[i * 4 + 2] = out[i * 3 + 2];
      rgba[i * 4 + 3] = 255;
    } else if (channels === 1) {
      const v = out[i];
      rgba[i * 4] = v;
      rgba[i * 4 + 1] = v;
      rgba[i * 4 + 2] = v;
      rgba[i * 4 + 3] = 255;
    } else {
      const v = out[i * 2];
      rgba[i * 4] = v;
      rgba[i * 4 + 1] = v;
      rgba[i * 4 + 2] = v;
      rgba[i * 4 + 3] = out[i * 2 + 1];
    }
  }
  return { width, height, data: rgba };
}

/** 面积平均缩放（忽略 alpha 的加权问题：这份图 alpha 全 255，简化不会出错）。 */
function resize(image, size) {
  const { width, height, data } = image;
  const out = Buffer.alloc(size * size * 4);
  const rx = width / size;
  const ry = height / size;
  for (let y = 0; y < size; y += 1) {
    const y0 = Math.floor(y * ry);
    const y1 = Math.min(height, Math.max(y0 + 1, Math.floor((y + 1) * ry)));
    for (let x = 0; x < size; x += 1) {
      const x0 = Math.floor(x * rx);
      const x1 = Math.min(width, Math.max(x0 + 1, Math.floor((x + 1) * rx)));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;
      for (let sy = y0; sy < y1; sy += 1) {
        for (let sx = x0; sx < x1; sx += 1) {
          const i = (sy * width + sx) * 4;
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          a += data[i + 3];
          n += 1;
        }
      }
      const o = (y * size + x) * 4;
      out[o] = Math.round(r / n);
      out[o + 1] = Math.round(g / n);
      out[o + 2] = Math.round(b / n);
      out[o + 3] = Math.round(a / n);
    }
  }
  return { width: size, height: size, data: out };
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = -1;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/** 编码成 8bit RGBA PNG。level 9：图标只有几十 KB，压到底不会拖慢构建。 */
function encodePng(image) {
  const { width, height, data } = image;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Android 各密度：launcher 48dp 基准。 */
const DENSITIES = [
  { dir: "mipmap-mdpi", size: 48 },
  { dir: "mipmap-hdpi", size: 72 },
  { dir: "mipmap-xhdpi", size: 96 },
  { dir: "mipmap-xxhdpi", size: 144 },
  { dir: "mipmap-xxxhdpi", size: 192 },
];

const source = decodePng(fs.readFileSync(src));
const report = [];
for (const { dir, size } of DENSITIES) {
  const target = path.join(resDir, dir);
  fs.mkdirSync(target, { recursive: true });
  const scaled = resize(source, size);
  const file = path.join(target, "ic_launcher.png");
  fs.writeFileSync(file, encodePng(scaled));
  report.push({ file: path.relative(resDir, file), size });
}

// 圆形图标（Android 7.1+ 的自适应图标用不上，但某些启动器会取 roundIcon）
for (const { dir, size } of DENSITIES) {
  const target = path.join(resDir, dir);
  const scaled = resize(source, size);
  const radius = size / 2;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = x + 0.5 - radius;
      const dy = y + 0.5 - radius;
      // 边缘 1px 做软过渡，避免锯齿
      const distance = Math.sqrt(dx * dx + dy * dy);
      const alpha = distance <= radius - 1 ? 1 : distance >= radius ? 0 : radius - distance;
      const i = (y * size + x) * 4 + 3;
      scaled.data[i] = Math.round(scaled.data[i] * alpha);
    }
  }
  const file = path.join(target, "ic_launcher_round.png");
  fs.writeFileSync(file, encodePng(scaled));
  report.push({ file: path.relative(resDir, file), size });
}

console.log(JSON.stringify({ source: path.basename(src), written: report }, null, 2));
