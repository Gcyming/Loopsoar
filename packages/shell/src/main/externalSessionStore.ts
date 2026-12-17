/**
 * 会话 → 外部 CLI 的 session id（续接用）。
 *
 * 为什么要落盘：Claude Code / Codex / OpenCode 都有自己的会话上下文，续上它 = 连续对话；
 * 丢了它 = 每次重启后「它不记得我们刚才聊过」。文件很小（一条会话一行），
 * 用 <dataDir>/external-sessions.json 存，和 sessions/ 分离（这是壳层的簿记，不是会话内容）。
 */
import fs from "node:fs";
import path from "node:path";

interface ExternalSessionFile {
  version: 1;
  /** Loopsoar 会话 id → 外部 CLI 会话 id。 */
  items: Record<string, string>;
}

export class ExternalSessionStore {
  private items: Record<string, string>;
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, "external-sessions.json");
    this.items = this.load();
  }

  private load(): Record<string, string> {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8")) as ExternalSessionFile;
      if (!raw || typeof raw !== "object" || typeof raw.items !== "object" || raw.items === null) return {};
      const out: Record<string, string> = {};
      for (const [key, value] of Object.entries(raw.items)) {
        if (typeof value === "string" && value.trim()) out[key] = value;
      }
      return out;
    } catch {
      // 读不到/坏了就是空表：续接失败只会让下一轮从头开始，不该阻断对话。
      return {};
    }
  }

  get(sessionId: string): string | undefined {
    return this.items[sessionId];
  }

  set(sessionId: string, externalSessionId: string): void {
    if (!externalSessionId.trim()) return;
    if (this.items[sessionId] === externalSessionId) return;
    this.items[sessionId] = externalSessionId;
    this.flush();
  }

  remove(sessionId: string): void {
    if (!(sessionId in this.items)) return;
    delete this.items[sessionId];
    this.flush();
  }

  /** 原子写：写一半被杀不会留下半截 JSON（与 agentStore 同一套纪律）。 */
  private flush(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, items: this.items }, null, 2), "utf8");
      fs.renameSync(tmp, this.file);
    } catch {
      // 落盘失败只影响跨重启续接，不影响本次会话。
    }
  }
}
