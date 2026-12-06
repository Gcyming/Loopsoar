/**
 * 把 Termux 运行时改造成 Android 可加载的 JNI 布局。
 *
 * 必须做这一步的原因（实测踩出来的）：
 *   Android 7+ 的 linker 只在「默认命名空间」里解析 DT_NEEDED，而默认命名空间只含
 *   nativeLibraryDir 与系统目录——应用私有目录里的 .so 即使 LD_LIBRARY_PATH 指过去，
 *   也只能直接 dlopen 成功，它**自己的依赖**仍然解析失败：
 *     library "libicudata.so.79" not found: needed by .../lib/libicuuc.so.79 in namespace (default)
 *   而 APK 的 lib/<abi>/ 会被解压进 nativeLibraryDir，那里才是安全区。
 *
 * 但 nativeLibraryDir 只收「文件名严格是 lib*.so」的文件（PackageManager 的 .so 过滤），
 * 于是 libcrypto.so.3 / libicudata.so.79 这类带版本号的会被静默跳过。
 *
 * 做法（不改语义、不需要 patchelf）：
 *   1. 把每个 ELF 里出现的 "libX.so.N" 就地替换成 "libX.so"（更短，用 NUL 补齐）；
 *      字符串表项以 NUL 结尾，缩短不改变任何偏移，所以整张表仍然合法。
 *   2. 文件按新名字复制到 <out>/<abi>/。
 * 这样 node.real 的 DT_NEEDED 与各 .so 的互相引用都指向严格 lib*.so 的名字。
 *
 * python 运行时同理（PYTHONHOME 指向 <runtimeDir>/python）：
 *   <runtimeDir>/python/bin/python3*               就地缩短（原样留在 assets 里）
 *   <runtimeDir>/python/lib/python3.X/lib-dynload/*.so  就地缩短（扩展模块的 DT_NEEDED）
 *   <runtimeDir>/python/lib/*.so                   就地缩短，并按 libX.so 复制进 <outDir>/<abi>
 * 与 node 重名的库（libc++_shared / libssl / libcrypto / libffi / libsqlite3 / libz）
 * 只保留 node 那一份，不重复复制。
 *
 * 用法：node scripts/normalize-jni.mjs <runtimeDir> <outDir> [abi]
 */
import fs from "node:fs";
import path from "node:path";

const runtimeDir = process.argv[2];
const outDir = process.argv[3];
const abi = process.argv[4] ?? "arm64-v8a";
if (!runtimeDir || !outDir) {
  console.error("用法: node scripts/normalize-jni.mjs <runtimeDir> <outDir> [abi]");
  process.exit(2);
}

/** 把一个 ELF 缓冲区里所有 libX.so.N 就地缩短为 libX.so（NUL 补齐）。 */
function normalizeElf(buffer) {
  const text = buffer.toString("latin1");
  const pattern = /lib[A-Za-z0-9_+.-]*?\.so\.[0-9]+(?:\.[0-9]+)*/g;
  const replacements = new Map();
  let match;
  while ((match = pattern.exec(text)) !== null) {
    if (replacements.has(match[0])) continue;
    replacements.set(match[0], match[0].replace(/\.so\.[0-9.]+$/, ".so"));
  }
  if (replacements.size === 0) return { buffer, replacements };
  let out = buffer;
  for (const [from, to] of replacements) {
    const fromBuf = Buffer.from(from, "latin1");
    const toBuf = Buffer.from(to.padEnd(fromBuf.length, "\0"), "latin1");
    // indexOf 逐次前进：同一个名字可能在字符串表与符号名里各出现一次
    let at = 0;
    while ((at = out.indexOf(fromBuf, at)) !== -1) {
      toBuf.copy(out, at);
      at += toBuf.length;
    }
  }
  return { buffer: out, replacements };
}

