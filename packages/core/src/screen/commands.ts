import { z } from "zod";
import { Slot, type SlotPhase } from "./lease.js";

const MAX_LINE_BYTES = 8 * 1024;
const MAX_STREAM_BYTES = 32 * 1024;
const MAX_TEXT_CODEPOINTS = 1_024;
const utf8 = new TextEncoder();

function codepointLength(value: string): number {
  return Array.from(value).length;
}

function boundedText(max: number, min = 0) {
  return z.string().refine(
    (value) => codepointLength(value) >= min && codepointLength(value) <= max,
    `文本超出 ${min}..${max} 个 Unicode 码点`,
  );
}

export const ScreenRefSchema = z
  .string()
  .regex(/^#[A-Za-z0-9_-]{1,64}$/, "短引用格式非法");

const PointSchema = z
  .object({
    x: z.number().int().min(0).max(32_767),
    y: z.number().int().min(0).max(32_767),
  })
  .strict();

const RefTargetSchema = z.object({ ref: ScreenRefSchema }).strict();
export const ScreenTargetSchema = z.union([RefTargetSchema, PointSchema]);
export type ScreenTarget = z.infer<typeof ScreenTargetSchema>;

const ModifierKeys = ["Ctrl", "Alt", "Shift", "Meta"] as const;
const NamedKeys = [
  "Enter",
  "Escape",
  "Tab",
  "Backspace",
  "Delete",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Space",
] as const;
const ShortcutLetterKeys = ["a", "c", "v", "x", "z"] as const;

const PressKeySchema = z.enum([...ModifierKeys, ...NamedKeys, ...ShortcutLetterKeys]);

const ClickLike = <const Op extends "move" | "hover" | "click" | "double" | "right">(op: Op) =>
  z.object({ op: z.literal(op), target: ScreenTargetSchema }).strict();

const commandObjects = [
  z.object({ op: z.literal("inspect"), target: ScreenTargetSchema }).strict(),
  z.object({ op: z.literal("crop"), target: ScreenTargetSchema }).strict(),
  z.object({
    op: z.literal("label"),
    target: ScreenTargetSchema,
    text: boundedText(120, 1),
  }).strict(),
  z.object({ op: z.literal("circle"), target: ScreenTargetSchema }).strict(),
  z.object({ op: z.literal("clear") }).strict(),
  z.object({ op: z.literal("say"), text: boundedText(500, 1) }).strict(),
  z.object({ op: z.literal("wait"), ms: z.number().int().min(1).max(1_500) }).strict(),
  z.object({ op: z.literal("done"), summary: boundedText(500).optional() }).strict(),
  ClickLike("move"),
  ClickLike("hover"),
  ClickLike("click"),
  ClickLike("double"),
  ClickLike("right"),
  z.object({
    op: z.literal("drag"),
    from: ScreenTargetSchema,
    to: ScreenTargetSchema,
  }).strict(),
  z.object({
    op: z.literal("scroll"),
    target: ScreenTargetSchema,
    dx: z.number().int().min(-5).max(5),
    dy: z.number().int().min(-5).max(5),
  }).strict(),
  z.object({
    op: z.literal("type"),
    target: ScreenTargetSchema,
    mode: z.enum(["append", "replace"]),
    text: boundedText(MAX_TEXT_CODEPOINTS, 1),
  }).strict(),
  z.object({
    op: z.literal("press"),
    target: ScreenTargetSchema.optional(),
    keys: z.array(PressKeySchema).min(1).max(4),
  }).strict(),
  z.object({
    op: z.literal("select"),
    target: ScreenTargetSchema,
    value: boundedText(200, 1),
  }).strict(),
  z.object({
    op: z.literal("navigate"),
    url: z
      .string()
      .min(1)
      .max(2_048)
      .url()
      .refine((value) => /^https?:\/\//i.test(value), "只允许 http(s)"),
  }).strict(),
  z.object({ op: z.literal("back") }).strict(),
  z.object({ op: z.literal("forward") }).strict(),
  z.object({ op: z.literal("switchTab"), tab: ScreenRefSchema }).strict(),
  z.object({
    op: z.literal("upload"),
    target: ScreenTargetSchema,
    files: z.array(ScreenRefSchema).min(1).max(10),
  }).strict(),
  z.object({ op: z.literal("download"), target: ScreenTargetSchema }).strict(),
] satisfies [
  z.ZodDiscriminatedUnionOption<"op">,
  ...z.ZodDiscriminatedUnionOption<"op">[],
];

export const ScreenCommandSchema = z.discriminatedUnion("op", commandObjects);
export type ScreenCommand = z.infer<typeof ScreenCommandSchema>;
export type ScreenOperation = ScreenCommand["op"];

export const READ_ONLY_SCREEN_OPERATIONS: readonly ScreenOperation[] = [
  "inspect",
  "crop",
  "label",
  "circle",
  "clear",
  "say",
  "wait",
  "done",
];

export type CommandStreamError =
  | "LINE_TOO_LARGE"
  | "STREAM_TOO_LARGE"
  | "INVALID_JSON"
  | "INVALID_COMMAND"
  | "CAPABILITY"
  | "REFERENCE"
  | "NAVIGATION"
  | "POLICY";

export interface CommandStreamOptions {
  /** 当前后端实际开放的能力；缺省只读，写操作必须显式开启。 */
  capabilities?: readonly ScreenOperation[];
  /** 已签发的标签/元素/文件短引用集合。 */
  refs?: Iterable<string>;
  /** 真实页面策略判定；缺省全部拒绝导航。 */
  allowNavigation?: (url: string) => boolean;
  /** 当前 select 的真实、已核实选项值；缺省拒绝 select。 */
  selectOptions?: readonly string[];
}

function commandRefs(command: ScreenCommand): string[] {
  const refs: string[] = [];
  const target = (value: z.infer<typeof ScreenTargetSchema> | undefined): void => {
    if (value && "ref" in value) refs.push(value.ref);
  };
  switch (command.op) {
    case "inspect":
    case "crop":
    case "label":
    case "circle":
    case "move":
    case "hover":
    case "click":
    case "double":
    case "right":
    case "scroll":
    case "type":
    case "select":
    case "download":
      target(command.target);
      break;
    case "drag":
      target(command.from);
      target(command.to);
      break;
    case "press":
      target(command.target);
      break;
    case "switchTab":
      refs.push(command.tab);
      break;
    case "upload":
      target(command.target);
      refs.push(...command.files);
      break;
    default:
      break;
  }
  return refs;
}

function validPressCombination(keys: readonly string[]): boolean {
  const modifiers = keys.filter((key) => (ModifierKeys as readonly string[]).includes(key));
  const normal = keys.filter((key) => !(ModifierKeys as readonly string[]).includes(key));
  if (new Set(modifiers).size !== modifiers.length || normal.length !== 1) return false;
  if ((ShortcutLetterKeys as readonly string[]).includes(normal[0]!)) {
    return modifiers.includes("Ctrl") || modifiers.includes("Meta");
  }
  return true;
}

function validateParsed(
  command: ScreenCommand,
  capabilities: ReadonlySet<ScreenOperation>,
  refs: ReadonlySet<string>,
  options: CommandStreamOptions,
): CommandStreamError | null {
  if (!capabilities.has(command.op)) return "CAPABILITY";
  if (command.op === "scroll" && command.dx === 0 && command.dy === 0) return "INVALID_COMMAND";
  if (command.op === "press" && !validPressCombination(command.keys)) return "INVALID_COMMAND";
  if (commandRefs(command).some((ref) => !refs.has(ref))) return "REFERENCE";
  if (command.op === "navigate") {
    let protocol = "";
    try {
      protocol = new URL(command.url).protocol;
    } catch {
      return "INVALID_COMMAND";
    }
    if (protocol !== "http:" && protocol !== "https:") return "INVALID_COMMAND";
    if (!(options.allowNavigation?.(command.url) ?? false)) return "NAVIGATION";
  }
  if (command.op === "select") {
    if (!options.selectOptions?.includes(command.value)) return "POLICY";
  }
  return null;
}

export interface CommandStreamView {
  readonly command: ScreenCommand | undefined;
  readonly error: CommandStreamError | null;
  readonly phase: SlotPhase;
  readonly bytesRead: number;
  feed(delta: string): void;
  close(): void;
  reserve(): boolean;
  spend(): boolean;
  cancel(): void;
}

/** 每个观察独享一份的严格 JSONL 命令流：首个完整合法动作立即冻结。 */
export class CommandStream implements CommandStreamView {
  private readonly slot = new Slot();
  private readonly capabilities: ReadonlySet<ScreenOperation>;
  private readonly refs: ReadonlySet<string>;
  private pending = "";
  private accepted: ScreenCommand | undefined;
  private stopped = false;
  private _error: CommandStreamError | null = null;
  private consumedBytes = 0;

  constructor(private readonly options: CommandStreamOptions = {}) {
    this.capabilities = new Set(options.capabilities ?? READ_ONLY_SCREEN_OPERATIONS);
    this.refs = new Set(options.refs ?? []);
  }

  get command(): ScreenCommand | undefined {
    return this.accepted;
  }

  get error(): CommandStreamError | null {
    return this._error;
  }

  get phase(): SlotPhase {
    return this.slot.phase;
  }

  get bytesRead(): number {
    return this.consumedBytes;
  }

  feed(delta: string): void {
    if (this.stopped || typeof delta !== "string" || delta.length === 0) return;
    const deltaBytes = utf8.encode(delta).byteLength;
    if (this.consumedBytes + deltaBytes > MAX_STREAM_BYTES) {
      this.fail("STREAM_TOO_LARGE");
      return;
    }
    this.consumedBytes += deltaBytes;

    let start = 0;
    while (start <= delta.length) {
      const newline = delta.indexOf("\n", start);
      if (newline < 0) break;
      const segment = this.pending + delta.slice(start, newline);
      this.pending = "";
      const line = segment.endsWith("\r") ? segment.slice(0, -1) : segment;
      if (utf8.encode(line).byteLength > MAX_LINE_BYTES) {
        this.fail("LINE_TOO_LARGE");
        return;
      }
      this.consumeLine(line);
      if (this.stopped) return;
      start = newline + 1;
    }
    if (start < delta.length) this.pending += delta.slice(start);
    if (utf8.encode(this.pending).byteLength > MAX_LINE_BYTES) {
      this.fail("LINE_TOO_LARGE");
    }
  }

  close(): void {
    this.pending = "";
    this.stopped = true;
  }

  reserve(): boolean {
    return this.accepted !== undefined && this.slot.reserve();
  }

  spend(): boolean {
    return this.accepted !== undefined && this.slot.spend();
  }

  cancel(): void {
    this.slot.cancel();
    this.accepted = undefined;
    this.pending = "";
    this.stopped = true;
  }

  private consumeLine(line: string): void {
    if (!line.trim()) return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      this.fail("INVALID_JSON");
      return;
    }
    const parsed = ScreenCommandSchema.safeParse(raw);
    if (!parsed.success) {
      this.fail("INVALID_COMMAND");
      return;
    }
    const policyError = validateParsed(parsed.data, this.capabilities, this.refs, this.options);
    if (policyError) {
      this.fail(policyError);
      return;
    }
    this.accepted = parsed.data;
    this.pending = "";
    this.stopped = true;
  }

  private fail(code: CommandStreamError): void {
    this._error = code;
    this.pending = "";
    this.stopped = true;
  }
}
