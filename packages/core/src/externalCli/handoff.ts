/**
 * 交接上下文：把「这段对话之前发生了什么」压成一段交给外部 CLI 的开场白。
 *
 * 为什么必须有：内置智能体靠 ChatService 的 getHistory 拿到完整历史，
 * 而外部 CLI 是另一个进程、另一套会话（首次接管时它没有自己的 session id），
 * 不把上下文带过去，它就只能从零开始 —— 用户看到的就是「换了智能体之后它不知道要干什么」。
 *
 * 取舍：只带**最近若干条**（默认 16 条 / 6000 字符）。整段历史塞进去既慢又容易撞上下文上限，
 * 而交接真正需要的是「现在在做什么」，不是三个月前的第一句话。
 */

export interface HandoffMessage {
  role: "user" | "assistant";
  text: string;
  ts?: number;
}

export interface HandoffOptions {
  /** 最多带多少条（默认 16）。 */
  maxMessages?: number;
  /** 总字符上限（默认 6000）。 */
  maxChars?: number;
  /** 接手者名字（写进开场白，让它知道自己在接谁的班）。 */
  executorName?: string;
}

/** 把历史压成交接块；没有历史时返回空串（调用方按「无需交接」处理）。 */
export function buildHandoffBlock(history: readonly HandoffMessage[], options: HandoffOptions = {}): string {
  const maxMessages = Math.max(2, options.maxMessages ?? 16);
  const maxChars = Math.max(200, options.maxChars ?? 6000);
  const recent = history.filter((m) => m.text.trim()).slice(-maxMessages);
  if (recent.length === 0) return "";

  // 从最新一条往前累加，超预算就停：保证「最近说的」一定在里面。
  const picked: string[] = [];
  let used = 0;
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const m = recent[i];
    if (!m) continue;
    const who = m.role === "user" ? "用户" : "助手";
    const body = m.text.trim().replace(/\n{3,}/g, "\n\n");
    const line = `${who}：${body}`;
    if (used + line.length > maxChars && picked.length > 0) break;
    picked.unshift(line);
    used += line.length;
  }

  const executor = options.executorName?.trim() || "你";
  return [
    `【交接上下文】以下是这段对话在此之前的往来（最新的在最后）。现在由 ${executor} 接手，请据此继续，不要从头重做已经完成的部分。`,
    "",
    picked.join("\n\n"),
    "",
    "【本轮任务】",
  ].join("\n");
}
