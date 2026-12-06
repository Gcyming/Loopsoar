/**
 * 图标审计：把源码里所有 <Icon name="..."> 与生成出来的 ICON_PATHS 对照。
 *
 * 为什么需要它：Icon 找不到名字时是**静默**的——渲染一个空 <span>，
 * 界面看起来只是"这里少了一块"，而不会报错。这类问题只能靠静态审计发现。
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const pathsFile = path.join(root, "packages/mobile-ui/src/icons/paths.ts");
const source = readFileSync(pathsFile, "utf8");
const known = new Set([...source.matchAll(/^  "?([a-zA-Z0-9_-]+)"?:/gm)].map((m) => m[1]));

/** 递归收集 .tsx/.ts，跳过生成物与依赖。 */
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

const files = walk(path.join(root, "packages/mobile-ui/src"));
const bad = [];
for (const file of files) {
  const text = readFileSync(file, "utf8");
  for (const match of text.matchAll(/<Icon\s+name=(?:"([^"]+)"|\{([^}]+)\})/g)) {
    const literal = match[1];
    if (!literal) continue; // 动态名字：{item.icon} 之类，无法静态判定
    if (!known.has(literal)) {
      const line = text.slice(0, match.index).split("\n").length;
      bad.push(`${path.relative(root, file)}:${line}  → ${literal}`);
    }
  }
}

if (bad.length === 0) {
  console.log(JSON.stringify({ ok: true, icons: known.size, scanned: files.length }));
} else {
  console.log(JSON.stringify({ ok: false, icons: known.size, scanned: files.length, missing: bad }, null, 2));
  process.exitCode = 1;
}
