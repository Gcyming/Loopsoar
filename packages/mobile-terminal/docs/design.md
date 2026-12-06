# mobile-terminal 设计文档（实现对齐版）

> P3 双用途终端：同一套代码在手机 proot、Windows、任意 Node 环境运行；用户面=可切换 shell 的持久终端，agent 面=ops_bash / ops_run_code，共用一个执行引擎。
> 桌面参照（只借思路，不搬 Electron 依赖）：packages/shell/src/main/terminalProfiles.ts、terminalTools.ts、terminalSession.ts、packages/ui/src/terminalAnsi.ts、terminalTypes.ts。

## 1. 目标与定位

- **双用途、单一执行源**：TerminalManager（用户）与 ExecEngine（agent）共用 ShellProfile 注册表、env 白名单、文本解码/截断、cwd 语义、杀进程树逻辑。
- **全环境通用**：平台差异只收敛在「ShellProfile / LanguageRuntime 注册表 + 运行时探测 + 三处运行时判定（杀树、PATHEXT 语义留给 profile、PATH 分隔符）」，src 无 isAndroid/isProot 分支。
- **零 Electron**：纯 Node 库，不 import electron / packages/shell；由 mobile-host 桥接 WS。
- **写域**：本包只依赖 loopsoar-core（ToolDefinition / hardRuleCheck / clipToolOutput）与 loopsoar-contracts（终端常量）、zod；不改其它包。

## 2. 模块架构（src/*.ts）

```
shellProfiles.ts (9 档 ShellProfile + 探测注册表)   languages.ts (LanguageRuntime 注册表)
        │ spawn 模板/行尾/编码/建议                          │ 扩展名/argv/探测
        ▼                                                  ▼
                  execEngine.ts · ExecEngine
        run()（shell 一次性） / runCode()（临时文件→解释器）
        流式事件 start/stdout/stderr/exit + 超时/abort + 杀树 + 20k clip/spill
        ▲ env.ts 白名单        ▲ text.ts 解码/ANSI/CRLF        ▲ paths.ts cwd 越界
        │                              ▲ processTree.ts 杀树
        │
  opsBash.ts / opsRunCode.ts（agent 工具，permissions.terminal=true）
  persistentTerminal.ts（用户持久终端 v1 管道）+ protocol.ts（WS 帧纯函数）

辅助：execFormat.ts（ExecResult→ToolResult）、env_const.ts（默认 PATH）。
```

## 3. ShellProfile 注册表（shellProfiles.ts）

ShellProfile 字段：key/label/kind(posix|fish|windows)/command/probeArgs/execArgs(command)/persistentArgs/lineEnding(lf|crlf)/encoding(utf-8|gbk)/verbatim?/shellSyntax/initEnv?/suggestion?/priority。

| key | 一次性 argv | 持久 argv | 行尾 | 解码 | 优先级 |
|---|---|---|---|---|---|
| bash | --noprofile --norc -c <cmd> | --noprofile --norc -i | LF | utf8 | 10 |
| pwsh | -NoLogo -NoProfile -NonInteractive -Command <UTF8 前缀>; <cmd> | 同左 + "-"（就绪后 initInput 注入 UTF8 前缀） | CRLF | utf8 | 15 |
| cmd | /d /s /c "<cmd>"（verbatim） | /d /q /k | CRLF | gbk | 20 |
| powershell | -NoLogo -NoProfile -NonInteractive -Command <UTF8 前缀>; <cmd> | 同左 + "-"（就绪后 initInput 注入 UTF8 前缀） | CRLF | utf8 | 25 |
| zsh | -f -c <cmd> | -f -i | LF | utf8 | 30 |
| dash | -c <cmd> | -i | LF | utf8 | 35 |
| sh | -c <cmd> | -i | LF | utf8 | 40 |
| fish | --no-config -c <cmd> | --no-config -i | LF | utf8 | 45 |
| ksh | -c <cmd> | -i | LF | utf8 | 50 |

