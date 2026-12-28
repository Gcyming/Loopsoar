# Loopsoar 核心链路压测报告（2026-12-25）

脚本：`scripts/stress.ts`（vitest 之外的单进程 harness，mock LLM 上游、真实落盘）
运行：

```bash
# 标准档（约 4000 次工具调用、12 路流、100 条记忆、3600 条日志）
node node_modules/tsx/dist/cli.mjs scripts/stress.ts
# 全量档（约 1 万次工具调用、48 路流、320 条记忆、27000 条日志）
node node_modules/tsx/dist/cli.mjs scripts/stress.ts --full
```

报告 JSON 默认写到系统临时目录 `loopsoar-stress/report-{standard,full}.json`。

> 环境：Node v24.18.0，Windows，13th Gen Intel i9-13900HX 16 核（单进程，仅 CPU/磁盘，不联网）。
> 数值用于同一环境下的前后对比与回归，不是硬件无关的绝对指标。

## 结果总览（全量档 --full，最终版，21/21 通过，总耗时 9.1s）

| 用例 | 规模 | 结果 |
| --- | --- | --- |
| tool-storm.parallel | 32 循环 × 8 轮 × 40 调用 = 10240 次，峰值并行 24 | 114,828 ops/s，最慢循环 88ms |
| tool-loop.repeat-storm | 同一工具同参连调 | 第 30 次前被防循环拦下（no-progress），执行 29 次 |
| llm-stream.concurrent | 48 路流 × 240 块 | 450 streams/s，每路 1200 字符完整送达，usage+done 各 1 |
| llm-stream.retry-503 | 上游先 503 后 200 | 重试 1 次后恢复，~1.0s |
| llm-stream.abrupt-cut | 已输出正文后断流 | `done` 以 `finishReason:"interrupted"` 收尾，保留已出正文，由上层续写 |
| llm-stream.abrupt-cut-toolcall | 半截 tool_calls 帧后断流 | 重试 1 次仍断 → 报错帧，无 tool_call 泄漏（`tool_calls` 不落地） |
| llm-stream.malformed-json | 坏 SSE 帧夹在正常帧之间 | 不崩溃，后续帧照常送达（坏帧被静默跳过，见「已知取舍」） |
| llm-stream.first-byte-timeout | 首字节 0s 超时 | ~65ms 触发 abort |
| llm-stream.idle-timeout | 上游空闲 0s | ~80ms 触发，已输出 17 字符保留 |
| llm-stream.total-timeout | 总超时 0s | ~95ms 触发，保留已出内容 |
| llm-stream.external-abort | 外部 AbortSignal | ~16ms 抛 AbortError |
| memory.concurrent-add+persist | 320 条并发写入并落盘 | 2177ms（146 条/s），active=320，md/sidecar/索引齐全 |
| memory.concurrent-search | 240 次并发检索 | 999 次/s，0 漏召回；p50 100.7ms / p95 203ms / p99 230ms |
| memory.cold-reload | 冷加载 320 条 + 后台核对 + 命中检索 | 65.4ms |
| runlog.append-jsonl | 6 会话 × 4500 事件 = 27000 | 7092 次/s，p50 0.134ms / p95 0.209ms / p99 0.252ms，0 失败 |
| runlog.reload-and-validate | 重读 27000 条 | 23.8ms |
| runlog.idempotent-reconcile | 重复回放 | written 0 / skipped 27000 / conflicts 0，70.5ms |
| runlog.corrupt-tail-recovery | 截断尾行 | 保留 4500 条合法事件，坏尾被隔离 |
| compress.large-history | 281 条共 37.8 万字符 | 308,307 → 13,540 tokens，26.3ms，保留 11 条，纪要 7863 字符 |
| compress.rolling-waves | 40 波 | 触发 20 波，最终 32 条，单次纪要上限 5389 字符，afterTokens 峰值 7384 |
| compress.oversized-single-message | 单条 60 万字符 | 标记 stillOverBudget=true、不丢原消息、before==after（不产生空纪要） |

标准档（不带 --full，记忆优化前）同样 21/21 通过（4.7s）；记忆 100 条并发写入 1689ms（59 条/s，p50 1.51s），检索 1581 次/s（p50 19.4ms），冷加载 24.6ms。

## 发现与处理

### 1. 记忆并发写入超线性 → 已优化（`packages/shell/src/main/memoryService.ts`）

- **现象**：320 条并发 `add()` 全量档耗时 6.6s（48 条/s，p50 4.45s），100 条 1.69s（59 条/s），明显超线性。
- **根因**：每个 `save()` 都进 `saveChain` 单独排一趟完整保存：N 个并发 add 产生 N 趟 `snapshot + 全库指纹 + sidecar 整份重写 + 索引分片刷盘`；且 `writeVault` 里同名去重用 `[...seen.values()].some(...)` 线性扫描，整体 O(n²)。
- **改动**：
  1. `save()` 合并：已有一趟尚未开始的保存排队时，新调用直接并入它（`pendingSave`）。`add()` 等在改完 store 之后才调 `save()`，所以排队中的那一趟开始时取到的快照必然包含之前所有改动——语义不变（并发 N 次保存 = 一次快照 + 合并写盘）。
  2. `writeVault` 路径去重改为 `Set` 判重，去掉 O(n²)。
  3. `writeSidecar` 内容哈希命中则跳过重写（运行时遥测多数保存不变，避免每次整份重写 sidecar）。
- **效果（全量档同一 harness）**：320 条并发写入 6609.8ms → **2177ms（3.0×）**，48 → 146 条/s；总压测耗时 13.48s → 9.1s。另外 21 个用例与记忆相关单测（28 个文件）全部通过。

### 2. 记忆读延迟随条数增长

320 条时检索 p50 100.7ms、p95 203ms（240 次并发共占 240ms，999 次/s）；100 条时（标准档）p50 19.4ms、p95 42ms。单查询延迟随条数明显上升，但并发吞吐仍接近千次/s；当前规模可接受，超过千条后建议给召回加查询缓存或增量倒排。

### 3. 已知取舍（按现状通过，未改产品行为）

- 坏 SSE 帧（JSON 解析失败）被 `openai.ts handleLine` 静默跳过，后续帧正常——流不崩、可续读；是否改成向上暴露坏帧是产品决策。
- 已输出正文后断流按 `tests/core/streamResilience.spec.ts` 约定以 `finishReason:"interrupted"` 正常结束，原名错误信息不进 error 帧；未输出任何内容断流才报 error。

## 仓库既有测试状态（非本次改动引入）

全量 vitest：548 个文件 / 4361 条，5 条失败，均与记忆无关、属于之前功能改动的存量守卫失败：

- `tests/guards/source-size.spec.ts`：`Composer.tsx`(1504)、`memoryService.ts`(1442，本次 +20 行，改前 1422 已超)、`types.d.ts`(1416) 超过 1400 行；组合根 `index.ts`、`Settings.tsx`、`App.tsx` 超钉住的天花板。
- `tests/guards/channels-have-handlers.spec.ts`：manifest 与 handler 双向不一致（浏览器通道改动）。
- `tests/ui/i18n-dead-keys.spec.ts`：BROWSER_I18N 存在未引用键。
- `tests/ui/menuHeight.spec.ts`：Vibecoding 菜单未对齐模型菜单的 `min(48vh, 380px)`。

这些留给对应功能负责人；若希望 `memoryService.ts` 恢复守卫通过，需要把新增的 20 行外移或拆分。
