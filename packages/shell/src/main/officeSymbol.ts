/**
 * Symbol 字体的字形 → Unicode 映射。
 *
 * 为什么必须做：老课件（尤其数学/通信原理）的希腊字母是用 Symbol 字体**按 ASCII 键位**
 * 打出来的 —— 正文文本里存的是 `w`、`j`、`p`，但显示成 ω、φ、π。
 * 纯文本提取只能拿到 `w/j/p`，于是 `Acos0t` 看起来像一句错话，实际是 `Acosω₀t`。
 *
 * 关键设计：**只在确定字体是 Symbol 时才映射**。
 * 早先的做法是无条件做 `w→ω / j→φ / p→π`，那会把正文里真正的 `w`（速度、宽度、watt）
 * 一起改掉 —— 那不是修复，是制造新错误。字体名从渲染指令（WMF 的 CreateFontIndirect、
 * RTF 的 \fN 字体表、PPT 的 TextHeaderAtom）里拿得到，有就映射，没有就原样保留。
 */

/**
 * Symbol 字体码位表（0x20–0xFF 的常用段）。
 *
 * 只收录 Symbol 字体里**有明确对应**的字符：希腊字母、数学运算符。
 * 未列出的码位保持原字符 —— 猜错比不猜更糟（`a` 在 Symbol 里是 α，
 * 但很多文档的 `a` 其实是正文字母，只有字体被误标时才该换）。
 */
const SYMBOL_MAP: Record<string, string> = {
  // 小写希腊
  a: "α", b: "β", c: "χ", d: "δ", e: "ε", f: "φ", g: "γ", h: "η",
  i: "ι", j: "ϕ", k: "κ", l: "λ", m: "μ", n: "ν", o: "ο", p: "π",
  q: "θ", r: "ρ", s: "σ", t: "τ", u: "υ", v: "ϖ", w: "ω", x: "ξ",
  y: "ψ", z: "ζ",
  // 大写希腊
  A: "Α", B: "Β", C: "Χ", D: "Δ", E: "Ε", F: "Φ", G: "Γ", H: "Η",
  I: "Ι", J: "ϑ", K: "Κ", L: "Λ", M: "Μ", N: "Ν", O: "Ο", P: "Π",
  Q: "Θ", R: "Ρ", S: "Σ", T: "Τ", U: "Υ", V: "ς", W: "Ω", X: "Ξ",
  Y: "Ψ", Z: "Ζ",
  // 数学运算符与关系符（Symbol 字体的高频段）
  "\x22": "∀", "\x24": "∃", "\x27": "∋", "\x2a": "∗", "\x2d": "−",
  "\x40": "≅", "\x5c": "∴", "\x5e": "⊥", "\x60": "‾",
  "\x7e": "∼", "\xa3": "≤", "\xa5": "∞", "\xab": "↔", "\xac": "←",
  "\xad": "↑", "\xae": "→", "\xaf": "↓", "\xb0": "°", "\xb1": "±",
  "\xb2": "″", "\xb3": "≥", "\xb4": "×", "\xb5": "∝", "\xb6": "∂",
  "\xb7": "•", "\xb8": "÷", "\xb9": "≠", "\xba": "≡", "\xbb": "≈",
  "\xbc": "…", "\xc6": "∅", "\xc7": "∩", "\xc8": "∪", "\xc9": "⊃",
  "\xca": "⊇", "\xcb": "⊄", "\xcc": "⊂", "\xcd": "⊆", "\xce": "∈",
  "\xcf": "∉", "\xd0": "∠", "\xd1": "∇", "\xd5": "∏", "\xd6": "√",
  "\xd7": "⋅", "\xd8": "¬", "\xd9": "∧", "\xda": "∨", "\xdb": "⇔",
  "\xdc": "⇐", "\xdd": "⇑", "\xde": "⇒", "\xdf": "⇓", "\xe5": "∑",
  "\xf2": "∫",
};

/** Symbol 字体的常见名字（不同版本/语言包写法不一，全部小写比较）。 */
const SYMBOL_FONT_NAMES = new Set([
  "symbol",
  "symbolmt",
  "symbol_mt",
  "sym",
]);

/**
 * 该字体名是否是 Symbol 字体。
 *
 * 用「包含 symbol」而不是精确相等：实际文件里会出现
 * `Symbol`、`SymbolMT`、`Symbol Bold`、`Symbol-Italic` 等变体。
 * 但必须排除 `SymbolPi`、`SymbolsPS` 这种**不是** Symbol 字体的名字，
 * 它们的码位表完全不同 —— 误判会把整段正文变成乱码。
 */
export function isSymbolFont(fontName: string | undefined | null): boolean {
  if (!fontName) return false;
  const name = fontName.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (!name.includes("symbol")) return false;
  // 这些是"名字像 Symbol 但码位表不同"的字体
  if (name.includes("pi") || name.includes("ps") || name.includes("pro")) return false;
  return SYMBOL_FONT_NAMES.has(name) || name.startsWith("symbol");
}

/**
 * 把一段「用 Symbol 字体渲染的文本」转成真正的 Unicode 希腊字母/运算符。
 *
 * 只映射表里有的字符；其余（数字、空格、标点）原样保留 ——
 * 公式里的 `0`、`/`、`+` 在 Symbol 字体下仍表示它们自己。
 */
export function decodeSymbolText(text: string): string {
  let out = "";
  for (const char of text) {
    out += SYMBOL_MAP[char] ?? char;
  }
  return out;
}

/**
 * 带字体上下文的安全转换。
 *
 * 这是对外的唯一入口：字体不是 Symbol 时**一个字符都不动**。
 * 调用方（PPT/DOC/WMF 解析）在拿到字体名时调用它，拿不到就传 undefined。
 */
export function decodeSymbolSegment(text: string, fontName: string | undefined): string {
  return isSymbolFont(fontName) ? decodeSymbolText(text) : text;
}
