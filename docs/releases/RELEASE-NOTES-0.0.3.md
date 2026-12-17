# Loopsoar 0.0.3 内测发布说明

> **内测构建，未公开发布，未做代码签名。** 0.0.x 均按内测处理，不构成稳定版承诺。
> 发布通道：GitHub Releases（手动下载安装；自动更新入口已内置，暂不作为正式更新通道）。

- 版本：0.0.3
- 平台：Windows 10/11 x64（NSIS 安装包 + 免安装 zip）
- 构建：Node 24 / Electron 45.0.0
- 代码签名：无（Windows 会提示「未知发布者」，属预期；签名准备计划到 v0.0.8）

## 0. 2026-12-17 热更新（新标签 v0.0.3-hotfix-20261217，设为 Latest；v0.0.3-hotfix-20261216 与 v0.0.3-final 保留为 Pre-release）

- Vibecoding 权限：底部权限胶囊可直接切换放行等级（四档：完全放行 / 自动放行 / 手动放行 / 自定义），与 Composer 共用同一份权限状态，设置页即时回读。
- Vibecoding 插话与排队：回合进行中继续发送会进入排队（最多 8 条），当前回合自然结束后自动续发；运行中发送键切换为排队按钮，停止按钮不会触发自动续发。
- 浏览器内网访问：用户标签与本地预览放行局域网地址（10/8、172.16/12、192.168/16、IPv6 ULA/链路本地），修复 `172.19.200.2` 这类内网站点被 `ERR_BLOCKED_BY_CLIENT` 拦截；云元数据（169.254.169.254）、CGNAT（100.64.0.0/10）仍拦截；Agent 标签保持默认拒绝局域网。
- Loopsoar Shell（lsh）：解析与执行交给真 Git Bash（引号/转义/heredoc/参数展开/数组/作业控制全部原生语义），lsh 只做配置层：选择 bash、组装环境、`BASH_ENV` 指向兼容垫片；退出行 `(profile: lsh, shell: bash)` 如实标注实际 shell。
- lsh 兼容垫片：关闭 MSYS 参数/字面量路径改写（`MSYS2_ARG_CONV_EXCL='*'`）；修复 `python3` 包装引用已 unset 变量导致 rc=127；无 TTY 时拦截 `vim/less/nano/top` 等交互程序；原生工具（ls/rm/cp/mv/cat/find/grep/ln 等 29 个）代理到 Windows 程序；`ln -s` 不可用时回退复制；PATH 去重、`HOSTNAME`/`uname`、`stty` 兜底、`alias`/`shopt` 预设。
- 已知边界（平台限制，非 lsh 缺陷）：`chmod` 在 Windows 上只影响只读位；`/tmp` 与原生程序临时目录是两套视图；未安装 jq/wget/make/gcc/tmux/zip/7z/rsync；`id -Gn` 组名映射缺失；`dotnet --version` 退出码 145；260 长路径需开启系统 LongPathsEnabled。

## 0.1 2026-12-16 热更新（原标签 v0.0.3-hotfix-20261216，现为 Pre-release；v0.0.3-final 保留不动）

- 标签页：Vibecoding 模式下顶部标签页标题改为当前会话名，不再一直显示「新建标签页」。
- 进行中回合：退出重进后不再消失，按已落盘事件补齐历史并继续流式显示（不再等回合结束才整段显示）。
- 办公文档：修复本地预览被请求守卫拦截（`data:`/`file:` 页 ERR_BLOCKED_BY_CLIENT）；非文本文件拖入输入框显示为文件卡片，拖到输入框外则新建标签页打开。
- Loopsoar Shell（lsh）：重写词法/解析与执行，补齐 bash 兼容语法（`if`/`for`/`while`/`case`、函数、算术、参数展开、花括号、重定向/管道、引号与转义），放宽命令闸门限制，减少 Agent 终端调用被拦/失败。
- 搜索 ↔ Vibecoding：按标签页隔离模式，拨片整页切换并保留各自页面，切回搜索回到离开时的网页；Vibecoding 会话列表点击直接进入会话；推理等级跨模式互通；Vibecoding 会话页浏览器控制开关可见。
- 切换会话：修复 Vibecoding 会话列表点会话先闪一遍搜索页再被拉回（主进程改为推当前可见标签组，不推会话自己的空组）。
- 侧栏过渡：拖拽时不再整树重渲染（直接改外框宽度、松手提交），原生视图同步限帧 30Hz，搜索 ↔ Vibecoding 比例过渡更顺滑。

## 1. 安装包

