#!/usr/bin/env node
/**
 * 把设计图标（icon/icon_fpbc119q3rk/*.svg）转成 UI 可内联的路径表。
 *
 * 为什么生成而不是运行时 fetch / 引 svg 插件：
 *   · 图标要跟 JS 一起进 APK，不能多一次请求，也不能依赖 assets 路径；
 *   · 引 vite 的 svg loader 会给产物加一层运行时依赖，而这里只需要「一段 innerHTML」；
 *   · 只保留 svg 内部内容（path 等），去掉 XML 头与 class，体积比原文件小一半以上。
 *
 * 关键约束：**保留原 viewBox**。设计图标不全是 0 0 1024 1024（有几个是 1117/1539 宽），
 * 强行归一化会让图标被拉伸变形——viewBox 必须逐项存。
 *
 * 颜色统一成 currentColor：源文件是 #515151 灰，写死就跟随不了主题。
 *
 * **光学尺寸归一**（0.0.5）：设计图标虽然都是 1024 的 viewBox，但墨迹占位差别很大
 * （地球是 100%，下箭头只有 38%）。同一个 box 渲染出来，地球显得又大又重、
 * 箭头小得像掉了半截——这就是"图标时常显示异常"的真实来源。
 * 生成时按 scripts/icon-ink.json（浏览器实测的墨迹占位比）给内容套一层缩放，
 * 让每枚图标的光学大小落在同一条带里；只放大不缩小，避免把已有的满版图标撑爆。
 *
 * 用法：node scripts/gen-icon-set.mjs
 * 产物：packages/mobile-ui/src/icons/paths.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const SRC = path.resolve(arg('src', path.join(root, 'packages/mobile-ui/src/icons/svg')));
const OUT = path.resolve(arg('out', path.join(root, 'packages/mobile-ui/src/icons/paths.ts')));

/**
 * 语义名 → 设计文件名（不含 .svg）。UI 代码只用语义名，换设计只改这张表。
 *
 * 0.6.0 起**图标源换成 PC 端那一套**（packages/ui/public/icons，70 个）。
 * 理由：之前用的是另一套图标库，线条粗细、留白、圆角都与 PC 不同，
 * 同一个人在手机和电脑上看到的是两个产品。现在两边同源，换图标只需同步这一个目录。
 */
/**
 * 墨迹占位比（实测，见 scripts/icon-ink.json）。
 * 没有记录的图标按 1 处理，即不做缩放——新加图标先按原样渲染，等这次测量补上再归一。
 */
const INK = JSON.parse(fs.readFileSync(path.join(root, 'scripts/icon-ink.json'), 'utf8'));

/** 归一目标：把墨迹放进 0.84 的包围盒里；只放大，最多 1.45 倍。 */
const INK_TARGET = 0.84;
const INK_MAX_SCALE = 1.45;

/** 需要旋转 180° 的语义名：源文件只有向下的箭头，向上由同一枚翻过来。 */
const FLIP = new Set(['up']);

/**
 * 按墨迹占位给图标的 body 套一层 transform。
 *
 * transform 写在内容外层而不是改 viewBox：viewBox 一动，所有图标的
 * 坐标系就各不相同了（现在已经全是 1024，别打破这一点）。
 */
function opticalFixup(semanticName, body) {
  const ratio = INK[semanticName] ?? 1;
  const scale = ratio > 0 && ratio < INK_TARGET ? Math.min(INK_MAX_SCALE, INK_TARGET / ratio) : 1;
  const flip = FLIP.has(semanticName);
  if (scale === 1 && !flip) return body;
  // 以 viewBox 中心为原点缩放/旋转（所有图标都是 1024×1024）
  const half = 512;
  const ops = [];
  if (flip) ops.push('rotate(180 512 512)');
  if (scale !== 1) ops.push(`translate(${half} ${half}) scale(${scale.toFixed(3)}) translate(${-half} ${-half})`);
  return `<g transform="${ops.join(' ')}">${body}</g>`;
}

