# 自动更新系统验证（2026-12-28）

## 改造范围

- 纯状态机：`packages/shell/src/main/autoUpdateCore.ts`（不依赖 Electron，可单测）。
- Electron 薄适配：`packages/shell/src/main/autoUpdate.ts` 仅注入 `electron-updater` 与
  `CancellationToken`。
- 策略与错误：`updatePolicy.ts`（安装门禁/检查/下载/取消）、`updateErrors.ts`（网络/限流/
  完整性/磁盘/权限/源码配置等分类；技术原文只进日志）。
- IPC：新增 `update:cancel`；`update:install` 保持 `sensitive: true`；生成物已同步。
- 界面：设置·关于更新面板展示当前版本/通道、更新说明、包大小、下载进度/速度/ETA、上次检查、
  按状态切换的主操作和可操作错误；底部状态栏新增更新 chip 并能跳到设置·关于。

## 状态与并发约束

1. `autoDownload=false`、`autoInstallOnAppQuit=false`；下载和安装都需用户确认。
2. Beta 构建 `allowPrerelease=true`，稳定构建 `allowPrerelease=false`，所有构建
   `allowDowngrade=false`。生产源为 GitHub Releases；Generic 本地 feed 不接受通道过滤。
3. 检查/下载各有单飞 Promise：并发调用只发一次底层请求。
4. 下载使用真实 `CancellationToken`；取消请求发出后，即使 `update-downloaded` 或 Promise
   resolve 同时到达，状态也固定在 `available + cancelled=true`，不会写入 `downloaded`。
5. 下载失败保留版本号与错误阶段，真实 `available` / 下载错误可重试；安装被 Agent 门禁阻断
   时保留已下载包并允许稍后重试。
6. 安装先走幂等 `shutdown()`；`quitAndInstall` 抛错或 30 秒内进程未退出会恢复
   `downloaded + errorStage=install`，避免卡死在 `installing`。
7. 启动 60 秒后检查一次，之后每 6 小时复查；已有可用/已下载更新或任务进行中时跳过。

## 自动化验证

执行环境：Windows 11 26200、Node v24.18.0、pnpm 11.18.0、Electron 45.0.0。

- `pnpm -r typecheck`：11/11 workspace 通过。
- `pnpm test`：564 个测试文件、4531 项用例全部通过。
- 更新定向用例：`autoUpdateCore` 20 项、`updateErrors` 12 项、`updatePolicy` 5 项、
  `updateSystem` 界面守卫 4 项，以及 IPC/契约/死键/源码体量守卫。
- 极端场景覆盖：25 路并发检查/下载/取消、取消与完成竞态、取消钩子抛错、超长 release notes
  截断、非法进度值收敛、安装器同步失败、30 秒退出超时、清理失败继续安装、6 小时周期检查。
- `pnpm -r build` 通过；`pnpm package:stage` 通过；另在临时目录完成一次 Windows 完整打包。

## 真实打包态联调

工具：`scripts/e2e-update-local.mjs` + `scripts/e2e-update.mjs`。使用本轮更新系统重构后构建出的
`win-unpacked/Loopsoar.exe`（0.0.4-beta.1），临时数据目录与隔离的 `LOCALAPPDATA` 更新缓存，
本地 HTTP feed 限速约 2.1 MB/s，目标版本 0.0.5-beta.1（8 MB）。

| 场景 | 结果 |
|---|---|
| 完整下载 | `idle → checking → available → downloading(26%/51%/77%，含 bytesPerSecond/remainingMs) → downloaded(100%，8 MB)` |
| 下载中取消 | 进度达到 27% 触发 `update.cancel()`，最终 `state=available, cancelled=true, version=0.0.5-beta.1`，未出现 `downloaded` |
| 状态栏入口 | 主界面 chip 显示 `更新 0.0.5-beta.1`，点击后打开设置·关于并定位到更新面板 |
| 设置面板 | 1362×862 与 900×640 两种视口下卡片无越界、无横向溢出，状态栏 `scrollWidth=clientWidth` |
| 视觉实测 | 截图与 JSON 报告位于 `.tmp/update-e2e/full-final/`、`.tmp/update-e2e/status-entry-final/`、`.tmp/update-e2e/status-narrow/`、`.tmp/update-e2e/narrow/` |

## 尚未执行/保留边界

- 未真实运行安装器覆盖当前安装（包未签名）；安装前的 Agent 门禁、失败恢复、30 秒超时由
  单测覆盖。更新包签名校验仍依赖后续签名证书，见 `docs/发布阶段.md` §6.2。
- 灰度发布（百分比分发）尚未实现；本次只完成客户端更新状态机与通道隔离。
- 周期检查用假时钟验证 60 秒/6 小时，未让真实进程等待 6 小时。
