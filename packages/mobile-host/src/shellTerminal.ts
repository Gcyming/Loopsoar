/**
 * 内置 shell 终端：把「进程内 JS shell」包装成和 TerminalManager 一样的对外形状。
 *
 * 为什么需要这一层，而不是继续探测系统 bash：
 *   · Android 上根本没有 bash（只有 mksh / sh），探测结果永远是 ⛔；
 *   · 往 APK 里塞静态 bash 会连带 ICU / ssl / crypto 一串 .so，而 Android 7+ 的
 *     linker 不从应用私有目录解析依赖——这就是「缺失依赖」的根因，塞多少库都堵不住；
 *   · 自己实现 shell 后，它跑在**已经存在的 Node 进程里**：零外部二进制、零 .so、
 *     零 ABI 依赖，Android 7 到 15 行为一致。
 *
 * 这一层只做三件事：
 *   1. 行规约（line discipline）：前端 xterm 发来的是逐键字符，shell 需要的是整行；
 *      这里负责回显、退格、Ctrl-C/D、Tab 补全、历史回溯。
 *   2. 把它包装成 TerminalManager 的 API（start/input/resize/close/list/history/onEvent），
 *      这样 terminalBridge 与前端一行都不用改。
 *   3. 环形缓冲：重连时补发最近的输出（与进程内终端同语义）。
 */

/** 一条命令的执行结果（shell 引擎返回）。 */
export interface ShellRunResult {
  /** 进程退出码语义；0 = 成功。 */
  code: number;
  /** 是否被用户中断（Ctrl-C）。 */
  aborted?: boolean;
  /** true = shell 自己退出（exit 命令 / Ctrl-D）。 */
  exit?: boolean;
}

/** shell 引擎的最小契约：宿主只依赖这四个东西。 */
export interface ShellEngine {
  /** 执行一行（不含结尾换行）。输出走 onOutput 回调。 */
  run(line: string): Promise<ShellRunResult>;
  /** 当前提示符（已含 ANSI 颜色）。 */
  prompt(): string;
  /** 当前工作目录。 */
  cwd(): string;
  /** Tab 补全候选。 */
  complete(line: string, cursor: number): string[];
  /** 释放资源（后台任务、临时文件）。 */
  dispose(): void;
}

export interface ShellEngineFactory {
  (opts: { cwd: string; env: Record<string, string>; onOutput: (text: string) => void }): ShellEngine;
}

export interface ShellTerminalInfo {
  terminalId: string;
  sessionId: string;
  profile: string;
  label: string;
  cwd: string;
  state: "starting" | "ready" | "exited" | "closed";
  startedAt: number;
  reason?: string;
}

export type ShellTerminalEvent =
  | { type: "state"; terminal: ShellTerminalInfo }
  | { type: "data"; terminalId: string; data: string }
  | { type: "exit"; terminalId: string; code: number | null; signal: NodeJS.Signals | null }
  | { type: "error"; terminalId?: string; code: string; message: string };

export interface ShellTerminalStartOptions {
  sessionId: string;
  cwd?: string;
  label?: string;
}

export interface ShellTerminalInputResult {
  accepted: boolean;
  reason?: string;
}

/* ────────────────────────── ANSI ────────────────────────── */

/** 与 app.css 同一组品牌色，转成 24bit ANSI。 */
const ANSI = {
  reset: "\x1b[0m",
  dim: "\x1b[38;2;138;128;113m",      // --paper-dim
  paper: "\x1b[38;2;245;242;236m",    // --paper
  ember: "\x1b[38;2;252;151;45m",     // --ember
  danger: "\x1b[38;2;255;107;107m",
  clear: "\x1b[2J\x1b[H",
} as const;

const HISTORY_LIMIT = 500;
const RING_BYTES = 96 * 1024;

interface LineState {
  buffer: string;
  /** 光标位置（当前只支持末尾编辑，方向键左移时记录偏移）。 */
  cursor: number;
  /** 历史回溯游标；-1 表示正在编辑新行。 */
  historyIndex: number;
  /** 进入历史回溯前暂存的新行。 */
  scratch: string;
  running: boolean;
}

interface ShellTerminalRecord {
  info: ShellTerminalInfo;
  engine: ShellEngine;
  line: LineState;
  history: string[];
  ring: string;
  ringBytes: number;
  lastActivity: number;
  closing: boolean;
  abort: AbortController | null;
}

export interface ShellTerminalManagerOptions {
  rootDir: string;
  createEngine: ShellEngineFactory;
  env?: Record<string, string>;
  maxSessions?: number;
  historyFile?: { load(): string[]; save(lines: string[]): void };
  now?: () => number;
}

