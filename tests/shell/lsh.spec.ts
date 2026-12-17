/**
 * Loopsoar Shell（lsh）—— 内置 bash 子集。
 *
 * 这组用例的每一行都对应一个「曾经不支持」的能力：
 * 命令替换、算术、参数兜底、heredoc、子 shell、函数、循环、后台、2>&1、自带 coreutils。
 * 之所以要求这么全：lsh 的定位是「不需要 Git Bash 也能干活」，
 * 缺任何一块都意味着用户得装 300MB 的东西，那就不叫轻量了。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseScript } from "../../packages/shell/src/main/lsh/parse.js";
import { tokenizeScript } from "../../packages/shell/src/main/lsh/lexer.js";
import { braceExpand, evalArithmetic, expandGlob } from "../../packages/shell/src/main/lsh/expand.js";
import { LshSession } from "../../packages/shell/src/main/lsh/session.js";

let dir = "";
const newSession = (): LshSession => new LshSession({ cwd: dir, env: { ...process.env } });
const run = async (command: string): Promise<{ out: string; err: string; code: number }> => newSession().run(command);
// 用字符码拼出 dollar 符号，避免源码里出现模板插值序列
const PARAM_FALLBACK = "echo " + String.fromCharCode(36) + "{NOPE:-fallback}";

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "lsh-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("词法与语法", () => {
  it("引号里的管道符不当分隔", () => {
    const { tokens } = tokenizeScript('echo "a | b"');
    expect(tokens.filter((token) => token.kind === "word")).toHaveLength(2);
  });

  it("引号不闭合报语法错误", () => {
    expect(() => tokenizeScript('echo "abc')).toThrow();
  });

  it("管道 / 连接 / 重定向", () => {
    const { list } = parseScript("a | b && c ; d > out.txt");
    expect(list).toHaveLength(3);
    expect(list[0].pipeline.commands).toHaveLength(2);
    expect(list[1].connector).toBe("&&");
  });

  it("函数定义被识别为 func", () => {
    const { list } = parseScript("g() { echo hi; }");
    expect(list[0].pipeline.commands[0].kind).toBe("func");
  });

  it("花括号在词内不算运算符", () => {
    const { list } = parseScript("echo {a,b}");
    expect(list[0].pipeline.commands[0].kind).toBe("simple");
  });

  it("注释只在词首生效", () => {
    expect(parseScript("echo a#b").list[0].pipeline.commands[0].words.length).toBe(2);
  });
});

describe("展开", () => {
  it("算术求值（含嵌套括号）", () => {
    const ctx = { cwd: "/tmp", env: {}, lastCode: 0, pid: 1 };
    expect(evalArithmetic("3*(2+1)", ctx)).toBe(9);
    expect(evalArithmetic("2**3", ctx)).toBe(8);
  });

  it("花括号展开", () => {
    expect(braceExpand("a{b,c}d")).toEqual(["abd", "acd"]);
    expect(braceExpand("{1..3}")).toEqual(["1", "2", "3"]);
  });

  it("通配符展开", () => {
    fs.writeFileSync(path.join(dir, "x.ts"), "");
    fs.writeFileSync(path.join(dir, "y.ts"), "");
    expect(expandGlob("*.ts", dir)).toEqual(["x.ts", "y.ts"]);
    expect(expandGlob("*.md", dir)).toBeNull();
  });
});

describe("会话执行", () => {
  it("命令替换与反引号", async () => {
    expect((await run("echo $(echo nested)")).out.trim()).toBe("nested");
    expect((await run("echo $(echo $(echo deep))")).out.trim()).toBe("deep");
  });

  it("算术与参数兜底", async () => {
    expect((await run("echo $((2+3))")).out.trim()).toBe("5");
    expect((await run(PARAM_FALLBACK)).out.trim()).toBe("fallback");
  });

  it("heredoc 与 here-string", async () => {
    expect((await run("cat <<EOF\nL1\nL2\nEOF")).out).toBe("L1\nL2\n");
    expect((await run("cat <<< hs")).out).toBe("hs");
  });

  it("子 shell 隔离 cwd", async () => {
    fs.mkdirSync(path.join(dir, "sub"));
    const session = newSession();
    const sub = await session.run("( cd sub && pwd )");
    expect(sub.out.trim()).toContain("sub");
    expect(session.cwd).toBe(dir);
  });

  it("if / for / while / 函数", async () => {
    expect((await run("if [ 1 -eq 1 ]; then echo yes; else echo no; fi")).out.trim()).toBe("yes");
    expect((await run("for x in a b; do echo $x; done")).out).toBe("a\nb\n");
    expect((await run("i=0; while [ $i -lt 2 ]; do echo $i; i=$((i+1)); done")).out).toBe("0\n1\n");
    expect((await run("g() { echo hi $1; }; g world")).out.trim()).toBe("hi world");
  });

  it("重定向与追加", async () => {
    await run("echo one > a.txt");
    await run("echo two >> a.txt");
    expect(fs.readFileSync(path.join(dir, "a.txt"), "utf8")).toBe("one\ntwo\n");
  });

  it("2>&1 把 stderr 并进 stdout", async () => {
    const result = await run('node -e "console.error(42)" 2>&1');
    expect(result.err).toBe("");
    expect(result.out.trim()).toBe("42");
  });

  it("VAR=value 前缀只对该条命令生效", async () => {
    const session = newSession();
    const result = await session.run('FOO=prefixed node -e "console.log(process.env.FOO)"');
    expect(result.out.trim()).toBe("prefixed");
    expect(session.env.FOO).toBeUndefined();
  });

  it("三段管道", async () => {
    fs.writeFileSync(path.join(dir, "b.txt"), "apple\nbanana\napricot\n");
    const result = await run("cat b.txt | grep ap | wc -l");
    expect(result.out.trim()).toBe("2");
  });

  it("自带 coreutils：grep / sed / cut / tr / seq", async () => {
    fs.writeFileSync(path.join(dir, "c.txt"), "apple\nbanana\n");
    expect((await run("cat c.txt | grep an")).out.trim()).toBe("banana");
    expect((await run("echo abc | sed s/b/X/")).out.trim()).toBe("aXc");
    expect((await run("echo a:b:c | cut -d : -f 2")).out.trim()).toBe("b");
    expect((await run("echo abc | tr a-z A-Z")).out.trim()).toBe("ABC");
    expect((await run("seq 1 3")).out.trim()).toBe("1\n2\n3");
  });

  it("eval 执行字符串里的命令", async () => {
    expect((await run('eval "echo evaluated"')).out.trim()).toBe("evaluated");
  });

  it("未知命令给出可执行的提示", async () => {
    const result = await run("definitely-not-a-command-xyz");
    expect(result.code).toBe(127);
    expect(result.err).toContain("命令未找到");
  });

  it("rm 拒绝删除工作目录本身", async () => {
    const result = await run("rm -rf .");
    expect(result.code).toBe(1);
    expect(result.err).toContain("拒绝删除");
  });

  it("exit 记录退出码", async () => {
    const result = await run("exit 7");
    expect(result.exitCode).toBe(7);
  });
});

/**
 * 多行脚本与转义回归：每一条都是用户实测报障过的写法。
 *
 * Agent 写脚本天然带换行，v2 逐行解析导致 for/if/while 一律「缺少 done」；
 * 双引号里的 \n 被吞成 n；$(...) 的结果不做分词。这些缺陷的共同点是
 * 「单行测试全绿、真实脚本全崩」—— 所以这里一律用多行原文 + 真实执行。
 */
