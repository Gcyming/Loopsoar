var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// scripts/demo-upstream.mjs
var import_node_http = __toESM(require("node:http"), 1);
var port = Number(process.argv[2] ?? 4322);
var WS = "/tmp/ls-demo/ws";
var README = WS + "/README.md";
var BIG = WS + "/big.txt";
var nonce = process.pid.toString(36) + Math.random().toString(36).slice(2, 6);
var callSeq = 0;
var server = import_node_http.default.createServer((req, res) => {
  if (req.method === "GET" && req.url && req.url.startsWith("/v1/models")) {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({
      object: "list",
      data: [
        { id: "demo-model", object: "model", owned_by: "loopsoar-demo" },
        { id: "demo-fast", object: "model", owned_by: "loopsoar-demo" }
      ]
    }));
    return;
  }
  if (req.method !== "POST") {
    res.writeHead(405);
    res.end();
    return;
  }
  let body = "";
  req.on("data", (c) => {
    body += c;
  });
  req.on("end", () => {
    let parsed = {};
    try {
      parsed = JSON.parse(body || "{}");
    } catch {
    }
    const msgs = Array.isArray(parsed.messages) ? parsed.messages : [];
    const lastUser = [...msgs].reverse().find((m) => m.role === "user");
    const userText = typeof lastUser?.content === "string" ? lastUser.content : JSON.stringify(lastUser?.content ?? "");
    const toolMsgs = msgs.filter((m) => m.role === "tool");
    const lastToolRaw = String(toolMsgs[toolMsgs.length - 1]?.content ?? "");
    let lastTool = {};
    try {
      lastTool = JSON.parse(lastToolRaw);
    } catch {
    }
    const hasTool = toolMsgs.length > 0;
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "connection": "keep-alive" });
    const send = (o) => res.write("data: " + JSON.stringify(o) + "\n\n");
    const done = () => res.end("data: [DONE]\n\n");
    const tool = (name, args) => {
      const id = "call_" + name + "_" + nonce + "_" + ++callSeq;
      send({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] });
      send({ choices: [{ delta: {}, finish_reason: "tool_calls" }] });
      done();
    };
    if (hasTool) {
      let text;
      if (lastToolRaw.includes("\u7701\u7565")) text = "\u5DE5\u5177\u8F93\u51FA\u5F88\u957F\uFF0C\u5DF2\u6309\u9996\u5C3E\u4FDD\u7559\u622A\u65AD\u5E76\u843D\u76D8\u3002";
      else if (lastToolRaw.includes("sandbox-denied") || lastToolRaw.includes("\u6743\u9650\u62D2\u7EDD")) text = "\u8BFB\u53D6\u88AB\u62D2\u7EDD\uFF1A\u8DEF\u5F84\u8D8A\u51FA\u5DE5\u4F5C\u76EE\u5F55\u3002";
      else if (lastToolRaw.includes("[\u9519\u8BEF]") || lastToolRaw.includes("ENOENT")) text = "\u8BFB\u53D6\u5931\u8D25\uFF1A\u6587\u4EF6\u4E0D\u5B58\u5728\u3002";
      else text = "\u5DE5\u5177\u5DF2\u6267\u884C\u6210\u529F\u3002";
      send({ choices: [{ delta: { content: text + "\n" } }] });
      send({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } });
      done();
      return;
    }
    if (/思考|推理|排序/.test(userText)) {
      send({ choices: [{ delta: { reasoning_content: "\u5148\u6BD4\u8F83\u4E09\u4E2A\u6570\u5B57\uFF1A3 \u5C0F\u4E8E 5\uFF0C5 \u5C0F\u4E8E 8\u3002\n" } }] });
      send({ choices: [{ delta: { reasoning_content: "\u6240\u4EE5\u6392\u5E8F\u4ECE 3 \u5F00\u59CB\uFF0C\u63A5\u7740 5\uFF0C\u6700\u540E 8\u3002" } }] });
      send({ choices: [{ delta: { content: "\u6392\u5E8F\u7ED3\u679C\uFF1A3\u30015\u30018\u3002\n" } }] });
      send({ choices: [{ delta: { content: "\u6B65\u9AA4\uFF1A\u6BD4\u8F83\u76F8\u90BB\u4E24\u4E2A\u6570\uFF0C\u518D\u6309\u4ECE\u5C0F\u5230\u5927\u6392\u5217\u3002" } }] });
      send({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 15, completion_tokens: 20, total_tokens: 35 } });
      done();
      return;
    }
    if (/执行|终端|审批/.test(userText)) {
      tool("ops_bash", { description: "\u6F14\u793A\uFF1A\u6253\u5370\u4E00\u884C\u4E2D\u6587", command: "printf '\u7EC8\u7AEF\u4F60\u597D\\n'" });
      return;
    }
    if (/python/i.test(userText)) {
      tool("ops_run_code", { runtime: "python3", code: 'print("\u4F60\u597D\uFF0C\u4E2D\u6587\u8F93\u51FA\u65E0\u4E71\u7801\uFF1A1+2 =", 1+2)' });
      return;
    }
    if (/代码|node|运行/i.test(userText)) {
      tool("ops_run_code", { runtime: "node", code: 'console.log("\u4F60\u597D\uFF0CLoopsoar\uFF01Node \u5728\u624B\u673A\u5185\u6838\u4E0A\u8FD0\u884C\u6B63\u5E38\u3002")' });
      return;
    }
    if (/越界|越出|权限/.test(userText)) {
      tool("file_read", { path: "/nonexistent-xyz" });
      return;
    }
    if (/不存在|missing/.test(userText)) {
      tool("file_read", { path: WS + "/missing.txt" });
      return;
    }
    if (/大文件|截断|spill/i.test(userText)) {
      tool("file_read", { path: BIG });
      return;
    }
    if (/读|文件|read/i.test(userText)) {
      tool("file_read", { path: README });
      return;
    }
    send({ choices: [{ delta: { content: "\u7B2C\u4E00\u884C\uFF1A\u6536\u5230\u4EFB\u52A1\u3002\n" } }] });
    send({ choices: [{ delta: { content: "\u7B2C\u4E8C\u884C\uFF1A\u6B63\u5728\u5904\u7406\u4E2D\u3002" } }] });
    send({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 8, completion_tokens: 9, total_tokens: 17 } });
    done();
  });
});
server.listen(port, "127.0.0.1", () => console.log("demo-upstream listening on http://127.0.0.1:" + port));