- **探测**：spawn(command, probeArgs)，exit 0 即 available；ENOENT/超时→available:false+reason，永不抛；3s 超时、60s 缓存；不做平台 gate（PATH 里有什么就探什么）。
- **默认 shell**：先看 env.SHELL（POSIX）或 ComSpec（Windows）basename 命中可用 profile；否则取 priority 最小可用者；全都不可用返回 null。
- **引号**：POSIX 用 quotePosixArg（单引号包裹，内部 ' → '\''）；cmd 用 quoteCmdArgs（整体双引号，内部 " → \"）+ windowsVerbatimArguments；命令作为单个 argv 传给 -c/-Command，避免宿主二次解析。
- **编码/行尾**：cmd 默认 gbk（zh-CN），其余 utf-8；CRLF/LF 由 profile 驱动，输入归一与输出解码都在引擎层统一做。
- **PowerShell 输出统一 UTF-8**：pwsh/powershell 一次性 argv 前置 `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; `；持久模式经 profile.initInput 在就绪后写入同前缀（PS_UTF8_PREAMBLE），规避 zh-CN Windows 上 PS 5.x 管道输出 GBK 被 utf-8 解码成乱码。
- **建议而非硬编码**：每档带 suggestion（如 bash 缺失建议改用 sh/dash；cmd 缺失建议改用 PowerShell），UI/agent 面统一展示。
- **覆盖注入**：createShellProfileRegistry({ baseEnv, overrides, probe, cacheTtlMs, now })，测试用 overrides 把任意 profile 的 command/args 换成 mock 载体。

## 4. LanguageRuntime 注册表（languages.ts）

LanguageRuntime：key/label/command/probeArgs/execArgs(filePath)/fileExtension/encoding/initEnv?/suggestion?/priority。

| key | 扩展名 | argv | 关键 initEnv | 优先级 |
|---|---|---|---|---|
| node | .mjs | node <file> | NODE_NO_WARNINGS=1 | 10 |
| python3 | .py | python3 <file> | PYTHONUNBUFFERED=1 / PYTHONIOENCODING=utf-8 / PYTHONDONTWRITEBYTECODE=1 | 20 |

- 注册表式可扩展：register(runtime)（同 key 覆盖）/ unregister / list / get / detect / detectAll / available / clearCache；未注册 runtime 的 detect 返回 available:false 并建议可用 keys。
- runCode 流程：校验 → mkdtemp(os.tmpdir()/loopsoar-runcode-) → 写 0600 临时文件 → 解释器执行 → 20k clip+spill → 超时杀树 → finally 清理（keepTemp 调试时保留并回传 codeFile）。
- 探测与 ShellProfile 同构：3s 超时、60s 缓存、失败给出 suggestion；v1 内置 node/python3，bun/deno/ruby/go 只需 register()。

## 5. 文本与编码层（text.ts / env.ts / paths.ts / processTree.ts）

- **text.ts**：stripAnsi；normalizeTerminalText（先 stripAnsi，再 CRLF→LF、过滤除 \n/\t 外控制字符）；limitLines（默认 5000 行）；createOutputDecoder("utf-8"|"utf8"|"gbk") → {decode,flush}，UTF-8/GBK 均用 Node TextDecoder（full-ICU），流式跨 chunk 不错字。
- **env.ts**：buildExecEnv({base,initEnv,extra}) 只保留白名单变量（PATH/HOME/TERM/LANG/SystemRoot/ComSpec/…），丢弃 LOOPSOAR_* 与敏感名（SENSITIVE_ENV_NAME_RE：API_KEY/ACCESS_KEY/AUTH_TOKEN/TOKEN/SECRET/PASSWORD/CREDENTIAL/PRIVATE_KEY，大小写不敏感），默认补 DEFAULT_EXEC_PATH。
- **paths.ts**：resolveCwdWithin(rootDir, requested?, fallback?) 双 realpath + path.relative 判包含 + 必须真实目录，CwdError code=cwd_missing|cwd_not_directory|cwd_escape。
- **processTree.ts**：win32→spawn taskkill /pid PID /T /F 并 child.kill；POSIX→process.kill(-pid, "SIGKILL") 失败回退 child.kill；waitForExit 5s 兜底。

## 6. ExecEngine（execEngine.ts）

