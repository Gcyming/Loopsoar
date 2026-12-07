#!/usr/bin/env node
/**
 * Loopsoar Android APK 打包流水线（Windows / 纯 Node，无第三方依赖）
 * ------------------------------------------------------------------
 * 把「runtime 目录 + android 工程源码」打成可安装、已签名的 APK。
 *
 * 用法：
 *   node scripts/build-apk.mjs --runtime <runtimeDir> --android <androidSrcDir>
 *        --out <apkPath> --version-name 0.3.0 --version-code 4
 *        [--keystore <path> --ks-pass <pass> --ks-key-alias loopsoar --ks-key-pass <pass>]
 *        [--sdk <androidSdkRoot>] [--build-tools 35.0.0] [--platform android-36]
 *        [--java-home <jdk>] [--min-sdk 23] [--target-sdk 28] [--src-lang 8]
 *        [--jni-libs <dir>] [--work <workDir>] [--force-assets] [--clean] [--keep-work] [--quiet] [--help]
 *
 * 流水线（固定顺序）：
 *   [1] 同步 runtime -> <work>/assets/runtime（增量，保留 mtime）
 *   [2] 生成打了版本号的 Manifest 副本（不改原文件）
 *   [3] javac -source 8 -target 8 -encoding UTF-8  -> <work>/classes
 *   [4] aapt2 compile --dir res -> <work>/res.zip
 *   [5] aapt2 link -A assets -I android.jar -> <work>/unsigned.apk
 *   [6] d8 --min-api <minSdk> -> <work>/dex/classes.dex
 *   [7] 纯 Node 重打包：把 classes.dex 写进 apk（不引 zip 库）
 *   [8] zipalign -p 4
 *   [9] keytool 生成 keystore（缺失时）+ apksigner sign（v1+v2）
 *   [10] apksigner verify + aapt dump badging 校验
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MOBILE_ROOT = path.resolve(__dirname, '..');
const BUILD_ROOT = path.resolve(MOBILE_ROOT, '..');

// ------------------------------------------------------------------ args
const argv = process.argv.slice(2);

function opt(name, fallback) {
  const i = argv.indexOf('--' + name);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  if (v === undefined || v.startsWith('--')) return true;
  return v;
}
function has(name) { return argv.includes('--' + name); }

const USAGE = [
  '用法: node scripts/build-apk.mjs --runtime <dir> [--android <dir>] [--out <apk>]',
  '      [--version-name <s>] [--version-code <n>] [--min-sdk 23] [--target-sdk 28]',
  '      [--keystore <jks>] [--ks-pass <pass>] [--ks-key-alias <alias>] [--ks-key-pass <pass>]',
  '      [--sdk <androidSdkRoot>] [--build-tools <ver|dir>] [--platform <android-NN>] [--java-home <jdk>]',
  '      [--jni-libs <dir>]  原生 .so 目录（<dir>/<abi>/*.so），打进 APK 的 lib/<abi>/',
  '      [--work <dir>] [--force-assets] [--clean] [--keep-work] [--quiet]',
  '',
  '环境变量: ANDROID_HOME / ANDROID_SDK_ROOT / JAVA_HOME / SOURCE_DATE_EPOCH',
  '默认: android=<repo>/_mobile-build/loopsoar-mobile/android  out=<repo>/_mobile-build/out/Loopsoar-<ver>.apk',
].join(String.fromCharCode(10));
if (has('help') || has('h')) {
  process.stdout.write(USAGE + String.fromCharCode(10));
  process.exit(0);
}

const JNI_LIBS_DIR = (() => {
  const raw = opt('jni-libs', null);
  return typeof raw === 'string' ? path.resolve(raw) : null;
})();

const QUIET = has('quiet');
function log(msg) { if (!QUIET) process.stdout.write(msg + '\n'); }
function die(msg) {
  process.stderr.write('\n[FATAL] ' + msg + '\n');
  process.exit(1);
}

// ------------------------------------------------------------------ tools
function run(label, cmd, args, opts = {}) {
  log('[' + label + '] ' + path.basename(cmd) + ' ' + args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' '));
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.error) throw new Error('[' + label + '] 启动失败: ' + cmd + ' -> ' + res.error.message);
  const out = (res.stdout || '') + (res.stderr || '');
  if (res.status !== 0) {
    process.stderr.write('\n--- ' + label + ' stdout ---\n' + (res.stdout || '') + '\n');
    process.stderr.write('--- ' + label + ' stderr ---\n' + (res.stderr || '') + '\n');
    throw new Error('[' + label + '] 退出码 ' + res.status);
  }
  if (opts.echo && out.trim()) log(out.trim());
  return out;
}

/** 目录里挑版本号最大的子目录（名字形如 1.2.3 / android-35） */
function pickHighest(parent, pattern, probe) {
  if (!fs.existsSync(parent)) return null;
  const cands = fs.readdirSync(parent, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((n) => pattern.test(n))
    .filter((n) => !probe || probe(path.join(parent, n)))
    .sort((a, b) => {
      const na = a.split(/[.\-]/).map(Number), nb = b.split(/[.\-]/).map(Number);
      for (let i = 0; i < Math.max(na.length, nb.length); i++) {
        const d = (na[i] || 0) - (nb[i] || 0);
        if (d) return d;
      }
      return 0;
    });
  return cands.length ? path.join(parent, cands[cands.length - 1]) : null;
}

function firstExisting(list) {
  for (const p of list) if (p && fs.existsSync(p)) return p;
  return null;
}

const SDK_ROOT = path.resolve(String(
  opt('sdk', process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || 'D:\\tool\\android-sdk'),
));

const BT_DIR = (() => {
  const explicit = opt('build-tools', null);
  if (explicit && explicit !== true) {
    const p = path.isAbsolute(String(explicit)) ? String(explicit) : path.join(SDK_ROOT, 'build-tools', String(explicit));
    if (!fs.existsSync(p)) die('build-tools 目录不存在: ' + p);
    return p;
  }
  const p = pickHighest(path.join(SDK_ROOT, 'build-tools'), /^\d+\.\d+\.\d+$/, (d) => fs.existsSync(path.join(d, 'aapt2.exe')));
  if (!p) die('在 ' + path.join(SDK_ROOT, 'build-tools') + ' 下找不到含 aapt2.exe 的 build-tools');
  return p;
})();

const PLATFORM_DIR = (() => {
  const explicit = opt('platform', null);
  if (explicit && explicit !== true) {
    const p = path.isAbsolute(String(explicit)) ? String(explicit) : path.join(SDK_ROOT, 'platforms', String(explicit));
    if (!fs.existsSync(path.join(p, 'android.jar'))) die('platform 下没有 android.jar: ' + p);
    return p;
  }
  const p = pickHighest(path.join(SDK_ROOT, 'platforms'), /^android-\d+$/, (d) => fs.existsSync(path.join(d, 'android.jar')));
  if (!p) die('在 ' + path.join(SDK_ROOT, 'platforms') + ' 下找不到 android.jar');
  return p;
})();

const ANDROID_JAR = path.join(PLATFORM_DIR, 'android.jar');
const EXE = process.platform === 'win32' ? '.exe' : '';
const AAPT2 = firstExisting([path.join(BT_DIR, 'aapt2' + EXE), path.join(BT_DIR, 'aapt2')]);
const AAPT = firstExisting([path.join(BT_DIR, 'aapt' + EXE), path.join(BT_DIR, 'aapt')]);
const ZIPALIGN = firstExisting([path.join(BT_DIR, 'zipalign' + EXE), path.join(BT_DIR, 'zipalign')]);
const D8_JAR = firstExisting([path.join(BT_DIR, 'lib', 'd8.jar'), path.join(BT_DIR, 'd8.jar')]);
const APKSIGNER_JAR = firstExisting([path.join(BT_DIR, 'lib', 'apksigner.jar'), path.join(BT_DIR, 'apksigner.jar')]);

if (!AAPT2) die('找不到 aapt2（' + BT_DIR + '）');
if (!ZIPALIGN) die('找不到 zipalign（' + BT_DIR + '）');
if (!D8_JAR) die('找不到 d8.jar（' + BT_DIR + '）');
if (!APKSIGNER_JAR) die('找不到 apksigner.jar（' + BT_DIR + '）');

const JAVA_HOME_ARG = opt('java-home', process.env.JAVA_HOME || null);
function javaBin(name) {
  if (JAVA_HOME_ARG && JAVA_HOME_ARG !== true) {
    const exe = path.join(String(JAVA_HOME_ARG), 'bin', process.platform === 'win32' ? name + '.exe' : name);
    if (fs.existsSync(exe)) return exe;
  }
  return process.platform === 'win32' ? name + '.exe' : name;
}
const JAVA = javaBin('java');
const JAVAC = javaBin('javac');
const KEYTOOL = javaBin('keytool');

// ------------------------------------------------------------------ paths
const RUNTIME_ARG = opt('runtime', null);
if (!RUNTIME_ARG || RUNTIME_ARG === true) {
  process.stderr.write('[FATAL] 缺少 --runtime <runtimeDir>\n\n' + USAGE + '\n');
  process.exit(2);
}
const RUNTIME_DIR = path.resolve(String(RUNTIME_ARG));
const ANDROID_DIR = path.resolve(String(opt('android', path.join(MOBILE_ROOT, 'android'))));
const VERSION_NAME = String(opt('version-name', '0.0.0'));
const VERSION_CODE = String(opt('version-code', '1'));
const MIN_SDK = String(opt('min-sdk', '23'));
const TARGET_SDK = String(opt('target-sdk', '28'));
const SRC_LANG = String(opt('src-lang', '8'));
const KS_PASS = String(opt('ks-pass', 'loopsoar2026')).replace(/^pass:/, '');
const KS_KEY_PASS = String(opt('ks-key-pass', KS_PASS)).replace(/^pass:/, '');
const KS_ALIAS = String(opt('ks-key-alias', 'loopsoar'));

const OUT_APK = path.resolve(String(opt('out', path.join(BUILD_ROOT, 'out', 'Loopsoar-' + VERSION_NAME + '.apk'))));
const WORK_DIR = path.resolve(String(opt('work', path.join(MOBILE_ROOT, '.build', 'apk'))));
const KS_PATH = path.resolve(String(opt('keystore', path.join(MOBILE_ROOT, 'android', 'keystore', 'loopsoar-release.jks'))));

if (!fs.existsSync(RUNTIME_DIR)) die('runtime 目录不存在: ' + RUNTIME_DIR);
if (!fs.existsSync(path.join(ANDROID_DIR, 'AndroidManifest.xml'))) die('android 工程缺少 AndroidManifest.xml: ' + ANDROID_DIR);

const D = {
  classes: path.join(WORK_DIR, 'classes'),
  dex: path.join(WORK_DIR, 'dex'),
  res: path.join(WORK_DIR, 'res.zip'),
  assets: path.join(WORK_DIR, 'assets'),
  manifest: path.join(WORK_DIR, 'AndroidManifest.xml'),
  unsigned: path.join(WORK_DIR, 'unsigned.apk'),
  withDex: path.join(WORK_DIR, 'with-dex.apk'),
  aligned: path.join(WORK_DIR, 'aligned.apk'),
  sources: path.join(WORK_DIR, 'sources.txt'),
  classesList: path.join(WORK_DIR, 'classes.txt'),
};

log('======== Loopsoar APK pipeline ========');
log('  runtime   : ' + RUNTIME_DIR);
log('  android   : ' + ANDROID_DIR);
log('  out       : ' + OUT_APK);
log('  version   : ' + VERSION_NAME + ' (' + VERSION_CODE + ')  minSdk ' + MIN_SDK + ' / targetSdk ' + TARGET_SDK);
log('  sdk       : ' + SDK_ROOT);
log('  build-tool: ' + BT_DIR);
log('  platform  : ' + PLATFORM_DIR);
log('  work      : ' + WORK_DIR);

// ------------------------------------------------------------------ [1] assets sync
function walk(dir, base, acc) {
  const root = base || dir;
  const out = acc || [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(abs, root, out);
    else if (ent.isFile()) out.push(path.relative(root, abs));
  }
  return out;
}

/** 增量同步：size/mtime 一致就跳过，mtime 回写保证下次还能跳过 */
function syncTree(srcRoot, dstRoot, force) {
  if (force && fs.existsSync(dstRoot)) fs.rmSync(dstRoot, { recursive: true, force: true });
  fs.mkdirSync(dstRoot, { recursive: true });
  let copied = 0, skipped = 0, bytes = 0;
  for (const rel of walk(srcRoot)) {
    const s = path.join(srcRoot, rel);
    const d = path.join(dstRoot, rel);
    const st = fs.statSync(s);
    fs.mkdirSync(path.dirname(d), { recursive: true });
    if (!force && fs.existsSync(d)) {
      const dt = fs.statSync(d);
      if (dt.size === st.size && Math.abs(dt.mtimeMs - st.mtimeMs) < 1000) { skipped++; continue; }
    }
    fs.copyFileSync(s, d);
    fs.utimesSync(d, st.atime, st.mtime);
    copied++; bytes += st.size;
  }
  return { copied, skipped, bytes };
}

// ------------------------------------------------------------------ [2] manifest
function prepareManifest() {
  const src = path.join(ANDROID_DIR, 'AndroidManifest.xml');
  let xml = fs.readFileSync(src, 'utf8');
  const setAttr = (attr, value) => {
    const re = new RegExp('(<manifest\\b[^>]*?\\s' + attr + '=)"[^"]*"', 'm');
    if (re.test(xml)) xml = xml.replace(re, '$1"' + value + '"');
    else xml = xml.replace(/<manifest\b/, '<manifest ' + attr + '="' + value + '"');
  };
  if (VERSION_CODE !== '1' || /android:versionCode=/.test(xml)) setAttr('android:versionCode', VERSION_CODE);
  if (VERSION_NAME !== '0.0.0' || /android:versionName=/.test(xml)) setAttr('android:versionName', VERSION_NAME);
  fs.writeFileSync(D.manifest, xml, 'utf8');

  const pkg = (/package="([^"]+)"/.exec(xml) || [])[1] || '(none)';
  const minSdkAttr = (/android:minSdkVersion="(\d+)"/.exec(xml) || [])[1] || '(none)';
  const targetSdkAttr = (/android:targetSdkVersion="(\d+)"/.exec(xml) || [])[1] || '(none)';
  if (minSdkAttr !== MIN_SDK) log('  ! Manifest minSdkVersion=' + minSdkAttr + ' vs --min-sdk ' + MIN_SDK + '（以命令行传给 aapt2）');
  if (targetSdkAttr !== TARGET_SDK) log('  ! Manifest targetSdkVersion=' + targetSdkAttr + ' vs --target-sdk ' + TARGET_SDK + '（以命令行传给 aapt2）');
  return { pkg, minSdkAttr, targetSdkAttr };
}