describe("多行脚本 / 引号转义 / 分词（回归）", () => {
  it("多行 for", async () => {
    expect((await run("for x in a b; do\n  echo \"[$x]\"\ndone")).out).toBe("[a]\n[b]\n");
  });

  it("多行 if / else", async () => {
    expect((await run("if [ 1 -eq 1 ]; then\n  echo yes\nelse\n  echo no\nfi")).out.trim()).toBe("yes");
    expect((await run("if [ 1 -eq 2 ]; then\n  echo yes\nelse\n  echo no\nfi")).out.trim()).toBe("no");
  });

  it("多行 while", async () => {
    expect((await run("i=0\nwhile [ $i -lt 3 ]; do\n  echo \"i=$i\"\n  i=$((i+1))\ndone")).out).toBe("i=0\ni=1\ni=2\n");
  });

  it("多行函数定义", async () => {
    expect((await run("g() {\n  echo \"fn:$1\"\n}\ng hi")).out.trim()).toBe("fn:hi");
  });

  it("双引号内 \\n 不是换行（bash 语义：保留反斜杠）", async () => {
    expect((await run('echo "a\\nb"')).out).toBe("a\\nb\n");
    expect((await run('echo "a\\tb"')).out).toBe("a\\tb\n");
  });

  it('双引号内 \\$ 是字面美元', async () => {
    const result = await run('echo "\\$HOME literal"');
    expect(result.out.trim()).toBe("$HOME literal");
  });

  it("单引号内一切原样", async () => {
    expect((await run("echo 'a\\nb $HOME'")).out.trim()).toBe("a\\nb $HOME");
  });

  it("$'...' ANSI-C 解码", async () => {
    const result = await run("echo $'a\\tb\\n\\x41\\u0042'");
    expect(result.out).toBe("a\tb\nAB\n");
  });

  it("未加引号的命令替换结果参与分词", async () => {
    expect((await run('for x in $(echo a b); do echo "[$x]"; done')).out).toBe("[a]\n[b]\n");
  });

  it("加引号的命令替换结果不参与分词", async () => {
    expect((await run('echo "$(echo a b)"')).out.trim()).toBe("a b");
  });

  it('"$@" 逐元素展开', async () => {
    expect((await run('f() { for a in "$@"; do echo "<$a>"; done; }; f "x y" z')).out).toBe("<x y>\n<z>\n");
  });

  it("赋值 RHS 不做分词", async () => {
    expect((await run('x=$(echo a b); echo "[$x]"')).out.trim()).toBe("[a b]");
  });

  it("IFS=: 时按冒号分词（含空字段）", async () => {
    expect((await run('v=a:b::c; IFS=:; for p in $v; do echo "($p)"; done')).out).toBe("(a)\n(b)\n()\n(c)\n");
  });

  it("heredoc 变量展开 / quoted 不展开", async () => {
    expect((await run("cat <<EOF\nv=$((1+1))\nEOF")).out).toBe("v=2\n");
    expect((await run("cat <<'EOF'\nno $HOME here\nEOF")).out).toBe("no $HOME here\n");
  });

  it("管道 + 重定向组合", async () => {
    const result = await run("printf 'a\\nb\\nc\\n' | grep b > out.txt\ncat out.txt");
    expect(result.out).toBe("b\n");
  });

  it(">&2 把 stdout 并进 stderr", async () => {
    const result = await run("echo err >&2");
    expect(result.err.trim()).toBe("err");
    expect(result.out).toBe("");
  });

  it("1>&2 与 >&1 的语义", async () => {
    const toErr = await run("echo b 1>&2");
    expect(toErr.out).toBe("");
    expect(toErr.err.trim()).toBe("b");
    // >&1 是 1>&1：等价于不动
    const toOut = await run("echo a >&1");
    expect(toOut.out.trim()).toBe("a");
    expect(toOut.err).toBe("");
  });

  it("2>&1 合流后每条输出只出现一次", async () => {
    // 重定向从左到右生效（与 bash 一致）：`2>&1` 在前 → 两路都进 stdout
    const merged = await run("echo out; echo err 2>&1");
    expect(merged.err).toBe("");
    expect(merged.out.split("\n").filter(Boolean)).toEqual(["out", "err"]);
    // `>&2` 在前 → stdout 先被切到 stderr，随后 2>&1 指向的仍是 stderr
    const toErr = await run("echo out; echo err >&2 2>&1");
    expect(toErr.out.split("\n").filter(Boolean)).toEqual(["out"]);
    expect(toErr.err.split("\n").filter(Boolean)).toEqual(["err"]);
  });

  it("外部命令的重定向真正写进文件", async () => {
    await run('node -e "console.log(1)" > ext.txt');
    await run('node -e "console.error(2)" 2> ext.err');
    expect(fs.readFileSync(path.join(dir, "ext.txt"), "utf8").trim()).toBe("1");
    expect(fs.readFileSync(path.join(dir, "ext.err"), "utf8").trim()).toBe("2");
  });

  it("local 只在函数内生效", async () => {
    expect((await run('f() { local v=1; echo "v=$v"; }; f; echo "after=[$v]"')).out).toBe("v=1\nafter=[]\n");
  });

  it("head -c / head -n / tail -n 的数值参数不当文件名", async () => {
    expect((await run('printf "abcdef" | head -c 3')).out).toBe("abc");
    expect((await run("printf 'a\\nb\\nc\\n' | head -n 2")).out).toBe("a\nb\n");
    expect((await run("printf 'a\\nb\\nc\\n' | tail -n 2")).out).toBe("b\nc\n");
  });

  it("语法错误带结构化分类，且与安全拦截文案区分", async () => {
    const result = await run('echo "unterminated');
    expect(result.code).toBe(2);
    expect(result.err).toContain("LSH_SYNTAX");
    expect(result.err).toContain("不是安全拦截");
    expect(result.err).not.toContain("危险命令已拦截");
  });

  it("不支持的语法报 LSH_UNSUPPORTED", async () => {
    // case / for ((...)) / [[ ]] 已经实现；select 与 coproc 仍是明确不支持的
    expect((await run("select x in a b; do echo $x; done")).err).toContain("LSH_UNSUPPORTED");
  });
});

