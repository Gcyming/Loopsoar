import { describe, expect, it } from "vitest";
import {
  TOKEN_STORAGE_KEY,
  applyPairingEvent,
  createBrowserTokenStore,
  createMemoryTokenStore,
  initialPairingState,
  normalizePairCode,
  pairingErrorMessage,
  parseBootstrapToken,
} from "loopsoar-mobile-ui/state/pairing";
import { UnauthorizedError } from "loopsoar-mobile-ui/api/http";

describe("normalizePairCode", () => {
  it("接受 6 位数字", () => {
    expect(normalizePairCode("123456")).toBe("123456");
  });

  it("容忍空格与连字符", () => {
    expect(normalizePairCode("  123 456 ")).toBe("123456");
    expect(normalizePairCode("123-456")).toBe("123456");
    expect(normalizePairCode("1 2-3 4-5 6")).toBe("123456");
  });

  it("拒绝非 6 位 / 非数字 / 空", () => {
    expect(normalizePairCode("12345")).toBeNull();
    expect(normalizePairCode("1234567")).toBeNull();
    expect(normalizePairCode("abc123")).toBeNull();
    expect(normalizePairCode("12345a")).toBeNull();
    expect(normalizePairCode("")).toBeNull();
  });
});

describe("initialPairingState：首屏直接带令牌", () => {
  it("有启动令牌时第一帧就是 paired（不闪空配对页）", () => {
    const token = "b".repeat(43);
    expect(initialPairingState(token)).toEqual({ phase: "paired", token, error: null });
  });

  it("无令牌时仍是 unpaired", () => {
    expect(initialPairingState()).toEqual({ phase: "unpaired", token: null, error: null });
    expect(initialPairingState(null)).toEqual({ phase: "unpaired", token: null, error: null });
  });
});

describe("parseBootstrapToken：原生壳用 URL hash 携带启动令牌", () => {
  it("接受 #token= 且长度足够的令牌", () => {
    const token = "a".repeat(43);
    expect(parseBootstrapToken("#token=" + token)).toBe(token);
    expect(parseBootstrapToken("token=" + token)).toBe(token);
  });

  it("缺失 / 空 hash / 短令牌一律 null", () => {
    expect(parseBootstrapToken("")).toBeNull();
    expect(parseBootstrapToken("#")).toBeNull();
    expect(parseBootstrapToken("#token=short")).toBeNull();
    expect(parseBootstrapToken("#other=value")).toBeNull();
  });

  it("URL 编码的令牌可解码", () => {
    const token = "abc+/=" + "x".repeat(40);
    expect(parseBootstrapToken("#token=" + encodeURIComponent(token))).toBe(token);
  });
});

describe("applyPairingEvent", () => {
  it("restore：带令牌进入 paired，空令牌回 unpaired", () => {
    expect(applyPairingEvent(initialPairingState(), { kind: "restore", token: "tok-1" })).toEqual({
      phase: "paired",
      token: "tok-1",
      error: null,
    });
    expect(applyPairingEvent(initialPairingState(), { kind: "restore", token: null })).toEqual({
      phase: "unpaired",
      token: null,
      error: null,
    });
  });

  it("failed 记错误；submitting 清错误并进入 pairing", () => {
    const failed = applyPairingEvent(initialPairingState(), { kind: "failed", message: "配对码无效" });
    expect(failed).toEqual({ phase: "unpaired", token: null, error: "配对码无效" });
    const submitting = applyPairingEvent(failed, { kind: "submitting" });
    expect(submitting).toEqual({ phase: "pairing", token: null, error: null });
  });

  it("paired 记录令牌；logout 清空回 unpaired", () => {
    const paired = applyPairingEvent(initialPairingState(), { kind: "paired", token: "tok-2" });
    expect(paired).toEqual({ phase: "paired", token: "tok-2", error: null });
    const loggedOut = applyPairingEvent(paired, { kind: "logout" });
    expect(loggedOut).toEqual({ phase: "unpaired", token: null, error: null });
  });
});

describe("TokenStore", () => {
  it("memory store：读写与清空", () => {
    const store = createMemoryTokenStore("a");
    expect(store.get()).toBe("a");
    store.set("b");
    expect(store.get()).toBe("b");
    store.set(null);
    expect(store.get()).toBeNull();
    expect(createMemoryTokenStore().get()).toBeNull();
  });

  it("browser store：固定键名读写；removeItem 清空", () => {
    const backing = new Map<string, string>();
    const storage: Storage = {
      get length() {
        return backing.size;
      },
      clear: () => {
        backing.clear();
      },
      getItem: (k) => (backing.has(k) ? backing.get(k)! : null),
      key: () => null,
      removeItem: (k) => {
        backing.delete(k);
      },
      setItem: (k, v) => {
        backing.set(k, v);
      },
    };
    const store = createBrowserTokenStore(storage);
    expect(store.get()).toBeNull();
    store.set("tok-3");
    expect(backing.get(TOKEN_STORAGE_KEY)).toBe("tok-3");
    store.set(null);
    expect(backing.has(TOKEN_STORAGE_KEY)).toBe(false);
  });

  it("browser store：隐私模式异常全部吞掉不抛", () => {
    const throwing: Storage = {
      get length() {
        throw new Error("nope");
      },
      clear: () => {},
      getItem: () => {
        throw new Error("nope");
      },
      key: () => null,
      removeItem: () => {
        throw new Error("nope");
      },
      setItem: () => {
        throw new Error("nope");
      },
    };
    const hostile = createBrowserTokenStore(throwing);
    expect(() => {
      hostile.set("x");
      hostile.set(null);
    }).not.toThrow();
    expect(hostile.get()).toBeNull();
  });
});

describe("pairingErrorMessage", () => {
  it("UnauthorizedError 用自带文案", () => {
    expect(pairingErrorMessage(new UnauthorizedError())).toBe("配对已失效，请重新配对");
  });

  it("普通 Error 透传 message", () => {
    expect(pairingErrorMessage(new Error("网络不佳"))).toBe("网络不佳");
  });

  it("其他值走默认文案", () => {
    expect(pairingErrorMessage("随机字符串")).toBe("配对失败，请重试");
    expect(pairingErrorMessage(undefined)).toBe("配对失败，请重试");
    expect(pairingErrorMessage({ weird: true })).toBe("配对失败，请重试");
  });
});
