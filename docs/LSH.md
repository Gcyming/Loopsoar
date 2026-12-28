# Loopsoar Shell（lsh）

> 终端默认档。**真 bash 优先，自研解释器兜底**：机器上装了 Git Bash 就把命令原样交给它跑
> （引号/转义/heredoc/进程替换全是 bash 语义），没装才回落到自带的 TypeScript 解释器。

## 2026-12-27 全面加固

- **输入与格式**：`printf` 支持多参数复用、宽度/精度、`%b/%q/%c/%o/%x/%e`、64 位无符号、`-v`；`read` 支持 `-r -d -n -N -a -p -t -u` 和真实字符游标，`readarray/mapfile` 已内置。
- **展开与算术**：补全稀疏数组/关联数组字面量、`${!a[@]}`、`"${a[*]}"` IFS 连接、数组模式剥离、`${x@Q/@E}`、锚定替换、任意进制、逗号运算符与 `&&/||/?:` 短路副作用隔离。
- **数组补全**：支持空数组 `a=()`、索引数组赋值/读取两侧统一求值算术下标（`a[$((i+2))]=x` / `${a[$((i+2))]}`），并修正 `declare -p` 的标志输出。
- **状态内建**：`declare -i/-A/-a/-p`、`readonly`、`local -a`、`export -n`、`umask`、`shopt`、`type -t/-p`、`set -o`、`set -x`、`trap -p`、`source` 位置参数/`return` 都按真实状态生效。
- **执行器**：修复复合命令重定向（`{ ...; } &> log`、子 shell / if / 循环重定向）、函数内 `exit` 立即停表、`&>` 文件覆盖、`set -e` 的 `||` 例外与导出环境隔离。
- **资源与进程边界**：命令替换严格限制在 4 MiB，不再被单次超大块写入绕过；常驻 Bash 池把排队任务也计入 busy，空闲后回收到 4 个容量上限；Windows 进程树清理等待 `taskkill /T /F` 完成，并优先直接启动 `Git\usr\bin\bash.exe`，避免 `Git\bin` 启动器多一层进程导致超时/中止后残留内层 shell。
- **coreutils**：扩充 `grep`（`-m/-A/-B/-C/-o/-e`）、`sed -E` 捕获替换、内置轻量 AWK（BEGIN/END、字段、变量、正则、`substr/toupper`）、`find -delete/-exec/-path`、`sort -k/-t/-V`、`uniq -i`、`cut` 开区间、`tr -d/-s`、`seq` 选项、`mktemp` 真创建、`stat -c/--format`、`date -d`、`basename -s`、多参数 `dirname`、`realpath -m`。
- **路径安全**：`rm` 的当前目录/祖先保护识别 Windows 跨盘 IO，`D:` 会话下删除 `C:` 临时文件不会再被误判为删除祖先。
- **交互兜底**：`lshBoot` 会等待引号/`for`/`if`/heredoc 等未闭合结构，确认完整后才执行；Ctrl+C 仍只中止当前命令。
- **验证**：三套真实 Bash 差分矩阵 **252/252** 一致；`tests/shell/lsh*.spec.ts` 全部通过；`scripts/stress-lsh.ts --full` 的解析/执行/游标/数组/重定向/畸形输入/并发池/超时中止/大输出共 **18/18** 通过；整仓 **561 文件 / 4491 用例** 与 11 个 workspace 项目类型检查、构建、stage 打包均通过；真实 Electron 终端分别覆盖直接 Git Bash 与强制 lsh 兜底两条路径。

## 真 bash 优先、自研兜底（2026-12 改造）

**为什么改**：纯 TypeScript 实现的 bash 子集（约 5900 行）永远追不上 bash 的引号、转义、
here-doc、进程替换语义。用户的实际体感是「转义问题严重到基本不可用」——Agent 的思考历程里
大量出现「不是被拦截就是运行失败」。而几乎所有开发机**本来就装着真 bash**（Git for Windows 自带），
所以正确的关系是：