function readElf(file) {
  const buffer = fs.readFileSync(file);
  if (buffer.length < 4 || buffer[0] !== 0x7f || buffer[1] !== 0x45 || buffer[2] !== 0x4c || buffer[3] !== 0x46) {
    return null;
  }
  return buffer;
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(path.join(outDir, abi), { recursive: true });

const report = { abi, files: [], renames: [] };

/** 目标文件名：剥掉版本后缀，确保严格 lib*.so。 */
function targetName(name) {
  return name.replace(/\.so\.[0-9.]+$/, ".so");
}

// 1) 依赖库
const libDir = path.join(runtimeDir, "lib");
for (const name of fs.existsSync(libDir) ? fs.readdirSync(libDir) : []) {
  if (!name.endsWith(".so") && !/\.so\.[0-9]/.test(name)) continue;
  const source = path.join(libDir, name);
  const buffer = readElf(source);
  if (!buffer) continue;
  const { buffer: patched, replacements } = normalizeElf(buffer);
  const outputName = targetName(name);
  const dest = path.join(outDir, abi, outputName);
  fs.writeFileSync(dest, patched);
  for (const [from, to] of replacements) report.renames.push({ file: outputName, from, to });
  report.files.push({ name: outputName, bytes: patched.length });
}

// 2) node.real：同样处理，但它在 bin/ 下，由 APK 的 assets 提供（不是 JNI 目录）。
const nodePath = path.join(runtimeDir, "bin", "node.real");
if (fs.existsSync(nodePath)) {
  const buffer = readElf(nodePath);
  if (buffer) {
    const { buffer: patched, replacements } = normalizeElf(buffer);
    fs.writeFileSync(nodePath, patched);
    for (const [from, to] of replacements) report.renames.push({ file: "bin/node.real", from, to });
    report.node = { bytes: patched.length, patched: replacements.size > 0 };
  }
}

// 3) python：主二进制 + python/lib 顶层依赖 + stdlib 的 lib-dynload 扩展模块
//    python 的 .so 与 node 的不同点在于量多且分散：扩展模块留在 assets（dlopen 走私有目录），
//    但它们自己的 DT_NEEDED 一样要在 nativeLibraryDir 里解析，所以这些字符串必须一起缩短。
const pythonDir = path.join(runtimeDir, "python");
if (fs.existsSync(pythonDir)) {
  const pyReport = { deps: [], duplicates: [], dynloadPatched: [], bins: [] };
  const isElfFile = (file) => {
    try {
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  };
  const pyLibDir = path.join(pythonDir, "lib");

  // 3a) python/lib 顶层依赖：就地缩短 + 复制进 JNI 目录（同名库让位给 node 那份）
  for (const name of fs.existsSync(pyLibDir) ? fs.readdirSync(pyLibDir) : []) {
    if (!name.endsWith(".so") && !/\.so\.[0-9]/.test(name)) continue;
    const source = path.join(pyLibDir, name);
    if (!isElfFile(source)) continue;
    const buffer = readElf(source);
    if (!buffer) continue;
    const { buffer: patched, replacements } = normalizeElf(buffer);
    if (replacements.size > 0) fs.writeFileSync(source, patched);
    const outputName = targetName(name);
    const dest = path.join(outDir, abi, outputName);
    if (fs.existsSync(dest)) {
      pyReport.duplicates.push({ name: outputName, reason: "同名库已存在" });
      continue;
    }
    fs.writeFileSync(dest, patched);
    for (const [from, to] of replacements) report.renames.push({ file: "python/lib/" + outputName, from, to });
    pyReport.deps.push({ name: outputName, bytes: patched.length });
    report.files.push({ name: outputName, bytes: patched.length });
  }

  // 3b) stdlib 下的 lib-dynload：只就地缩短，不复制（Python 自己 dlopen）
  for (const entry of fs.existsSync(pyLibDir) ? fs.readdirSync(pyLibDir) : []) {
    if (!/^python[0-9]+\.[0-9]+$/.test(entry)) continue;
    const dynDir = path.join(pyLibDir, entry, "lib-dynload");
    if (!fs.existsSync(dynDir)) continue;
    pyReport.dynloadDir = "python/lib/" + entry + "/lib-dynload";
    pyReport.dynloadTotal = 0;
    for (const name of fs.readdirSync(dynDir)) {
      if (!name.endsWith(".so")) continue;
      pyReport.dynloadTotal++;
      const file = path.join(dynDir, name);
      if (!isElfFile(file)) continue;
      const buffer = readElf(file);
      if (!buffer) continue;
      const { buffer: patched, replacements } = normalizeElf(buffer);
      if (replacements.size === 0) continue;
      fs.writeFileSync(file, patched);
      for (const [from, to] of replacements) {
        report.renames.push({ file: "python/lib/" + entry + "/lib-dynload/" + name, from, to });
      }
      pyReport.dynloadPatched.push({ name, shortened: [...replacements.keys()] });
    }
  }

  // 3c) python/bin/python3*：就地缩短（与 node.real 同待遇）
  const pyBinDir = path.join(pythonDir, "bin");
  for (const name of fs.existsSync(pyBinDir) ? fs.readdirSync(pyBinDir) : []) {
    if (!name.startsWith("python3")) continue;
    const file = path.join(pyBinDir, name);
    if (!isElfFile(file)) continue;
    const buffer = readElf(file);
    if (!buffer) continue;
    const { buffer: patched, replacements } = normalizeElf(buffer);
    if (replacements.size > 0) fs.writeFileSync(file, patched);
    for (const [from, to] of replacements) report.renames.push({ file: "python/bin/" + name, from, to });
    pyReport.bins.push({ name, bytes: patched.length, patched: replacements.size > 0 });
  }

  report.python = pyReport;
}

console.log(JSON.stringify(report, null, 2));