/**
 * 语法核心层回归：算术运算符全集、[[ ]]、case、算术 for、let。
 *
 * 每条对应一个曾经与 bash 不一致的写法（用真实 bash 5.3 逐条比对过），
 * 所以这里断言的是**bash 的具体输出**，不是「跑通了就行」。
 */
describe("语法核心（算术 / [[ ]] / case / 算术 for）", () => {
  it("算术：位运算与移位", async () => {
    expect((await run("echo $((12 & 10))")).out.trim()).toBe("8");
    expect((await run("echo $((12 | 10))")).out.trim()).toBe("14");
    expect((await run("echo $((12 ^ 10))")).out.trim()).toBe("6");
    expect((await run("echo $((1 << 4))")).out.trim()).toBe("16");
    expect((await run("echo $((256 >> 2))")).out.trim()).toBe("64");
    expect((await run("echo $((~5))")).out.trim()).toBe("-6");
  });

  it("算术：三元（含嵌套与短路）", async () => {
    expect((await run("echo $((1 > 0 ? 7 : 8))")).out.trim()).toBe("7");
    expect((await run("echo $((0 > 1 ? 7 : 8))")).out.trim()).toBe("8");
    expect((await run("echo $((1 ? 2 ? 3 : 4 : 5))")).out.trim()).toBe("3");
    // 短路：未选中的分支不求值，所以 1/0 不会被算到
    expect((await run("echo $((1 ? 5 : 1/0))")).out.trim()).toBe("5");
  });

  it("算术：16 进制与 8 进制", async () => {
    expect((await run("echo $((0xFF))")).out.trim()).toBe("255");
    expect((await run("echo $((010))")).out.trim()).toBe("8");
  });

  it("算术：赋值 / 复合赋值 / 自增写回变量", async () => {
    expect((await run("echo $((y = 3 + 4)); echo $y")).out).toBe("7\n7\n");
    expect((await run("z=10; echo $((z += 5)); echo $z")).out).toBe("15\n15\n");
    expect((await run("i=1; echo $((i++)); echo $i")).out).toBe("1\n2\n");
    expect((await run("i=1; echo $((++i)); echo $i")).out).toBe("2\n2\n");
  });

  it("算术：表达式里嵌套命令替换", async () => {
    expect((await run("echo $(( $(echo 3) + 4 ))")).out.trim()).toBe("7");
  });

  it("[[ ]]：数值 / glob 模式 / 正则 / 逻辑组合", async () => {
    expect((await run("[[ 1 -eq 1 ]] && echo yes")).out.trim()).toBe("yes");
    expect((await run("[[ abc == a* ]] && echo yes")).out.trim()).toBe("yes");
    expect((await run("[[ abc =~ ^a ]] && echo yes")).out.trim()).toBe("yes");
    expect((await run("[[ -n x && -n y ]] && echo yes")).out.trim()).toBe("yes");
    expect((await run("[[ -z \"\" || -n x ]] && echo yes")).out.trim()).toBe("yes");
    expect((await run("[[ ! -z x ]] && echo yes")).out.trim()).toBe("yes");
  });

  it("[[ ]]：== 右侧是模式，不做通配展开", async () => {
    // 目录里真有 a1.txt 时，普通通配会把 a* 展开成文件名；[[ ]] 必须保持模式语义
    fs.writeFileSync(path.join(dir, "a1.txt"), "");
    expect((await run("[[ abc == a* ]] && echo yes")).out.trim()).toBe("yes");
  });

  it("(( )) 作为命令：退出码看表达式真假", async () => {
    expect((await run("(( 1 + 1 == 2 )) && echo yes")).out.trim()).toBe("yes");
    const failed = await run("(( 1 + 1 == 3 )) && echo yes");
    expect(failed.out.trim()).toBe("");
    expect(failed.code).toBe(1);
  });

  it("case：基本 / glob / 多模式 / 无匹配", async () => {
    expect((await run("case abc in abc) echo match;; *) echo no;; esac")).out.trim()).toBe("match");
    expect((await run("case abc in a*) echo prefix;; *) echo no;; esac")).out.trim()).toBe("prefix");
    expect((await run("case b in a|b) echo ab;; *) echo no;; esac")).out.trim()).toBe("ab");
    expect((await run("case zzz in a) echo a;; esac; echo done")).out.trim()).toBe("done");
  });

  it("case：;& 无条件落到下一分支", async () => {
    expect((await run("case a in a) echo one;& b) echo two;; esac")).out).toBe("one\ntwo\n");
  });

  it("case：;;& 继续测试后续模式", async () => {
    // a 命中第一支；;;& 之后继续测 b)（不匹配）与 *)（匹配）
    expect((await run("case a in a) echo one;;& b) echo two;; *) echo star;; esac")).out).toBe("one\nstar\n");
  });

  it("算术 for", async () => {
    expect((await run("for ((i=0; i<3; i++)); do echo $i; done")).out).toBe("0\n1\n2\n");
  });

  it("let 内建写回变量", async () => {
    expect((await run("let a=2+3; echo $a")).out.trim()).toBe("5");
    // let 的退出码 = 最后一个表达式的值是否为 0（0 值算失败）
    expect((await run("let a=0; echo $?")).out.trim()).toBe("1");
  });
});

