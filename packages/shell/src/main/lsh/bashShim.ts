/**
 * 真 bash 的启动垫片（BASH_ENV）。
 *
 * 设计原则（经历两轮踩坑后的结论）：
 *   · MSYS 运行时的自动路径改写会**静默破坏字面量**：`node -e 'console.log("/api/v1")'`
 *     里的 /api/v1 被改成 C:/Program Files/Git/api/v1，含 /tmp/x 的代码字符串被改成
 *     C:/Users/.../Temp/x，`cmd /c` 被改写成 C:/.../c 变成启动交互 cmd（S1-3 / S2-4）。
 *     所以 shim 里 `MSYS2_ARG_CONV_EXCL='*'` 关掉自动改写。
 *   · 关掉之后原生 exe（node/python/git/curl…）拿到 /tmp/x、/c/foo 这类 MSYS 路径
 *     会打不开；由下面的 `__lsh_native` 定向补上：只把「真实存在的 MSYS 路径」或
 *     「父目录存在的待写路径」转成 Windows 路径（cygpath -w），URL / 代码字符串 /
 *     逻辑路径（/api/v1）原样保留 — 不再像旧实现那样手写规则改写 -c 代码（S1-1）。
 *   · `//c`、`//FI` 这类 bash/MSYS 双斜杠开关统一还原成单斜杠，`cmd /c` 与
 *     `cmd //c` 两种写法都能用（S2-4）。
 *   · 只为真实存在的命令定义包装函数（S1-2）；包装函数统一走 __lsh_native。
 *   · 其余补缺：bash 选项（含 extglob）、PATH 去重、python3 跳过 WindowsApps 占位并
 *     回退真实 python、非 TTY 下 stty 兜底、uname 主机名用 COMPUTERNAME、
 *     非 TTY 下交互式程序（vim/less/top…）直接给出明确提示而不是挂死到超时。
 *   · 环境变量的路径转换不受 MSYS2_ARG_CONV_EXCL 影响：`FOO=/tmp/x node -e
 *     'process.env.FOO'` 里原生程序仍拿到 Windows 路径（S1-4 的一半）；
 *     原生程序代码里的字面量 /tmp 与 bash 的 /tmp 是两个视图，这是平台边界，
 *     统一提示用 $TEMP 或 cygpath -w（见 terminalTools 工具描述）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toBashPath } from "./realBash.js";

const SHIM_DIR_NAME = "loopsoar-lsh";
const SHIM_FILE_NAME = "shim.sh";

/** 从 bash.exe 位置推出 Git 根目录（与 realBash.ts 的 gitRootOf 相同语义，独立导出避免循环依赖）。 */
export function gitRootFromBash(bashPath: string): string {
  const dir = path.dirname(bashPath);
  if (path.basename(dir).toLowerCase() === "bin" && path.basename(path.dirname(dir)).toLowerCase() === "usr") {
    return path.dirname(path.dirname(dir));
  }
  return path.dirname(dir);
}

export interface BashShimOptions {
  /** Git 根目录（正斜杠，如 `C:/Program Files/Git`）。保留字段，供既有调用方与测试使用。 */
  gitRoot: string;
  /** Windows 临时目录（正斜杠）。保留字段，供既有调用方与测试使用。 */
  tmpWin: string;
}

/**
 * 渲染 shim 文本（纯函数，测试可直接断言）。
 * 文本用 `@@{` 占位符做替换（→ `${`），避免 TypeScript 模板字符串与 bash `${...}` 互相打架。
 */
export function renderBashShim(_options: BashShimOptions): string {
  return BASH_SHIM_TEMPLATE.replaceAll("@@{", "${");
}

