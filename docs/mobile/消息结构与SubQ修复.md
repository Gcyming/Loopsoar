# 移动端 0.0.2（versionCode 24）：对齐 PC 的消息结构、SubQ 报错根治

上一版我只是把"思考提到正文上面"，但**思考历程内部的安排还是散的**：
思考一段、工具跑到正文下面、正文又在思考结束前就冒出来。这一版按 PC 的
`TimelineView` 结构重做，并根治了 SubQ 的 `validation_error`。

---

## 一、SubQ 的 validation_error：根因是历史里发了 `content: null`

报错原文：

```
HTTP 400: Upstream request failed: [validation_error] Validation failed:
input/12/output: must be string; input/12/output: must be array;
input/12/output: must match a schema in anyOf
```

`input/12` 是**第 12 条历史消息**，`output` 在 Responses API 里对应助手消息的正文。
SubQ 把 chat 请求翻译成 Responses 的 input 数组，而 schema 只接受：

```
output: string | ContentPart[]
```

我们发的是 `content: null`。这在**工具轮**上必然发生：助手这一轮只调了工具、没有正文，
`m.content` 是空字符串/undefined，序列化后就成了 `null`。

于是现象是"**跑到第 12 条消息（也就是第一次工具调用之后）就崩**"——看起来像"模型不稳定"，
其实是我们的请求不合 schema。

### 修法

`openai.ts` 的历史序列化加了三道：

1. **纯工具轮的正文发 `""` 而不是 `null`**（字符串，schema 接受）；
2. **既没正文也没工具调用的空助手消息直接丢掉**——没有语义，只会让上游的 item 编号错位；
3. **历史助手消息只发纯文本**：内容数组里若残留 image part，翻译成 output 同样不合法。

这就是 PC 早已在做的事：`toOpenAiContent` 对空内容返回 `""`，助手历史不带图片 part。

---

## 二、消息结构：按 PC 的 Timeline 重做

PC 的结构是：

```
think-card（一个折叠卡，内部按时间线放全部步骤）
  ├─ think 节点
  ├─ tool 节点
  ├─ body 节点（流式期间的正文增量）
  └─ …
msg-body-divider
正文（流式期间不开闸，只显示阶段点）
```

移动端上一版是"思考在上、其它步骤在下、正文夹在中间"——所以工具调用跑到了正文底下，
正文又在思考结束前就出现。这一版改成与 PC 同构：

- **一个折叠卡装全部步骤**（`.msg-card-thinkgroup`），按发生顺序：思考 → 工具 → 思考 → 正文增量；
- **流式时默认展开**（看着它在动），**结束后折叠**（不占地方），标题带"N 步"；
- **正文后置闸门**：流式期间不显示权威正文，只显示三个呼吸点；本轮结束后才把正文放到卡下方；
- 结束后把 body 节点从卡里去掉（正文已经在下面了，不去掉就重复）；
- 但**没有权威正文时保留 body 节点**（被中止/出错的轮次只有增量，删了就凭空消失）。

实测（假上游：思考 → 工具 → 审批 → 再思考 → 正文）：

```json
{"groupCount":1,"thinkInGroup":true,"toolInGroup":true,"bodyAfterGroup":true}
```

---

## 三、「回到最新」压住审批按钮

之前是 `position: absolute; bottom: 96px`。审批卡停靠到输入框上方后，两者计算出的位置重叠——
截图里"回到最新"正压在"允许一次 / 拒绝"上。

改成**流内元素**（`position: static`，居中、自带外边距）：它在审批区上方自己占一行，
flex 布局下物理上不可能覆盖任何东西。实测 `position: "static"`、`overlapWithDock: false`。

---

## 四、验证

- `pnpm -r typecheck` 9 包 0 错；`vitest` **422 文件 / 3212 用例全绿**
- 新增 `tests/core/historySerialization.spec.ts`（4）：
  - 纯工具轮正文是 `""` 而非 null；
  - 空助手消息被丢弃；
  - 所有消息 content 只能是字符串或数组（逐条断言）；
  - 历史助手消息带 image part 时也只发纯文本。
- 真 Chromium 实测消息结构（见上）；`.chat-jump-latest` 计算样式为 `static`。

## 五、包

versionCode 24，versionName 0.0.2。

| 设备 | sha256 |
|---|---|
| arm64（真机） | `7599211e…d38ed8dd` |
| x86_64（模拟器） | `005b8fa1…d78da9d2` |