- 构造：new ExecEngine({ rootDir(必填), shellRegistry?, languageRegistry?, shellRegistryOptions?, languageRegistryOptions?, env?, defaultTimeoutMs=30000, maxOutputChars=20000, maxCaptureBytes=8MB, spill?, spawnImpl? })。
- **run({sessionId, command, cwd?, timeoutMs?, env?, profile?, signal?, toolName?})**：
  sessionId 校验 → hardRuleCheck(command) 命中→blocked（不 spawn）→ classifyCommand(command)==="block" 同样 blocked（fail-closed 二道闸，当前与硬规则等价、接未来扩展，与桌面 terminalTools 同构）→解析 profile（显式 profile 先 detect，不可用抛 profile_unavailable+suggestion；否则 defaultProfile()，null 抛 profile_unavailable）→resolveCwdWithin（显式 cwd 写入该 session 的 Map）→execute。
- **runCode({sessionId, runtime, code, cwd?, timeoutMs?, env?, signal?, keepTemp?})**：runtime 未注册/不可用→runtime_unavailable+suggestion；code trim 空或 >200000→invalid_code；写临时文件→execute；finally 清理。
- **流式事件 ExecEvent**：start{mode:shell|code, sessionId, profile?, runtime?, cwd, startedAt}、stdout{data}、stderr{data}、exit{code, signal, timedOut, durationMs}。
- **ExecResult**：ok/exitCode/signal/timedOut/aborted/stdout/stderr/content/clipped/omittedChars/spillPath?/cwd/durationMs/truncatedByBytes/profile?/runtime?/codeFile?。
- **截断**：每流字节超 maxCaptureBytes 后丢弃并置 truncatedByBytes（继续 drain）；结束时 rawContent 超 maxOutputChars → 先 spill({sessionId,toolName,text,command|runtime}) 取 path → clipToolOutput(rawContent,{maxChars,spillPath})；stdout/stderr 再各自 clip+limitLines。截断标记与桌面 toolOutput 语义一致。
- **超时/abort**：normalizeTimeout 默认 30000 clamp 1000..600000；超时或 AbortSignal → killProcessTree；5s 兜底强制 finalize；结果标 timedOut/aborted。
- **cwd 会话持久**：Map<sessionId,cwd>，getSessionCwd/setSessionCwd/resetSession；显式 cwd 更新 Map，未传则沿用。
- **生命周期**：activeCount()、dispose()（拒绝新任务）、spawn error→spawn_failed；错误统一 ExecEngineError{code,message,suggestion?]。

## 7. 用户持久终端（persistentTerminal.ts）与 WS 协议（protocol.ts）

- **v1 管道模式（无 PTY）**：每个 sessionId 可开多条终端（全局上限 8，默认 idle 30min 回收），TerminalManager({rootDir, env?, registry?, maxSessions=8, idleMs=30min, bufferBytes=512KB, maxInputBytes=16KB, flushIntervalMs=30, checkIntervalMs=5000, now?, spawnImpl?})。
- API：onEvent(listener)→unsub；start({sessionId, profile?, cwd?, label?})→Promise<TerminalInfo>；input(terminalId,data)→{accepted,blocked?,reason?}；resize→{applied:false,cols,rows,reason:"v1 管道模式不支持 resize（无 PTY）"}；interrupt（写 \x03 + POSIX 进程组 SIGINT）；close/closeSession/closeAll；history(terminalId)（环形 512KB）；list/listBySession；dispose。
- 就绪初始化：子进程 spawn 成功、进入 ready 后，若 profile.initInput 存在则写入 stdin（PowerShell 持久模式注入 UTF-8 输出编码前缀）。
- 输入：单次 ≤16KB，行尾按 profile.lineEnding 归一（LF→CRLF 或保持 LF）；逐行 hardRuleCheck，命中则只回一条「[危险命令已拦截] …」事件、**绝不写命令本身**，并补写一条行尾换行让 shell 回到新提示符（避免 shell 悬挂在续行等待）。
- 输出：decoder 按 profile.encoding 解码 → 512KB ring（按字节丢最旧）→ 30ms 批量 flush（≥64KB 立即刷）→ normalizeTerminalText 后 emit data；子进程 close 时 flush 尾部不完整字节 + state=exited + exit 事件。
- 状态机 starting→ready→exited/error；错误 TerminalError{code: disposed|limit|not_found|not_ready|input_too_large|blocked|profile_unavailable|cwd_missing|spawn_failed, suggestion?}。
- **WS 协议（纯函数，宿主只搬运）**：TERMINAL_PROTOCOL_VERSION=1；客户端 6 帧：terminal.profiles{requestId?}、terminal.open{requestId?,profile?,sessionId?,cwd?,label?}、terminal.input{terminalId,data≤65536}、terminal.resize{terminalId,cols,rows}、terminal.close{terminalId}、terminal.close_session{sessionId}，全部 .strict()；服务端 8 帧：terminal.profiles{profiles}、terminal.opened{terminal}、terminal.data{terminalId,data}、terminal.state{terminal}、terminal.exit{code,signal?}、terminal.resize_ack{applied,cols,rows}、terminal.history{terminalId,data}、terminal.error{requestId?,code,message}。
- parseTerminalClientMessage：bad_json / unknown_type / invalid_payload（带字段路径）；encodeTerminalServerMessage：JSON.stringify roundtrip。