```
命令字符串 ──[原样，不改写/不转义/不清洗]──> 真 bash（探测到就用）
                                          └─> 内置 lsh 解释器（没装 bash 时的兜底）
```

**探测顺序**（纯 `fs`，不起子进程问版本 —— 那会让每条命令多 300ms+）：

| # | 候选 | 说明 |
|---|---|---|
| ① | `LOOPSOAR_BASH` 指定的路径 | 显式覆盖；指向不存在的路径会继续往下找（不静默失败） |
| ② | `C:\Program Files\Git\usr\bin\bash.exe` | 直接 bash；避免 `Git\bin\bash.exe` 启动器多起一层子进程，超时/中止时进程树更可回收 |
| ③ | `C:\Program Files\Git\bin\bash.exe` | Git for Windows 启动器兜底 |
| ④ | `%LOCALAPPDATA%\Programs\Git\usr\bin\bash.exe` → `Git\bin\bash.exe` | 用户级安装，同样直接文件优先 |
| ⑤ | `PATH` 里的 `bash.exe` | Git 启动器会自动换成同目录树的 `usr\bin\bash.exe`；**排除** `C:\Windows\System32\bash.exe` 与 WindowsApps 别名 |
| ⑥ | 非 Windows：`/bin/bash`、`/usr/bin/bash`、`/usr/local/bin/bash`、`/opt/homebrew/bin/bash` | |

**为什么必须排除 System32 的 bash.exe**：那是 WSL 的转发器。它的语义（`/mnt/c/...`）与路径
映射和 Git Bash 完全不同，误用会让 Agent 拿到 `\\wsl$\...` 这类与工作区对不上的路径 ——
比「命令跑不了」更难排查。所以宁可当作「没有 bash」回落到内置解释器。

**启动参数**：

| 模式 | 参数 | 为什么 |
|---|---|---|
| 一次性执行（`terminal_run`） | `bash --noprofile --norc -c "<命令原文>"` | 实测 `-lc` 首次 **1080ms**、`-c` 仅 **60~130ms**；`-l` 还会加载用户 `.bash_profile`（可能打印无关输出、也可能拖到几秒）。不用 `-l` 就必须显式补 PATH，见下 |
| 持久终端（面板） | `bash --noprofile --norc`（读 stdin） | 不用 `-i`：本面板的 stdio 是管道不是 PTY，`-i` 只会带来 `cannot set terminal process group` / `no job control` 两行噪音 + 把每条命令回显一遍（UI 本来就本地回显，会变双份） |

**PATH 补偿**：不用 `-l` 就没有登录 shell 的 PATH。`lsh/realBash.ts: bashEnvExtras()` 显式把
`<Git>\usr\bin` 与 `<Git>\mingw64\bin` 前置到 PATH，并设置 `TERM=xterm-256color`。
实测（最小 PATH 只剩 `C:\Windows\System32`）`ls`/`sed`/`grep` 仍然全部可用。

**提示符契约**：`PS1` 使用与内置实现同形的 `lsh <cwd> $ `（同色、同 `\[ \]` 不可见标记），
用户切换实现时视觉不变。

**环境变量开关**：

| 变量 | 取值 | 效果 |
|---|---|---|
| `LOOPSOAR_BASH` | 绝对路径 | 指定用哪个 bash |
| `LOOPSOAR_BASH` | `none` / `off` / `false` / `0` / `no` / `disabled` | 关掉真 bash，强制内置解释器 |
| `LOOPSOAR_FORCE_LSH` | `1` / `true` / `yes` / `on` / `force` | 同上（语义更直白，测试用它保证 CI 结果与机器无关） |
| `LOOPSOAR_SHELL` | `bash` / `lsh` | **输出**变量：子进程与下游据此知道「这条命令是谁解析的」 |

**Windows 路径映射**：`toBashPath()` 把**应用自己生成**的路径转成 bash 路径
（`C:\a\b` → `/c/a/b`，盘符小写、反斜杠变正斜杠）。UNC 路径（`\\server\share`）**不转换**、
原样返回（MSYS 要写成 `//server/share` 才能访问，半吊子转换只会造成「看起来对、实际打不开」）。
**用户输入的命令字符串一个字都不改写** —— 那正是旧版本转义问题的来源。

