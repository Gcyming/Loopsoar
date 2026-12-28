/**
 * ACP 子进程夹具：只走 stdin/stdout JSON-RPC，不调用真实模型。
 * 用延迟、分隔会话和取消后的迟到通知，测试常驻进程在真实并发下的行为。
 */
import fs from "node:fs";

const logPath = process.env.LOOP_ACP_LOG;
const scenario = JSON.parse(process.env.LOOP_ACP_SCENARIO || "{}");
const append = (entry) => {
  if (logPath) fs.appendFileSync(logPath, JSON.stringify(entry) + "\n");
};
const send = (message) => {
  if (!process.stdout.destroyed) process.stdout.write(JSON.stringify(message) + "\n");
};
const later = (ms, fn) => setTimeout(fn, ms);

append({ event: "boot", pid: process.pid });
if (process.argv.slice(2).includes("models")) {
  // 旧实现 ACP 失败后会退到 `<CLI> models`；记录这次尝试供回归断言。
  append({ event: "text-models-probe" });
  process.exit(0);
}

let sessionSequence = 0;
const sessions = new Map();
const pendingPrompts = new Map();
const pendingPermissions = new Map();

const baseModels = [
  { value: "opencode/fast", name: "Fast" },
  { value: "opencode/steady", name: "Steady" },
  { value: "anthropic/foreign", name: "Foreign" },
];
const defaultEfforts = {
  "opencode/fast": ["low", "high"],
  "opencode/steady": ["low", "high", "max"],
  "anthropic/foreign": ["off", "low", "high", "max"],
};
const effortsByModel = scenario.efforts ?? defaultEfforts;
const initialModel = scenario.initialModel ?? "opencode/fast";

function initialEffort(model) {
  const allowed = effortsByModel[model] ?? [];
  const wanted = scenario.initialEfforts?.[model];
  if (typeof wanted === "string" && allowed.includes(wanted)) return wanted;
  return allowed.includes("high") ? "high" : (allowed[0] ?? "");
}

function newSession() {
  return { model: initialModel, effort: initialEffort(initialModel) };
}

/** 每个会话独立保存当前模型与档位；响应按其真实状态生成，供客户端验证切换是否生效。 */
function configOptionsFor(session) {
  const options = [{ id: "model", currentValue: session.model, options: baseModels }];
  const efforts = effortsByModel[session.model] ?? [];
  if (efforts.length > 0) {
    options.push({
      id: scenario.effortOptionId ?? "effort",
      ...(scenario.effortCategory ? { category: scenario.effortCategory } : {}),
      currentValue: scenario.invalidEffortCurrent ?? session.effort,
      options: efforts.map((value) => ({ value, name: value })),
    });
  }
  if (scenario.groupedModelOptions) {
    options[0] = {
      ...options[0],
      options: [
        { group: "opencode", name: "OpenCode", options: baseModels.slice(0, 2) },
        { group: "anthropic", name: "Anthropic", options: baseModels.slice(2) },
      ],
    };
  }
  return options;
}

function declaredValues(options) {
  if (!Array.isArray(options)) return [];
  return options.flatMap((item) =>
    typeof item === "string"
      ? [item]
      : Array.isArray(item?.options)
        ? declaredValues(item.options)
        : typeof item?.value === "string"
          ? [item.value]
          : [],
  );
}

function result(id, value) {
  send({ jsonrpc: "2.0", id, result: value });
}

function errorResult(id, message) {
  send({ jsonrpc: "2.0", id, error: { code: -32602, message } });
}

function update(sessionId, text) {
  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  });
}

function handlePrompt(id, params) {
  const sessionId = params.sessionId;
  const text = params.prompt?.[0]?.text ?? "";
  const session = sessions.get(sessionId);
  append({ event: "prompt", id, sessionId, text, model: session?.model, effort: session?.effort });

  if (text.includes("alpha") || text.includes("beta")) {
    const name = text.includes("alpha") ? "alpha" : "beta";
    const firstDelay = name === "alpha" ? 20 : 45;
    const secondDelay = name === "alpha" ? scenario.alphaTailMs ?? 160 : 90;
    later(firstDelay, () => {
      update(sessionId, `${name}-1`);
      // 会话错发的更新：即使碰巧在等待期间到达，也只由另一个会话收下（若它有监听者）。
      update(`${sessionId}-not-this-one`, `${name}-foreign`);
    });
    later(secondDelay, () => {
      update(sessionId, `${name}-2`);
      result(id, { stopReason: "end_turn", usage: { inputTokens: 12, outputTokens: 3, totalTokens: 15 } });
    });
    return;
  }

  if (text.includes("hang")) {
    pendingPrompts.set(sessionId, id);
    later(15, () => update(sessionId, "before-cancel"));
    return;
  }

  if (text.includes("permission")) {
    const requestId = 1_000_000 + id;
    pendingPermissions.set(requestId, { promptId: id, sessionId });
    send({
      jsonrpc: "2.0",
      id: requestId,
      method: "session/request_permission",
      params: {
        sessionId,
        toolCall: { toolCallId: "tool-permission", title: "Run sensitive command" },
        options: [
          { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject-once", name: "Reject", kind: "reject_once" },
        ],
      },
    });
    return;
  }

  if (text.includes("crash")) {
    later(20, () => process.exit(2));
    return;
  }

  later(10, () => {
    update(sessionId, `echo:${text}`);
    result(id, { stopReason: "end_turn", usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 } });
  });
}

