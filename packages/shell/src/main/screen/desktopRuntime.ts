import type {
  ScreenActionResult,
  ScreenAnswerInput,
  ScreenControlInput,
  ScreenPickInput,
  ScreenReviseInput,
  ScreenStartInput,
} from "loopsoar-contracts";
import type { ScreenController } from "../domains/screen.js";
import type { ScreenViewBinding } from "./browserSurface.js";
import type { ScreenBrowserHostPort, BrowserScreenRuntime } from "./wiring.js";
import type { WindowsScreenRuntime } from "./windowsRuntime.js";

export class DesktopScreenRuntime implements ScreenController {
  constructor(
    private readonly browser: BrowserScreenRuntime,
    private readonly windows: WindowsScreenRuntime | null,
  ) {}

  bindBrowserHost(host: ScreenBrowserHostPort): void {
    this.browser.bindBrowserHost(host);
  }

  attachView(binding: ScreenViewBinding): () => void {
    return this.browser.attachView(binding);
  }

  isActive(): boolean {
    return this.browser.isActive() || this.windows?.isActive() === true;
  }

  isScreenAgent(sessionId: string): boolean {
    return this.browser.isScreenAgent(sessionId) || this.windows?.isScreenAgent(sessionId) === true;
  }

  pick(input: ScreenPickInput): Promise<ScreenActionResult> {
    if (input.kind === "windows") {
      return this.windows
        ? this.windows.pick({ sessionId: input.sessionId, kind: "windows" })
        : Promise.resolve({ ok: false, error: "SCREEN_UNAVAILABLE" });
    }
    return this.browser.pick({ sessionId: input.sessionId, kind: "browser" });
  }

  start(input: ScreenStartInput): Promise<ScreenActionResult> {
    if (this.windows?.hasPick(input.sessionId, input.scopeId)) return this.windows.start(input);
    return this.browser.start(input);
  }

  control(input: ScreenControlInput): Promise<ScreenActionResult> {
    if (this.browser.isActive()) return this.browser.control(input);
    if (this.windows?.isActive()) return this.windows.control(input);
    return this.browser.control(input);
  }

  revise(input: ScreenReviseInput): Promise<ScreenActionResult> {
    if (this.browser.isActive()) return this.browser.revise(input);
    if (this.windows?.isActive()) return this.windows.revise(input);
    return this.browser.revise(input);
  }

  answer(input: ScreenAnswerInput): Promise<ScreenActionResult> {
    if (this.browser.isActive()) return this.browser.answer(input);
    if (this.windows?.isActive()) return this.windows.answer(input);
    return this.browser.answer(input);
  }

  revokeOtherSessions(nextSessionId: string, reason: "SESSION_CHANGED"): void {
    this.browser.revokeOtherSessions(nextSessionId, reason);
    this.windows?.revokeOtherSessions(nextSessionId, reason);
  }

  revokeSession(sessionId: string, reason: "SESSION_DELETED" | "SESSION_CHANGED"): void {
    this.browser.revokeSession(sessionId, reason);
    this.windows?.revokeSession(sessionId, reason);
  }

  /** 设置里的桌面屏幕操作总开关关闭：只撤销 Windows 桌面运行时，内置浏览器屏幕操作不受影响。 */
  disableDesktop(): void {
    this.windows?.disable();
  }

  dispose(): void {
    this.browser.dispose();
    this.windows?.dispose();
  }
}
