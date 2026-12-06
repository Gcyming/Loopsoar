import http from "node:http";
const port = Number(process.argv[2] ?? 4322);
const WS = "/tmp/ls-demo/ws";
const README = WS + "/README.md";
const BIG = WS + "/big.txt";
// 工具调用 id 唯一化：进程 nonce + 进程内自增，同一宿主多轮/跨进程重启都不复用
const nonce = process.pid.toString(36) + Math.random().toString(36).slice(2, 6);
let callSeq = 0;
const server = http.createServer((req, res) => {
  // 演示上游也要实现 /models：模型页一打开就拉一次列表，
  // 演示模式如果 404，用户第一眼看到的是"未获取"，会以为功能坏了。
  if (req.method === "GET" && req.url && req.url.startsWith("/v1/models")) {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({
      object: "list",
      data: [
        { id: "demo-model", object: "model", owned_by: "loopsoar-demo" },
        { id: "demo-fast", object: "model", owned_by: "loopsoar-demo" },
      ],
    }));
    return;
  }
  if (req.method !== "POST") { res.writeHead(405); res.end(); return; }
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    let parsed = {};
    try { parsed = JSON.parse(body || "{}"); } catch {}
    const msgs = Array.isArray(parsed.messages) ? parsed.messages : [];
    const lastUser = [...msgs].reverse().find((m) => m.role === "user");
    const userText = typeof lastUser?.content === "string" ? lastUser.content : JSON.stringify(lastUser?.content ?? "");
    const toolMsgs = msgs.filter((m) => m.role === "tool");
    const lastToolRaw = String(toolMsgs[toolMsgs.length - 1]?.content ?? "");
    let lastTool = {};
    try { lastTool = JSON.parse(lastToolRaw); } catch {}
    const hasTool = toolMsgs.length > 0;
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "connection": "keep-alive" });
    const send = (o) => res.write("data: " + JSON.stringify(o) + "\n\n");
    const done = () => res.end("data: [DONE]\n\n");
    const tool = (name, args) => {
      const id = "call_" + name + "_" + nonce + "_" + (++callSeq);
      send({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] });
      send({ choices: [{ delta: {}, finish_reason: "tool_calls" }] });
      done();
    };
    if (hasTool) {
      let text;
      if (lastToolRaw.includes("省略")) text = "工具输出很长，已按首尾保留截断并落盘。";
      else if (lastToolRaw.includes("sandbox-denied") || lastToolRaw.includes("权限拒绝")) text = "读取被拒绝：路径越出工作目录。";
      else if (lastToolRaw.includes("[错误]") || lastToolRaw.includes("ENOENT")) text = "读取失败：文件不存在。";
      else text = "工具已执行成功。";
      send({ choices: [{ delta: { content: text + "\n" } }] });
      send({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } });
      done();
      return;
    }
    if (/思考|推理|排序/.test(userText)) {
      send({ choices: [{ delta: { reasoning_content: "先比较三个数字：3 小于 5，5 小于 8。\n" } }] });
      send({ choices: [{ delta: { reasoning_content: "所以排序从 3 开始，接着 5，最后 8。" } }] });
      send({ choices: [{ delta: { content: "排序结果：3、5、8。\n" } }] });
      send({ choices: [{ delta: { content: "步骤：比较相邻两个数，再按从小到大排列。" } }] });
      send({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 15, completion_tokens: 20, total_tokens: 35 } });
      done();
      return;
    }
    if (/执行|终端|审批/.test(userText)) { tool("ops_bash", { description: "演示：打印一行中文", command: "printf '终端你好\\n'" }); return; }
    if (/python/i.test(userText)) { tool("ops_run_code", { runtime: "python3", code: 'print("你好，中文输出无乱码：1+2 =", 1+2)' }); return; }
    if (/代码|node|运行/i.test(userText)) { tool("ops_run_code", { runtime: "node", code: 'console.log("你好，Loopsoar！Node 在手机内核上运行正常。")' }); return; }
    if (/越界|越出|权限/.test(userText)) { tool("file_read", { path: "/nonexistent-xyz" }); return; }
    if (/不存在|missing/.test(userText)) { tool("file_read", { path: WS + "/missing.txt" }); return; }
    if (/大文件|截断|spill/i.test(userText)) { tool("file_read", { path: BIG }); return; }
    if (/读|文件|read/i.test(userText)) { tool("file_read", { path: README }); return; }
    send({ choices: [{ delta: { content: "第一行：收到任务。\n" } }] });
    send({ choices: [{ delta: { content: "第二行：正在处理中。" } }] });
    send({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 8, completion_tokens: 9, total_tokens: 17 } });
    done();
  });
});
server.listen(port, "127.0.0.1", () => console.log("demo-upstream listening on http://127.0.0.1:" + port));