function handle(message) {
  if (message.method === undefined && message.id !== undefined) {
    const pending = pendingPermissions.get(message.id);
    const outcome = message.result?.outcome;
    append({
      event: "permission-response",
      id: message.id,
      outcome: typeof outcome === "string" ? outcome : outcome?.outcome,
      optionId: message.result?.optionId ?? outcome?.optionId,
    });
    if (pending) {
      pendingPermissions.delete(message.id);
      const kind = typeof outcome === "string" ? outcome : outcome?.outcome;
      const optionId = message.result?.optionId ?? outcome?.optionId;
      const asked = kind === "selected" ? `selected:${optionId ?? ""}` : String(kind ?? "empty");
      update(pending.sessionId, `permission:${asked}`);
      result(pending.promptId, { stopReason: "end_turn", usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } });
    }
    return;
  }

  if (message.method === "session/cancel") {
    const sessionId = message.params?.sessionId;
    append({ event: "cancel", sessionId });
    const promptId = pendingPrompts.get(sessionId);
    if (promptId !== undefined) {
      pendingPrompts.delete(sessionId);
      const tail = scenario.cancelTailMs ?? 70;
      later(tail, () => {
        update(sessionId, "after-cancel-LATE");
        result(promptId, { stopReason: "cancelled", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } });
        append({ event: "late-cancel-response", id: promptId, sessionId });
      });
    }
    return;
  }

  append({
    event: "request",
    id: message.id,
    method: message.method,
    sessionId: message.params?.sessionId,
    ...(message.method === "session/set_config_option"
      ? { configId: message.params?.configId, value: message.params?.value }
      : {}),
  });
  switch (message.method) {
    case "initialize":
      later(scenario.initializeDelayMs ?? 30, () => result(message.id, { protocolVersion: 1, agentCapabilities: {} }));
      return;
    case "session/new": {
      const sessionId = `mock-${process.pid}-${++sessionSequence}`;
      const session = newSession();
      sessions.set(sessionId, session);
      append({ event: "session-created", sessionId, model: session.model, effort: session.effort });
      later(scenario.sessionDelayMs ?? 20, () =>
        result(message.id, scenario.initialConfigOptionsAbsent ? { sessionId } : { sessionId, configOptions: configOptionsFor(session) }),
      );
      return;
    }
    case "session/load": {
      const sessionId = message.params?.sessionId || `mock-${process.pid}-${++sessionSequence}`;
      if (!sessions.has(sessionId)) sessions.set(sessionId, newSession());
      const session = sessions.get(sessionId);
      result(message.id, scenario.initialConfigOptionsAbsent ? { sessionId } : { sessionId, configOptions: configOptionsFor(session) });
      return;
    }
    case "session/set_config_option": {
      const { sessionId, configId, value } = message.params ?? {};
      const session = sessions.get(sessionId);
      const reply = (payload) => later(scenario.setDelayMs ?? 5, () => result(message.id, payload));
      if (!session) {
        later(5, () => errorResult(message.id, `Invalid params: unknown session: ${sessionId}`));
        return;
      }
      const option = configOptionsFor(session).find((item) => item.id === configId);
      const declared = option ? declaredValues(option.options) : [];
      if (!option || !declared.includes(value)) {
        later(5, () => errorResult(message.id, `Invalid params: ${configId} not found: ${value}`));
        return;
      }
      const effortId = scenario.effortOptionId ?? "effort";
      const isEffort = configId === effortId || option.category === "thought_level" || option.category === "effort";
      if ((configId === "model" && scenario.rejectModel) || (isEffort && scenario.rejectEffort)) {
        later(5, () => errorResult(message.id, `Invalid params: ${configId} rejected: ${value}`));
        return;
      }
      if (configId === "model" && !scenario.ignoreModel) {
        session.model = value;
        session.effort = initialEffort(value);
      }
      if (isEffort && !scenario.ignoreEffort) session.effort = value;
      reply(scenario.omitConfigOptions ? {} : { configOptions: configOptionsFor(session) });
      return;
    }
    case "session/prompt":
      handlePrompt(message.id, message.params ?? {});
      return;
    default:
      result(message.id, {});
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let newline = buffer.indexOf("\n"); newline >= 0; newline = buffer.indexOf("\n")) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    handle(message);
  }
});
const leave = () => process.exit(0);
process.stdin.on("end", leave);
process.stdin.on("close", leave);