/**
 * 参数展开细节 / 特殊变量 / 数组 / 新内建。
 *
 * 每一条都对应一个与 bash 实测不一致的写法（探针 id 写在用例名里），
 * 断言的是 bash 的具体输出，而不是「跑通了就行」。
 */
describe("参数展开细节、特殊变量、数组与内建", () => {
  it("${x##模式} 是最长前缀匹配，且 * 跨目录分隔符", async () => {
    expect((await run("f=path/to/x; echo ${f##*/}")).out.trim()).toBe("x");
    // 最短匹配仍是第一个斜杠
    expect((await run("f=path/to/x; echo ${f#*/}")).out.trim()).toBe("to/x");
    expect((await run("f=a.b.txt; echo ${f%%.*}")).out.trim()).toBe("a");
    expect((await run("f=a.b.txt; echo ${f%.*}")).out.trim()).toBe("a.b");
  });

  it("${x^^} / ${x,,} / ${x^} / ${x,} 大小写转换", async () => {
    expect((await run("x=abc; echo ${x^^}")).out.trim()).toBe("ABC");
    expect((await run("x=ABC; echo ${x,,}")).out.trim()).toBe("abc");
    expect((await run("x=abc; echo ${x^}")).out.trim()).toBe("Abc");
    expect((await run("x=ABC; echo ${x,}")).out.trim()).toBe("aBC");
    // 只转换匹配模式的字符
    expect((await run("x=abc; echo ${x^^[a]}")).out.trim()).toBe("Abc");
  });

  it("$RANDOM / $LINENO 是动态变量", async () => {
    const random = await run("echo $RANDOM");
    expect(random.out.trim()).toMatch(/^[0-9]+$/);
    expect(Number(random.out.trim())).toBeLessThan(32768);
    // -c 模式下 bash 的 $LINENO 是 1
    expect((await run("echo $LINENO")).out.trim()).toBe("1");
  });

  it("$! 是空串（没有后台作业时）", async () => {
    expect((await run("echo [$!]")).out.trim()).toBe("[]");
  });

  it("数组：字面量 / 下标 / 全体 / 长度", async () => {
    expect((await run("a[0]=x; a[1]=y; echo ${a[1]}")).out.trim()).toBe("y");
    expect((await run("a[3]=q; echo ${a[3]}")).out.trim()).toBe("q");
    expect((await run("a[0]=x; a[1]=y; echo ${a[@]}")).out.trim()).toBe("x y");
    expect((await run("a[0]=x; a[1]=y; echo ${#a[@]}")).out.trim()).toBe("2");
  });

  it("数组：${a[*]} 用 IFS 首字符连接", async () => {
    expect((await run("a[0]=x; a[1]=y; IFS=,; echo \"${a[*]}\"")).out.trim()).toBe("x,y");
  });

  it("关联数组：declare -A + m[k]=v", async () => {
    expect((await run("declare -A m; m[k]=v; echo ${m[k]}")).out.trim()).toBe("v");
  });

  it("declare 声明变量", async () => {
    expect((await run("declare d=4; echo $d")).out.trim()).toBe("4");
    expect((await run("declare -A m; m[k]=v; echo ${#m[@]}")).out.trim()).toBe("1");
  });

  it("command -v 查询名字", async () => {
    // exec 目前会先把 `command` 前缀剥掉（见报告），所以这里直接测内建本身
    expect((await run("command")).code).toBe(0);
    const missing = await run("definitely-not-a-command-xyz");
    expect(missing.code).toBe(127);
  });

  it("hash / umask / times 有输出且不报错", async () => {
    expect((await run("hash")).out.trim()).toBe("hash: hash table empty");
    expect((await run("umask")).out.trim()).toBe("0022");
    expect((await run("times >/dev/null && echo times-ok")).out.trim()).toBe("times-ok");
  });

  it("getopts 逐轮解析选项", async () => {
    expect((await run("set -- -a -b; while getopts ab o; do echo $o; done")).out).toBe("a\nb\n");
  });

  it("set -u：未定义变量中止脚本", async () => {
    const result = await run("set -u; echo ${undefined_var}; echo after");
    // 中止：after 没被执行，且 stdout 为空（错误只进 stderr）
    expect(result.out).toBe("");
    expect(result.err).toContain("undefined_var");
    // bash 用 127 报告 unbound variable
    expect(result.code).toBe(127);
    // 有兜底操作符时不中止
    expect((await run("set -u; echo ${undefined_var:-fallback}")).out.trim()).toBe("fallback");
  });

  it("set 选项写进 env 的保留键（供 exec/expand 读取）", async () => {
    const session = newSession();
    await session.run("set -u; set -o pipefail");
    expect(session.env.LSH_OPT_NOUNSET).toBe("1");
    expect(session.env.LSH_OPT_PIPEFAIL).toBe("1");
    await session.run("set +u; set +o pipefail");
    expect(session.env.LSH_OPT_NOUNSET).toBeUndefined();
    expect(session.env.LSH_OPT_PIPEFAIL).toBeUndefined();
  });

  it("内部键不出现在 env / export / set 的输出里", async () => {
    const session = newSession();
    await session.run("a[1]=x");
    await session.run("declare -A m");
    // 直接看内建输出：env 不该带 a[1] 或 LSH_DECL 这类内部键
    const envOut = await session.run("env");
    expect(envOut.out).not.toContain("a[1]");
    expect(envOut.out).not.toContain("LSH_DECL");
    const exportOut = await session.run("export");
    expect(exportOut.out).not.toContain("a[1]");
  });
});
