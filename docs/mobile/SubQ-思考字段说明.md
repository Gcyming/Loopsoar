# SubQ Savant 为什么没有思考内容

查证结论：**模型支持思考，是我们没读它的字段。**

---

## 一、官方文档怎么写的

docs.subq.ai 的模型页（`subq-savant-1.4`）：

```
Savant always reasons before it answers and always samples at temperature 1.

| Setting   | Default              | What you can send                                     |
| Reasoning | On, at high effort   | low, high, or max effort. Cannot be turned off:
|           |                      | none returns 400.                                     |
```

- 上下文 **4M tokens**，模态 text + image(input)
- 档位只有 **low / high / max**，默认 high，**不能关闭**
- 官方建议 `max_tokens` > 16000（思考与正文共用这份预算）

响应字段（chat-completions 文档「Reasoning output」一节）：

```
choices[0].message.reasoning     非流式的思考文本
choices[0].delta.reasoning       流式思考（在 content delta 之前到达）
usage.completion_tokens_details.reasoning_tokens
```

注意字段名是 **`reasoning`**，不是 DeepSeek 那种 `reasoning_content`。
文档还特意说明："reasoning is a SubQ field, so the SDK types don't declare it."

---

## 二、我们之前怎么读的

`packages/core/src/llm/openai.ts` 只认一种写法：

```ts
if (delta.reasoning_content) yield { kind: "reasoning", text: delta.reasoning_content };
```

SubQ 发的是 `delta.reasoning`，于是：

- 思考被**静默丢弃**（不报错，因为没有 error 字段）；
- 正文照常出来，界面看起来"这个模型就是不会思考"。

这也解释了为什么只有它一个模型没有——其余模型（DeepSeek 系、多数网关）都用
`reasoning_content`。

---

## 三、改了什么

### 3.1 两种字段都认

流式与非流式各一处，`reasoning_content` 优先、`reasoning` 兜底
（两者不会同时出现）：

```ts
const reasoningText = msg.reasoning_content ?? msg.reasoning;
const deltaReasoning = delta.reasoning_content ?? delta.reasoning;
```

### 3.2 SubQ 的能力进表

新增**手写补充表** `SUPPLEMENT_VENDORS`（`modelCapabilities.ts`）：

| 模型 | 思考 | 档位 | 上下文 | 输出上限 |
|---|---|---|---|---|
| `subq-savant*` | 是 | low / high / max | 4M | 64k |
| `subq-snap*` | 是 | low / high / max | 1M | 64k |

为什么单独一张表：`modelCapabilities.data.ts` 是脚本生成的（文件头写着勿手改），
每次重跑 `gen-model-capabilities.mjs` 都会覆盖。补充表只放"查过文档、确认无误"的条目，
查找时**优先于**生成表。

### 3.3 效果

- 模型列表里 SubQ 会显示"支持思考"，档位只有 low/high/max 三档；
- 弹窗里「默认」= 不传 `reasoning_effort`，SubQ 会用它自己的 high（它不接受 none）；
- 思考内容正常出现在「思考过程」折叠区，且是流式的。

---

## 四、一个额外结论：不要给它发 `none`

SubQ 明确：`reasoning_effort: "none"` 返回 `400 unsupported_value`。
我们的「默认」档位是**不传这个字段**（而不是传 none），所以正好兼容——
这也是当初把「默认」定义成"不发字段"而不是"发 none"的原因。

---

## 五、验证

- 新增 `tests/core/subqReasoning.spec.ts`（6 条）：
  - 能力推断：Savant 命中且档位为 low/high/max、别名 `-latest` 同样命中、
    不认识的 `subq-unknown-9` 不瞎猜；
  - 字段解析：`delta.reasoning` 识别为思考、`delta.reasoning_content` 仍有效、
    非流式 `message.reasoning` 也识别。
- `pnpm -r typecheck` 9 包 0 错；`vitest` **408 文件 / 3150 用例全绿**
- 本地起 mock 上游（发 `delta.reasoning`）实测：客户端产出
  `reasoning:"先想一下这个问题。" | reasoning:"再给出答案。" | text:"## 答案…"`

## 六、包

versionCode 16，versionName 0.0.2。

| 设备 | 包 | sha256 |
|---|---|---|
| 模拟器 | `Loopsoar-0.0.2-x86_64.apk` | `b134e5b9…eb2921` |
| 真机 | `Loopsoar-0.0.2-arm64.apk` | `de0856b5…4365b4` |
