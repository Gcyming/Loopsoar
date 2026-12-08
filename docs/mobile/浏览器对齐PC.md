# 移动端 0.0.2（versionCode 26）：浏览器按 PC 的设计重做

用户反馈：浏览器界面“乱七八糟，啥也没有”，要求移植 PC 端的浏览器设计。

截图里的三个现象，各自对应一个结构性错误。这一轮不是修样式，是**改架构**。

---

## 一、为什么代理出来的网页是空白 + 巨大图标

移动端把搜索引擎结果页塞进 iframe（`src` 指向宿主代理 `/api/browse`）。
宿主响应的 CSP 是：

```
sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox
```

**没有 `allow-same-origin`** → iframe 的 origin 是不透明值。现代 SERP（Bing / 百度）
的前端依赖同源能力（cookie、localStorage、相对路径资源匹配）才肯渲染正文，
于是只剩页面骨架 + 几个内联 SVG（用户截图里那个巨大的放大镜就是 Bing 的 logo）。

我做了 A/B 实测确认：

| 变量 | 结果 |
|---|---|
| 加 `allow-same-origin` | 仍然只有骨架（不是这一项） |
| 换桌面 Chrome UA | 仍然是骨架（也不是 UA） |
| 直接 curl 同一页面 | 220KB 完整 HTML、23 个 script |

**结论**：代理模式（HTML 转写 + 无同源）本质上撑不起重度 JS 站点。
PC 用的是真 `WebContentsView`（完整浏览器进程），手机上做不到——这是能力差异，不是 bug。

### 解法：搜索走原生列表，网页才用 iframe

新增 `GET /api/browse/results?q=`：

- 宿主抓搜索页 → 用与 `web_search` **同一套**解析器（core/searchResults）拆成结构化结果；
- 前端用原生列表渲染（标题 / 域名 / 摘要三行，可点）；
- 点条目才用 iframe 打开那个具体页面。

这样搜索结果稳定可读、响应快、且不加载任何第三方脚本。
实测“二分查找 时间复杂度”→ 10 条结果，标题摘要正常（顺手修了 `&ensp;` 等 HTML 实体没解码的问题）。

---

## 二、“更多”菜单压在网页上、没有边界

旧实现：菜单是 `position: absolute` 的裸 div，`right: 8px` 直接浮在内容上；
胶囊态的“展开面板”更糟——它是一整块带「形态 传统 胶囊 / 新标签页」的浮层，
没有遮罩、没有边界，看起来就是渲染错乱（用户截图正中间那块）。

现在：

- 菜单带 `browser-menu-backdrop`（`position: fixed` 半透明遮罩，点任意处关闭）；
- 菜单自身 `z-index: 31` + 阴影 + 圆角边界，永远在视口内（实测 `insideViewport: true`）；
- 三个浮层（收藏夹 / 历史 / 下载）改成 `position: absolute; inset: 0` 的**整块覆盖**，
  覆盖在内容之上而不是叠在中间。

---

## 三、找不到后退键

两层原因叠加：

1. `BrowserToolbar` 在胶囊态下**把后退/前进整个抽掉**；
2. `App` 的默认形态就是 `capsule` → 用户一打开就是没有后退键的状态。

修法：后退/前进**任何时候都渲染**（胶囊态只收缩地址栏显示），默认形态改 `normal`。
实测工具条按钮序列：`["后退","清空","收藏","前进","刷新","更多"]`。

---

## 四、导航栈：后退要回到结果列表

旧实现只存 URL，点开结果再后退会退回起始页（用户得重新搜一次）。

现在栈里存的是 **视图**：

```ts
type NavEntry = { kind: "page"; url: string } | { kind: "results"; query: string };
```

后退到 `results` 项会重新渲染那份结果列表。实测：
搜索 10 条 → 点开一页 → 后退 → `{view: "results", count: 10}`。

顺带修了一个隐蔽 bug：**副作用不能写在 `setState` 的 updater 里**。
上一版把 `applyEntry()` 放在 `setNav(prev => ...)` 内部，updater 在 StrictMode /
并发渲染下会被重放，一次后退触发两次加载且顺序不可控——表现是“点后退有时回结果、
有时回空白”。现在 updater 只算新状态，副作用放在外面。

---

## 五、阅读模式（沙箱渲染不出来时的兜底）

公众号、CSDN、知乎这类站点在无同源 iframe 里常年空白。
「更多 → 阅读模式（纯文本）」把宿主抽取的正文直接排版出来：
同一份内容，丢掉排版但保证能读到字。

实测 example.com：`{open: true, len: 156}`，正文完整。

---

## 六、工具条（对齐 PC 的 BrowserChrome）

PC 第二行是：后退 / 前进 / 刷新 + 地址框（内嵌收藏星标）+ 快照/更多。
手机上合成一行：

```
[后退] [🔍 地址栏 ………………… ★] [前进] [刷新] [更多]
```

- 收藏星标内嵌在地址栏右侧（与 PC 同位置），已收藏填色；
- 焦点进入地址栏全选（手机上手选 URL 太痛苦）；
- 菜单里带条数徽标（收藏夹 3 / 历史 12 / 下载 0）。

### 起始页（对齐 PC 的 StartPage / StartPageShortcuts）

```
        Loopsoar 浏览器
      在上方地址栏搜索或输入网址
   [ A ]  [ B ]  [ C ]  [ D ]     ← 快捷方式网格（按访问次数排序）
   收藏夹                    全部 3
   最近访问                  全部 12
```

- 快捷方式由历史里的访问次数排序自动生成，不额外维护置顶数据；
- 起始页**不再放第二个输入框**：两个一模一样的框叠在一起只会让人不知道点哪个
  （第一版就是这样，截图里能看到）。

---

## 七、验证

- `pnpm -r typecheck` 9 包 0 错；`vitest` **428 文件 / 3250 用例全绿**
- 新增 `tests/mobile-ui/browserPcParity.spec.ts`（10）：原生结果路由、引擎链、
  导航栈含结果页、updater 内无副作用、后退键不被条件包裹、菜单遮罩、阅读模式
- 真 Chromium 实测：
  - 工具条：`["后退","清空","收藏","前进","刷新","更多"]`
  - 搜索“二分查找 时间复杂度”→ 10 条，标题/摘要正常，无裸 HTML 实体
  - 点开网页 → 后退 → `{view: "results", count: 10}`
  - 菜单：`hasBackdrop: true`、`insideViewport: true`、九项齐全
  - 阅读模式：`{open: true, len: 156}`
  - 收藏星标：点击后 `is-on` 生效并写入宿主

## 八、包

versionCode 26，versionName 0.0.2。

| 设备 | sha256 |
|---|---|
| arm64（真机） | `3b78c2d3…53ad0eb3` |
| x86_64（模拟器） | `42139870…c116a17b` |