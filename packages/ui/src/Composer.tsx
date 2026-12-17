/**
 * 输入区（Composer）：多行输入 + Build/权限/模型/附件 chip + 模型菜单 + 推理等级 +
 * 单按钮「发送 ↔ 中断」状态机（运行中且输入为空 = 中断，运行中且输入非空 = 转向发送）。
 *
 * 纯展示 + 回调注入：所有业务动作（发送/转向/权限保存/模型切换）由 App 提供；
 * 组件的菜单开合是本地 UI 状态，不进入会话数据。
 */
import * as React from "react";
import { BRAND } from "./theme.js";
import { Icon } from "./Icon.js";
/** 非图片附件的类型徽标：DOCX / XLSX / PPTX / PDF / MD…（没有对应图标时比一个通用文件图标可读）。 */
function attachmentExt(name: string): string {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase() : "FILE";
  return ext.slice(0, 4);
}
import type { AgentSummary, PermissionsState, ProviderStatus, WorkspaceRecord } from "./types.js";
import type { ModelGroup } from "./modelGroups.js";
import { formatContextWindow, shortModelName, supportsImageInput } from "./modelGroups.js";
import { usePopover } from "./popover.js";
import { useLoopsoarApi } from "./useLoopsoarApi.js";
import { useT, getLanguage, t } from "./i18n.js";
import Popover from "./AnchoredPopover.js";
import QuoteChips, { type QuoteChipItem } from "./QuoteChips.js";
import ExecutorGroup from "./ExecutorGroup.js";
import ModelMenu from "./ModelMenu.js";
import { buildQuoteText } from "./quoteSelection.js";
import { useComposerFileDrop } from "./composerDrop.js";
import { applyPermissionMode, PERMISSION_MODE_META } from "loopsoar-contracts/schemas";

export interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  /** 发送；可传合成文本（附件标记 + 正文），缺省读输入框。 */
  onSend: (text?: string) => void;
  onStop: () => void;
  busy: boolean;
  /** 当前轮是否在进行浏览器操作：运行控制条（暂停/终止）仅在此期间显示。 */
  browserActive?: boolean;
  canSend: boolean;
  mode: "build" | "plan";
  onToggleMode: () => void;
  compactUi: boolean;
  squeezeRatio: number;
  boxRef: React.RefObject<HTMLDivElement | null>;
  measureRef: React.RefObject<HTMLDivElement | null>;
  provider: ProviderStatus | null;
  permSummary: PermissionsState | null;
  onPermissionChange: (next: PermissionsState) => void;
  onOpenSettings: (section?: string) => void;
  modelMenuOpen: boolean;
  onOpenModelMenu: () => void;
  onCloseModelMenu: () => void;
  /** 跨供应商模型清单（按供应商分组）；null = 加载中。 */
  modelGroups: ModelGroup[] | null;
  onChooseModel: (modelId: string, providerId: string) => void;
  /** 可用智能体（内置 + 外部 CLI）：模型菜单里作为「执行者」分组与供应商并列。 */
  agents?: AgentSummary[];
  /** 切换执行者（写默认智能体 + 插入交接提示）。 */
  onChooseAgent?: (agentId: string) => void;
  /** 选了某个外部 CLI 的模型：同时切执行者 + 记住该 CLI 的模型。 */
  onChooseAgentModel?: (agentId: string, modelId: string) => void;
  /** 菜单里接入新 CLI 后刷新智能体列表（否则新条目要重开菜单才出现）。 */
  onCliConnected?: () => void;
  effortOptions: string[];
  reasoningEffort: string;
  onReasoningEffortChange: (value: string) => void;
  effortLabel: (value: string) => string;
  permissionLabel: (state: PermissionsState) => string;
  onPickAttachment: () => void;
  /**
   * 选中即引用：消息区点了「引用」后由 App 递过来的引用块。
   * id 变化代表一次新请求（同一段话连点两次也要能再引用一次）。
   * role 决定胶囊上标「引用自你的提问」还是「引用自回复」。
   */
  quoteInsert?: { id: number; text: string; role?: "user" | "assistant" } | null;
  /** 会话级「浏览器控制」开关：关闭（默认）时 browser_* 工具对模型不可见。 */
  browserControl: boolean;
  /** 切换「浏览器控制」（App 落库到会话；草稿态先记待落库标志）。 */
  onToggleBrowserControl: () => void;
  /** 斜杠命令执行入口（App 负责 /new /clear /stop /settings /compact /help 的实际动作）。 */
  onCommand?: (command: string) => void;
  /** 扩展贡献命令：选中后把 prompt 填进输入框（不直接发送、不执行扩展代码）。 */
  onExtensionCommand?: (prompt: string) => void;
  /** 组件内异步操作（粘贴图片/选文件/命令）的提示出口；缺省则静默。 */
  onNotice?: (text: string) => void;
  /** 工作区选择（输入框下方可展开按钮）：已有工作区 + 添加工作区。 */
  workspaces?: WorkspaceRecord[];
  activeWorkspaceId?: string | null;
  onSelectWorkspace?: (workspaceId: string) => void;
  onAddWorkspace?: () => void;
}

/** 权限模式的展示顺序与 i18n key（元信息文案在契约层单一产地）。 */
const PERMISSION_MODES_UI = PERMISSION_MODE_META.map((item) => ({
  mode: item.mode,
  labelKey: `composer.permMode.${item.mode}.label`,
  descKey: `composer.permMode.${item.mode}.desc`,
})) as Array<{ mode: (typeof PERMISSION_MODE_META)[number]["mode"]; labelKey: string; descKey: string }>;

interface SlashCommand {
  cmd: string;
  descKey?: string;
  description?: string;
  prompt?: string;
  extensionId?: string;
}

/** 本地斜杠命令清单：解析在 Composer，执行交 onCommand（App 接线）。 */
const SLASH_COMMANDS: SlashCommand[] = [
  { cmd: "/new", descKey: "composer.command.new.desc" },
  { cmd: "/clear", descKey: "composer.command.clear.desc" },
  { cmd: "/stop", descKey: "composer.command.stop.desc" },
  { cmd: "/settings", descKey: "composer.command.settings.desc" },
  { cmd: "/compact", descKey: "composer.command.compact.desc" },
  { cmd: "/help", descKey: "composer.command.help.desc" },
];

/** File → base64（去掉 dataURL 前缀，只留纯 base64 给 fs.saveImage）。 */
function readFileAsBase64(file: File): Promise<string> {
  const readFailed = (): Error => new Error(t(getLanguage(), "composer.imageReadFailed"));
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      if (comma < 0) {
        reject(readFailed());
        return;
      }
      resolve(result.slice(comma + 1));
    };
    reader.onerror = () => reject(reader.error ?? readFailed());
    reader.readAsDataURL(file);
  });
}