**端到端回归**：`tests/shell/lshRealBash.spec.ts` 覆盖了 18 组刁钻写法（引号内反斜杠、尾部
反斜杠、`%PATH%`、`!`/`^`、中文/emoji、嵌套 `$( )`、`$'...'`、here-doc、进程替换、3000 字符脚本），
断言的是 bash 的具体输出，而不是「跑通了就行」。没有真 bash 的机器上这些用例自动 skip。

## 已删除 / 放宽的限制

原则：**因为「lsh 自己解析不了」或「太保守」而做的限制，全部删掉**；真正的资源保护
（超时、输出上限、进程数、并发终端数）保留并放宽。

| 原限制 | 现在 | 为什么 |
|---|---|---|
| 命令字符串由 lsh 自己解析（支持不了就 `LSH_UNSUPPORTED`） | 原样交给真 bash | 这是本次改造的核心 |
| `pip install` / `npm i -g` / `pnpm add -g` 被当成危险命令拦截 | 放行（`lsh/commandGates.ts`） | 装依赖不破坏系统、不丢数据；它此前和 `rm -rf /` 同等对待，是「一装依赖就被拦」的根因 |
| `classifyCommand` 二次判 block | 不再单独判（其 block ⇔ `hardRuleCheck`，与闸门共用一份口径） | 两份判定必然漂移，闸门放行后它又会拦一次 |
| 一次性执行超时默认 30s | **120s**（上限仍 120s，长任务走后台） | `pnpm install` / 首次 `vitest` / 全量 `tsc` 都会超 30s，Agent 于是改用更短的命令 —— 限制直接改变行为 |
| 输出采集上限 12_000 字符 | **2MB 采集**，回给模型约 64KB（头 48KB + 尾 16KB，中间标注省略量） | 12KB 会把日志腰斩；只留头部会看不到失败结论、只留尾部会看不到第一个错误 |
| 后台任务缓冲 40_000 字符 | **2MB**（仍丢头部保留尾部，记录 `dropped`） | 40KB ≈ 400 行，一次 `pnpm install` 就能吃满 |
| 后台单次读取默认 8 000 字符 | **20 000** | 与 schema 上限一致 |
| 同时存活后台任务 12 个 | **24 个** | 真资源保护，保留但放宽（并行跑 dev server + 测试 + 构建容易踩线） |
| 终端单次 stdin 写入 16 384 字节 | **1MB**（取契约值与 1MB 的较大者） | 粘贴一段 300 行脚本会被拒，用户看到的是「输入超过上限」 |
| 真 bash 上 Ctrl+C 只在 `profile === "lsh"` 时走轻中断 | 按**实际运行时**判定：内置解释器吃 `\x03`；真 bash 在 POSIX 上发 SIGINT、Windows 上只能 taskkill 进程树 | 真 bash 的 stdio 是管道、没有 PTY，`\x03` 只是普通字节，旧逻辑会「按了没反应」 |
| 递归/强制删除工作区或临时目录（`rm -rf ./dist`、`rm -rf $d`）也弹敏感确认 | 只在目标是系统级路径时确认（`core/sensitiveSteps.ts`）：盘符根、`/`、`~`、`$HOME`、`Windows`/`Program Files`/`Users/<name>`、`/usr` 等；工作区/临时目录清理直接执行 | Agent 清理 `mktemp -d` 出来的目录每次卡确认超时，白费一整轮 |
| shim 包装 `node`/`python` 并手写 POSIX→Windows 路径改写、同时设置 `MSYS_NO_PATHCONV=1` | 改写全部删掉，转换交还 MSYS 运行时：argv、env、`cmd //c` 由 Git Bash 自己处理；不再包装 node/python | 手写转换会把 `node -e` 代码里的 `/` 改坏、`cmd //c` 变成 `C:/.../c`、`/tmp/x` 传错 |
| 非 TTY 下 `stty` 报错、`vim`/`less` 被 TUI 守卫拦 | `stty` 静默走兜底（`-i`→30、`-r`→120），不再拦截要启动的程序 | 管道模式本来就不是 TTY，报错只会污染输出 |