export class ShellTerminalManager {
  readonly rootDir: string;
  private readonly createEngine: ShellEngineFactory;
  private readonly baseEnv: Record<string, string>;
  private readonly maxSessions: number;
  private readonly now: () => number;
  private readonly terminals = new Map<string, ShellTerminalRecord>();
  private readonly listeners = new Set<(event: ShellTerminalEvent) => void>();
  private seq = 0;
  private disposed = false;

  constructor(opts: ShellTerminalManagerOptions) {
    this.rootDir = opts.rootDir;
    this.createEngine = opts.createEngine;
    this.baseEnv = opts.env ?? {};
    this.maxSessions = opts.maxSessions ?? 8;
    this.now = opts.now ?? Date.now;
  }

  onEvent(listener: (event: ShellTerminalEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: ShellTerminalEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // 单个订阅者失败不影响其它订阅者
      }
    }
  }

  list(): ShellTerminalInfo[] {
    return [...this.terminals.values()].map((record) => ({ ...record.info }));
  }

  listBySession(sessionId: string): ShellTerminalInfo[] {
    return this.list().filter((info) => info.sessionId === sessionId);
  }

  activeCount(): number {
    return [...this.terminals.values()].filter((record) => record.info.state === "ready").length;
  }

  /** 打开一条内置 shell：不再 spawn 任何进程，只是建一个会话对象。 */
  async start(opts: ShellTerminalStartOptions): Promise<ShellTerminalInfo> {
    if (this.disposed) throw Object.assign(new Error("管理器已释放"), { code: "disposed" });
    if (typeof opts.sessionId !== "string" || opts.sessionId.length === 0) {
      throw Object.assign(new Error("sessionId 不能为空"), { code: "not_ready" });
    }
    if (this.activeCount() >= this.maxSessions) {
      throw Object.assign(new Error(`终端数已达上限（${this.maxSessions}）`), { code: "limit" });
    }
    const cwd = opts.cwd && opts.cwd.length > 0 ? opts.cwd : this.rootDir;
    const terminalId = "term-" + ++this.seq;
    const info: ShellTerminalInfo = {
      terminalId,
      sessionId: opts.sessionId,
      profile: "loopsoar",
      label: opts.label ?? "Loopsoar Shell",
      cwd,
      state: "starting",
      startedAt: this.now(),
    };

    let buffer = "";
    const record: ShellTerminalRecord = {
      info,
      engine: null as unknown as ShellEngine,
      line: { buffer: "", cursor: 0, historyIndex: -1, scratch: "", running: false },
      history: [],
      ring: "",
      ringBytes: 0,
      lastActivity: info.startedAt,
      closing: false,
      abort: null,
    };

    const engine = this.createEngine({
      cwd,
      env: { ...this.baseEnv, TERM: "xterm-256color", PS1: "" },
      onOutput: (text) => {
        // 命令执行期间的输出：直接推给前端并进环形缓冲
        record.lastActivity = this.now();
        this.pushData(record, text);
      },
    });
    record.engine = engine;
    void buffer;
    this.terminals.set(terminalId, record);
    info.state = "ready";
    this.emit({ type: "state", terminal: { ...info } });

    // 开场横幅：一行身份 + 一行提示，告诉用户这是**内置** shell 而不是系统 bash
    const banner =
      ANSI.dim + "Loopsoar Shell" + ANSI.reset +
      ANSI.dim + "（内置，不依赖系统 bash）" + ANSI.reset + "\r\n" +
      ANSI.dim + "输入 help 查看内置命令，exit 退出。" + ANSI.reset + "\r\n";
    this.pushData(record, banner);
    this.pushData(record, this.renderPrompt(record));
    return { ...info };
  }

  private renderPrompt(record: ShellTerminalRecord): string {
    const cwd = record.engine.cwd();
    const short = this.shortenPath(cwd);
    const code = record.line.running ? "" : "";
    void code;
    return ANSI.ember + short + ANSI.reset + " " + ANSI.dim + "$" + ANSI.reset + " ";
  }

  private shortenPath(cwd: string): string {
    const root = this.rootDir.replace(/\\/g, "/").replace(/\/+$/, "");
    const normalized = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
    if (normalized === root) return "~";
    if (normalized.startsWith(root + "/")) return "~/" + normalized.slice(root.length + 1);
    return normalized;
  }

  private pushData(record: ShellTerminalRecord, input: string): void {
    if (input.length === 0) return;
    // 统一行尾：xterm 收到单独的 LF 只下移不回行首，多行输出会呈阶梯状。
    // 先用 split/join 归一，避免正则转义在多层字符串里被吃掉。
    const normalizedLf = input.split(String.fromCharCode(13)).join('');
    const text = normalizedLf.split(String.fromCharCode(10)).join(String.fromCharCode(13) + String.fromCharCode(10));
    record.ring += text;
    record.ringBytes += Buffer.byteLength(text, "utf8");
    while (record.ringBytes > RING_BYTES && record.ring.length > 0) {
      // 按行裁剪：切在多字节字符或转义序列中间会把前端颜色搞乱
      const cut = record.ring.indexOf("\n");
      if (cut < 0) break;
      const removed = record.ring.slice(0, cut + 1);
      record.ring = record.ring.slice(cut + 1);
      record.ringBytes -= Buffer.byteLength(removed, "utf8");
    }
    this.emit({ type: "data", terminalId: record.info.terminalId, data: text });
  }

  /** 逐键输入：回显 + 行编辑 + 回车执行。 */
  input(terminalId: string, data: string): ShellTerminalInputResult {
    const record = this.terminals.get(terminalId);
    if (!record) return { accepted: false, reason: "终端不存在" };
    if (record.info.state !== "ready") return { accepted: false, reason: "终端已结束" };
    record.lastActivity = this.now();
    let echo = "";
    for (const ch of data) {
      const code = ch.codePointAt(0) ?? 0;
      if (ch === "\r" || ch === "\n") {
        echo += "\r\n";
        this.pushData(record, echo);
        echo = "";
        void this.submit(record);
        continue;
      }
      if (code === 0x7f || code === 0x08) {
        // 退格：删掉光标前一个字符并擦掉屏幕上那个格子
        if (record.line.cursor > 0) {
          const chars = [...record.line.buffer];
          chars.splice(record.line.cursor - 1, 1);
          record.line.buffer = chars.join("");
          record.line.cursor -= 1;
          echo += "\b \b";
        }
        continue;
      }
      if (code === 0x03) {
        // Ctrl-C：中断当前行或当前命令
        echo += "^C\r\n";
        this.pushData(record, echo);
        echo = "";
        record.line.buffer = "";
        record.line.cursor = 0;
        record.line.historyIndex = -1;
        record.abort?.abort();
        if (!record.line.running) this.pushData(record, this.renderPrompt(record));
        continue;
      }
      if (code === 0x04) {
        // Ctrl-D：空行时退出
        if (record.line.buffer.length === 0) {
          this.pushData(record, ANSI.dim + "exit" + ANSI.reset + "\r\n");
          this.close(terminalId, "eof");
          return { accepted: true };
        }
        continue;
      }
      if (code === 0x0c) {
        // Ctrl-L：清屏
        this.pushData(record, ANSI.clear);
        echo = "";
        if (!record.line.running) this.pushData(record, this.renderPrompt(record) + record.line.buffer);
        continue;
      }
      if (code === 0x01) {
        record.line.cursor = 0;
        continue;
      }
      if (code === 0x05) {
        record.line.cursor = [...record.line.buffer].length;
        continue;
      }
      if (code === 0x15) {
        // Ctrl-U：清空当前行
        record.line.buffer = "";
        record.line.cursor = 0;
        echo += "\r" + ANSI.clear.replace("\x1b[2J", "") + this.renderPrompt(record);
        continue;
      }
      if (code === 0x17) {
        // Ctrl-W：删掉前一个词
        const chars = [...record.line.buffer];
        while (chars.length > 0 && /\s/.test(chars[chars.length - 1] ?? "")) chars.pop();
        while (chars.length > 0 && !/\s/.test(chars[chars.length - 1] ?? "")) chars.pop();
        record.line.buffer = chars.join("");
        record.line.cursor = chars.length;
        echo += "\r\x1b[K" + this.renderPrompt(record) + record.line.buffer;
        continue;
      }
      if (code === 0x09) {
        // Tab：补全（唯一候选直接补上，多候选列出来）
        const candidates = record.engine.complete(record.line.buffer, record.line.cursor);
        if (candidates.length === 1) {
          const head = [...record.line.buffer].slice(0, record.line.cursor).join("");
          const tail = [...record.line.buffer].slice(record.line.cursor).join("");
          const lastSpace = head.lastIndexOf(" ");
          const word = head.slice(lastSpace + 1);
          const completion = candidates[0]!.slice(word.length);
          record.line.buffer = head + completion + tail;
          record.line.cursor += [...completion].length;
          echo += completion;
        } else if (candidates.length > 1) {
          this.pushData(record, echo + "\r\n" + ANSI.dim + candidates.join("  ") + ANSI.reset + "\r\n" + this.renderPrompt(record) + record.line.buffer);
          echo = "";
        }
        continue;
      }
      if (code === 0x1b) {
        // 方向键/其它转义序列：这里只处理「上/下」做历史回溯，其余忽略。
        // 真正的光标移动交给前端 xterm（它有完整实现），宿主只在需要改变语义时介入。
        const pendingEscape = (record as unknown as { escape?: string }).escape ?? "";
        (record as unknown as { escape?: string }).escape = pendingEscape + ch;
        continue;
      }
      const escapeBuffer = (record as unknown as { escape?: string }).escape ?? "";
      if (escapeBuffer.length > 0) {
        const full = escapeBuffer + ch;
        (record as unknown as { escape?: string }).escape = "";
        if (full === "\x1b[A" || full === "\x1bOA") {
          this.historyStep(record, -1);
        } else if (full === "\x1b[B" || full === "\x1bOB") {
          this.historyStep(record, 1);
        }
        continue;
      }
      if (code < 0x20) continue;
      const chars = [...record.line.buffer];
      chars.splice(record.line.cursor, 0, ch);
      record.line.buffer = chars.join("");
      record.line.cursor += 1;
      echo += ch;
    }
    if (echo.length > 0) this.pushData(record, echo);
    return { accepted: true };
  }

  private historyStep(record: ShellTerminalRecord, direction: -1 | 1): void {
    if (record.history.length === 0) return;
    if (record.line.historyIndex === -1) {
      record.line.scratch = record.line.buffer;
      record.line.historyIndex = record.history.length;
    }
    let next = record.line.historyIndex + direction;
    if (next < 0) next = 0;
    if (next > record.history.length) next = record.history.length;
    record.line.historyIndex = next;
    record.line.buffer = next === record.history.length ? record.line.scratch : record.history[next] ?? "";
    record.line.cursor = [...record.line.buffer].length;
    // \r + 清行 + 提示符 + 内容：比分段擦除稳（内容长度不定时不会残留）
    this.pushData(record, "\r\x1b[K" + this.renderPrompt(record) + record.line.buffer);
  }

  private async submit(record: ShellTerminalRecord): Promise<void> {
    const raw = record.line.buffer;
    record.line.buffer = "";
    record.line.cursor = 0;
    record.line.historyIndex = -1;
    record.line.scratch = "";
    const line = raw.trim();
    if (line.length === 0) {
      this.pushData(record, this.renderPrompt(record));
      return;
    }
    if (record.history[record.history.length - 1] !== line) {
      record.history.push(line);
      if (record.history.length > HISTORY_LIMIT) record.history.shift();
    }
    record.line.running = true;
    record.abort = new AbortController();
    try {
      const result = await record.engine.run(raw);
      if (result.exit) {
        this.pushData(record, ANSI.dim + "bye" + ANSI.reset + "\r\n");
        this.close(record.info.terminalId, "exit");
        return;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.pushData(record, ANSI.danger + "loopsoar: " + message + ANSI.reset + "\r\n");
    } finally {
      record.line.running = false;
      record.abort = null;
      if (record.info.state === "ready") this.pushData(record, this.renderPrompt(record));
    }
  }

  resize(_terminalId: string, cols: number, rows: number): { applied: boolean; cols: number; rows: number } {
    // 命令式 shell 不感知列宽（没有 curses 布局），但仍然回 ack：
    // 前端据此停止重试，否则每次 resize 都会挂一个 pending。
    void _terminalId;
    return { applied: true, cols, rows };
  }

  history(terminalId: string): string {
    return this.terminals.get(terminalId)?.ring ?? "";
  }

  close(terminalId: string, reason = "closed"): void {
    const record = this.terminals.get(terminalId);
    if (!record || record.closing) return;
    record.closing = true;
    record.abort?.abort();
    try {
      record.engine.dispose();
    } catch {
      // ignore
    }
    record.info.state = "closed";
    record.info.reason = reason;
    this.emit({ type: "state", terminal: { ...record.info } });
    this.emit({ type: "exit", terminalId, code: 0, signal: null });
  }

  closeSession(sessionId: string): number {
    let count = 0;
    for (const record of this.terminals.values()) {
      if (record.info.sessionId !== sessionId) continue;
      if (record.info.state === "closed") continue;
      this.close(record.info.terminalId, "session-closed");
      count += 1;
    }
    return count;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const info of this.list()) this.close(info.terminalId, "dispose");
    this.terminals.clear();
    this.listeners.clear();
  }
}
