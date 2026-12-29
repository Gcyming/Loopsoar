import { describe, expect, it } from "vitest";
import {
  CommandStream,
  Slot,
  type CommandStreamOptions,
  type ScreenCommand,
} from "../../packages/core/src/screen/index.ts";

const ALL_COMMANDS = [
  "inspect",
  "crop",
  "label",
  "circle",
  "clear",
  "say",
  "wait",
  "done",
  "move",
  "hover",
  "click",
  "double",
  "right",
  "drag",
  "scroll",
  "type",
  "press",
  "select",
  "navigate",
  "back",
  "forward",
  "switchTab",
  "upload",
  "download",
] as const;

function options(overrides: Partial<CommandStreamOptions> = {}): CommandStreamOptions {
  return {
    capabilities: ALL_COMMANDS,
    refs: ["#e12", "#e24", "#t1", "#f1", "#f2"],
    allowNavigation: (url) => url.startsWith("https://allowed.example/"),
    selectOptions: ["CN", "US"],
    ...overrides,
  };
}

function line(command: ScreenCommand): string {
  return JSON.stringify(command) + "\n";
}

describe("屏幕命令单帧租约", () => {
  it("同一帧只能保留一次，取消后不能消费", () => {
    const slot = new Slot();
    expect([slot.reserve(), slot.reserve()]).toEqual([true, false]);
    expect(slot.phase).toBe("reserved");
    slot.cancel();
    expect(slot.spend()).toBe(false);

    const second = new Slot();
    expect(second.reserve()).toBe(true);
    expect(second.spend()).toBe(true);
    expect(second.spend()).toBe(false);
    expect(second.phase).toBe("spent");
  });

  it("首个完整合法动作在流结束前即保留，后续行与重复动作不再读取", () => {
    const stream = new CommandStream(options());
    stream.feed('{"op":"click","target":{"ref":"#e12"}}\n');
    expect(stream.command).toEqual({ op: "click", target: { ref: "#e12" } });
    expect(stream.reserve()).toBe(true);
    expect(stream.reserve()).toBe(false);
    expect(stream.spend()).toBe(true);
    expect(stream.spend()).toBe(false);
    stream.feed('{"op":"back"}\n');
    expect(stream.command).toEqual({ op: "click", target: { ref: "#e12" } });
    expect(stream.bytesRead).toBe(Buffer.byteLength('{"op":"click","target":{"ref":"#e12"}}\n'));
  });

  it("枚举所有字符串分割点，中文与 JSON 转义换行均在首行完成后交付一次", () => {
    const source =
      '{"op":"type","target":{"ref":"#e24"},"mode":"append","text":"第二季度\\n🙂"}\n';
    for (let split = 0; split <= source.length; split += 1) {
      const stream = new CommandStream(options());
      stream.feed(source.slice(0, split));
      if (split < source.length) expect(stream.command).toBeUndefined();
      stream.feed(source.slice(split));
      expect(stream.command).toEqual({
        op: "type",
        target: { ref: "#e24" },
        mode: "append",
        text: "第二季度\n🙂",
      });
      expect(stream.reserve()).toBe(true);
      expect(stream.spend()).toBe(true);
    }
  });

  it("接受 CRLF，EOF 不补换行，截断残行永不交付", () => {
    const stream = new CommandStream(options());
    stream.feed('{"op":"done","summary":"完成"}\r\n');
    expect(stream.command).toEqual({ op: "done", summary: "完成" });

    const truncated = new CommandStream(options());
    truncated.feed('{"op":"done"}');
    truncated.close();
    expect(truncated.command).toBeUndefined();
    expect(truncated.reserve()).toBe(false);

    const preserved = new CommandStream(options());
    preserved.feed('{"op":"click","target":{"ref":"#e12"}}\n');
    preserved.close();
    expect(preserved.command).toEqual({ op: "click", target: { ref: "#e12" } });
    expect(preserved.reserve()).toBe(true);
    expect(preserved.spend()).toBe(true);
  });

  it("同块双动作与尾部 done 只消费第一条，取消后忽略迟到增量", () => {
    const stream = new CommandStream(options());
    stream.feed(
      '{"op":"scroll","target":{"x":428,"y":316},"dx":0,"dy":2}\n' +
      '{"op":"click","target":{"ref":"#e12"}}\n' +
      '{"op":"done"}\n',
    );
    expect(stream.command).toEqual({
      op: "scroll",
      target: { x: 428, y: 316 },
      dx: 0,
      dy: 2,
    });
    expect(stream.reserve()).toBe(true);
    stream.cancel();
    expect(stream.command).toBeUndefined();
    stream.feed('{"op":"done"}\n');
    expect(stream.spend()).toBe(false);
    expect(stream.command).toBeUndefined();
  });
});