const BASH_SHIM_TEMPLATE = String.raw`# loopsoar lsh bash shim — generated, do not edit (see packages/shell/src/main/lsh/bashShim.ts)
# 只在 Windows 的 MSYS/Cygwin bash 里生效；其他平台直接返回。
case "@@{OSTYPE:-}" in
  msys*|cygwin*|win32*) ;;
  *) return 0 2>/dev/null || exit 0 ;;
esac

# ── 1. 关掉 MSYS 运行时对 argv 的自动路径改写 ────────────────────────────────
# 自动改写会把参数里的 /api/v1 改成 Git 安装目录、把 /tmp/x 改成 %TEMP%、把
# cmd /c 改成 C:/.../c；都是静默错误值，比报错更难排查。ARM 上没有这个变量时会
# 被忽略；MSYS 对 env 的转换不受影响（TEMP 在原生 python/node 里仍是 Windows 路径）。
export MSYS2_ARG_CONV_EXCL='*'

# ── 2. 原生程序的路径参数适配 ───────────────────────────────────────────────
# 参数若「本身是存在的 MSYS 路径」或「父目录存在（待写出的路径）」→ cygpath -w；
# 其余（/api/v1 逻辑路径、URL、正则、代码字符串）原样返回。
__lsh_winpath() {
  local a="$1" w
  case "$a" in
    *://*) printf '%s' "$a"; return 0 ;;
  esac
  case "$a" in
    /*)
      if [ -e "$a" ] || [ -e "@@{a%/*}" ]; then
        # 用 -m（混合模式）给出 C:/xxx 正斜杠 Windows 路径：原生程序两者都认，
        # 而正斜杠在 bash 语境里无需再转义，也和 MSYS 自动转换的输出风格一致。
        w="$(cygpath -m -- "$a" 2>/dev/null)" || w="$a"
        [ -n "$w" ] || w="$a"
        printf '%s' "$w"
      else
        printf '%s' "$a"
      fi
      ;;
    *) printf '%s' "$a" ;;
  esac
}

# 统一入口：$1 是真实 exe 绝对路径，其余是参数。
__lsh_native() {
  local __real="$1"; shift
  local -a __out=()
  local __a __k __v __base
  __base="@@{__real##*/}"; __base="@@{__base,,}"; __base="@@{__base%.exe}"
  for __a in "$@"; do
    case "$__a" in
      '') __out+=("") ;;
      --*=/*)
        __k="@@{__a%%=*}"
        __v="@@{__a#*=}"
        __out+=("@@{__k}=$( __lsh_winpath "$__v" )")
        ;;
      -*) __out+=("@@{__a}") ;;
      //*/*) __out+=("@@{__a}") ;;        # UNC (\\server\share) 或更深的双斜杠路径原样
      //*) __out+=("/@@{__a#//}") ;;      # //c //FI 等 MSYS 开关 → /c /FI
      /*)
        # Windows 原生 CLI 的单/双字母开关（cmd /c、findstr /I、tasklist /FI…）不是路径：
        # /c 在 MSYS 里真实存在（C: 根），不拦截就会被转成 C:\ 使 cmd 进入交互模式。
        case "$__base" in
          cmd|powershell|pwsh|tasklist|taskkill|where|findstr|reg|sc|net|schtasks|certutil|robocopy|xcopy|icacls|attrib|fc|wmic|systeminfo|ipconfig)
            case "$__a" in
              /[A-Za-z?]|/[A-Za-z?][A-Za-z?]) __out+=("$__a"); continue ;;
            esac
            ;;
        esac
        __out+=("$(__lsh_winpath "@@{__a}")") ;;
      *) __out+=("@@{__a}") ;;
    esac
  done
  command "@@{__real}" "@@{__out[@]}"
}

__lsh_is_stub() {
  case "@@{1:-}" in
    "") return 0 ;;
    *[Ww][Ii][Nn][Dd][Oo][Ww][Ss][Aa][Pp][Pp][Ss]*) return 0 ;;
  esac
  return 1
}

# 为真实存在的原生命令定义同名函数（找不到/只有 WindowsApps 占位则不定义）。
__lsh_wrap() {
  local __name="$1" __real
  __real="$(type -P -- "$__name" 2>/dev/null)" || return 0
  if [ -z "$__real" ] || __lsh_is_stub "$__real"; then return 0; fi
  eval "$__name() { __lsh_native \"$__real\" \"\$@\"; }"
}
for __lsh_name in node python py git curl wget dotnet java cmd powershell pwsh tasklist taskkill where findstr reg sc net schtasks certutil robocopy xcopy icacls attrib fc wmic systeminfo ipconfig; do
  __lsh_wrap "$__lsh_name"
done
unset __lsh_name

# ── 3. python3：跳过 WindowsApps 商店占位 → 回退真实 python ──────────────────
# 旧实现把真实路径存进临时变量随后 unset，函数调用时变量已消失变成空命令（S1-5）。
python3() {
  local p
  p="$(type -P python3 2>/dev/null)"
  if __lsh_is_stub "$p"; then p="$(type -P python 2>/dev/null)"; fi
  if __lsh_is_stub "$p"; then
    p="$(type -P py 2>/dev/null)"
    if __lsh_is_stub "$p"; then p=""; fi
    if [ -n "$p" ]; then __lsh_native "$p" -3 "$@"; return $?; fi
    printf 'python3: 未找到可用的 Python 3（WindowsApps 商店占位不算）；请安装 Python 3 或直接用 python / py。\n' >&2
    return 127
  fi
  __lsh_native "$p" "$@"
}

# ── 4. 非 TTY 下拦截交互式程序，给出可操作提示而不是挂死 ────────────────────
__lsh_tui() {
  local __name="$1" __real
  __real="$(type -P -- "$__name" 2>/dev/null)" || return 0
  if [ -z "$__real" ]; then return 0; fi
  eval "$__name() {
    local __a
    if [ -t 0 ] && [ -t 1 ]; then command \"$__real\" \"\$@\"; return \$?; fi
    for __a in \"\$@\"; do
      case \"\$__a\" in --help|-h|--version|-V|-v) command \"$__real\" \"\$@\"; return \$?;; esac
    done
    printf '[lsh] %s 是交互式程序，当前没有 TTY，直接运行会阻塞到超时。\n      查看文件请用 cat/head/tail/sed；编辑用 python/node 脚本；确需启动写 command %s。\n' \"$__name\" \"$__name\" >&2
    return 126
  }"
}
for __lsh_name in vim vi nvim nano emacs less more most top htop btop watch; do
  __lsh_tui "$__lsh_name"
done
unset __lsh_name

# ── 5. ln -s：Windows 无符号链接权限时不静默「复制成普通文件」 ────────────────
# 顺序：nativestrict 真符号链接（需管理员/开发者模式）→ 目录改用 NTFS 联接（无需
# 管理员）→ 文件明示警告后复制（旧行为是静默复制，readlink 失败却无人告知）。
ln() {
  local __ln_real
  __ln_real="$(type -P ln 2>/dev/null)"
  if [ -n "@@{__ln_real}" ]; then :; else
    printf 'ln: 未找到 ln\n' >&2
    return 127
  fi
  local __sym=0 __force=0 __a __t __l
  local -a __ops=()
  for __a in "$@"; do
    case "$__a" in
      --) continue ;;
      -*) case "$__a" in *s*) __sym=1 ;; esac; case "$__a" in *f*) __force=1 ;; esac ;;
      *) __ops+=("$__a") ;;
    esac
  done
  if [ "$__sym" = 0 ] || [ "@@{#__ops[@]}" -eq 0 ]; then
    command "$__ln_real" "$@"
    return $?
  fi
  __t="@@{__ops[0]}"
  __l="@@{__ops[1]:-}"
  if [ -z "$__l" ]; then __l="$(basename -- "$__t")"; fi
  if MSYS=winsymlinks:nativestrict command "$__ln_real" "$@" >/dev/null 2>&1; then
    return 0
  fi
  local __tw="$__t" __lw="$__l"
  case "$__t" in /*) __tw="$(cygpath -w -- "$__t" 2>/dev/null || printf '%s' "$__t")" ;; esac
  case "$__l" in /*) __lw="$(cygpath -w -- "$__l" 2>/dev/null || printf '%s' "$__l")" ;; esac
  if [ -d "$__t" ]; then
    if [ "$__force" = 1 ]; then rm -f -- "$__l" 2>/dev/null; fi
    if command cmd.exe /c mklink /J "$__lw" "$__tw" >/dev/null 2>&1; then
      return 0
    fi
    printf '[lsh] ln -s 无法创建目录链接：%s → %s（请检查目标与前缀目录）。\n' "$__l" "$__t" >&2
    return 1
  fi
  if command cp -r -- "$__t" "$__l" 2>/dev/null; then
    printf '[lsh] 无法创建符号链接（Windows 需管理员或开发者模式）：已复制 %s → %s 代替，readlink 不会生效。\n' "$__t" "$__l" >&2
    return 0
  fi
  printf '[lsh] ln -s 失败：%s → %s（Windows 符号链接需管理员/开发者模式）。\n' "$__t" "$__l" >&2
  return 1
}

# ── PATH 去重（Windows 路径不区分大小写；保持首次出现顺序）──────────────────
__lsh_dedup_path() {
  local p key out="" seen="|"
  local IFS=':'
  for p in $PATH; do
    [ -n "$p" ] || continue
    key="@@{p,,}"
    while [ "@@{#key}" -gt 1 ] && [ "@@{key%/}" != "$key" ]; do key="@@{key%/}"; done
    case "$seen" in *"|$key|"*) continue ;; esac
    seen="$seen$key|"
    out="@@{out:+$out:}$p"
  done
  PATH="$out"
  export PATH
}
__lsh_dedup_path
unset -f __lsh_dedup_path

# ── 主机名：中文主机名下 MSYS 的 uname 输出乱码，改用 Windows 的 COMPUTERNAME ───
if [ -n "@@{COMPUTERNAME:-}" ]; then
  export HOSTNAME="$COMPUTERNAME"
  uname() {
    local out sys
    case "@@{1:-}" in
      -n|--nodename)
        printf '%s\n' "$COMPUTERNAME"
        return 0
        ;;
      -a|--all)
        out="$(command uname -a)" || return $?
        sys="@@{out%% *}"
        out="@@{out#* }"
        out="@@{out#* }"
        printf '%s %s %s\n' "$sys" "$COMPUTERNAME" "$out"
        return 0
        ;;
    esac
    command uname "$@"
  }
fi

# ── stty 兜底（无 TTY 时避免 "Inappropriate ioctl for device" 噪声）────────────
# 真 TTY（stdin 是终端）走真 stty，保持终端控制语义；非 TTY（Agent 一次性执行 / 管道）
# 下 "stty size" 按 LINES/COLUMNS（默认 30/120，与 bashEnvExtras 一致）回答，其余参数
# 静默成功，避免 set -e 或探测脚本被 stty 报错打断。函数在 BASH_ENV 里定义，
# type -t stty → function，command -v stty → stty（调用方仍能识别它存在）。
stty() {
  if [ -t 0 ]; then
    command stty "$@"
    return $?
  fi
  local a
  for a in "$@"; do
    if [ "$a" = "size" ]; then
      printf '%s %s\n' "@@{LINES:-30}" "@@{COLUMNS:-120}"
      return 0
    fi
  done
  return 0
}

# ── alias 同一条命令内「先定义后使用」（S3-4）────────────────────────────────
# bash 的 alias 在解析期展开，\`alias hi=...; hi\` 这一整行早已解析完，所以第二段永远
# 找不到 hi。这里在执行期同时定义一个同名 shell 函数：alias 照常登记（后续行仍按别名
# 展开），同一条命令里紧随其后的调用则靠函数在运行期解析命中。
alias() {
  local __rc=0 __a __n __v
  builtin alias "$@"
  __rc=$?
  case "@@{1:-}" in ""|-p|--) return $__rc ;; esac
  for __a in "$@"; do
    case "$__a" in
      -*) continue ;;
      *=*)
        __n="@@{__a%%=*}"
        __v="@@{__a#*=}"
        # 必须用 'function 名字 {' 语法：'名字() {' 在 expand_aliases 下会把函数名本身
        # 当作同名别名展开（实测变成 echo hi-alias() { 报语法错）；function 后的名字不展开。
        case "$__n" in
          [A-Za-z_][A-Za-z0-9_]*) eval "function $__n { $__v \"\$@\"; }" 2>/dev/null || true ;;
        esac
        ;;
    esac
  done
  return $__rc
}
unalias() {
  local __rc=0 __a
  builtin unalias "$@"
  __rc=$?
  case "@@{1:-}" in -a) return $__rc ;; esac
  for __a in "$@"; do
    case "$__a" in -*) continue ;; esac
    unset -f -- "$__a" 2>/dev/null || true
  done
  return $__rc
}

# bash 选项：更宽容的通配/大小写/别名/扩展模式（不启用 pipefail/errexit，避免改变命令语义）。
# Windows 文件系统大小写不敏感：nocaseglob / nocasematch 让 bash 的匹配与真实 FS 语义一致（S2-6）。
# extglob 必须在命令行解析前打开：BASH_ENV 在解析 -c 脚本之前被 source，所以同一行也生效。
shopt -s expand_aliases globstar nocaseglob nocasematch extglob 2>/dev/null
`;

/** 进程内缓存：同一路径/同一内容只写一次；文件被删会重写。 */
let memo: { file: string; content: string } | null = null;

/**
 * 把 shim 写到 `<tmp>/loopsoar-lsh/shim.sh`，返回 bash 认的 POSIX 路径。
 * 写失败（只读临时目录等）返回 null，调用方此时只跳过 shim，不影响其他环境变量。
 */
export function ensureBashShim(bashPath: string): string | null {
  try {
    const content = renderBashShim({
      gitRoot: gitRootFromBash(bashPath),
      tmpWin: os.tmpdir(),
    });
    const file = path.join(os.tmpdir(), SHIM_DIR_NAME, SHIM_FILE_NAME);
    if (!memo || memo.file !== file || memo.content !== content || !fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content, "utf8");
      memo = { file, content };
    }
    return toBashPath(file);
  } catch {
    return null;
  }
}