## 8. agent 工具面（opsBash.ts / opsRunCode.ts）与 core 取舍

**决策：注册到 loopsoar-core ToolRegistry（ToolDefinition），不走 contracts IPC。** 理由：复用审批权限位（permissions.terminal=true）、RepeatGuard、diffToolSurface，且与桌面工具面同语义；WS 类型留在本包，由 mobile-host 桥接。

- **ops_bash**：名称固定 "ops_bash"；schema 与 harness bash 同名同义——z.object({description: string 1..2000 必填（审计/防滥用锚点）, command: string 1..8000, workdir?: string 1..1024, timeoutMs?: int 1000..120000, shell?: 9 档 profile 枚举}).strict()（snake_case 一律拒绝）。执行：workdir→cwd、timeoutMs→timeoutMs、shell→profile 透传；参数解析失败→invalid_params；engine.run({sessionId: ctx.sessionId ?? ctx.agentId, toolName:"ops_bash"})；ExecEngineError→[已拒绝] message+建议、error=code；其余 internal_error。结果 ok=exitCode===0，content 追加 [退出码 N]/[超时 Nms，已终止]/[执行已取消]。shell 显式指定已探测 profile，agent 可跨 bash/cmd/pwsh；不可用者报 profile_unavailable+suggestion。
- **ops_run_code**：名称固定 "ops_run_code"；schema=z.object({runtime: 正则 ^[a-z0-9][a-z0-9._-]{0,31}$, code: string 1..200000, workdir?: string 1..1024, timeoutMs?: int 1000..120000}).strict()。workdir/timeoutMs 与 harness bash 字段同名，透传 engine.runCode；未知 runtime→runtime_unavailable+可用清单；不套 hardRuleCheck（shell 正则对解释器代码误报，安全边界=审批位+cwd 越界+超时杀树）。
- RepeatGuard key 天然稳定：工具名与参数 schema 固定，不随 profile 漂移；同一命令重复调用能被 core 正确计数。

## 9. 安全（fail-closed 贯穿）

1. 危险命令：agent 一次性与用户终端输入都先 hardRuleCheck（10 条正则 + 语义层），run() 再过 classifyCommand fail-closed 二道闸（当前与硬规则等价，接未来扩展），命中即拒/只提示不写 stdin；
2. env 白名单 + 敏感名剥离 + LOOPSOAR_* 丢弃；
3. cwd 逃逸：realpath 双校验，symlink 也逃不出 rootDir；
4. 探测不到 shell/runtime 绝不 spawn，报错带安装/替代建议；
5. 超时/abort 杀整棵进程树，不留孤儿。

## 10. 全环境覆盖矩阵

| 家族 | 本机真测（proot Ubuntu） | mock 协议测（Linux 无法真跑） | 未来载体 |
|---|---|---|---|
| POSIX shell | bash / sh / dash：探测/执行/退出码/stderr/超时/持久 -i | zsh / ksh（overrides 指向假 shell） | macOS / BSD 真机 |
| Windows shell | 无（不可在 Linux 真跑） | cmd（GBK+CRLF+verbatim）、powershell、pwsh（UTF-8/CRLF）；壳层用 node 假 shell 验证 argv/编码/行尾/退出码 | 真实 Windows 真机清单（§13） |
| fish | 无 | fish profile（LF、--no-config） | 装 fish 的 Linux/macOS |
| LanguageRunner | node / python3：真实执行、中文、退出码、未注册 runtime | bun/deno/ruby/go 走注册表扩展与 unavailable 建议（未注册路径） | 安装对应运行时后同一套码 |