function Composer({
  value,
  onChange,
  onSend,
  onStop,
  busy,
  browserActive = false,
  canSend,
  mode,
  onToggleMode,
  compactUi,
  squeezeRatio,
  boxRef,
  measureRef,
  provider,
  permSummary,
  onPermissionChange,
  onOpenSettings,
  modelMenuOpen,
  onOpenModelMenu,
  onCloseModelMenu,
  modelGroups,
  onChooseModel,
  agents = [],
  onChooseAgent,
  onChooseAgentModel,
  onCliConnected,
  effortOptions,
  reasoningEffort,
  onReasoningEffortChange,
  effortLabel,
  permissionLabel,
  onPickAttachment,
  quoteInsert,
  browserControl,
  onToggleBrowserControl,
  onCommand,
  onExtensionCommand,
  onNotice,
  workspaces = [],
  activeWorkspaceId = null,
  onSelectWorkspace,
  onAddWorkspace,
}: ComposerProps): React.ReactElement {
  // 输入区左下角「+」菜单 / 权限菜单 / 模型菜单互斥：同一时刻只开一个。
  const [openMenu, setOpenMenu] = React.useState<"plus" | "perm" | "model" | null>(null);
  const permAnchorRef = React.useRef<HTMLSpanElement | null>(null);
  const modelAnchorRef = React.useRef<HTMLSpanElement | null>(null);
  const plusAnchorRef = React.useRef<HTMLSpanElement | null>(null);
  const sendAnchorRef = React.useRef<HTMLButtonElement | null>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const api = useLoopsoarApi();
  const tr = useT();
  /** 斜杠命令面板：当前选中项 + 是否被 Esc 手动关闭（继续输入会重新展开）。 */
  const [commandIndex, setCommandIndex] = React.useState(0);
  const [commandDismissed, setCommandDismissed] = React.useState(false);
  /** 运行控制条：暂停态 + 「暂停期间是否有改动」表单（复位条件：busy=false / 重新发送）。 */
  const [paused, setPaused] = React.useState(false);
  const [pauseBusy, setPauseBusy] = React.useState(false);
  const [resumeDraft, setResumeDraft] = React.useState("");

  // 流结束（正常完成/停止/出错）后控制条必须收起，避免「已暂停」挂在空会话上。
  React.useEffect(() => {
    if (!busy) {
      setPaused(false);
      setResumeDraft("");
    }
  }, [busy]);
  /** 扩展贡献的提示词命令：只填输入框，用户可改；启停扩展后自动刷新。 */
  const [extensionCommands, setExtensionCommands] = React.useState<SlashCommand[]>([]);

  React.useEffect(() => {
    let alive = true;
    const load = (): void => {
      if (!api?.extensions?.list) return;
      void api.extensions
        .list()
        .then((result) => {
          if (!alive) return;
          const commands = result.extensions
            .filter((extension) => extension.enabled)
            .flatMap((extension) =>
              (extension.manifest.contributes?.commands ?? [])
                .filter((command) => command.prompt.trim())
                .map((command) => ({
                  cmd: `/${extension.manifest.id}.${command.id}`,
                  description: `${command.title} · ${extension.manifest.name}`,
                  prompt: command.prompt,
                  extensionId: extension.manifest.id,
                })),
            );
          setExtensionCommands(commands);
        })
        .catch(() => {
          if (alive) setExtensionCommands([]);
        });
    };
    load();
    let off: (() => void) | undefined;
    try {
      off = api?.on("extensions:updated", load);
    } catch {
      off = undefined;
    }
    return () => {
      alive = false;
      off?.();
    };
  }, [api]);

  // 斜杠命令：仅当输入以 / 开头且尚未出现空格/换行时展开（/new、/settings 等）
  const slashActive = value.startsWith("/") && !/[\s\n]/.test(value);
  const commandQuery = slashActive ? value.slice(1).toLowerCase() : "";
  const allCommands = React.useMemo(
    () => [...SLASH_COMMANDS, ...extensionCommands],
    [extensionCommands],
  );
  const commandItems =
    slashActive && !commandDismissed
      ? allCommands.filter((command) => command.cmd.slice(1).startsWith(commandQuery))
      : [];
  const commandOpen = slashActive && !commandDismissed;
  const activeCommandIndex = commandItems.length === 0 ? 0 : Math.min(commandIndex, commandItems.length - 1);

  usePopover("composer-command", commandOpen, (next) => {
    if (!next) setCommandDismissed(true);
  });

  /** 面板提示出口（App 的 toast）；未接线则静默。 */
  const notify = (text: string): void => {
    onNotice?.(text);
  };

  /** 在光标处插入文本；必要时补换行，插入后恢复焦点与光标。 */
  const insertText = (text: string): void => {
    const el = textareaRef.current;
    const current = el?.value ?? value;
    const start = el?.selectionStart ?? current.length;
    const end = el?.selectionEnd ?? current.length;
    const before = current.slice(0, start);
    const after = current.slice(end);
    const prefix = before.length > 0 && !before.endsWith("\n") ? "\n" : "";
    const snippet = `${prefix}${text}`;
    onChange(`${before}${snippet}${after}`);
    window.requestAnimationFrame(() => {
      el?.focus();
      const position = before.length + snippet.length;
      el?.setSelectionRange(position, position);
    });
  };

  /**
   * 选中即引用：引用块以「胶囊」形式停在输入框上方（不进 textarea 正文）。
   *
   * 为什么不直接 insertText 到光标处：那样引用和用户自己打的字长得一模一样，
   * 用户看不到任何反馈（原始诉求就是「引用后输入框无反馈」），而且想删只能手工选中文本。
   * 现在：胶囊可单独删除，发送时才序列化成 Markdown 引用块。
   * 依赖只看 id：同一段话连点两次 = 两条独立引用。
   */
  const [quotes, setQuotes] = React.useState<QuoteChipItem[]>([]);
  /** 刚收到引用时让输入框闪一下强调色边框，把「已经进来了」这个事实说清楚。 */
  const [quoteFlash, setQuoteFlash] = React.useState(false);
  const lastQuoteIdRef = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (!quoteInsert || lastQuoteIdRef.current === quoteInsert.id) return;
    lastQuoteIdRef.current = quoteInsert.id;
    setQuotes((prev) => [...prev, { id: quoteInsert.id, text: quoteInsert.text, role: quoteInsert.role ?? "assistant" }]);
    setQuoteFlash(true);
    textareaRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteInsert?.id]);
  React.useEffect(() => {
    if (!quoteFlash) return;
    const timer = window.setTimeout(() => setQuoteFlash(false), 700);
    return () => window.clearTimeout(timer);
  }, [quoteFlash]);

  /**
   * 输入框附件：拖入/粘贴/选择后成为 chips（不再往输入框塞路径文本），
   * 发送时才序列化成附件标记（主进程据此读取图片像素 / 文档路径）。
   */
  const [attachments, setAttachments] = React.useState<
    { path: string; name: string; kind: "image" | "file"; dataUrl?: string }[]
  >([]);
  const removeAttachment = (path: string): void => {
    setAttachments((prev) => prev.filter((item) => item.path !== path));
  };
  // 拖放：高亮 + 兜底提示（preload 正常时 markHandled 取消提示，逻辑见 composerDrop.ts）。
  const fileDrop = useComposerFileDrop({ onUnavailable: () => notify(tr("composer.dropUnavailable")) });
  const addAttachments = (paths: string[]): void => {
    const cleaned = paths.map((value) => value.trim()).filter(Boolean);
    if (cleaned.length === 0) return;
    const known = new Set(attachments.map((item) => item.path));
    const fresh = cleaned.filter((path) => !known.has(path));
    // 重复添加（同一次拖放先后走了 preload 与 onDrop）：不重复弹提示，也不重复进 chip。
    if (fresh.length === 0) {
      fileDrop.markHandled();
      return;
    }
    fileDrop.markHandled();
    setAttachments((prev) => {
      const seen = new Set(prev.map((item) => item.path));
      const next = [...prev];
      for (const path of fresh) {
        if (seen.has(path)) continue;
        seen.add(path);
        next.push({
          path,
          name: path.split(/[\\/]/).pop() || path,
          kind: /\.(png|jpe?g|webp|gif)$/i.test(path) ? "image" : "file",
        });
      }
      return next;
    });
    for (const path of fresh) {
      if (!/\.(png|jpe?g|webp|gif)$/i.test(path)) continue;
      void api?.fs
        .readImage({ path })
        .then((result) => {
          if (result?.ok && result.dataUrl) {
            setAttachments((prev) => prev.map((item) => (item.path === path ? { ...item, dataUrl: result.dataUrl } : item)));
          }
        })
        .catch(() => undefined);
    }
    notify(tr("composer.attachmentsAdded", { count: fresh.length }));
  };
  const addAttachmentsRef = React.useRef(addAttachments);
  addAttachmentsRef.current = addAttachments;
  React.useEffect(() => {
    // preload 用 webUtils 解析真实路径后 postMessage（File.path 在 Electron 32+ 已移除）。
    const onFiles = (event: MessageEvent): void => {
      const data = event.data as { type?: unknown; paths?: unknown } | null;
      if (!data || data.type !== "loopsoar:composer-files" || !Array.isArray(data.paths)) return;
      addAttachmentsRef.current(data.paths.filter((value): value is string => typeof value === "string"));
    };
    window.addEventListener("message", onFiles);
    return () => window.removeEventListener("message", onFiles);
  }, []);

  /** 剪贴板图片：File → base64 → fs.saveImage（主进程限 6MB/图片白名单）→ 加入附件 chips。 */
  const savePastedImages = async (files: File[]): Promise<void> => {
    if (!api?.fs?.saveImage) {
      notify(tr("composer.imageUnavailable"));
      return;
    }
    const errors: string[] = [];
    const savedPaths: string[] = [];
    for (const file of files) {
      try {
        const dataBase64 = await readFileAsBase64(file);
        const result = await api.fs.saveImage({
          dataBase64,
          mime: file.type || "image/png",
          ...(file.name ? { name: file.name } : {}),
        });
        if (result.ok && result.path) {
          savedPaths.push(result.path);
        } else {
          errors.push(result.error ?? "unknown error");
        }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }
    if (savedPaths.length > 0) addAttachments(savedPaths);
    if (errors.length > 0) notify(tr("composer.imageFailed", { error: errors[0] }));
  };

  /** 粘贴：只接管剪贴板里的图片（普通文本/文件保持默认粘贴行为）。 */
  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    const items = event.clipboardData?.items;
    if (!items || items.length === 0) return;
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    if (files.length === 0) return;
    // 剪贴板可能同时带文字与图片（从网页/文档复制图文）：两者都要保留。
    // 旧实现 preventDefault 后只保存图片，文字被静默丢掉。
    const text = event.clipboardData?.getData("text/plain") ?? "";
    event.preventDefault();
    if (text.trim()) insertText(text);
    void savePastedImages(files);
  };

  /** Ctrl+U：用主进程文件选择框取路径，插入为附件引用（@ 不再作为快捷键，避免打不出字）。 */
  const pickFileReference = async (): Promise<void> => {
    if (!api?.dialog?.pickPath) {
      notify(tr("composer.fileUnavailable"));
      return;
    }
    try {
      const result = await api.dialog.pickPath({ kind: "file", title: tr("composer.pickFile") });
      if (result.canceled || !result.path) return;
      addAttachments([result.path]);
    } catch {
      notify(tr("composer.fileUnavailable"));
    }
  };

  /** 执行斜杠命令：已知命令交 onCommand；未知/未接线给出提示（不静默吞掉）。 */
  const runCommand = (command: string): void => {
    onChange("");
    setCommandDismissed(true);
    setCommandIndex(0);
    const selected = allCommands.find((item) => item.cmd === command);
    if (!selected) {
      notify(tr("composer.unknownCommand", { cmd: command }));
      return;
    }
    if (selected.prompt !== undefined) {
      if (!onExtensionCommand) {
        notify(tr("composer.commandUnwired", { cmd: command }));
        return;
      }
      onExtensionCommand(selected.prompt);
      return;
    }
    if (!onCommand) {
      notify(tr("composer.commandUnwired", { cmd: command }));
      return;
    }
    onCommand(command);
  };

  /** 输入变化统一入口：重置命令面板状态（Esc 关闭后继续输入会重新展开）。 */
  const handleValueChange = (next: string): void => {
    onChange(next);
    setCommandDismissed(false);
    setCommandIndex(0);
  };

  const handleTextareaKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    // 中文输入法：isComposing 覆盖绝大多数情况；部分 IME（微软拼音）在「回车选词」时会补发
    // 一次 isComposing=false 的 Enter keydown，keyCode 229 是这类合成键的通用判据。
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const key = event.key;

    if (commandOpen) {
      if (key === "ArrowDown") {
        event.preventDefault();
        if (commandItems.length > 0) setCommandIndex((activeCommandIndex + 1) % commandItems.length);
        return;
      }
      if (key === "ArrowUp") {
        event.preventDefault();
        if (commandItems.length > 0) setCommandIndex((activeCommandIndex - 1 + commandItems.length) % commandItems.length);
        return;
      }
      if (key === "Escape") {
        event.preventDefault();
        setCommandDismissed(true);
        return;
      }
      if (key === "Tab") {
        event.preventDefault();
        const chosen = commandItems[activeCommandIndex];
        if (chosen) handleValueChange(`${chosen.cmd} `);
        return;
      }
      if (key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        const chosen = commandItems[activeCommandIndex];
        if (chosen) {
          runCommand(chosen.cmd);
          return;
        }
        if (commandQuery.trim() !== "") {
          runCommand(`/${commandQuery.trim()}`);
          return;
        }
        // 只输入了 "/"：按普通消息处理
        setCommandDismissed(true);
      }
    }

    // 注意：不要把可打印字符 @ 注册成快捷键——那会让邮箱/提及/命令行参数全部打不出来
    // （用户可感知：按 @ 就弹系统文件框，取消后 @ 也没上屏）。取文件只保留 Ctrl+U 与「+」菜单。
    if ((key === "u" || key === "U") && (event.ctrlKey || event.metaKey) && !event.altKey) {
      event.preventDefault();
      void pickFileReference();
      return;
    }
    if (key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      requestSend();
    }
  };

  /**
   * 发送入口（Enter 与发送按钮共用）：运行中直接 onSend（App 走 steer 注入，不打断生成）。
   * 「运行中且输入为空」的中断动作由主按钮状态机单独处理（onStop，不经此函数）。
   */
  /**
   * 模型胶囊该显示什么。
   *
   * 关键：外部 CLI 执行时，真正跑的是**它自己**的模型，不是供应商里那一行。
   * 以前这里恒显示 provider.model，于是切到 OpenCode 之后胶囊纹丝不动 ——
   * 用户看到的「模型没变」其实是「显示的东西跟实际执行者无关」。
   */
  const activeAgent = agents.find((agent) => agent.isDefault) ?? null;
  const chipModelLabel = activeAgent?.cliKind
    ? // 只显示模型名：这一格是「用什么模型」，执行者已经在菜单/状态栏里说过了（用户要求）。
      shortModelName(activeAgent.cliModel) || tr("composer.executorDefaultModel")
    : provider?.configured
      ? (provider.model ?? "")
      : tr("composer.modelUnconfigured");

  const requestSend = (): void => {
    // 顺序：引用块 → 附件标记 → 用户正文。引用在前，模型读到的就是「先看引用、再看问题」；
    // 只有引用/附件、没有文字时也允许发送（用户可能就是想「就这段你怎么看」）。
    const composed = [
      ...quotes.map((item) =>
        buildQuoteText(item, {
          fromUser: tr("chat.quoteFromUser"),
          fromAssistant: tr("chat.quoteFromAssistant"),
        }).trimEnd(),
      ),
      ...attachments.map((item) => tr("composer.insertAttachment", { path: item.path })),
      value.trim(),
    ]
      .filter(Boolean)
      .join("\n\n");
    if (!composed) return;
    onSend(composed);
    setAttachments([]);
    setQuotes([]);
  };
  // 主按钮三态：运行中+空输入 = 中断（不禁用）；运行中+有输入 = 转向发送；
  // 非运行中 = 普通发送（无可发送内容时禁用）。
  const interruptMode = busy && value.trim() === "";
  const sendDisabled = !busy && !canSend && attachments.length === 0 && quotes.length === 0;
  usePopover("composer-perm", openMenu === "perm", (next) => {
    if (!next) setOpenMenu(null);
  });
  usePopover("composer-model", modelMenuOpen, (next) => {
    if (!next) onCloseModelMenu();
  });
  const [workspaceOpen, setWorkspaceOpen] = React.useState(false);
  const workspaceAnchorRef = React.useRef<HTMLSpanElement | null>(null);
  usePopover("composer-workspace", workspaceOpen, (next) => {
    if (!next) setWorkspaceOpen(false);
  });
  const activeWorkspaceName =
    workspaces.find((workspace) => workspace.id === activeWorkspaceId)?.name ?? tr("chat.workspaceFallback");

  usePopover("composer-plus", openMenu === "plus", (next) => {
    if (!next) setOpenMenu(null);
  });
  /** 左下角「+」：圆形框格（附件 + 会话级「浏览器控制」开关）；后续新增项统一收进这里。 */
  const openPlusMenu = (): void => {
    onCloseModelMenu();
    setOpenMenu((prev) => (prev === "plus" ? null : "plus"));
  };
  const openPermissionMenu = (): void => {
    if (!permSummary) return;
    onCloseModelMenu();
    setOpenMenu((prev) => (prev === "perm" ? null : "perm"));
  };
  const openModelMenuSafely = (): void => {
    setOpenMenu(null);
    onOpenModelMenu();
  };
  /** 顶部权限 chip 只切四档模式；细粒度类别仅保留在设置页（自定义）。 */
  const adjustPermissionMode = (mode: (typeof PERMISSION_MODES_UI)[number]["mode"]): void => {
    if (!permSummary) return;
    onPermissionChange({
      ...permSummary,
      permissions: applyPermissionMode(permSummary.permissions, mode),
    });
  };

  /** 暂停：只在下一次工具边界生效；返回 false（流已结束）时不进入暂停态。 */
  const requestPause = async (): Promise<void> => {
    if (!api || pauseBusy) return;
    setPauseBusy(true);
    try {
      const result = await api.chat.pause({});
      if (result.paused) setPaused(true);
      else onNotice?.(result.error ?? tr("composer.pauseUnavailable"));
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : String(err));
    } finally {
      setPauseBusy(false);
    }
  };

  /** 恢复：无改动 → 直接放行；有改动 → 先 steer 再放行（注入下一轮）。 */
  const requestResume = async (change?: string): Promise<void> => {
    if (!api || pauseBusy) return;
    const text = change?.trim();
    setPauseBusy(true);
    try {
      const result = await api.chat.resume(text ? { change: text } : {});
      if (result.resumed) {
        setPaused(false);
        setResumeDraft("");
        onNotice?.(text ? tr("composer.resumeChanged") : tr("composer.resumePlain"));
      } else {
        onNotice?.(result.error ?? tr("composer.resumeUnavailable"));
      }
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : String(err));
    } finally {
      setPauseBusy(false);
    }
  };

  return (
    <div
      style={fileDrop.dragActive ? { ...styles.composer, ...styles.composerDragActive } : styles.composer}
      data-composer-dropzone="true"
      {...fileDrop.dropProps}
    >
      {busy && browserActive ? (
        <div style={styles.runBar} data-testid="composer-run-bar">
          <div style={styles.runBarHead}>
            <span style={{ ...styles.runDot, ...(paused ? styles.runDotPaused : {}) }} aria-hidden />
            <span style={styles.runLabel}>
              {paused ? tr("composer.paused") : tr("composer.running")}
            </span>
            <span style={styles.runHint}>
              {paused ? tr("composer.pausedHint") : tr("composer.runningHint")}
            </span>
            <span style={{ flex: 1 }} />
            {paused ? (
              <button
                type="button"
                className="run-action run-action-primary"
                style={styles.runActionPrimary}
                disabled={pauseBusy}
                onClick={() => void requestResume()}
              >
                {tr("composer.noChanges")}
              </button>
            ) : (
              <button
                type="button"
                className="run-action"
                style={styles.runAction}
                disabled={pauseBusy}
                onClick={() => void requestPause()}
              >
                {tr("composer.pause")}
              </button>
            )}
            <button
              type="button"
              className="run-action run-action-danger"
              style={styles.runActionDanger}
              onClick={onStop}
            >
              {tr("composer.terminate")}
            </button>
          </div>
          {paused ? (
            <div style={styles.resumePanel}>
              <div style={styles.resumeQuestion}>{tr("composer.resumeQuestion")}</div>
              <textarea
                style={styles.resumeInput}
                rows={2}
                value={resumeDraft}
                placeholder={tr("composer.resumePlaceholder")}
                onChange={(event) => setResumeDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    void requestResume(resumeDraft);
                  }
                }}
              />
              <div style={styles.resumeActions}>
                <span style={styles.resumeHint}>{tr("composer.resumeSendHint")}</span>
                <button
                  type="button"
                  className="run-action run-action-primary"
                  style={styles.runActionPrimary}
                  disabled={pauseBusy || resumeDraft.trim() === ""}
                  onClick={() => void requestResume(resumeDraft)}
                >
                  {tr("composer.resumeWithChanges")}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      <div ref={boxRef} style={styles.composerBox} data-squeeze={squeezeRatio.toFixed(2)}>
        <div ref={measureRef} aria-hidden style={styles.measureRow}>
          <span style={styles.measureChip}><Icon name="bolt" size={12} style={{ marginRight: 4 }} />Build</span>
          <span style={styles.measureChip}>
            <Icon name="check" size={12} style={{ marginRight: 4 }} />
            {permSummary ? permissionLabel(permSummary) : tr("composer.permissionFallback")}
          </span>
          <span style={styles.measureChip}>
            <Icon name="cloud-upload" size={12} style={{ marginRight: 4 }} />
            {provider?.configured ? provider.model : tr("composer.modelUnconfigured")}
          </span>
          <span style={styles.measureChip}><Icon name="file" size={12} style={{ marginRight: 4 }} />{tr("composer.attachLabel")}</span>
          <span style={styles.measureChip}>{tr("composer.stop")}</span>
          <span style={styles.measureChip}>{tr("composer.send")}</span>
        </div>
        <QuoteChips items={quotes} onRemove={(id) => setQuotes((prev) => prev.filter((item) => item.id !== id))} />
        {attachments.length > 0 ? (
          <div style={styles.attachmentRow} data-testid="composer-attachments">
            {attachments.map((item) => (
              <span key={item.path} style={styles.attachmentChip} title={item.path}>
                {item.dataUrl ? (
                  <img src={item.dataUrl} alt="" style={styles.attachmentThumb} />
                ) : (
                  <span style={styles.attachmentExt}>{attachmentExt(item.name)}</span>
                )}
                <span style={styles.attachmentName}>{item.name}</span>
                <button
                  type="button"
                  style={styles.attachmentRemove}
                  title={tr("composer.removeAttachment")}
                  aria-label={tr("composer.removeAttachment")}
                  onClick={() => removeAttachment(item.path)}
                >
                  <Icon name="close" size={10} />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(event) => handleValueChange(event.target.value)}
          onKeyDown={handleTextareaKeyDown}
          onPaste={handlePaste}
          placeholder={tr("composer.placeholder")}
          style={{
            ...styles.textarea,
            // 刚接到引用时边框闪 700ms：视觉上「引用已经进来了」。
            ...(quoteFlash ? { boxShadow: `0 0 0 2px ${BRAND.ochreSoft}`, borderRadius: 8 } : {}),
            transition: "box-shadow 220ms ease",
          }}
          rows={3}
          aria-label={tr("composer.placeholder")}
        />
        <div style={styles.chipRow}>
          {/* 左下角圆形「+」：附件等入口收进这里（用户 2026-11-10：先放「附件」） */}
          <span ref={plusAnchorRef} style={styles.anchor} data-popover-trigger>
            <button
              type="button"
              className="composer-plus"
              style={styles.plusBtn}
              title={tr("composer.moreActions")}
              aria-label={tr("composer.moreActions")}
              aria-haspopup="menu"
              aria-expanded={openMenu === "plus"}
              onClick={openPlusMenu}
            >
              <Icon name="plus" size={14} />
            </button>
            <Popover anchorRef={plusAnchorRef} open={openMenu === "plus"} onClose={() => setOpenMenu(null)} width={200}>
              <div style={styles.modelMenuHead}>{tr("composer.moreActions")}</div>
              <button
                type="button"
                className="model-item"
                style={styles.modelMenuItem}
                onClick={() => {
                  setOpenMenu(null);
                  void pickFileReference();
                }}
              >
                <span style={styles.modelItemName}>
                  <Icon name="file" size={14} style={{ marginRight: 8 }} />
                  {tr("composer.attachLabel")}
                </span>
              </button>
            </Popover>
          </span>

          <button
            type="button"
            className="chip"
            style={{ ...styles.chip, ...(compactUi ? styles.chipCompact : {}), ...(mode === "build" ? styles.chipActive : {}) }}
            title={tr("composer.modeTip", {
              detail: `${mode === "build" ? tr("composer.modeBuildDetail") : tr("composer.modePlanDetail")}${compactUi ? tr("composer.compactHint") : ""}`,
            })}
            aria-label={mode === "build" ? tr("composer.modeBuildDetail") : tr("composer.modePlanDetail")}
            onClick={onToggleMode}
          >
            <Icon name="bolt" size={13} style={compactUi ? undefined : { marginRight: 4 }} />
            {compactUi ? null : mode === "build" ? "Build" : "Plan"}
          </button>

          <span ref={permAnchorRef} style={styles.anchor} data-popover-trigger>
            <button
              type="button"
              className="chip"
              style={{ ...styles.chip, ...(compactUi ? styles.chipCompact : {}) }}
              title={`${tr("composer.permChipTitle")}${compactUi ? tr("composer.compactHint") : ""}`}
              aria-label={tr("composer.permChipTitle")}
              onClick={openPermissionMenu}
            >
              <Icon name="check" size={13} style={compactUi ? undefined : { marginRight: 4 }} />
              {compactUi ? null : permSummary ? permissionLabel(permSummary) : tr("composer.permissionFallback")}
            </button>
            <Popover anchorRef={permAnchorRef} open={openMenu === "perm" && Boolean(permSummary)} onClose={() => setOpenMenu(null)} width={280}>
                <div style={styles.modelMenuHead}>{tr("composer.permMenuTitle")}</div>
                {PERMISSION_MODES_UI.map((item) => {
                  const active = permSummary?.permissions.mode === item.mode;
                  return (
                    <button
                      key={item.mode}
                      type="button"
                      className="perm-mode"
                      style={{ ...styles.permModeItem, ...(active ? styles.permModeItemOn : {}) }}
                      aria-pressed={active}
                      title={tr(item.descKey)}
                      onClick={() => {
                        adjustPermissionMode(item.mode);
                        setOpenMenu(null);
                      }}
                    >
                      <span style={styles.permModeRow}>
                        <span style={styles.permModeName}>{tr(item.labelKey)}</span>
                        {active ? <Icon name="check" size={12} /> : null}
                      </span>
                      <span style={styles.permModeDesc}>{tr(item.descKey)}</span>
                    </button>
                  );
                })}
                <div style={styles.permModeNote}>{tr("composer.permModeCustomHint")}</div>
                <div
                  role="button"
                  tabIndex={0}
                  className="model-item"
                  style={{ ...styles.modelMenuItem, ...styles.modelMenuFoot }}
                  onClick={() => {
                    setOpenMenu(null);
                    onOpenSettings("permissions");
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    setOpenMenu(null);
                    onOpenSettings("permissions");
                  }}
                >
                  {tr("composer.permOpenFull")}
                </div>
            </Popover>
          </span>

          <span ref={modelAnchorRef} style={styles.anchor} data-popover-trigger>
            <button
              type="button"
              className="chip"
              style={{ ...styles.chip, ...(compactUi ? styles.chipCompact : {}) }}
              title={tr("composer.modelChipTitle", { model: chipModelLabel })}
              aria-label={tr("composer.modelChipTitle", { model: chipModelLabel })}
              onClick={openModelMenuSafely}
            >
              <Icon name="cloud-upload" size={13} style={compactUi ? undefined : { marginRight: 4 }} />
              {compactUi ? null : chipModelLabel}
            </button>
            <Popover anchorRef={modelAnchorRef} open={modelMenuOpen} onClose={onCloseModelMenu} width={340}>
              <ModelMenu
                api={api}
                agents={agents}
                modelGroups={modelGroups}
                provider={provider}
                effortOptions={effortOptions}
                reasoningEffort={reasoningEffort}
                effortLabel={effortLabel}
                onReasoningEffortChange={onReasoningEffortChange}
                onChooseModel={onChooseModel}
                onChooseAgent={onChooseAgent}
                onChooseAgentModel={onChooseAgentModel}
                onCliConnected={onCliConnected}
                onManage={() => {
                  onCloseModelMenu();
                  onOpenSettings("providers");
                }}
                styles={styles}
              />
            </Popover>
          </span>

          <span style={styles.spacer} />
          <button
            ref={sendAnchorRef}
            type="button"
            className="send-btn"
            style={{
              ...styles.sendBtn,
              ...(interruptMode ? styles.sendBtnInterrupt : {}),
              opacity: sendDisabled ? 0.45 : 1,
            }}
            onClick={interruptMode ? onStop : requestSend}
            disabled={sendDisabled}
            title={interruptMode ? tr("composer.stop") : busy ? tr("composer.queueSend") : tr("composer.send")}
            aria-label={interruptMode ? tr("composer.stop") : busy ? tr("composer.queueSend") : tr("composer.send")}
          >
            <Icon name={interruptMode ? "stop" : "send"} size={15} />
          </button>
        </div>
        {/* 斜杠命令面板：行首 / 触发；键盘上下选择、Enter 执行、Tab 补全、Esc 关闭 */}
        <Popover anchorRef={sendAnchorRef} open={commandOpen} onClose={() => setCommandDismissed(true)} width={300}>
          <div className="command-panel">
            <div className="command-head">
              <span>{tr("composer.commandTitle")}</span>
              <span className="command-count">{commandItems.length}</span>
            </div>
            {commandItems.length === 0 ? (
              <div className="command-empty">{tr("composer.commandEmpty")}</div>
            ) : (
              <div className="command-list" role="listbox" aria-label={tr("composer.commandTitle")}>
                {commandItems.map((command, index) => (
                  <button
                    key={command.cmd}
                    type="button"
                    role="option"
                    aria-selected={index === activeCommandIndex}
                    className={`command-item${index === activeCommandIndex ? " is-active" : ""}`}
                    onMouseEnter={() => setCommandIndex(index)}
                    onClick={() => runCommand(command.cmd)}
                  >
                    <span className="command-cmd">{command.cmd}</span>
                    <span className="command-desc">{command.descKey ? tr(command.descKey) : command.description ?? ""}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="command-hint">{tr("composer.commandHint")}</div>
          </div>
        </Popover>
      </div>
      {/* 输入框下方：工作区选择（可展开；已有工作区 + 添加工作区） */}
      <div style={styles.workspaceRow}>
        <span ref={workspaceAnchorRef} data-popover-trigger style={styles.anchor}>
          <button
            type="button"
            style={styles.workspaceChip}
            title={tr("chat.workspaceTitle")}
            aria-haspopup="menu"
            aria-expanded={workspaceOpen}
            data-testid="composer-workspace"
            onClick={() => setWorkspaceOpen((value) => !value)}
          >
            <Icon name="folder" size={11} style={{ marginRight: 4 }} />
            <span style={styles.workspaceChipText}>{activeWorkspaceName}</span>
            <Icon name="chevron-down" size={10} style={{ marginLeft: 3, opacity: 0.65 }} />
          </button>
        </span>
        <Popover anchorRef={workspaceAnchorRef} open={workspaceOpen} onClose={() => setWorkspaceOpen(false)} width={240}>
          <div style={styles.modelMenuHead}>{tr("chat.workspaceTitle")}</div>
          <div style={styles.workspaceList}>
            {workspaces.length === 0 ? <div style={styles.workspaceEmpty}>{tr("chat.workspaceFallback")}</div> : null}
            {workspaces.map((workspace) => (
              <button
                key={workspace.id}
                type="button"
                style={styles.workspaceItem}
                onClick={() => {
                  onSelectWorkspace?.(workspace.id);
                  setWorkspaceOpen(false);
                }}
              >
                <Icon name="folder" size={12} style={{ marginRight: 6 }} />
                <span style={styles.workspaceItemName}>{workspace.name}</span>
                {workspace.id === activeWorkspaceId ? <Icon name="check" size={12} /> : null}
              </button>
            ))}
          </div>
          <div style={styles.workspaceDivider} />
          <button
            type="button"
            style={styles.workspaceAdd}
            data-testid="composer-workspace-add"
            onClick={() => {
              onAddWorkspace?.();
              setWorkspaceOpen(false);
            }}
          >
            <Icon name="workspace-add" size={13} style={{ marginRight: 6 }} />
            {tr("chat.addWorkspace")}
          </button>
        </Popover>
        {/* 会话级「浏览器控制」开关：与工作区选择同一行、位于其右侧；开启时品牌色高亮 */}
        <button
          type="button"
          style={{ ...(browserControl ? styles.browserChip : styles.browserChipOff), cursor: "pointer" }}
          title={tr("composer.browserControlHint")}
          aria-pressed={browserControl}
          aria-label={browserControl ? tr("composer.browserControlOn") : tr("composer.browserControl")}
          data-testid="composer-browser-chip"
          onClick={onToggleBrowserControl}
        >
          <Icon name="globe" size={11} style={{ marginRight: 4 }} />
          {tr("composer.browserControl")}
        </button>
      </div>
    </div>
  );
}

/** 只比较非函数 props：输入/运行态/模型等变化才重渲染，流式 token 不再带着 1200 行输入区一起跑。 */
function composerPropsEqual(prev: ComposerProps, next: ComposerProps): boolean {
  for (const key of Object.keys(prev) as (keyof ComposerProps)[]) {
    if (typeof prev[key] === "function") continue;
    if (prev[key] !== next[key]) return false;
  }
  return true;
}

export default React.memo(Composer, composerPropsEqual);

const styles: Record<string, React.CSSProperties> = {
  // 只让「输入框本身」是一个独立色块：外层保持会话栏底色（raised），
  // 卡片下沉到更深的 ink 一档并保留圆角，形成清晰的凹陷输入区，而不是把周围整条涂深。
  composer: { flex: "none", padding: "10px 12px 8px" },
  /**
   * 拖入高亮：不改底色（那会让整条会话栏闪一下），只加一圈品牌赭石的虚线与淡色底，
   * 松手后立即恢复——用现有 BRAND token，不新造颜色。
   */
  composerDragActive: {
    outline: `1px dashed ${BRAND.ochre}`,
    outlineOffset: -4,
    borderRadius: 12,
    background: BRAND.ochreSoft,
  },
  runBar: {
    marginBottom: 8,
    border: `1px solid ${BRAND.border}`,
    borderRadius: 10,
    background: BRAND.inkPanel,
    padding: "8px 10px",
  },
  runBarHead: { display: "flex", alignItems: "center", gap: 8, minWidth: 0 },
  runDot: {
    width: 7,
    height: 7,
    borderRadius: "50%",
    background: BRAND.teal,
    boxShadow: `0 0 8px ${BRAND.teal}`,
    flexShrink: 0,
  },
  runDotPaused: { background: BRAND.ochre, boxShadow: `0 0 8px ${BRAND.ochre}` },
  runLabel: { fontSize: 12, fontWeight: 700, color: BRAND.linen, flexShrink: 0 },
  runHint: {
    fontSize: 11,
    color: BRAND.linenFaint,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    minWidth: 0,
  },
  runAction: {
    border: `1px solid ${BRAND.borderStrong}`,
    background: "transparent",
    color: BRAND.linenMuted,
    borderRadius: 7,
    padding: "3px 10px",
    fontSize: 12,
    cursor: "pointer",
    flexShrink: 0,
  },
  runActionPrimary: {
    border: `1px solid ${BRAND.ochre}`,
    background: BRAND.ochreSoft,
    color: BRAND.ochreHover,
    borderRadius: 7,
    padding: "3px 10px",
    fontSize: 12,
    fontWeight: 700,
    cursor: "pointer",
    flexShrink: 0,
  },
  runActionDanger: {
    border: `1px solid ${BRAND.danger}`,
    background: BRAND.dangerSoft,
    color: BRAND.danger,
    borderRadius: 7,
    padding: "3px 10px",
    fontSize: 12,
    fontWeight: 700,
    cursor: "pointer",
    flexShrink: 0,
  },
  resumePanel: {
    marginTop: 8,
    paddingTop: 8,
    borderTop: `1px solid ${BRAND.border}`,
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  resumeQuestion: { fontSize: 12, color: BRAND.linen, fontWeight: 600 },
  resumeInput: {
    width: "100%",
    boxSizing: "border-box",
    resize: "vertical",
    borderRadius: 7,
    border: `1px solid ${BRAND.border}`,
    background: BRAND.ink,
    color: BRAND.linen,
    fontSize: 12,
    padding: 7,
    outline: "none",
  },
  resumeActions: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 },
  resumeHint: { fontSize: 10, color: BRAND.linenFaint },
  workspaceRow: { display: "flex", alignItems: "center", gap: 6, marginTop: 6, minWidth: 0 },
  workspaceChip: {
    maxWidth: 240,
    height: 26,
    padding: "0 10px",
    fontSize: 12,
    fontWeight: 600,
    display: "inline-flex",
    alignItems: "center",
    minWidth: 0,
    color: BRAND.ochreHover,
    background: BRAND.ochreSoft,
    border: "1px solid rgba(200,118,60,0.55)",
    borderRadius: 999,
    boxShadow: "0 2px 10px rgba(200,118,60,0.12)",
    cursor: "pointer",
    transition: "background 120ms, border-color 120ms, color 120ms",
  },
  workspaceChipText: { maxWidth: 170, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  /** 「浏览器控制」胶囊：沿用工作区胶囊的品牌色语言，但不带 .chip 类（见 ADR-0085 补充2）。 */
  browserChip: {
    display: "inline-flex",
    alignItems: "center",
    height: 24,
    padding: "0 8px",
    borderRadius: 999,
    fontSize: 11,
    fontWeight: 600,
    color: BRAND.ochreHover,
    background: BRAND.ochreSoft,
    border: "1px solid rgba(200,118,60,0.55)",
    boxShadow: "0 2px 10px rgba(200,118,60,0.12)",
    whiteSpace: "nowrap",
    flexShrink: 0,
  },
  browserChipCompact: { width: 24, padding: 0, justifyContent: "center" },
  /** 「浏览器控制」关闭态：不抢眼（无底无边），但仍可点击开关。 */
  browserChipOff: {
    display: "inline-flex",
    alignItems: "center",
    height: 24,
    padding: "0 8px",
    borderRadius: 999,
    fontSize: 11,
    fontWeight: 600,
    color: BRAND.linenMuted,
    background: "transparent",
    border: "1px solid transparent",
    whiteSpace: "nowrap",
    flexShrink: 0,
    transition: "background 120ms, color 120ms",
  },
  workspaceList: { display: "flex", flexDirection: "column", gap: 1, maxHeight: 240, overflowY: "auto" },
  workspaceItem: { display: "flex", alignItems: "center", gap: 2, width: "100%", padding: "6px 8px", border: "none", borderRadius: 6, background: "transparent", color: BRAND.linen, fontSize: 12, cursor: "pointer", textAlign: "left" },
  workspaceItemName: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  workspaceEmpty: { padding: "8px", fontSize: 12, color: BRAND.linenFaint },
  workspaceDivider: { height: 1, background: BRAND.border, margin: "4px 0" },
  workspaceAdd: { display: "flex", alignItems: "center", width: "100%", padding: "6px 8px", border: "none", borderRadius: 6, background: "transparent", color: BRAND.linenMuted, fontSize: 12, cursor: "pointer", textAlign: "left" },
  composerBox: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    padding: "8px 10px",
    borderRadius: 14,
    border: `1px solid ${BRAND.border}`,
    background: BRAND.ink,
  },
  measureRow: { display: "flex", gap: 6, height: 0, overflow: "hidden", opacity: 0, pointerEvents: "none" },
  measureChip: { display: "inline-flex", alignItems: "center", fontSize: 12, whiteSpace: "nowrap" },
  textarea: {
    resize: "none",
    border: "none",
    outline: "none",
    background: "transparent",
    color: BRAND.linen,
    fontSize: 13,
    lineHeight: 1.6,
    fontFamily: "inherit",
    minHeight: 46,
    maxHeight: 160,
  },
  attachmentRow: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", padding: "2px 0 6px" },
  attachmentChip: { display: "inline-flex", alignItems: "center", gap: 6, maxWidth: 220, padding: "3px 6px", border: `1px solid ${BRAND.border}`, borderRadius: 8, background: "transparent" },
  attachmentThumb: { width: 28, height: 28, borderRadius: 6, objectFit: "cover", flex: "none" },
  attachmentExt: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 34,
    height: 22,
    borderRadius: 4,
    background: "rgba(var(--ls-accent-rgb), 0.16)",
    color: "var(--ls-accent)",
    fontSize: 9,
    fontWeight: 700,
    letterSpacing: 0.3,
    flex: "none",
  },
  attachmentName: { fontSize: 11, color: BRAND.linenMuted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
  attachmentRemove: { display: "inline-flex", alignItems: "center", justifyContent: "center", padding: 0, border: "none", background: "transparent", color: BRAND.linenFaint, cursor: "pointer", flex: "none" },
  chipRow: { display: "flex", alignItems: "center", gap: 5, flexWrap: "nowrap" },
  /** 左下角圆形「+」：圆形框格（用户 2026-11-10）；与 chip 同高但更圆、更醒目一点。 */
  plusBtn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 26,
    height: 26,
    padding: 0,
    borderRadius: "50%",
    border: `1px solid ${BRAND.borderStrong}`,
    background: "transparent",
    color: BRAND.linenMuted,
    cursor: "pointer",
    transition: "background 120ms, border-color 120ms, color 120ms",
  },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    height: 24,
    padding: "0 8px",
    borderRadius: 12,
    border: `1px solid ${BRAND.border}`,
    background: "transparent",
    color: BRAND.linenMuted,
    fontSize: 11,
    cursor: "pointer",
    whiteSpace: "nowrap",
  },
  chipCompact: { width: 24, padding: 0, justifyContent: "center" },
  chipActive: { borderColor: BRAND.ochre, color: BRAND.ochreHover, background: "rgba(var(--ls-accent-rgb, 200, 118, 60),0.10)" },
  anchor: { position: "relative", display: "inline-flex" },
  spacer: { flex: 1 },
  sendBtn: {
    width: 28,
    height: 28,
    borderRadius: "50%",
    border: "none",
    background: BRAND.ochre,
    color: BRAND.ink,
    cursor: "pointer",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  /** 中断态：运行中且输入为空时，主按钮切换为「停止」动作（红色强调，不禁用）。 */
  sendBtnInterrupt: { background: BRAND.danger },
  /** 菜单顶部搜索框：与菜单同色，只靠一行细边框区分。 */
  modelSearch: {
    width: "100%",
    boxSizing: "border-box",
    padding: "7px 10px",
    margin: "2px 0 4px",
    border: "1px solid rgba(255,255,255,0.10)",
    borderRadius: 8,
    background: "rgba(255,255,255,0.04)",
    color: "inherit",
    fontSize: 13,
    outline: "none",
  },
  modelMenuHead: { fontSize: 11, color: BRAND.linenFaint, padding: "2px 4px 6px" },
  permModeItem: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 2,
    width: "100%",
    padding: "6px 8px",
    borderRadius: 6,
    border: `1px solid transparent`,
    background: "transparent",
    color: BRAND.linenMuted,
    textAlign: "left",
    cursor: "pointer",
  },
  permModeItemOn: {
    color: BRAND.ochreHover,
    borderColor: BRAND.ochre,
    background: "rgba(var(--ls-accent-rgb, 200, 118, 60),0.12)",
  },
  permModeRow: { display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%" },
  permModeName: { fontSize: 12, fontWeight: 600 },
  permModeDesc: { fontSize: 10, color: BRAND.linenFaint, lineHeight: 1.4 },
  permModeNote: { fontSize: 10, color: BRAND.linenFaint, padding: "6px 8px 2px", lineHeight: 1.4 },
  modelMenuItem: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    width: "100%",
    padding: "5px 6px",
    borderRadius: 6,
    border: "none",
    background: "transparent",
    color: BRAND.linenMuted,
    fontSize: 12,
    cursor: "pointer",
    textAlign: "left",
  },
  modelMenuItemActive: { color: BRAND.ochreHover, background: "rgba(var(--ls-accent-rgb, 200, 118, 60),0.10)" },
  modelItemName: { display: "flex", alignItems: "center", gap: 5, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  modelBadge: {
    fontSize: 9,
    padding: "0 4px",
    borderRadius: 999,
    border: `1px solid ${BRAND.border}`,
    color: BRAND.linenFaint,
    flexShrink: 0,
  },
  /** 模型名后的紧凑能力提示（上下文窗口 1M/131K 等），只在有值时渲染。 */
  modelHint: { fontSize: 10, color: BRAND.linenFaint, flexShrink: 0, fontVariantNumeric: "tabular-nums" },
  modelMenuErr: { fontSize: 11, color: "#f0a35e", padding: "4px 6px" },
  effortSection: { borderTop: `1px solid ${BRAND.border}`, marginTop: 6, paddingTop: 4 },
  effortRow: { display: "flex", gap: 4, flexWrap: "wrap", padding: "0 2px" },
  modelGroup: { borderTop: `1px solid ${BRAND.border}`, padding: "4px 0" },
  // 供应商头一行：名字可收缩（省略号），徽标不收缩。min-width:0 是省略号生效的前提，
  // nowrap 保证徽标永远不会被挤到第二行（用户 2026-12-13 反馈的错位）。
  modelGroupHead: { display: "flex", alignItems: "center", gap: 6, padding: "3px 6px 4px", minWidth: 0, flexWrap: "nowrap", overflow: "hidden" },
  modelGroupName: { fontSize: 11, fontWeight: 650, color: BRAND.linen, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  modelGroupBadge: {
    fontSize: 9,
    padding: "0 4px",
    borderRadius: 999,
    color: BRAND.ochreHover,
    border: `1px solid ${BRAND.ochre}`,
    flexShrink: 0,
    whiteSpace: "nowrap",
  },
  modelMenuFoot: {
    width: "100%",
    marginTop: 6,
    paddingTop: 6,
    borderTop: `1px solid ${BRAND.border}`,
    justifyContent: "center",
    textAlign: "center",
    background: "transparent",
    color: BRAND.linenFaint,
  },
};