仍保留的拦截（这些是真正的不可逆 / 系统级操作）：`rm -rf /` `~` `$HOME`、`dd`、`mkfs`、
`curl|bash`、`chmod -R 777 /`、fork bomb、`shutdown`/`reboot`/`poweroff`、`format X:`、`reg delete`、
`diskpart`、`bcdedit`、盘符根目录删除。

## 为什么要有它

| 方案 | 代价 |
|---|---|
| Git for Windows（MSYS2） | 约 **300MB**，路径转换怪问题 |
| WSL | 约 **1GB** 虚拟机，`/mnt/c` IO 慢一个量级 |
| **lsh** | **约 230KB**（`dist/lshBoot.mjs`），零额外磁盘、零外部依赖；装了 Git Bash 时直接用它（不再有语义落差） |

230KB 能做什么、不能做什么，下面按能力逐条列清 —— **不用「报错」掩饰不足**：
凡是写不出来的一律实现掉，实在不做的都在「明确不做」里说明理由。

## 语法支持（已实测）

| 能力 | 状态 | 例子 |
|---|---|---|
| 管道 / 连接 | ✅ | `a | b && c || d ; e &` |
| 多行脚本 | ✅ | `for x in a b; do\n echo $x\ndone`（整段源码一次解析，换行即 `;`） |
| 重定向 | ✅ | `> >> 2> 2>> 2>&1 1>&2 >&2 &> &>> < << <<<` |
| 命令替换 | ✅ | `$(cmd)`、嵌套 `$(echo $(date))`、反引号 |
| 算术 | ✅ | 全运算符：`$((2*(3+1)))` `$((2**3))` `$((12 & 10))` `$((1<<4))` `$((~5))` `$((0xFF))` `$((010))` `$((i++))` `$((z += 5))` `$((1 ? 7 : 8))` `$(( $(echo 3) + 4 ))`；`(( ))` 作为命令；`let` 内建 |
| 参数展开 | ✅ | `$VAR` `${VAR}` `${V:-默认}` `${V:=x}` `${V:?}` `${V:+}` `${#V}` `${V#p}` `${V##p}` `${V%p}` `${V%%p}` `${V/a/b}` `${V//a/b}` `${V:1:3}` `${V^^}` `${V,,}` `${V^}` `${V,}` `${V^^[a-c]}` |
| 位置参数 | ✅ | `$1..$9` `$#` `$@` `$*` `$?` `$$` `$!`；`"$@"` 逐元素展开 |
| 动态变量 | ✅ | `$RANDOM`（0-32767）、`$LINENO`（`-c` 下为 1） |
| 数组 | ✅ | `a=(x y z)`、稀疏 `a=([2]=x [5]=y)`、`a+=(y)`、`${a[0]}` `${a[@]}` `${a[*]}`（IFS 首字符连接）`${!a[@]}` `${#a[@]}`；关联数组 `declare -A m=([a]=1); ${m[a]}` |
| shell 选项 | ✅ | `set -u`（未定义变量中止，退出码 127）、`set -o pipefail`（选项存在 env 保留键里，随子 shell 继承） |
| 分词 | ✅ | 未加引号的展开结果按 IFS 分词；赋值 RHS 不分词（`x=$(echo a b)` 得到一个值） |
| 花括号 | ✅ | `{a,b}`、`{1..5}`、`{a..e}` |
| 通配符 | ✅ | `*` `?` `[...]` `**`（递归） |
| 引号 | ✅ | `'...'`（全原样）`"..."`（只转义 `\$ \` \" \\` 换行）`$'...'`（ANSI-C） |
| 子 shell | ✅ | `( cd x && pwd )` 隔离 cwd/env |
| 命令组 | ✅ | `{ echo a; echo b; }` |
| 条件 | ✅ | `if / elif / else / fi` |
| 条件表达式 | ✅ | `[[ 1 -eq 1 ]]`、`[[ abc == a* ]]`（右侧 glob 模式）、`[[ abc =~ ^a ]]`（正则）、`[[ -n x && ! -z y ]]`、`-z -n -f -d -e -r -w -x -s`、括号分组 |
| 分支 | ✅ | `case x in a) ...;; b\|c) ...;& *) ...;;& esac`（`;;` / `;&` / `;;&` 三种终止符） |
| 循环 | ✅ | `for x in a b; do ...; done`、`for ((i=0; i<3; i++)); do ...; done`、`while`、`until` |
| 函数 | ✅ | `f() { ...; }`、`function f { ...; }`、函数内 `local` |
| 后台作业 | ✅ | `cmd &`、`jobs`、`wait`、`kill` |
| eval / source | ✅ | `eval "..."`、`. ./script.sh` |

