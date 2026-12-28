import { z } from "zod";
import { AskRespondSchema, SoulStateSchema, KernelBranchSchema, KernelEventsSchema, KernelRunLogSchema, KernelTreeSchema, KernelViewSchema, ChromePopoverActionSchema, LoopDeleteSchema, LoopGetSchema, LoopSaveSchema, LoopSetActiveSchema, MoveAgentWindowSchema, OpenAgentWindowSchema, OpenBrowserWindowSchema, OpenChromePopoverSchema, ResizeChromePopoverSchema, SetContextMenuSuppressedSchema, TerminalCloseSchema, TerminalHistorySchema, TerminalInputSchema, TerminalInterruptSchema, TerminalOpenSchema, TerminalRunSchema } from "../validators.js";
import type { ChannelBinding } from "../validators.js";

/** 通道 system 域：按域拆分，键顺序由 ../channels/index.ts 统一恢复。 */
export const systemChannels: Record<string, ChannelBinding> = {
  "update:status": {
    domain: "update",
    method: "status",
    request: null,
    sensitive: false,
  },
  "update:check": {
    domain: "update",
    method: "check",
    request: null,
    sensitive: false,
  },
  "update:download": {
    domain: "update",
    method: "download",
    request: null,
    sensitive: false,
  },
  "update:cancel": {
    domain: "update",
    method: "cancel",
    request: null,
    sensitive: false,
  },
  "update:install": {
    domain: "update",
    method: "install",
    request: null,
    sensitive: true,
  },
  "kernel:events": {
    domain: "kernel",
    method: "events",
    request: KernelEventsSchema,
    sensitive: true,
  },
  "kernel:tree": {
    domain: "kernel",
    method: "tree",
    request: KernelTreeSchema,
    sensitive: true,
  },
  "kernel:branch": {
    domain: "kernel",
    method: "branch",
    request: KernelBranchSchema,
    sensitive: true,
  },
  "kernel:runLog": {
    domain: "kernel",
    method: "runLog",
    request: KernelRunLogSchema,
    sensitive: true,
  },
  "kernel:view": {
    domain: "kernel",
    method: "view",
    request: KernelViewSchema,
    sensitive: true,
  },
  "soul:state": {
    domain: "soul",
    method: "state",
    request: SoulStateSchema,
    sensitive: true,
  },
  /**
   * 核心引擎总览（只读）：内核事件、loop 运行时、工具面、会话、运行日志、写入统计 + 小芽摘要。
   *
   * 为什么单开一条通道而不是让 UI 分别去问五处：
   * 这些数字必须来自**同一时刻**——分开取会出现"工具 48 个、会话 3 个"这种自相矛盾的快照，
   * 用户据此判断"引擎是不是坏了"时会误判。
   */
  "engine:status": {
    domain: "engine",
    method: "status",
    request: null,
    sensitive: true,
  },
  "boot:status": {
    domain: "runtime",
    method: "status",
    request: null,
    sensitive: true,
  },
  "ui:toast": {
    domain: "ui",
    method: "toast",
    request: z.object({ text: z.string().min(1).max(300), sticky: z.boolean().optional() }),
    sensitive: true,
  },
  "terminal:profiles": {
    domain: "terminal",
    method: "profiles",
    request: null,
    sensitive: true,
  },
  "terminal:list": {
    domain: "terminal",
    method: "list",
    request: null,
    sensitive: true,
  },
  "terminal:open": {
    domain: "terminal",
    method: "open",
    request: TerminalOpenSchema,
    sensitive: true,
  },
  "terminal:input": {
    domain: "terminal",
    method: "input",
    request: TerminalInputSchema,
    sensitive: true,
  },
  "terminal:run": {
    domain: "terminal",
    method: "run",
    request: TerminalRunSchema,
    sensitive: true,
  },
  "terminal:interrupt": {
    domain: "terminal",
    method: "interrupt",
    request: TerminalInterruptSchema,
    sensitive: true,
  },
  "terminal:close": {
    domain: "terminal",
    method: "close",
    request: TerminalCloseSchema,
    sensitive: true,
  },
  "ask:respond": {
    domain: "ask",
    method: "respond",
    request: AskRespondSchema,
    sensitive: true,
  },
  "ui:openPopover": {
    domain: "ui",
    method: "openPopover",
    request: OpenChromePopoverSchema,
    sensitive: true,
  },
  "ui:togglePopover": {
    domain: "ui",
    method: "togglePopover",
    request: OpenChromePopoverSchema,
    sensitive: true,
  },
  "ui:resizePopover": {
    domain: "ui",
    method: "resizePopover",
    request: ResizeChromePopoverSchema,
    sensitive: true,
  },
  "ui:closePopover": {
    domain: "ui",
    method: "closePopover",
    request: null,
    sensitive: true,
  },
  "ui:popoverAction": {
    domain: "ui",
    method: "popoverAction",
    request: ChromePopoverActionSchema,
    sensitive: true,
  },
  "ui:setContextMenuSuppressed": {
    domain: "ui",
    method: "setContextMenuSuppressed",
    request: SetContextMenuSuppressedSchema,
    sensitive: true,
  },
  "ui:openAgentWindow": {
    domain: "ui",
    method: "openAgentWindow",
    request: OpenAgentWindowSchema,
    sensitive: true,
  },
  "ui:openBrowserWindow": {
    domain: "ui",
    method: "openBrowserWindow",
    request: OpenBrowserWindowSchema,
    sensitive: true,
  },
  "ui:closeAgentWindow": {
    domain: "ui",
    method: "closeAgentWindow",
    request: null,
    sensitive: true,
  },
  "ui:minimizeAgentWindow": {
    domain: "ui",
    method: "minimizeAgentWindow",
    request: null,
    sensitive: true,
  },
  "ui:dragAgentWindow": {
    domain: "ui",
    method: "dragAgentWindow",
    request: MoveAgentWindowSchema,
    sensitive: true,
  },
  "ui:restoreAgentWindow": {
    domain: "ui",
    method: "restoreAgentWindow",
    request: null,
    sensitive: true,
  },
  "ui:moveAgentWindow": {
    domain: "ui",
    method: "moveAgentWindow",
    request: MoveAgentWindowSchema,
    sensitive: true,
  },
  "loop:list": {
    domain: "loop",
    method: "list",
    request: null,
    sensitive: true,
  },
  "loop:setActive": {
    domain: "loop",
    method: "setActive",
    request: LoopSetActiveSchema,
    sensitive: true,
  },
  "loop:reload": {
    domain: "loop",
    method: "reload",
    request: null,
    sensitive: true,
  },
  "loop:get": {
    domain: "loop",
    method: "get",
    request: LoopGetSchema,
    sensitive: true,
  },
  "loop:save": {
    domain: "loop",
    method: "save",
    request: LoopSaveSchema,
    sensitive: true,
  },
  "loop:delete": {
    domain: "loop",
    method: "delete",
    request: LoopDeleteSchema,
    sensitive: true,
  },
  "terminal:history": {
    domain: "terminal",
    method: "history",
    request: TerminalHistorySchema,
    sensitive: true,
  },
  "terminal:diagnose": {
    domain: "terminal",
    method: "diagnose",
    request: null,
    sensitive: true,
  },
};