结论：手机 proot 上真跑 bash/sh/dash/node/python3；Windows/fish 用「只替换 ShellProfile.command/args 的假 shell」做协议级测试，引擎/管理器零改动——这正是零平台硬编码的可验证证据。

## 11. 测试清单与结果（tests/mobile-terminal/，mobile- 前缀，10 文件 105 tests 全绿）

| 文件 | 手段 | 覆盖 |
|---|---|---|
| mobile-text.spec.ts（12） | 纯断言 | stripAnsi、CRLF/控制字符归一、limitLines、UTF-8 跨 chunk、GBK 解码 |
| mobile-shellProfiles.spec.ts（10） | 真探测 | 9 档模板、本机可用性、unavailable+suggestion、优先级/默认 shell、缓存、引号转义 |
| mobile-languageRunner.spec.ts（4） | 真 node/python3 | 探测、注册表扩展、未注册建议 |
| mobile-execEngine.spec.ts（17） | 真 bash | echo/退出码/stderr、cwd 持久与越界、超时杀树、危险命令（hardRule+classifyCommand 双闸）、env 过滤、20k 截断+spill、abort、keepTemp |
| mobile-persistentTerminal.spec.ts（10） | 真 bash -i | ready/echo/exit 3、危险命令拒写、cwd、resize no-op、history、closeSession、上限、16KB、idle |
| mobile-windowsProfile.mock.spec.ts（9） | mock cmd/ps/pwsh/fish | GBK 中文解码、CRLF 归一、退出码、stderr UTF-8、超时杀树、ComSpec 默认 |
| mobile-env-paths.spec.ts（18） | 纯函数 | buildExecEnv 白名单/敏感剥离/覆盖序/PATH 兜底、isSensitiveEnvName 边界、CwdError 三码、resolveCwdWithin 与 symlink 逃逸、isPathWithin、resolveRootDir |
| mobile-opsBash.spec.ts（9） | 真 bash + 工具面 | 名称/harness 对齐 schema（description 必填、workdir/timeoutMs/shell）/permissions、正常/退出码/blocked/timeout/invalid_params/workdir 越界、session cwd 持久、shell 选择器与不可用拒绝 |
| mobile-opsRunCode.spec.ts（8） | 真 node/python3 | schema（runtime 正则/code 上限/workdir/timeoutMs）、执行、中文 UTF-8、workdir/timeoutMs 透传、exit 4、未注册 runtime、invalid_params |
| mobile-protocol.spec.ts（8） | 纯函数 | 6 客户端帧、8 服务端帧 roundtrip、bad_json/unknown_type/invalid_payload、Uint8Array、65536 边界 |

运行：`pnpm exec vitest run tests/mobile-terminal` → 10 files / 105 tests 全绿；单文件跑法 `pnpm exec vitest run tests/mobile-terminal/<file>`（手机资源受限时的标准流程）。类型检查：`pnpm -r typecheck`。

## 12. v1 局限与增强路线

- 无 PTY：无提示符/颜色（子进程 isatty=false）、TUI/ncurses 程序不可用、resize 不生效、Ctrl-C 靠信号模拟 → **PTY 列 v2 首位增强**（node-pty / winpty/conpty）。
- 持久会话只做 stream 模式 UTF-8/GBK 解码，无 GBK 双缓冲回退（一次性执行已按 profile 解码）。
- run_in_background / 后台作业注册表、沙箱审批位、run_code 的 stdin 流式输入列增强。
- 更多 runtime（php/perl…）只需 register()，引擎不改。

## 13. 交付说明：真实 Windows 真机验证清单

mock 覆盖了协议级 argv/编码/行尾，但以下必须在真实 Windows 上验证后才能宣称「Windows 完整支持」：
1. cmd：GBK 输出（type GBK 文件、旧 ANSI 程序）与 UTF-8 混排时的解码表现；
2. powershell 5.x / pwsh 7：-Command 管道下中文与 stderr 编码；
3. taskkill /T /F 对 cmd start 子树的清理是否彻底；
4. cmd /d /q /k 持久会话的输入回显与退出码；
5. 持久会话 \x03 interrupt 对 cmd/pwsh REPL 的真实效果。