**错误分类**（Agent 用来判断「该改脚本」还是「该换命令」）：

| 前缀 | 含义 |
|---|---|
| `LSH_SYNTAX` | 脚本语法错误（引号未闭合、缺 done/fi、重定向缺目标）—— 改脚本 |
| `LSH_UNSUPPORTED` | lsh 明确不支持的结构（`select`、`coproc`）—— 换写法 |
| `危险命令已拦截` / `BLOCKED` | 安全守卫拦下 —— 换命令或去掉危险部分 |

上面三条**只在内置兜底路径上会出现**。走真 bash 时语法错误就是 bash 自己的报错
（`syntax error near unexpected token ...`），`LSH_*` 前缀不会出现 —— Agent 不该再
按 `LSH_` 前缀判断「是不是 lsh 的限制」，直接读 bash 的错误行。

## 自带命令（PATH 里没有也能用）

这些不是「转发给系统」，是 lsh 自己的实现 —— 所以没装 Git Bash 的 Windows 也能跑：

```
ls cat cp mv rm mkdir rmdir touch head tail wc grep sed awk find xargs
sort uniq cut tr seq tee basename dirname realpath stat nl tac rev mktemp
```

shell 内建：`cd pwd echo printf read readarray mapfile export unset set shopt shift alias unalias type which test [ [[ eval exit jobs wait kill history env sleep date clear help local readonly let declare command hash umask getopts trap times`

## 数组与内部键

数组元素直接存在环境变量里，键形如 `a[1]`（关联数组是 `m[k]`），声明标记是
`LSH_DECL:a:名字` / `LSH_DECL:A:名字`。这样数组能随 `{...env}` 一起复制进子 shell，
不需要给 `ShellState` 加字段。代价是 env 里会多出这些键，所以 `env` / `export` / `set`
的输出统一过滤掉它们（bash 里 `a=(1 2)` 之后 `env` 也看不到 `a[1]`）。

`${a[...]}` 的展开在 `expand.ts`，赋值语句（`a=(x y)` 这种跨词的形状）由
`expand.parseAssignment` 判定、`applyAssignment` 落盘，`exec.runSimple` 只负责调用。

## 明确不支持（与实现一致，不夸大）

| 不支持 | 现状 | 替代 |
|---|---|---|
| PTY / 交互式程序（vim、top、python REPL） | 不是终端仿真 | 用 python / node 档 |
| `select` / `coproc` | 报 `LSH_UNSUPPORTED` | `for` + `read` |
| 进程替换 `<(...)` / `>(...)` | 兜底路径未实现；真 Bash 路径原生可用 | 用临时文件或命名管道 |
| 部分 GNU 长尾参数 | 已覆盖常用脚本选项，但不追求逐项 GNU 兼容 | 真 Bash 路径原生可用 |
| 作业控制信号细节（`%1`、`disown`） | 不支持 | `jobs` / `kill` |
| `trap` 的真实信号投递 | 只记录钩子（`EXIT` 由执行器收尾时执行） | 用 `&&` / `||` 显式处理 |

## 实现结构