| 文件 | 用途 |
|---|---|
| Loopsoar-Setup-0.0.3.exe | NSIS 安装包，按用户安装（无需管理员），可选安装目录 |
| Loopsoar-0.0.3-win-x64.zip | 免安装版，解压后运行 Loopsoar.exe |
| SHA256SUMS.txt | 安装包/压缩包校验值 |
| latest.yml / *.blockmap | 更新元数据（随 Release 上传） |

数据目录 `%APPDATA%\loopsoar` 在升级时保留；卸载默认保留，勾选后才会删除。

## 2. 本版新增

### 2.1 Loopsoar Shell（lsh）—— 内置终端，不再需要 Git Bash / WSL

终端面板新增第一默认档 **Loopsoar Shell**（约 98KB 的独立运行时，零额外磁盘）：

- 语法：管道、`&& || ; &` 连接、`> >> 2> 2>&1 &> < << <<<` 重定向、
  命令替换 `$(...)` 与反引号、算术 `$((...))`、参数展开（含 `:-` 默认值、`#`/`%` 截断、`/` 替换）、
  `{a,b}` / `{1..5}` 花括号、`* ? **` 通配符、`if`/`for`/`while`、函数、后台作业、`eval`/`source`。
- 自带命令：`ls cat cp mv rm mkdir rmdir touch head tail wc grep sed awk find xargs sort uniq cut tr seq tee stat` 等，
  **没装 Git Bash 也能用**。
- Agent 的 `terminal_run` / `terminal_background` 默认走 lsh；需要真实系统 shell 时再显式指定 profile。
- Windows 上认 MSYS 风格路径（`cd /d/projects` → `D:\projects`）。
- Ctrl+C 是带内中断：中止当前命令但**不丢会话**的 cwd 与环境。

### 2.2 外部 CLI 作为执行者（Claude Code / Codex / OpenCode / Hermes / Gemini）

- 设置页「一键接入」：建档案 + 设为当前执行者，一步完成；也支持「用命令接入」（粘你平时敲的命令）。
- 传输层 ACP 优先：思考逐片、工具带状态与结果、正文逐字；进程常驻，切模型/读档位都是毫秒级。
- 模型池**只装对应提供方的上游数据**：ACP 返回的是「该 CLI 里所有已认证 provider」的合集，
  之前会把 openrouter 的 340 个模型混进 opencode 的池子，现已按 id 前缀过滤。
- 免费模型判定改为**以官方定价为准**（models.dev 快照），不再只看名字。

### 2.3 远程连接（实验）

- 三档访问模式 view / chat / full：降档免确认、升 full 必须本机批准；空闲自动降级。
- 设备配对（6 位一次性短码）、失败锁定、令牌只存摘要；`device` 通道 11 条全部 sensitive。
- 手机端可看时间线、审批卡与询问卡都走桌面端同一条结算链路。

### 2.4 效率与体验

- 文件工具新增 `file_read_many`（一次读 1-32 个区间）与 `file_edit`（版本校验写，对不上就一个字节都不改）。
- 模型菜单：执行者目录（智能体 → 它自己的模型）、顶部搜索、免费优先排序、高度上限与独立滚动。
- 聊天自动跟随重做：生成中不停表，每个增量都贴底（此前吐字快会跟丢）。
- 竖条呼吸灯与会话标题垂直对齐；侧栏拖拽只改几何不重渲染；话题轨道按内容高度缓存测量。

## 3. 数据、备份与回滚

- 覆盖安装：直接运行新版本安装包，用户数据目录保留；启动时若版本变化会自动备份到
  `<数据目录>\backups\pre-<旧版本>-<时间戳>`。
- 回滚：安装旧版本安装包即可；数据兼容性由启动迁移与自动备份兜底。

## 4. 已知问题

- 安装包未签名，Windows SmartScreen 会拦截；请对照 SHA256SUMS.txt 校验后再运行。
- lsh 不提供 PTY：vim / top / python REPL 这类交互程序请改用对应档（python / node / gitbash）。
- 远程连接为实验功能，需要自备隧道与配对；未配对时所有 device 接口都会拒绝。

## 5. 验证摘要

- `pnpm -r typecheck` 0 错误；`pnpm test` 全绿；`pnpm -r build` 通过；契约逐字节一致。
- 真实 Electron 启动冒烟：无 PRELOAD_NOT_FOUND / DID_FAIL_LOAD。
- 终端实地验收（`LOOPSOAR_E2E_TERMINAL`）：`state=ready`，命令输出与 `cd` 均生效。

## 6. 交付校验值

见同目录 `SHA256SUMS.txt`（打包后生成）。
