# 核心升级收尾验证记录（2026-12-25）

范围：密码库三处 UI 修复（整页右上入口、浏览器「更多」菜单入口、刷新按钮配色）+ 记忆升级收尾（合并超容不截断、重排预算可配置/可观测、设置页预算区）。全部在本地 Windows 完成，未提交 git，未触碰真实用户数据（Electron 用隔离数据目录与独立调试端口）。

## 静态检查与构建

| 步骤 | 命令（在 `Parent file/` 下） | 结果 |
| --- | --- | --- |
| 全仓类型检查 | `pnpm -r typecheck` | 12 个包全部通过 |
| 全仓构建 | `pnpm -r build` | 12 个包全部通过；UI `vite build` 1.36s，主进程 bundle 4318.2 KB |
| 记忆相关回归 | `node node_modules/vitest/vitest.mjs run tests/shell/memory*.spec.ts tests/core/memory` | 28 个文件 / 231 条全部通过（含 `memoryUpgradeService.spec.ts` 的预算在线配置用例） |
| 全量回归 | `node node_modules/vitest/vitest.mjs run` | 548 文件 / 4361 条：544 文件、4356 条通过；失败 4 文件 / 5 条，均为既有守卫失败（见下） |

全量失败项（与 `stress-test-report.md` 记录的存量一致，本轮未新增）：

- `tests/guards/source-size.spec.ts`：未登记模块超 1400 行（`Composer.tsx` 1504、`memoryService.ts` 1442、`types.d.ts` 1416）；组合根 `index.ts` / `Settings.tsx` / `App.tsx` 超过各自钉子。
- `tests/guards/channels-have-handlers.spec.ts`：manifest 与 handler 不一致（浏览器通道改动存量）。
- `tests/ui/i18n-dead-keys.spec.ts`：`BROWSER_I18N` 存在未引用键。
- `tests/ui/menuHeight.spec.ts`：Vibecoding 菜单未对齐 `min(48vh, 380px)`。

## 压测（`node node_modules/tsx/dist/cli.mjs scripts/stress.ts --full`）

21/21 通过、总耗时 9.1s；320 条记忆并发写入并落盘 2177ms（优化前 6609.8ms，约 3.0×），240 次并发检索 999 次/s、0 漏召回，27000 条 runlog 写入 0 失败。明细见 `stress-test-report.md`。

## Windows Electron 实机回归

环境：Electron 45.0.0（Chrome 156）、`node scripts/dev-gui.mjs`、`--remote-debugging-port=9333`、`LOOPSOAR_DATA_DIR` 指向临时目录；手写 Node WebSocket CDP 客户端驱动并读取 DOM/计算样式，未接触真实 profile。启动日志无异常（仅 Electron 自带 `safeStorage.isEncryptionAvailable` 弃用提示）；窗口 1360×862。

| 检查项 | 实测结果 |
| --- | --- |
| 主窗口加载 | `loopsoar://app/index.html` `readyState=complete`，首启向导点「跳过」后进入主界面 |
| 「更多」菜单 | 弹出的 popover 列出：历史记录、下载、收藏夹、**密码库**、保存页面、设置；点击「密码库」后主窗口出现「保存的账号与密码」整页 |
| 整页右上入口 | 历史记录页头部动作区实测：下载内容 x=1147、收藏夹 x=1179、**密码库 x=1211（28×28，`data-testid="open-password-vault"`，title/aria-label=密码库）**、打开设置 x=1243、清除历史 x=1275–1348；点击该按钮成功打开密码库整页，截图确认是锁形图标 |
| 刷新按钮配色 | 密码库页「刷新」按钮（68×36）：背景 `rgb(23, 27, 34)`（`BRAND.inkRaised`）、文字 `rgb(160, 155, 147)`（`BRAND.linenMuted`）、圆角 10px，处于 `rgb(10, 12, 16)` 深色页面之上，截图目视为深色按钮而非白色 |
| 设置·记忆预算区 | 打开 设置 → 记忆，出现「记忆合并与 AI 重排预算」及说明（超上限保留独立条目、仅显式检索时重排、失败回退本地排序）；默认值 单条合并上限 5000 / 重排候选条数 30 / 重排单条字符数 400，带范围说明；存在「保存预算」按钮 |
| 预算保存与持久化 | 在隔离实例中把重排候选改为 12、重排单条字符改为 300，点「保存预算」→ `config/preferences.json` 写入 `"memoryRerankMaxCandidates": 12`、`"memoryRerankMaxCandidateChars": 300`、`"memoryMergeMaxChars": 5000` |
| 刷新后回读 | `Page.reload(ignoreCache)` 重载渲染进程：重载期间 `Runtime.exceptionThrown` / `console` error·warning / `Log.entryAdded` 均 0 条；从「更多 → 设置 → 记忆」重新打开，三个输入框回显 5000 / 12 / 300 |

截图（临时目录，非仓库产物）：

- `D:\DeepSeek Harness 0.2.0-rc.2\home\tmp\loopsoar-e2e-goal\shot-settings-memory.png`：设置·记忆预算区（保存并重载后，回显 5000 / 12 / 300）。
- `D:\DeepSeek Harness 0.2.0-rc.2\home\tmp\loopsoar-e2e-goal\shot-vault.png`：密码库整页，深色「刷新」按钮。
- `D:\DeepSeek Harness 0.2.0-rc.2\home\tmp\loopsoar-e2e-goal\shot-history.png`：历史记录页，右上动作区的锁形密码库入口。

验证结束后已结束隔离 Electron 实例（任务列表无残留 `electron.exe`，9333 端口关闭）。

## 尚未覆盖 / 说明

- 「更多」弹窗打开为独立 popover 窗口，其外观未逐像素核对，只核对了条目文本与点击可用。
- 重排调用真实供应商的在线效果未在本轮跑（上一轮压测为 mock 上游）；预算回落由单测 `memoryUpgradeService.spec.ts` + `memoryRerank` 用例覆盖。
- 全量回归中 5 条守卫失败属存量，需要对应功能负责人处理；`memoryService.ts` 若需恢复体量守卫，应把新增 20 行外移或拆分，本轮未动以避免扩大改动面。
