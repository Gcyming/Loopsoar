/**
 * 配对/令牌持久化（纯函数 + 可注入存储，localStorage 在 hooks 层接入）。
 */
import { UnauthorizedError } from "../api/http.js";

/** 令牌存储抽象（浏览器=localStorage；测试用内存实现）。 */
export interface TokenStore {
  get(): string | null;
  set(token: string | null): void;
}

export const TOKEN_STORAGE_KEY = "loopsoar.mobile.token";

export function createMemoryTokenStore(initial: string | null = null): TokenStore {
  let value = initial;
  return {
    get: () => value,
    set: (token) => {
      value = token;
    },
  };
}

/** 浏览器 localStorage 适配（异常吞掉：隐私模式/配额不拖垮 App）。 */
export function createBrowserTokenStore(storage: Storage): TokenStore {
  return {
    get: () => {
      try {
        return storage.getItem(TOKEN_STORAGE_KEY);
      } catch {
        return null;
      }
    },
    set: (token) => {
      try {
        if (token === null) storage.removeItem(TOKEN_STORAGE_KEY);
        else storage.setItem(TOKEN_STORAGE_KEY, token);
      } catch {
        // 隐私模式写入失败：会话内仍可用（内存兜底由调用方处理）。
      }
    },
  };
}

/**
 * 从 URL hash 读取启动令牌（原生壳自动配对用）。
 *
 * 只接受 `#token=<base64url>`，长度不足 32 视为无效；令牌放在 hash 里，
 * 不会随 HTTP 请求发给宿主，也不会进服务端访问日志。
 */
export function parseBootstrapToken(hash: string): string | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return null;
  try {
    const token = new URLSearchParams(raw).get("token");
    return token && token.length >= 32 ? token : null;
  } catch {
    return null;
  }
}

/** 原生壳注入的令牌桥（见 MainActivity.AuthBridge）。 */
interface LoopsoarNativeBridge {
  authToken?: () => string;
  hostPort?: () => string;
  versionName?: () => string;
  /** 重新加载界面（相当于原生壳的"刷新界面"）。 */
  reloadUi?: () => void;
  /** 打开内核日志。 */
  showLogs?: () => void;
  /** 重启本机内核。 */
  restartEngine?: () => void;
  /** 清除全部数据（原生壳负责二次确认）。 */
  wipeData?: () => void;
}

declare global {
  interface Window {
    LoopsoarNative?: LoopsoarNativeBridge;
  }
}

/**
 * 从原生桥读令牌。
 *
 * 为什么要这条通道：URL hash 是"一次性"的——App 一旦读到就 replaceState 抹掉，
 * 之后 WebView 恢复页面、或 fragment 在文档加载完之后才被应用，hash 已经不在。
 * 新装用户 localStorage 还是空的，于是落到配对页，看起来像"怎么还要配对"。
 * 桥不依赖 URL，随时能问到本机令牌。
 */
export function nativeToken(): string | null {
  try {
    const bridge = typeof window === "undefined" ? undefined : window.LoopsoarNative;
    const value = bridge?.authToken?.();
    return typeof value === "string" && value.length >= 32 ? value : null;
  } catch {
    // 桥抛错（旧壳没有该方法）等同于没有桥
    return null;
  }
}

/** 令牌来源优先级：URL hash → 原生桥 → localStorage。 */
export function resolveBootstrapToken(hash: string, stored: string | null): string | null {
  return parseBootstrapToken(hash) ?? nativeToken() ?? stored;
}

/** 配对码归一：提取 6 位数字（容忍空格/连字符）；不合法返回 null。 */
export function normalizePairCode(input: string): string | null {
  const digits = (input ?? "").replace(/[\s-]/g, "");
  return /^\d{6}$/.test(digits) ? digits : null;
}

export type PairingPhase = "unpaired" | "pairing" | "paired";

export interface PairingState {
  phase: PairingPhase;
  token: string | null;
  error: string | null;
}

export type PairingEvent =
  | { kind: "restore"; token: string | null }
  | { kind: "submitting" }
  | { kind: "paired"; token: string }
  | { kind: "failed"; message: string }
  | { kind: "logout" };

export function initialPairingState(token: string | null = null): PairingState {
  return token ? { phase: "paired", token, error: null } : { phase: "unpaired", token: null, error: null };
}

export function applyPairingEvent(state: PairingState, event: PairingEvent): PairingState {
  switch (event.kind) {
    case "restore":
      return event.token
        ? { phase: "paired", token: event.token, error: null }
        : { phase: "unpaired", token: null, error: null };
    case "submitting":
      return { ...state, phase: "pairing", error: null };
    case "paired":
      return { phase: "paired", token: event.token, error: null };
    case "failed":
      return { phase: "unpaired", token: null, error: event.message };
    case "logout":
      return { phase: "unpaired", token: null, error: null };
  }
}

/** 401 语义映射：配对失效的错误提示（UnauthorizedError → 可读文案）。 */
export function pairingErrorMessage(err: unknown): string {
  if (err instanceof UnauthorizedError) return err.message;
  if (err instanceof Error) return err.message;
  return "配对失败，请重试";
}