// ------------------------------------------------------------------ [7] pure-node zip
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c;
  }
  return t;
})();

function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function findEocd(buf) {
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw new Error('不是合法 zip：找不到 EOCD');
}

function readCentralDirectory(buf) {
  const eocd = findEocd(buf);
  const count = buf.readUInt16LE(eocd + 10);
  const size = buf.readUInt32LE(eocd + 12);
  const off = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || off === 0xffffffff) throw new Error('不支持 zip64');
  const entries = [];
  let p = off;
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('central directory 损坏 @' + p);
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const time = buf.readUInt16LE(p + 12);
    const date = buf.readUInt16LE(p + 14);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    entries.push({ name, flags, method, time, date, crc, compSize, uncompSize, localOff });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function entryPayload(buf, e) {
  const lo = e.localOff;
  if (buf.readUInt32LE(lo) !== 0x04034b50) throw new Error('local header 损坏: ' + e.name);
  const nameLen = buf.readUInt16LE(lo + 26);
  const extraLen = buf.readUInt16LE(lo + 28);
  const start = lo + 30 + nameLen + extraLen;
  return buf.subarray(start, start + e.compSize);
}

function dosTime(d) {
  return ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((Math.floor(d.getSeconds() / 2)) & 0x1f);
}
function dosDate(d) {
  return (((d.getFullYear() - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0xf) << 5) | (d.getDate() & 0x1f);
}

/**
 * 把 extraFiles 追加进 apk。已有条目按「压缩后的字节」原样搬运，
 * 不做解压/重压，避免 90MB payload 上的 CPU 与精度损失。
 */
function repackApk(apkIn, apkOut, extraFiles, stamp) {
  const buf = fs.readFileSync(apkIn);
  const src = readCentralDirectory(buf);
  // Windows 版 aapt2 会把 assets 的相对路径按 OS 分隔符写进 zip 条目名
  // （assets/runtime\bin\node），Android AssetManager 只认 '/'，这里统一归一化。
  const norm = (n) => n.replace(/\\/g, '/');
  const seen = new Set(src.map((e) => norm(e.name)));
  let renamed = 0;
  const items = src.map((e) => {
    const name = norm(e.name);
    if (name !== e.name) renamed++;
    return {
    name, method: e.method, time: e.time, date: e.date,
    crc: e.crc >>> 0, compSize: e.compSize, uncompSize: e.uncompSize,
    data: entryPayload(buf, e),
    };
  });
  if (renamed) log('  ! 修正 ' + renamed + ' 个含反斜杠的条目名（Windows aapt2 路径分隔符）');
  const now = stamp instanceof Date ? stamp : new Date();
  for (const f of extraFiles) {
    if (seen.has(f.name)) throw new Error('apk 里已经有同名条目: ' + f.name);
    const raw = fs.readFileSync(f.path);
    const comp = zlib.deflateRawSync(raw, { level: 9 });
    items.push({
      name: f.name, method: 8, time: dosTime(now), date: dosDate(now),
      crc: crc32(raw), compSize: comp.length, uncompSize: raw.length, data: comp,
    });
    log('  + ' + f.name + '  ' + raw.length + ' -> ' + comp.length + ' 字节（deflate）');
  }

  fs.mkdirSync(path.dirname(apkOut), { recursive: true });
  const fd = fs.openSync(apkOut, 'w');
  let offset = 0;
  const cd = [];
  const write = (b) => { fs.writeSync(fd, b, 0, b.length); offset += b.length; };
  try {
    for (const it of items) {
      const nameBuf = Buffer.from(it.name, 'utf8');
      const utf8Flag = /[^\x00-\x7F]/.test(it.name) ? 0x0800 : 0;
      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0);
      lh.writeUInt16LE(20, 4);
      lh.writeUInt16LE(utf8Flag, 6);
      lh.writeUInt16LE(it.method, 8);
      lh.writeUInt16LE(it.time, 10);
      lh.writeUInt16LE(it.date, 12);
      lh.writeUInt32LE(it.crc >>> 0, 14);
      lh.writeUInt32LE(it.compSize, 18);
      lh.writeUInt32LE(it.uncompSize, 22);
      lh.writeUInt16LE(nameBuf.length, 26);
      lh.writeUInt16LE(0, 28);
      cd.push({ it, nameBuf, utf8Flag, localOffset: offset });
      write(lh);
      write(nameBuf);
      write(it.data);
    }
    const cdStart = offset;
    for (const row of cd) {
      const it = row.it;
      const h = Buffer.alloc(46);
      h.writeUInt32LE(0x02014b50, 0);
      h.writeUInt16LE(0x031e, 4);
      h.writeUInt16LE(20, 6);
      h.writeUInt16LE(row.utf8Flag, 8);
      h.writeUInt16LE(it.method, 10);
      h.writeUInt16LE(it.time, 12);
      h.writeUInt16LE(it.date, 14);
      h.writeUInt32LE(it.crc >>> 0, 16);
      h.writeUInt32LE(it.compSize, 20);
      h.writeUInt32LE(it.uncompSize, 24);
      h.writeUInt16LE(row.nameBuf.length, 28);
      h.writeUInt16LE(0, 30);
      h.writeUInt16LE(0, 32);
      h.writeUInt16LE(0, 34);
      h.writeUInt16LE(0, 36);
      h.writeUInt32LE(it.name.endsWith('/') ? (0o40755 << 16) >>> 0 : (0o100644 << 16) >>> 0, 38);
      h.writeUInt32LE(row.localOffset, 42);
      write(h);
      write(row.nameBuf);
    }
    const cdSize = offset - cdStart;
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(cd.length, 8);
    eocd.writeUInt16LE(cd.length, 10);
    eocd.writeUInt32LE(cdSize, 12);
    eocd.writeUInt32LE(cdStart, 16);
    eocd.writeUInt16LE(0, 20);
    write(eocd);
  } finally {
    fs.closeSync(fd);
  }
  return fs.statSync(apkOut).size;
}

