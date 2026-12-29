import { buildAgentDrivingScript } from "../../browserAdapter/refs.js";
import type {
  AgentInputHost,
  AgentInputTab,
  AgentInputWebContents,
} from "../agentInput.js";
import type { ScreenInputPort } from "./browserGate.js";
import { InputLedger } from "./inputLedger.js";

export interface ScreenAgentInputOptions {
  readonly host: AgentInputHost;
  readonly sessionId: string;
  readonly tabId: string;
  readonly stillValid: () => boolean;
  readonly signal: AbortSignal;
}

const KEY_CODES: Record<string, string> = {
  Enter: "Enter",
  Tab: "Tab",
  Escape: "Escape",
  Backspace: "Backspace",
  Delete: "Delete",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Space: "Space",
};

const MODIFIERS: Record<string, string> = {
  Ctrl: "control",
  Alt: "alt",
  Shift: "shift",
  Meta: "meta",
};

function inputError(code: string): Error {
  return new Error(code);
}

/**
 * 浏览器屏幕输入驱动：每个异步片段前检查运行代号/租约，真实输入只落到绑定的 WebContents。
 * 中断时由 InputLedger 独立于普通权限释放本轮按过的键和按钮。
 */
export class ScreenAgentInput implements ScreenInputPort {
  private readonly ledger = new InputLedger();
  private drivingToken = 0;

  constructor(private readonly options: ScreenAgentInputOptions) {}

  private resolve(): { entry: AgentInputTab; wc: AgentInputWebContents; zoom: number } {
    if (this.options.signal.aborted || !this.safeValid()) {
      throw inputError("INPUT_INTERRUPTED");
    }
    const resolved = this.options.host.resolve(this.options.tabId, this.options.sessionId);
    if (!resolved) throw inputError("INPUT_TARGET_UNAVAILABLE");
    const [, entry] = resolved;
    const wc = entry.view.webContents as AgentInputWebContents | undefined;
    if (
      !wc ||
      typeof wc.sendInputEvent !== "function" ||
      wc.isDestroyed?.() === true ||
      entry.lastVisible !== true ||
      !this.options.host.owns(entry, this.options.sessionId, this.options.tabId)
    ) {
      throw inputError("INPUT_TARGET_UNAVAILABLE");
    }
    const zoom = this.options.host.zoom(this.options.sessionId, this.options.tabId);
    if (!Number.isFinite(zoom) || zoom <= 0) throw inputError("INPUT_TARGET_UNAVAILABLE");
    return { entry, wc, zoom };
  }

  private safeValid(): boolean {
    try {
      return this.options.stillValid() === true;
    } catch {
      return false;
    }
  }

  private assertValid(): void {
    if (this.options.signal.aborted || !this.safeValid()) {
      throw inputError("INPUT_INTERRUPTED");
    }
  }