const MAP = {
  // 导航 / 结构
  menu: 'list-details',
  list: 'list-details',
  more: 'more',
  close: 'close',
  back: 'back',
  forward: 'forward',
  down: 'chevron-down',
  up: 'chevron-down',
  next: 'arrow-narrow-right',
  enter: 'arrow-go',
  sidebarCollapse: 'sidebar-collapse',
  minimize: 'minimize',
  maximize: 'maximize',
  // 页面
  chat: 'notes',
  terminal: 'terminal',
  files: 'folders',
  folder: 'folder',
  file: 'file',
  // 用户指定的设计稿图标（齿轮）：比 PC 那套 settings 更贴合移动端按钮
  settings: '设置',
  agent: 'agent',
  globe: 'globe',
  home: 'home',
  history: 'history',
  layers: 'layers-linked',
  // 动作
  check: 'check',
  checkbox: 'checkbox',
  warning: 'warning',
  clock: 'clock',
  loading: 'spinner',
  refresh: 'refresh',
  reload: 'reload',
  restore: 'restore',
  plus: 'plus',
  search: 'search',
  send: 'send',
  stop: 'stop',
  play: 'play',
  edit: 'edit',
  trash: 'delete',
  copy: 'copy',
  pin: 'pin',
  lock: 'lock',
  attach: 'paperclip',
  download: 'download',
  upload: 'cloud-upload',
  share: 'arrow-go',
  star: 'star',
  starFilled: 'star-filled',
  sparkle: 'sparkle',
  workspaceAdd: 'workspace-add',
  // 语义
  think: 'bulb',
  steer: 'guide-arrow',
  todo: 'notes',
  branch: 'git-branch-fill',
  code: 'devtools',
  analytics: 'capture',
  plug: 'extension-feature',
  extension: 'extension-feature',
  browserPlugin: 'browser-plugin',
  offline: 'offline',
  volume: 'volume-2',
  volumeOff: 'volume-x',
  shieldOff: 'shield-off',
  compact: 'minimize',
  help: 'bulb',
  auto: 'sparkle',
  bolt: 'bolt',
  // 兼容别名：旧调用点仍在用这些名字，逐个改名成本高于留别名；
  // 它们指向同一套 PC 图标，视觉上不会再出现两种风格。
  folders: 'folders',
  bulb: 'bulb',
  devtools: 'devtools',
  brain: 'bulb',
  tool: 'lock',
  bookmark: 'star',
  bookmarks: 'star-filled',
  agentBot: 'agent',
  config: 'settings',
  // 新建会话用设计稿里那张专用图标（气泡+加号），与 PC 顶栏一致
  newChat: '新建会话',
  session: 'history',
};

/** 抽出 <svg> 的属性与内部内容。 */
function extract(raw) {
  const open = /<svg\b([^>]*)>/i.exec(raw);
  if (!open) throw new Error('缺少 <svg> 标签');
  const attrs = open[1];
  const viewBox = /\bviewBox\s*=\s*"([^"]+)"/i.exec(attrs)?.[1];
  if (!viewBox) throw new Error('缺少 viewBox');
  const inner = raw
    .slice(open.index + open[0].length)
    .replace(/<\/svg>[\s\S]*$/i, '')
    .trim();
  // 源图标是纯灰填充：改成 currentColor 才能跟随主题；
  // stroke 型图标保留 stroke="currentColor" 与 fill="none"，语义与视觉都按原样。
  const body = inner
    .replace(/fill="#[0-9a-fA-F]{3,8}"/g, 'fill="currentColor"')
    .replace(/stroke="#[0-9a-fA-F]{3,8}"/g, 'stroke="currentColor"')
    .replace(/\s+class="[^"]*"/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return { viewBox, body };
}

const entries = [];
const missing = [];
for (const [name, design] of Object.entries(MAP)) {
  const file = path.join(SRC, design + '.svg');
  if (!fs.existsSync(file)) {
    missing.push(name + '(' + design + ')');
    continue;
  }
  const raw = fs.readFileSync(file, 'utf8');
  const { viewBox, body } = extract(raw);
  entries.push({ name, design, viewBox, body: opticalFixup(name, body) });
}

const lines = [];
lines.push('/**');
lines.push(' * 图标路径表（自动生成，勿手改）。');
lines.push(' *');
lines.push(' * 来源：packages/mobile-ui/src/icons/svg/*.svg（用户设计的一套图标）。');
lines.push(' * 生成：node scripts/gen-icon-set.mjs');
lines.push(' *');
lines.push(' * 每项保留自己的 viewBox —— 设计图标不全是正方形画布，归一化会拉伸变形。');
lines.push(' * body 是 svg 的内部内容，颜色已统一成 currentColor，跟随主题变色。');
lines.push(' */');
lines.push('');
lines.push('export interface IconSource {');
lines.push('  viewBox: string;');
lines.push('  body: string;');
lines.push('}');
lines.push('');
lines.push('export const ICON_PATHS = {');
for (const entry of entries) {
  lines.push('  ' + entry.name + ': {');
  lines.push('    viewBox: ' + JSON.stringify(entry.viewBox) + ',');
  lines.push('    body: ' + JSON.stringify(entry.body) + ',');
  lines.push('  },');
}
lines.push('} as const satisfies Record<string, IconSource>;');
lines.push('');
lines.push('export type IconName = keyof typeof ICON_PATHS;');
lines.push('');

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, lines.join('\n'), 'utf8');
console.log(JSON.stringify({ out: path.relative(root, OUT), icons: entries.length, missing, bytes: fs.statSync(OUT).size }, null, 1));
