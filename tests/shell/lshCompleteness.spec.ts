/**
 * lsh 完整性回归：把本轮补齐的 Bash/GNU 高频语义锁成可重复验证。
 *
 * 这些用例不依赖 Git Bash：全部直接跑内置 LshSession；交互入口另起
 * lshBoot 子进程验证“多行结构等待续行而不是首行误报”。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LshSession } from "../../packages/shell/src/main/lsh/session.js";
import { resolveLshBootPath } from "../../packages/shell/src/main/terminalProfiles.js";

let dir = "";
const session = (): LshSession => new LshSession({ cwd: dir, env: { ...process.env } });
const run = (command: string, current = session()) => current.run(command);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "lsh-complete-"));
});
afterEach(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch {
    // Windows 句柄释放略慢，不影响断言。
  }
});

describe("lsh 完整性：printf / read", () => {
  it("printf 复用格式、宽度精度、%b/%q 与 -v", async () => {
    expect((await run("printf '<%s>' a b c; echo")).out).toBe("<a><b><c>\n");
    expect((await run("printf '%05d|%-4s|%#x\\n' 7 hi 255")).out).toBe("00007|hi  |0xff\n");
    expect((await run("printf '%bX\\n' 'a\\tb'")).out).toBe("a\tbX\n");
    expect((await run("printf -v x '%s-%d' hi 3; echo \"$x\"")).out).toBe("hi-3\n");
  });

  it("read 支持 IFS、REPLY、-r/-d/-n/-a，并推进同一字符游标", async () => {
    expect((await run("printf 'a::c\\n' | { IFS=: read x y z; echo \"$x|$y|$z\"; }")).out).toBe("a||c\n");
    expect((await run("printf '  hello world  \\n' | { read; echo \"<$REPLY>\"; }")).out).toBe("<  hello world  >\n");
    expect((await run("printf 'a b c\\n' | { read -a a; echo \"${#a[@]}:${a[@]}\"; }")).out).toBe("3:a b c\n");
    expect((await run("printf 'ab:cd' | { IFS= read -r -d : x; IFS= read -r y; echo \"$x|$y\"; }")).out).toBe("ab|cd\n");
    expect((await run("printf 'abcdef' | { read -n 3 x; read -n 3 y; echo \"$x|$y\"; }")).out).toBe("abc|def\n");
  });

  it("前缀 IFS 对同一条命令后续参数展开可见，且不污染会话", async () => {
    const s = session();
    expect((await s.run("a=(x y); IFS=,; prefix=old; prefix=tmp echo \"${a[*]}:$prefix\"")).out).toBe("x,y:tmp\n");
    expect(s.env.prefix).toBe("old");
    expect(s.env.IFS).toBe(",");
  });
});

describe("lsh 完整性：数组 / 算术 / 状态内建", () => {
  it("稀疏数组、关联数组初始化、键展开与逐元素引号", async () => {
    expect((await run("a=([2]=x [5]=y); echo \"${!a[@]}|${a[@]}\"")).out).toBe("2 5|x y\n");
    expect((await run("a=('x y' z); printf '[%s]' \"${a[@]}\"; echo")).out).toBe("[x y][z]\n");
    expect((await run("a=(x y); a=(); echo \"${#a[@]}\"; a+=(z); declare -p a")).out).toBe("0\ndeclare -a a=\"z\"\n");
    expect((await run("a=(zero one two); n=2; echo \"${a[$((n))]}|${x:-$((1+1))}\"")).out).toBe("two|2\n");
    expect((await run("a=(); i=3; a[$((i+2))]=nine; echo \"${a[$((i+2))]}|${#a[@]}\"")).out).toBe("nine|1\n");
    expect((await run("declare -A m=([a]=1 [b]=2); echo \"${#m[@]}|${m[a]}|${m[b]}\"")).out).toBe("2|1|2\n");
    expect((await run("a=(x y); a+=(z); echo \"${a[@]}\"")).out).toBe("x y z\n");
  });

  it("算术支持逗号、任意进制与短路不求值副作用", async () => {
    expect((await run("echo $((x=1, y=2, x+y))")).out).toBe("3\n");
    expect((await run("echo $((2#101)) $((36#Z))")).out).toBe("5 35\n");
    expect((await run("x=0; echo $((0 && (x=1))); echo $x")).out).toBe("0\n0\n");
    expect((await run("x=0; echo $((1 || (x=1))); echo $x")).out).toBe("1\n0\n");
    expect((await run("x=0; echo $((1 ? 2 : (x=3))); echo $x")).out).toBe("2\n0\n");
  });

  it("declare -i / readonly / umask / shopt / type 有真实状态", async () => {
    expect((await run("declare -i x=2+3; x=x*2; echo $x")).out).toBe("10\n");
    const ro = await run("readonly x=1; x=2; echo no");
    expect(ro.code).toBe(1);
    expect(ro.out).toBe("");
    const s = session();
    expect((await run("umask 0077; umask", s)).out).toBe("0077\n");
    expect((await run("shopt -s nullglob; shopt -q nullglob; echo $?", s)).out).toBe("0\n");
    expect((await run("f() { :; }; alias a='echo'; type -t f; type -t a", s)).out).toBe("function\nalias\n");
  });

  it("source 拥有独立位置参数，return 只退出 source，EXIT trap 留到外层", async () => {
    expect((await run("printf 'echo \"$1:${#@}\"; return 7; echo no\\n' > s.sh; . ./s.sh hello; echo $?")).out).toBe("hello:1\n7\n");
    expect((await run("printf 'trap \"echo trap\" EXIT; echo sourced\\n' > s.sh; . ./s.sh; echo outer")).out).toBe("sourced\nouter\ntrap\n");
  });
});

describe("lsh 完整性：复合重定向 / coreutils / 控制流", () => {
  it("命令组、子 shell、if、循环的复合重定向真正生效", async () => {
    expect((await run("{ echo out; echo err >&2; } &> log; cat log")).out).toBe("out\nerr\n");
    expect((await run("( echo sub ) > log; cat log")).out).toBe("sub\n");
    expect((await run("if true; then echo yes; fi > log; cat log")).out).toBe("yes\n");
    expect((await run("for x in a b; do echo $x; done > log; cat log")).out).toBe("a\nb\n");
    expect((await run("printf 'a\\nb\\n' > log; while read x; do echo \"<$x>\"; done < log")).out).toBe("<a>\n<b>\n");
  });

  it("grep / sed / awk 常用脚本语义", async () => {
    expect((await run("printf 'a1 b22\\n' | grep -o '[0-9]\\+'")).out).toBe("1\n22\n");
    expect((await run("printf 'a\\na\\nb\\n' | grep -c a")).out).toBe("2\n");
    expect((await run("mkdir -p d/sub; echo hit > d/sub/x; grep -rl hit d")).out).toBe("d/sub/x\n");
    expect((await run("echo abc | sed -E 's/(a)(b)/\\2\\1/'")).out).toBe("bac\n");
    expect((await run("printf 'a 1\\nb 2\\n' | awk '{print $2 \":\" $1}'")).out).toBe("1:a\n2:b\n");
    expect((await run("printf 'a\\nb\\n' | awk 'BEGIN{n=0} {n++} END{print n}'")).out).toBe("2\n");
    expect((await run("printf 'a:b\\nc:d\\n' | awk 'BEGIN{FS=\":\"} NR==2{print $2}'")).out).toBe("d\n");
  });

  it("find / xargs / cut / tr / seq / mktemp 常用选项", async () => {
    expect((await run("mkdir -p d; touch d/a d/b; find d -type f -delete; find d -type f | wc -l")).out).toBe("0\n");
    expect((await run("mkdir -p d; touch d/a d/b; find d -type f -exec basename {} \\; | sort")).out).toBe("a\nb\n");
    expect((await run("printf 'a\\nb\\nc\\n' | xargs -n2 echo")).out).toBe("a b\nc\n");
    expect((await run("echo a:b:c | cut -d : -f 2-")).out).toBe("b:c\n");
    expect((await run("echo a-b-c | tr -d '-'")).out).toBe("abc\n");
    expect((await run("seq -s , 1 4")).out).toBe("1,2,3,4\n");
    expect((await run("p=$(mktemp); test -f \"$p\" && echo file; rm -f \"$p\"")).out).toBe("file\n");
  });

  it("rm 允许删除异盘目标，同时继续拒绝当前目录及其祖先", async () => {
    let otherDir = "";
    if (process.platform === "win32") {
      const currentRoot = path.parse(dir).root.toLowerCase();
      for (const letter of "CDEFGHIJKLMNOPQRSTUVWXYZ") {
        const root = `${letter}:\\`;
        if (root.toLowerCase() === currentRoot || !fs.existsSync(root)) continue;
        try {
          otherDir = fs.mkdtempSync(path.join(root, "lsh-cross-rm-"));
          break;
        } catch {
          // 无写权限的盘符不是测试环境错误，继续寻找。
        }
      }
    }
    try {
      if (otherDir) {
        const victim = path.join(otherDir, "victim.txt");
        fs.writeFileSync(victim, "x");
        const cross = await run(`rm -f "${victim.replaceAll("\\", "/")}"`);
        expect(cross.code).toBe(0);
        expect(cross.err).toBe("");
        expect(fs.existsSync(victim)).toBe(false);
      }

      const nested = path.join(dir, "guard", "child");
      fs.mkdirSync(nested, { recursive: true });
      const guarded = new LshSession({ cwd: nested, env: { ...process.env } });
      const blocked = await guarded.run(`rm -rf "${dir.replaceAll("\\", "/")}"`);
      expect(blocked.code).toBe(1);
      expect(blocked.err).toContain("拒绝删除当前工作目录或其祖先");
      expect(fs.existsSync(dir)).toBe(true);
    } finally {
      if (otherDir) fs.rmSync(otherDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("函数内 exit 立即停止外层列表，return 只返回函数", async () => {
    expect((await run("f() { exit 6; }; f; echo no")).code).toBe(6);
    expect((await run("f() { return 7; }; f; echo $?")).out).toBe("7\n");
  });
});

describe("lsh 完整性：扩展选项矩阵", () => {
  it("readarray / mapfile / read -N 覆盖批量读入", async () => {
    expect((await run("printf 'a\\nb\\n' | { readarray -t a; echo \"${#a[@]}:${a[1]}\"; }")).out).toBe("2:b\n");
    expect((await run("printf 'a\\nb\\n' | { mapfile -t a; echo \"${a[0]}:${a[1]}\"; }")).out).toBe("a:b\n");
    expect((await run("printf 'abcdef' | { read -N 3 x; printf '%s\\n' \"$x\"; }")).out).toBe("abc\n");
  });

  it("参数高级展开：@Q/@E、锚定替换、数组模式剥离与 local -a", async () => {
    expect((await run("x='a b'; echo \"${x@Q}\"")).out).toBe("'a b'\n");
    expect((await run("x='a\\nb'; printf '%s' \"${x@E}\"")).out).toBe("a\nb");
    expect((await run("x=abcabc; echo \"${x/#abc/X}|${x/%abc/Y}\"")).out).toBe("Xabc|abcY\n");
    expect((await run("a=(one two three); echo \"${a[@]#t}\"")).out).toBe("one wo hree\n");
    expect((await run("f() { local -a a=(x y); echo \"${a[@]}\"; }; f")).out).toBe("x y\n");
  });

  it("export / unset / env 区分 shell 变量与子进程环境", async () => {
    expect((await run("X=1; env | grep '^X=' || echo hidden")).out).toBe("hidden\n");
    expect((await run("export X=1; env | grep '^X='")).out).toBe("X=1\n");
    expect((await run("export X=1; export -n X; env | grep '^X=' || echo none")).out).toBe("none\n");
    expect((await run("a=(x y); env | grep '^a' || echo hidden")).out).toBe("hidden\n");
    expect((await run("X=1 env | grep '^X='")).out).toBe("X=1\n");
  });

  it("命令替换严格截断在 4 MiB，不受单块写入大小影响", async () => {
    const r = await run("x=$(printf '%4300000s' a); echo ${#x}");
    expect(r.code).toBe(0);
    expect(r.out).toBe("4194304\n");
  });

  it("grep 上下文/最大次数、sort key/version、uniq -i、find -path", async () => {
    expect((await run("printf 'a\\na\\na\\n' | grep -m2 a | wc -l")).out).toBe("2\n");
    expect((await run("printf 'a\\nb\\nc\\n' | grep -C1 b")).out).toBe("a\nb\nc\n");
    expect((await run("printf 'b 2\\na 3\\nc 1\\n' | sort -k2,2n")).out).toBe("c 1\nb 2\na 3\n");
    expect((await run("printf 'b:2\\na:3\\nc:1\\n' | sort -t: -k2,2n")).out).toBe("c:1\nb:2\na:3\n");
    expect((await run("printf 'v1.10\\nv1.2\\n' | sort -V")).out).toBe("v1.2\nv1.10\n");
    expect((await run("printf 'a\\nA\\n' | uniq -i | wc -l")).out).toBe("1\n");
    expect((await run("mkdir -p d/sub; touch d/sub/a; find d -path '*sub*'")).out).toBe("d/sub\nd/sub/a\n");
  });

  it("stat/date/basename/dirname/realpath 常用选项", async () => {
    expect((await run("touch f; stat -c '%s' f")).out).toBe("0\n");
    expect((await run("touch f; stat --format='%n' f")).out).toBe("f\n");
    expect((await run("date -d '2020-01-02' +%Y-%m-%d")).out).toBe("2020-01-02\n");
    expect((await run("basename -s .txt /a/b/c.txt")).out).toBe("c\n");
    expect((await run("dirname /a/b /c/d")).out).toBe("/a\n/c\n");
    expect((await run("realpath -m /no/such/path")).out).toBe("/no/such/path\n");
  });

  it("shell 选项状态、trap -p、shift 边界与 set -e 的 OR 例外", async () => {
    expect((await run("set -o | grep -q pipefail; echo $?")).out).toBe("0\n");
    expect((await run("trap 'echo bye' EXIT; trap -p EXIT | grep -q bye; echo $?")).out).toBe("0\nbye\n");
    expect((await run("set -- a; shift 2; echo $?")).out).toBe("1\n");
    expect((await run("set -e; false || true; echo ok")).out).toBe("ok\n");
    const xtrace = await run("set -x; echo hi");
    expect(xtrace.out).toBe("hi\n");
    expect(xtrace.err).toContain("+ echo hi");
  });
});

describe("lsh 完整性：交互式 boot", () => {
  it("多行 for 等续行完成后才执行，并保留会话变量", async () => {
    const boot = resolveLshBootPath();
    if (!/\.(mjs|js)$/.test(boot)) return; // 纯源码态由上面的 LshSession 覆盖
    const result = await new Promise<{ out: string; code: number | null }>((resolve) => {
      const child = spawn(process.execPath, [boot], {
        cwd: dir,
        env: { ...process.env, LOOPSOAR_FORCE_LSH: "1", LOOPSOAR_SHELL: "lsh" },
        windowsHide: true,
      });
      let out = "";
      child.stdout.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
      });
      child.stdin?.end("x=1\nfor n in a b; do\n  echo \"$n-$x\"\ndone\necho DONE\nexit\n");
      const timer = setTimeout(() => child.kill(), 10_000);
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ out, code });
      });
    });
    expect(result.code).toBe(0);
    expect(result.out).toContain("a-1");
    expect(result.out).toContain("b-1");
    expect(result.out).toContain("DONE");
    expect(result.out).not.toContain("LSH_SYNTAX");
  }, 15_000);
});
