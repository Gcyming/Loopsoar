#!/usr/bin/env node
/**
 * 假 shell：让 windows 家族 profile（cmd/powershell/pwsh）与 fish 在 Linux 上做协议级测试。
 * 通过 ShellProfileRegistry overrides 把 command 换成 process.execPath、args 指向本文件。
 *
 * 用法：
 *   fake-shell.mjs --probe
 *   fake-shell.mjs --exec <gbk|utf8> <command>
 *   fake-shell.mjs --persistent <gbk|utf8>
 */
import process from "node:process";

const args = process.argv.slice(2);
const mode = args[0] ?? "--probe";
const enc = args[1] ?? "utf8";

// 只覆盖测试断言用到的汉字，其余字符按 UTF-8 输出（ASCII 两条路径一致）。
const GBK = new Map([
  ["中", [0xd6, 0xd0]],
  ["文", [0xce, 0xc4]],
  ["输", [0xca, 0xe4]],
  ["出", [0xb3, 0xf6]],
]);

function encode(text) {
  if (enc !== "gbk") return Buffer.from(text, "utf8");
  const bytes = [];
  for (const ch of text) {
    const mapped = GBK.get(ch);
    if (mapped) bytes.push(...mapped);
    else for (const b of Buffer.from(ch, "utf8")) bytes.push(b);
  }
  return Buffer.from(bytes);
}

const out = (text) => process.stdout.write(encode(text));
const err = (text) => process.stderr.write(encode(text));

if (mode === "--probe") process.exit(0);

if (mode === "--exec") {
  const command = args[2] ?? "";
  if (command.includes("stderr-msg")) err("ERR-消息\r\n");
  if (command.includes("gbk-sample")) out("中文输出\r\n");
  else out("EXEC:" + command + "\r\n");
  if (command.includes("hang")) {
    setTimeout(() => {}, 30_000);
  } else {
    process.exit(command.includes("exit-code-7") ? 7 : 0);
  }
}

if (mode === "--persistent") {
  out("READY\r\n");
  let buf = "";
  process.stdin.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    for (let idx = buf.indexOf("\n"); idx >= 0; idx = buf.indexOf("\n")) {
      const rawLine = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      const carriage = rawLine.endsWith("\r");
      const line = carriage ? rawLine.slice(0, -1) : rawLine;
      if (line.startsWith("exit ")) process.exit(Number(line.slice(5)) || 0);
      if (line === "hexprobe-carriage") {
        out("HEX:" + (carriage ? "0d" : "0a") + "\r\n");
      } else if (line.startsWith("stderr ")) {
        err("ERR-消息\r\n");
      } else if (line.startsWith("echo ")) {
        out("ECHO:" + line + "\r\n");
      } else {
        out("OK:" + line + "\r\n");
      }
    }
  });
  process.stdin.on("end", () => process.exit(0));
  process.stdin.resume();
}