// ------------------------------------------------------------------ main
try {
  // 只清理构建中间物，保留 assets/runtime 缓存（93MB，增量同步靠它）——除非 --clean
  if (has('clean')) {
    fs.rmSync(WORK_DIR, { recursive: true, force: true });
  } else {
    for (const p of [D.classes, D.dex]) fs.rmSync(p, { recursive: true, force: true });
    for (const p of [D.res, D.manifest, D.unsigned, D.withDex, D.aligned]) fs.rmSync(p, { force: true });
  }
  fs.mkdirSync(WORK_DIR, { recursive: true });

  // [1] assets
  const syncRes = syncTree(RUNTIME_DIR, path.join(D.assets, 'runtime'), has('force-assets'));
  log('[1/10] assets/runtime 同步：复制 ' + syncRes.copied + ' 个文件 (' + (syncRes.bytes / 1048576).toFixed(1) + ' MB)，跳过 ' + syncRes.skipped);

  // [2] manifest
  const man = prepareManifest();
  log('[2/10] Manifest：package=' + man.pkg + ' minSdk=' + man.minSdkAttr + ' targetSdk=' + man.targetSdkAttr + ' -> ' + VERSION_NAME + '(' + VERSION_CODE + ')');

  // [3] javac
  const srcRoot = path.join(ANDROID_DIR, 'src');
  const javas = fs.existsSync(srcRoot) ? walk(srcRoot).filter((f) => f.endsWith('.java')) : [];
  if (!javas.length) die('src 下没有 .java：' + srcRoot);
  // javac 的 @argfile 按**空白**切分参数，路径里有空格（"Parent file"）就会被拆成
  // 两个"文件名"。argfile 支持用双引号包住整条路径，这里逐行加引号。
  fs.writeFileSync(
    D.sources,
    javas.map((f) => '"' + path.join(srcRoot, f).replace(/\\/g, '/') + '"').join('\n') + '\n',
    'utf8',
  );
  fs.mkdirSync(D.classes, { recursive: true });
  run('3/10 javac', JAVAC, [
    '-source', SRC_LANG, '-target', SRC_LANG,
    '-Xlint:-options', '-encoding', 'UTF-8', '-nowarn',
    '-classpath', ANDROID_JAR,
    '-d', D.classes,
    '@' + D.sources,
  ]);
  const classFiles = walk(D.classes).filter((f) => f.endsWith('.class'));
  log('        -> ' + classFiles.length + ' 个 class');

  // [4] aapt2 compile
  run('4/10 aapt2 compile', AAPT2, ['compile', '--dir', path.join(ANDROID_DIR, 'res'), '-o', D.res]);

  // [5] aapt2 link
  run('5/10 aapt2 link', AAPT2, [
    'link', '-o', D.unsigned,
    '-I', ANDROID_JAR,
    '--manifest', D.manifest,
    '--min-sdk-version', MIN_SDK,
    '--target-sdk-version', TARGET_SDK,
    '--auto-add-overlay',
    '-A', D.assets,
    D.res,
  ]);
  log('        -> unsigned.apk ' + fs.statSync(D.unsigned).size + ' 字节');

  // [6] d8
  fs.mkdirSync(D.dex, { recursive: true });
  fs.writeFileSync(D.classesList, walk(D.classes).filter((f) => f.endsWith('.class'))
    .map((f) => path.join(D.classes, f).replace(/\\/g, '/')).join('\n') + '\n', 'utf8');
  run('6/10 d8', JAVA, [
    '-cp', D8_JAR, 'com.android.tools.r8.D8',
    '--release', '--min-api', MIN_SDK,
    '--lib', ANDROID_JAR,
    '--output', D.dex,
    '@' + D.classesList,
  ]);
  const dexPath = path.join(D.dex, 'classes.dex');
  if (!fs.existsSync(dexPath)) die('d8 没有产出 classes.dex');
  log('        -> classes.dex ' + fs.statSync(dexPath).size + ' 字节');

  // [7] merge dex（纯 Node 重打包）
  // 时间戳取「最新源码 mtime」而不是 now()：同样输入产出逐字节相同的 APK（可用 SOURCE_DATE_EPOCH 覆盖）
  const epoch = process.env.SOURCE_DATE_EPOCH ? Number(process.env.SOURCE_DATE_EPOCH) * 1000 : 0;
  const stamp = epoch > 0 ? new Date(epoch) : new Date(Math.max(...javas.map((f) => fs.statSync(path.join(srcRoot, f)).mtimeMs)));
  // 原生 .so 必须走 lib/<abi>/：Android 7+ 的 linker 不再从应用私有目录 / LD_LIBRARY_PATH 解析
  // 依赖库（默认命名空间只含 nativeLibraryDir 与系统目录）。把 .so 放进 lib/<abi>/ 后，
  // 安装时会被解压到 nativeLibraryDir，node.real 的 DT_NEEDED 才能被解析到。
  const jniExtras = [];
  if (JNI_LIBS_DIR && fs.existsSync(JNI_LIBS_DIR)) {
    for (const abi of fs.readdirSync(JNI_LIBS_DIR)) {
      const abiDir = path.join(JNI_LIBS_DIR, abi);
      if (!fs.statSync(abiDir).isDirectory()) continue;
      for (const file of fs.readdirSync(abiDir)) {
        if (!file.endsWith('.so')) continue;
        const full = path.join(abiDir, file);
        jniExtras.push({ name: 'lib/' + abi + '/' + file, path: full });
      }
    }
    log('  + 原生库 ' + jniExtras.length + ' 个（' + JNI_LIBS_DIR + '）');
  }
  const mergedSize = repackApk(
    D.unsigned,
    D.withDex,
    [{ name: 'classes.dex', path: dexPath }, ...jniExtras],
    stamp,
  );
  log('[7/10] 合入 classes.dex 与原生库 -> ' + mergedSize + ' 字节');

  // [8] zipalign
  run('8/10 zipalign', ZIPALIGN, ['-f', '-p', '4', D.withDex, D.aligned]);

  // [9a] keystore
  if (!fs.existsSync(KS_PATH)) {
    fs.mkdirSync(path.dirname(KS_PATH), { recursive: true });
    log('[9/10] keystore 不存在，keytool 生成：' + KS_PATH);
    run('9/10 keytool', KEYTOOL, [
      '-genkeypair', '-keystore', KS_PATH,
      '-storepass', KS_PASS, '-keypass', KS_KEY_PASS,
      '-alias', KS_ALIAS, '-keyalg', 'RSA', '-keysize', '2048',
      '-validity', '10000',
      '-dname', 'CN=Loopsoar Mobile, OU=Loopsoar, O=Loopsoar, L=Unknown, ST=Unknown, C=CN',
    ]);
  } else {
    log('[9/10] 复用 keystore：' + KS_PATH);
  }

  // [9b] sign（v1 + v2）
  fs.mkdirSync(path.dirname(OUT_APK), { recursive: true });
  run('9/10 apksigner sign', JAVA, [
    '-jar', APKSIGNER_JAR, 'sign',
    '--ks', KS_PATH,
    '--ks-key-alias', KS_ALIAS,
    '--ks-pass', 'pass:' + KS_PASS,
    '--key-pass', 'pass:' + KS_KEY_PASS,
    '--v1-signing-enabled', 'true',
    '--v2-signing-enabled', 'true',
    '--v3-signing-enabled', 'false',
    '--v4-signing-enabled', 'false',
    '--out', OUT_APK,
    D.aligned,
  ]);

  // [10] verify
  const verify = run('10/10 apksigner verify', JAVA, ['-jar', APKSIGNER_JAR, 'verify', '--verbose', '--print-certs', OUT_APK]);
  const badging = AAPT ? run('10/10 aapt badging', AAPT, ['dump', 'badging', OUT_APK]) : '';
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(OUT_APK)).digest('hex');
  const size = fs.statSync(OUT_APK).size;

  const badLines = badging.split(/\r?\n/).filter((l) =>
    /^package:/.test(l) || /^native-code:/.test(l) || /^launchable-activity:/.test(l) ||
    /^sdkVersion:/.test(l) || /^targetSdkVersion:/.test(l));

  const certLine = verify.split(/\r?\n/).find((l) => l.indexOf('certificate SHA-256 digest') >= 0) || '';
  const schemes = verify.split(/\r?\n/).filter((l) => /^Verified using v/.test(l)).map((l) => l.trim());

  const summary = {
    ok: true,
    apk: OUT_APK,
    bytes: size,
    sha256,
    versionName: VERSION_NAME,
    versionCode: Number(VERSION_CODE),
    minSdk: Number(MIN_SDK),
    targetSdk: Number(TARGET_SDK),
    package: man.pkg,
    badging: badLines,
    schemes,
    certificateSha256: (certLine.split(':').pop() || '').trim(),
    keystore: KS_PATH,
    keyAlias: KS_ALIAS,
    buildTools: path.basename(BT_DIR),
    platform: path.basename(PLATFORM_DIR),
    java: String(JAVA_HOME_ARG || 'PATH'),
    runtimeDir: RUNTIME_DIR,
    assetFiles: syncRes.copied + syncRes.skipped,
  };
  const jsonPath = OUT_APK.replace(/\.apk$/i, '') + '.build.json';
  fs.writeFileSync(jsonPath, JSON.stringify(summary, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(WORK_DIR, 'build-result.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');

  log('');
  log('======== 构建成功 ========');
  log('  APK        : ' + OUT_APK);
  log('  bytes      : ' + size + '  (' + (size / 1048576).toFixed(2) + ' MiB)');
  log('  sha256     : ' + sha256);
  log('  cert SHA256: ' + summary.certificateSha256);
  for (const l of badLines) log('  ' + l);
  for (const l of schemes) log('  ' + l);
  log('  meta       : ' + jsonPath);

  if (!has('keep-work')) {
    // 保留 assets/runtime 作为下次构建的增量缓存；其余中间物清掉
    fs.rmSync(D.classes, { recursive: true, force: true });
    fs.rmSync(D.dex, { recursive: true, force: true });
    for (const p of [D.res, D.unsigned, D.withDex, D.aligned]) fs.rmSync(p, { force: true });
  }
  process.exit(0);
} catch (err) {
  process.stderr.write('\n[BUILD FAILED] ' + (err && err.message ? err.message : String(err)) + '\n');
  process.exit(1);
}
