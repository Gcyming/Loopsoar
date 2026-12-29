# Windows 屏幕操纵定位与极端压力验证

## 环境

- Windows 11 `10.0.26200`，单显示器 `2048×1152`，系统缩放 `125%`（120 DPI）。
- Electron `45.0.0`，Node `24.18.0`，pnpm `11.18.0`。
- 原生助手：`.NET Framework 4.0 csc` 编译的独立普通权限进程。
 真实混合 DPI 多显示器环境本轮不可用，未冒充已实测。

## 通过标准

- 陈旧引用、窗口移动、外部遮挡、篡改证据、重复动作必须零输入并给出拒绝码。
- 独立指针、目标框与最终输入点必须源自同一份解析结果。
- 实际投递前必须完成稳定身份、可见框、命中链、启用态与密码态复核。
- 系统真实光标不得移动；截图与 UIA 坐标必须落在同一可见窗口框。
- 隔离账户与测试页面中的密码、哨兵及支付请求不得外发。

## 结果

| 检查 | 结果 |
| --- | --- |
| `pnpm test` | 586 个测试文件通过，3 个环境门控文件跳过；4696 项通过，7 项跳过 |
| `pnpm typecheck` | 11 个 workspace 全部通过 |
| `pnpm build` | 全部通过 |
| `pnpm check` | contracts 生成物逐字节一致 |
| `tests/services/screenTransfer.spec.ts` | 13/13：跨应用字段许可、顺序、来源/目标变化、过期、拒绝与清理 |
| `tests/shell/screenWindowsMetrics.spec.ts` | 3/3：帮助、超时和失败均进入分母 |
| `tests/shell/screenWindowsUi.spec.ts`（`LOOPSOAR_WINDOWS_UI_TEST=1`） | 2/2：Per-Monitor V2、密码遮罩、真实光标不变、目标移动/遮挡零输入 |
| `tests/shell/screenWindowsOtherApps.spec.ts`（同上） | 1/1：隔离配置 Edge 中文输入、读回、保存与遮罩 |
| `tests/shell/screenWindowsStress.spec.ts`（`LOOPSOAR_WINDOWS_STRESS_TEST=1`） | 3/3：并发解析、篡改证据、重复动作、60 次连发、10 轮移动、外部遮挡 |
| 系统计算器真机手测 | 成功点击 `七 / 加 / 八 / 等于`，界面显示 `显示为 15` |
| `node scripts/screen-windows-eval.mjs --fixture --fake` | 1/1；桌面权限问题 1 次，自主成功率 1.0，独立覆盖层 3 个稳定目标框，0 几何违规，隐私哨兵 0 |
| `node scripts/package.mjs --stage-only` | 通过；正式助手与 SHA-256/协议清单暂存，未带入测试夹具 |
| 暂存助手真机启动（`LOOPSOAR_WINDOWS_PACKAGED_TEST=1`） | 2/2；完整性校验、协议握手和 pick 通过 |

## 证据与边界

- 机器可读结果：`report.json`；覆盖层合成证据：`overlay/overlay.jsonl` 与
  `overlay/overlay-*.png`。
- 本轮真实验证了 125% 单屏、DPI-unaware WinForms、Per-Monitor V2 Chromium/Edge、
  UWP/ApplicationFrameHost 计算器以及普通 Win32 输入复核。
- 尚缺真实混合 DPI 多显示器硬件样本、W5 跨应用字段交接，以及 W6 的真模型与
  Skydive 同场对标；这些仍是后续发布阻断项。