```
packages/shell/src/main/lsh/
  realBash.ts   真 bash 探测（纯 fs + 缓存）/ toBashPath / 强制兜底开关 / PATH 补偿
  commandGates.ts 命令闸门：core 危险规则 + 放宽「全局安装」类
  lexer.ts      词法：引号 / 嵌套 $() / ${} / heredoc / 运算符最长匹配
  parse.ts      语法：列表 / 管道 / 子 shell / if / case / 算术 for / [[ ]] / (( )) / 函数
  expand.ts     展开：参数 / 算术 / 命令替换 / 花括号 / 波浪号 / 通配符
  builtins.ts   shell 内建（改会话状态的必须内建）
  coreutils.ts  自带文件与文本命令（不依赖 PATH）
  exec.ts       执行：真管道 / 重定向 / 子 shell / 后台 / 超时 / 中止
  session.ts    会话状态（cwd/env/位置参数/函数/别名/历史）
  boot.ts       子进程入口（交互 + -c 一次性）
```

`realBash.ts` / `commandGates.ts` 是 2026-12 改造新增的两层：前者决定「这次用真 bash 还是
内置解释器」，后者决定「哪些命令真的该拦」。其余文件是**兜底路径**的实现，行为不变。

打包时用 esbuild 单独产出 `packages/shell/dist/lshBoot.mjs`（约 230KB），
不把 3.9MB 的主进程 bundle 拖进每次终端会话。

## 在 Loopsoar 里的位置：**第一默认档**

- 终端面板：配置档列表第一项就是它（标签「Loopsoar Shell」），首次打开默认选中；
- Agent 的 `terminal_run` / `terminal_background`：**不传 profile 就走 lsh**（以前是 Windows→cmd、其他→gitbash，
  同一条命令在两台机器上行为不同，那是 Agent 写命令最大的坑）；
- 引导脚本三级回退：`dist/lshBoot.mjs`（打包产物，约 230KB）→ `dist/main/lsh/boot.js`（tsc 产物）→ 源码 `.ts`（仅 tsx/vitest）。
  所以「从源码直接跑应用」与「安装包运行」都不会出现「找不到 lsh」。
- Windows 上还认 MSYS 风格路径：`cd /d/projects` 等价于 `D:\projects`（从 Git Bash 过来的用户不用改习惯）。

## 与系统的边界

- 与其它档共用 `buildTerminalEnv` 白名单：宿主密钥 / `LOOPSOAR_*` 业务变量不进子进程；
- 命令在写入前先过命令闸门（`evaluateCommandGate`）：只拦不可逆/系统级操作，命中只提示、不执行；
  全局安装类已放行（见「已删除 / 放宽的限制」）；
- `rm` 拒绝删除当前工作目录及其祖先；`cat` 遇二进制只报大小；
- **不使用 `eval` 执行用户输入**：Awk 的模式匹配、算术求值都是自己解析的。

## 性能与限制

- 真 bash 路径：启动开销约 60~130ms（`--noprofile --norc -c`），持久终端只起一次进程；
  语义 100% 是 bash 的（管道、`tail -f`、进程替换、数组、作业控制都按 bash）。
- 内置兜底路径：管道是外部命令之间的真 stream 串联（`tail -f`、`yes | head` 可用）；
  链上出现内建命令时该段退回收齐再喂（内建输出有限，语义不受影响）；
  外部命令默认 30 分钟超时（`LSH_TIMEOUT_MS` 可改）；`while` 有 10 万次护栏；
  `set -u` 在展开阶段抛 `LshRuntimeError`（退出码 127），与 bash 一致。
- 非 PTY 终端的物理限制：Windows 上「中断正在跑的命令」只能杀进程树（会话状态随之丢失），
  这不是策略选择；POSIX 上发 SIGINT 给进程组，会话保留。

## 与 dsh-ops / niubash 的关系

思路来自两处公开实现：dsh-ops（Windows 上给 agent 提供 bash 工具，随包带 niubash 荷载）
与 niubash（Rust 写的原生 bash 替代 MSYS）。Loopsoar 的约束不同 —— 我们是 Electron 应用，
已经有 Node 运行时 —— 所以不引第三方二进制，直接用 TypeScript 把 bash 的常用子集实现出来。