describe("屏幕命令严格结构、能力与策略", () => {
  it("拒绝未知 op、多余字段、混合 target 与不完整命令", () => {
    const bad = [
      '{"op":"teleport"}\n',
      '{"op":"click","target":{"ref":"#e12"},"extra":true}\n',
      '{"op":"click","target":{"ref":"#e12","x":1,"y":2}}\n',
      '{"op":"click","target":{"x":-1,"y":2}}\n',
      '{"op":"type","target":{"ref":"#e24"},"text":"缺少模式"}\n',
      '{"op":"scroll","target":{"x":1,"y":1},"dx":0,"dy":0}\n',
      '{"op":"scroll","target":{"x":1,"y":1},"dx":0,"dy":6}\n',
      '{"op":"drag","from":{"x":1,"y":1}}\n',
    ];
    for (const input of bad) {
      const stream = new CommandStream(options());
      stream.feed(input);
      expect(stream.command, input).toBeUndefined();
      expect(stream.error, input).toBe("INVALID_COMMAND");
      expect(stream.reserve()).toBe(false);
    }
  });

  it("按能力开放命令，未开放能力整行拒绝", () => {
    const readOnly = new CommandStream(options({
      capabilities: ["inspect", "say", "wait", "done"],
    }));
    readOnly.feed('{"op":"click","target":{"ref":"#e12"}}\n');
    expect(readOnly.command).toBeUndefined();
    expect(readOnly.error).toBe("CAPABILITY");

    const allowed = new CommandStream(options({
      capabilities: ["click"],
    }));
    allowed.feed(line({ op: "click", target: { ref: "#e12" } }));
    expect(allowed.command).toEqual({ op: "click", target: { ref: "#e12" } });
  });

  it("所有 target/tab/file 引用必须已经签发，导航必须通过 http(s) 策略", () => {
    const refCases = [
      '{"op":"click","target":{"ref":"#e99"}}\n',
      '{"op":"switchTab","tab":"#t2"}\n',
      '{"op":"upload","target":{"ref":"#e12"},"files":["#f9"]}\n',
    ];
    for (const input of refCases) {
      const stream = new CommandStream(options());
      stream.feed(input);
      expect(stream.error, input).toBe("REFERENCE");
      expect(stream.command).toBeUndefined();
    }

    const ftp = new CommandStream(options({ allowNavigation: () => true }));
    ftp.feed('{"op":"navigate","url":"ftp://allowed.example/file"}\n');
    expect(ftp.error).toBe("INVALID_COMMAND");

    const denied = new CommandStream(options());
    denied.feed('{"op":"navigate","url":"https://denied.example/"}\n');
    expect(denied.error).toBe("NAVIGATION");

    const allowed = new CommandStream(options());
    allowed.feed('{"op":"navigate","url":"https://allowed.example/path"}\n');
    expect(allowed.command).toEqual({
      op: "navigate",
      url: "https://allowed.example/path",
    });
  });

  it("press 仅放行白名单组合，select 仅放行当前选项，文本按 Unicode 码点限长", () => {
    const stream = new CommandStream(options());
    stream.feed('{"op":"press","keys":["Ctrl","v"]}\n');
    expect(stream.command).toEqual({ op: "press", keys: ["Ctrl", "v"] });

    for (const input of [
      '{"op":"press","keys":["F12"]}\n',
      '{"op":"press","keys":["Ctrl","Alt"]}\n',
      '{"op":"press","keys":["a"]}\n',
      '{"op":"press","keys":["Ctrl","Ctrl","a"]}\n',
    ]) {
      const invalid = new CommandStream(options());
      invalid.feed(input);
      expect(invalid.error, input).toBe("INVALID_COMMAND");
    }

    const badSelect = new CommandStream(options());
    badSelect.feed('{"op":"select","target":{"ref":"#e12"},"value":"FR"}\n');
    expect(badSelect.error).toBe("POLICY");

    const goodSelect = new CommandStream(options());
    goodSelect.feed('{"op":"select","target":{"ref":"#e12"},"value":"CN"}\n');
    expect(goodSelect.command).toEqual({
      op: "select",
      target: { ref: "#e12" },
      value: "CN",
    });

    const longType = JSON.stringify({
      op: "type",
      target: { ref: "#e24" },
      mode: "replace",
      text: "字".repeat(1025),
    }) + "\n";
    const tooLong = new CommandStream(options());
    tooLong.feed(longType);
    expect(tooLong.error).toBe("INVALID_COMMAND");

    const emoji = JSON.stringify({
      op: "type",
      target: { ref: "#e24" },
      mode: "append",
      text: "🙂".repeat(1024),
    }) + "\n";
    const exact = new CommandStream(options());
    exact.feed(emoji);
    expect(exact.command).toMatchObject({ op: "type", mode: "append" });

    const oversizedMessage = new CommandStream(options());
    oversizedMessage.feed(JSON.stringify({ op: "say", text: "字".repeat(501) }) + "\n");
    expect(oversizedMessage.error).toBe("INVALID_COMMAND");
  });

  it("单行 8 KiB、整观察 32 KiB 与畸形 JSON fail-closed", () => {
    const longLine = new CommandStream(options());
    longLine.feed(" ".repeat(8 * 1024 + 1));
    expect(longLine.error).toBe("LINE_TOO_LARGE");
    expect(longLine.command).toBeUndefined();

    const total = new CommandStream(options());
    const packet = "\n".repeat(1_024);
    for (let i = 0; i < 33; i += 1) total.feed(packet);
    expect(total.error).toBe("STREAM_TOO_LARGE");
    expect(total.command).toBeUndefined();

    const malformed = new CommandStream(options());
    malformed.feed('{"op":"click"\n');
    expect(malformed.error).toBe("INVALID_JSON");
    expect(malformed.command).toBeUndefined();

    const afterFailure = new CommandStream(options());
    afterFailure.feed("{bad}\n");
    afterFailure.feed('{"op":"done"}\n');
    expect(afterFailure.error).toBe("INVALID_JSON");
    expect(afterFailure.command).toBeUndefined();
  });

  it("支持设计中的定位、鼠标、编辑与浏览器完整命令集", () => {
    const cases: ScreenCommand[] = [
      { op: "inspect", target: { ref: "#e12" } },
      { op: "crop", target: { x: 10, y: 20 } },
      { op: "label", target: { x: 10, y: 20 }, text: "按钮" },
      { op: "circle", target: { ref: "#e12" } },
      { op: "clear" },
      { op: "say", text: "需要确认" },
      { op: "wait", ms: 180 },
      { op: "done", summary: "完成" },
      { op: "move", target: { x: 1, y: 2 } },
      { op: "hover", target: { ref: "#e12" } },
      { op: "double", target: { ref: "#e12" } },
      { op: "right", target: { ref: "#e12" } },
      { op: "drag", from: { ref: "#e12" }, to: { x: 40, y: 50 } },
      { op: "back" },
      { op: "forward" },
      { op: "switchTab", tab: "#t1" },
      { op: "upload", target: { ref: "#e12" }, files: ["#f1", "#f2"] },
      { op: "download", target: { ref: "#e12" } },
    ];
    for (const command of cases) {
      const stream = new CommandStream(options());
      stream.feed(line(command));
      expect(stream.command, JSON.stringify(command)).toEqual(command);
    }
  });
});