  private async waitReady(): Promise<{ entry: AgentInputTab; wc: AgentInputWebContents; zoom: number }> {
    const deadline = Date.now() + 240;
    let lastError: unknown;
    while (Date.now() < deadline) {
      this.assertValid();
      try {
        return this.resolve();
      } catch (error) {
        lastError = error;
        if ((error as Error).message === "INPUT_INTERRUPTED") throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    this.assertValid();
    throw lastError ?? inputError("INPUT_TARGET_UNAVAILABLE");
  }

  private async beginDriving(entry: AgentInputTab): Promise<number> {
    const token = (this.drivingToken += 1);
    try {
      await entry.adapter.executeJs(buildAgentDrivingScript(true));
    } catch {
      // 页面尚未安装锁脚本时无需放行；真正的存活检查仍在派发前执行。
    }
    this.assertValid();
    return token;
  }

  private endDriving(entry: AgentInputTab, token: number): void {
    setTimeout(() => {
      if (this.drivingToken !== token) return;
      try {
        void entry.adapter.executeJs(buildAgentDrivingScript(false));
      } catch {
        // 视图已销毁。
      }
    }, 120).unref?.();
  }

  private q(value: number, zoom: number): number {
    return Math.round(value * zoom);
  }

  private releaseResource(token: symbol, id: string, release: () => void | Promise<void>): void {
    this.ledger.hold(token, id, release);
  }

  async move(point: { x: number; y: number }): Promise<boolean> {
    const { wc, zoom } = await this.waitReady();
    this.assertValid();
    wc.sendInputEvent?.({ type: "mouseMove", x: this.q(point.x, zoom), y: this.q(point.y, zoom) });
    return true;
  }

  async click(
    point: { x: number; y: number },
    button: "left" | "right",
    count: number,
  ): Promise<boolean> {
    const { entry, wc, zoom } = await this.waitReady();
    const driving = await this.beginDriving(entry);
    const token = Symbol("click");
    const x = this.q(point.x, zoom);
    const y = this.q(point.y, zoom);
    try {
      this.assertValid();
      wc.sendInputEvent?.({ type: "mouseMove", x, y });
      this.assertValid();
      wc.sendInputEvent?.({ type: "mouseDown", x, y, button, clickCount: count });
      this.releaseResource(token, `mouse:${button}`, () => {
        if (!wc.isDestroyed?.() && this.options.host.owns(entry, this.options.sessionId, this.options.tabId)) {
          wc.sendInputEvent?.({ type: "mouseUp", x, y, button, clickCount: count });
        } else {
          throw inputError("INPUT_RELEASE_UNCONFIRMED");
        }
      });
      await new Promise((resolve) => setTimeout(resolve, 12));
      this.assertValid();
      wc.sendInputEvent?.({ type: "mouseUp", x, y, button, clickCount: count });
      this.ledger.forget(token, `mouse:${button}`);
      return true;
    } catch (error) {
      try {
        await this.ledger.release(token);
      } catch {
        throw inputError("INPUT_RELEASE_UNCONFIRMED");
      }
      throw error;
    } finally {
      this.endDriving(entry, driving);
    }
  }

  async focus(point: { x: number; y: number }): Promise<boolean> {
    return this.click(point, "left", 1);
  }

  async drag(
    from: { x: number; y: number },
    to: { x: number; y: number },
  ): Promise<boolean> {
    const { entry, wc, zoom } = await this.waitReady();
    const driving = await this.beginDriving(entry);
    const token = Symbol("drag");
    const fx = this.q(from.x, zoom);
    const fy = this.q(from.y, zoom);
    const tx = this.q(to.x, zoom);
    const ty = this.q(to.y, zoom);
    let currentX = fx;
    let currentY = fy;
    try {
      this.assertValid();
      wc.sendInputEvent?.({ type: "mouseMove", x: fx, y: fy });
      this.assertValid();
      wc.sendInputEvent?.({ type: "mouseDown", x: fx, y: fy, button: "left", clickCount: 1 });
      this.releaseResource(token, "mouse:left", () => {
        if (!wc.isDestroyed?.() && this.options.host.owns(entry, this.options.sessionId, this.options.tabId)) {
          wc.sendInputEvent?.({ type: "mouseUp", x: currentX, y: currentY, button: "left", clickCount: 1 });
        } else {
          throw inputError("INPUT_RELEASE_UNCONFIRMED");
        }
      });
      for (let step = 1; step <= 8; step += 1) {
        this.assertValid();
        const ratio = step / 8;
        currentX = Math.round(fx + (tx - fx) * ratio);
        currentY = Math.round(fy + (ty - fy) * ratio);
        wc.sendInputEvent?.({ type: "mouseMove", x: currentX, y: currentY });
        await new Promise((resolve) => setTimeout(resolve, 8));
      }
      this.assertValid();
      wc.sendInputEvent?.({ type: "mouseUp", x: tx, y: ty, button: "left", clickCount: 1 });
      this.ledger.forget(token, "mouse:left");
      return true;
    } catch (error) {
      try {
        await this.ledger.release(token);
      } catch {
        throw inputError("INPUT_RELEASE_UNCONFIRMED");
      }
      throw error;
    } finally {
      this.endDriving(entry, driving);
    }
  }

  async scroll(point: { x: number; y: number }, dx: number, dy: number): Promise<boolean> {
    const { entry, wc, zoom } = await this.waitReady();
    const x = this.q(point.x, zoom);
    const y = this.q(point.y, zoom);
    const ticks = Math.min(5, Math.max(Math.abs(dx), Math.abs(dy)));
    if (ticks === 0) return false;
    const driving = await this.beginDriving(entry);
    try {
      this.assertValid();
      // 先让指针真实移到滚动容器上，Chromium 的 wheel 命中才会跟随该局部容器。
      wc.sendInputEvent?.({ type: "mouseMove", x, y });
      for (let index = 0; index < ticks; index += 1) {
        this.assertValid();
        wc.sendInputEvent?.({
          type: "mouseWheel",
          x,
          y,
          // Electron 的 sendInputEvent 会用相反符号生成页面 WheelEvent；这里按
          // 模型契约「正数向右/下」反号，实测页面收到 deltaY=-120 时向下滚动。
          deltaX: -Math.sign(dx) * 120,
          deltaY: -Math.sign(dy) * 120,
          wheelTicksX: -Math.sign(dx),
          wheelTicksY: -Math.sign(dy),
          canScroll: true,
        });
        if (index < ticks - 1) await new Promise((resolve) => setTimeout(resolve, 8));
      }
      return true;
    } finally {
      this.endDriving(entry, driving);
    }
  }

  private tapKey(
    wc: AgentInputWebContents,
    keyCode: string,
    modifiers?: readonly string[],
    withChar = false,
  ): void {
    wc.sendInputEvent?.({
      type: "keyDown",
      keyCode,
      ...(modifiers?.length ? { modifiers } : {}),
    });
    if (withChar) {
      wc.sendInputEvent?.({
        type: "char",
        keyCode: keyCode === "Enter" ? "\r" : keyCode,
        ...(modifiers?.length ? { modifiers } : {}),
      });
    }
    wc.sendInputEvent?.({
      type: "keyUp",
      keyCode,
      ...(modifiers?.length ? { modifiers } : {}),
    });
  }

  async type(text: string, mode: "append" | "replace"): Promise<boolean> {
    const { entry, wc } = await this.waitReady();
    const driving = await this.beginDriving(entry);
    try {
      if (mode === "replace") {
        this.assertValid();
        this.tapKey(wc, "A", ["control"]);
        this.assertValid();
        this.tapKey(wc, "Backspace");
      }
      const parts = text.replace(/\r\n?/g, "\n").split("\n");
      for (let index = 0; index < parts.length; index += 1) {
        const part = parts[index]!;
        if (part) {
          this.assertValid();
          if (wc.insertText) {
            // 同一输入框禁止混用 insertText 与 sendInputEvent：两者在 Chromium 内部是
            // 不同队列，短间隔切换会把中英文段乱序拼回字段。
            wc.insertText(part);
            await new Promise((resolve) => setTimeout(resolve, 0));
            this.assertValid();
          } else {
            for (const ch of Array.from(part)) {
              this.assertValid();
              wc.sendInputEvent?.({ type: "char", keyCode: ch });
            }
          }
        }
        if (index + 1 < parts.length) {
          this.assertValid();
          this.tapKey(wc, "Enter", undefined, true);
        }
      }
      return true;
    } finally {
      this.endDriving(entry, driving);
    }
  }

  async press(keys: readonly string[]): Promise<boolean> {
    const { entry, wc } = await this.waitReady();
    const driving = await this.beginDriving(entry);
    const token = Symbol("press");
    const modifiers = keys.map((key) => MODIFIERS[key]).filter(Boolean);
    const normal = keys.find((key) => !MODIFIERS[key]);
    if (!normal) throw inputError("INPUT_INVALID_KEYS");
    const keyCode = KEY_CODES[normal] ?? normal;
    try {
      this.assertValid();
      wc.sendInputEvent?.({
        type: "keyDown",
        keyCode,
        ...(modifiers.length ? { modifiers } : {}),
      });
      this.releaseResource(token, `key:${keyCode}`, () => {
        if (wc.isDestroyed?.() || !this.options.host.owns(entry, this.options.sessionId, this.options.tabId)) {
          throw inputError("INPUT_RELEASE_UNCONFIRMED");
        }
        wc.sendInputEvent?.({
          type: "keyUp",
          keyCode,
          ...(modifiers.length ? { modifiers } : {}),
        });
      });
      this.assertValid();
      if (!modifiers.length && (keyCode.length === 1 || keyCode === "Enter" || keyCode === "Space")) {
        wc.sendInputEvent?.({
          type: "char",
          keyCode: keyCode === "Enter" ? "\r" : keyCode === "Space" ? " " : keyCode,
        });
      }
      this.assertValid();
      wc.sendInputEvent?.({
        type: "keyUp",
        keyCode,
        ...(modifiers.length ? { modifiers } : {}),
      });
      this.ledger.forget(token, `key:${keyCode}`);
      return true;
    } catch (error) {
      try {
        await this.ledger.release(token);
      } catch {
        throw inputError("INPUT_RELEASE_UNCONFIRMED");
      }
      throw error;
    } finally {
      this.endDriving(entry, driving);
    }
  }

  async select(point: { x: number; y: number }, value: string): Promise<boolean> {
    const { entry, wc, zoom } = await this.waitReady();
    const driving = await this.beginDriving(entry);
    try {
      await this.focus(point);
      this.assertValid();
      const px = this.q(point.x, zoom);
      const py = this.q(point.y, zoom);
      void wc;
      const raw = await entry.adapter.executeJs(`(() => {
        const el = document.elementFromPoint(${JSON.stringify(point.x)}, ${JSON.stringify(point.y)});
        if (!el || String(el.tagName || '').toLowerCase() !== 'select') return { ok: false };
        const option = Array.from(el.options || []).find((item) => item.value === ${JSON.stringify(value)});
        if (!option) return { ok: false, code: 'OPTION_NOT_FOUND' };
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
        if (setter) setter.call(el, ${JSON.stringify(value)});
        else el.value = ${JSON.stringify(value)};
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: el.value === ${JSON.stringify(value)}, selected: el.value };
      })()`);
      this.assertValid();
      return Boolean((raw as { ok?: boolean } | null)?.ok);
    } finally {
      this.endDriving(entry, driving);
    }
  }

  async releaseAll(): Promise<void> {
    await this.ledger.releaseAll();
  }
}
