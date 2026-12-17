/**
 * 远程访问三档模式（core/device/mode）：安全底线用例。
 *
 * 移植自「远程连接」项目的 44 项自研断言（test/mode.test.mjs 34 + test/mode-cross.test.mjs 10），
 * 一条 check 一个 it。这些用例守的不是功能，而是**泄露与越权**：
 *   · status() 永不回传批准码（回了就等于批准流程失效）；
 *   · 升 full 必须有本机批准的码，远程侧无论怎么申请都拿不到；
 *   · 降档永远免确认（安全方向不能被卡住）；
 *   · 空闲降级真的会发生（用户忘了降档不该变成长期敞开）；
 *   · mode.json 只存 mode/since（这个文件会经 HTTP 给远程侧看）。
 */
import { describe, expect, it } from "vitest";
import {
  ACCESS_MODE_META,
  AccessModeController,
  ENDPOINT_REQUIRES,
  levelAllows,
  modeAllows,
  modeRank,
  requiredModeFor,
  type AccessMode,
  type AccessStore,
  type PendingApproval,
} from "../../packages/core/src/device/mode.ts";

/** 内存版 store：等价于两端各自的文件实现（桌面 shell / 手机宿主）。 */
function memStore(seed: { mode?: AccessMode; since?: number } = {}) {
  const box: {
    state: { mode: unknown; since: unknown } | null;
    pending: PendingApproval | null;
  } = {
    state: seed.mode ? { mode: seed.mode, since: seed.since ?? 1 } : null,
    pending: null,
  };
  const store: AccessStore = {
    readState: () => (box.state ? { ...box.state } : null),
    saveState: (s) => {
      box.state = { mode: s.mode, since: s.since };
    },
    readPending: () => (box.pending ? { ...box.pending } : null),
    savePending: (p) => {
      box.pending = p ? { ...p } : null;
    },
  };
  return { store, box };
}

function controller(over: { mode?: AccessMode; codes?: string[]; clock?: { t: number } } = {}) {
  const { store, box } = memStore({ mode: over.mode });
  const clock = over.clock ?? { t: 1_000_000 };
  const codes = [...(over.codes ?? ["935138", "112233", "445566"])];
  const c = new AccessModeController(store, {
    now: () => clock.t,
    genCode: () => codes.shift() ?? "000000",
  });
  return { c, box, clock, store };
}

describe("三档模式：初始与能力边界", () => {
  it("初始是 view（fail-closed，绝不以 full 开局）", () => {
    const { c } = controller();
    expect(c.current()).toBe("view");
  });

  it("view 不能执行命令，但能看屏幕", () => {
    expect(modeAllows("view", "full")).toBe(false);
    expect(modeAllows("view", "view")).toBe(true);
  });

  it("chat 能对话、不能执行", () => {
    expect(modeAllows("chat", "chat")).toBe(true);
    expect(modeAllows("chat", "full")).toBe(false);
  });

  it("full 能执行", () => {
    expect(modeAllows("full", "full")).toBe(true);
  });

  it("rank 顺序 view < chat < full", () => {
    expect(modeRank("view")).toBeLessThan(modeRank("chat"));
    expect(modeRank("chat")).toBeLessThan(modeRank("full"));
  });

  it("未知档位一律不放行（不是抛错，是 false）", () => {
    expect(modeAllows("root", "view")).toBe(false);
    expect(modeAllows(undefined, "view")).toBe(false);
  });

  it("L5 系统操作在任何档位都不放行", () => {
    for (const mode of ["view", "chat", "full"] as const) {
      expect(levelAllows(mode, 5)).toBe(false);
    }
  });

  it("档位等级与沙箱等级对齐：view≤1 / chat≤2 / full≤4", () => {
    expect(ACCESS_MODE_META.view.level).toBe(1);
    expect(ACCESS_MODE_META.chat.level).toBe(2);
    expect(ACCESS_MODE_META.full.level).toBe(4);
    expect(levelAllows("view", 1)).toBe(true);
    expect(levelAllows("view", 2)).toBe(false);
    expect(levelAllows("chat", 2)).toBe(true);
    expect(levelAllows("chat", 3)).toBe(false);
    expect(levelAllows("full", 4)).toBe(true);
  });
});

describe("三档模式：端点门禁表", () => {
  it("view 能打截图与只读端点", () => {
    for (const path of ["/health", "/api/screenshot", "/api/read-file", "/api/list-dir", "/api/processes"]) {
      expect(requiredModeFor(path)).toBe("view");
    }
  });

  it("执行/写盘/输入注入要求 full", () => {
    for (const path of ["/api/exec", "/api/write-file", "/api/input", "/ws"]) {
      expect(requiredModeFor(path)).toBe("full");
    }
  });

  it("对话端点要求 chat", () => {
    expect(requiredModeFor("/api/chat")).toBe("chat");
  });

  it("带查询串也能命中（/api/read-file?path=…）", () => {
    expect(requiredModeFor("/api/read-file?path=C:/x")).toBe("view");
    expect(ENDPOINT_REQUIRES["/api/read-file"]).toBe("view");
  });

  it("未登记的端点兜底 full（加端点忘了登记 → 多批准一次，不是默认放开）", () => {
    expect(requiredModeFor("/api/brand-new-thing")).toBe("full");
  });
});

describe("三档模式：升档流程", () => {
  it("view→chat 直接成功（免批准）", () => {
    const { c } = controller();
    const out = c.request("chat");
    expect(out).toMatchObject({ ok: true, mode: "chat" });
    expect(c.current()).toBe("chat");
  });

  it("chat→full 被挡，返回 local_approval_required", () => {
    const { c } = controller({ mode: "chat" });
    const out = c.request("full");
    expect(out.ok).toBe(false);
    expect(out).toMatchObject({ code: "local_approval_required" });
    expect(c.current()).toBe("chat");
  });

  it("升 full 申请会落 pending", () => {
    const { c, box } = controller({ mode: "chat" });
    c.request("full");
    expect(box.pending).not.toBeNull();
    expect(c.status().pending).not.toBeNull();
  });

  it("status() 永不返回批准码（安全关键）", () => {
    const { c } = controller({ mode: "chat", codes: ["935138"] });
    c.request("full");
    const status = c.status();
    const serialized = JSON.stringify(status);
    expect(serialized).not.toContain("935138");
    expect(Object.keys(status.pending ?? {})).not.toContain("code");
    // 但本机视角看得到
    expect(c.pendingCode()).toBe("935138");
  });

  it("第二次申请复用未过期申请，不新建码", () => {
    const { c, box } = controller({ mode: "chat", codes: ["935138", "999999"] });
    c.request("full");
    const first = box.pending?.code;
    c.request("full");
    expect(box.pending?.code).toBe(first);
    expect(box.pending?.code).toBe("935138");
  });

  it("错误码被拒，且 pending 保留（可以再试）", () => {
    const { c, box } = controller({ mode: "chat" });
    c.request("full");
    const out = c.approve("000000");
    expect(out).toMatchObject({ ok: false, code: "bad_code" });
    expect(box.pending).not.toBeNull();
    expect(c.current()).toBe("chat");
  });

  it("正确码批准成功 → full", () => {
    const { c } = controller({ mode: "chat", codes: ["935138"] });
    c.request("full");
    expect(c.approve("935138")).toMatchObject({ ok: true, mode: "full" });
    expect(c.current()).toBe("full");
  });

  it("批准后 pending 清空", () => {
    const { c, box } = controller({ mode: "chat", codes: ["935138"] });
    c.request("full");
    c.approve("935138");
    expect(box.pending).toBeNull();
    expect(c.status().pending).toBeNull();
  });

  it("过期申请被拒（超 5 分钟）", () => {
    const clock = { t: 1_000_000 };
    const { c } = controller({ mode: "chat", codes: ["935138"], clock });
    c.request("full");
    clock.t += 5 * 60 * 1000 + 1;
    expect(c.approve("935138")).toMatchObject({ ok: false, code: "expired" });
  });

  it("过期后 pending 清空", () => {
    const clock = { t: 1_000_000 };
    const { c, box } = controller({ mode: "chat", codes: ["935138"], clock });
    c.request("full");
    clock.t += 5 * 60 * 1000 + 1;
    c.approve("935138");
    expect(box.pending).toBeNull();
  });

  it("批准码连续错误到上限后作废本次申请", () => {
    const { c, box } = controller({ mode: "chat" });
    c.request("full");
    let last;
    for (let i = 0; i < 5; i += 1) last = c.approve("000000");
    expect(last).toMatchObject({ ok: false, code: "bad_code", remaining: 0 });
    expect(box.pending).toBeNull();
  });

  it("没有申请时批准被拒（no_pending）", () => {
    const { c } = controller({ mode: "chat" });
    expect(c.approve("935138")).toMatchObject({ ok: false, code: "no_pending" });
  });

  it("view→full 仍需批准（不能跳级绕开）", () => {
    const { c } = controller();
    expect(c.request("full")).toMatchObject({ ok: false, code: "local_approval_required" });
    expect(c.current()).toBe("view");
  });

  it("未知目标档位被拒", () => {
    const { c } = controller();
    expect(c.request("root")).toMatchObject({ ok: false, code: "unknown_mode" });
  });
});

describe("三档模式：降档与强制", () => {
  it("full→view 免批准", () => {
    const { c } = controller({ mode: "full" });
    expect(c.request("view")).toMatchObject({ ok: true, mode: "view" });
    expect(c.current()).toBe("view");
  });

  it("本机 force 直接到 full（绕过申请，仅供本机工具）", () => {
    const { c } = controller();
    c.force("full");
    expect(c.current()).toBe("full");
  });

  it("本机 force 降档并清 pending", () => {
    const { c, box } = controller({ mode: "chat" });
    c.request("full");
    expect(box.pending).not.toBeNull();
    c.force("view");
    expect(c.current()).toBe("view");
    expect(box.pending).toBeNull();
  });

  it("deny 清掉 pending 但不改档位", () => {
    const { c, box } = controller({ mode: "chat" });
    c.request("full");
    c.deny();
    expect(box.pending).toBeNull();
    expect(c.current()).toBe("chat");
  });

  it("紧急降档后 pending 一起清空（不给残留申请留机会）", () => {
    const { c, box } = controller({ mode: "chat" });
    c.request("full");
    c.force("chat");
    expect(box.pending).toBeNull();
  });
});

describe("三档模式：空闲降级", () => {
  it("full 闲置 31 分钟 → chat（不是降到 view：对话没危险）", () => {
    const clock = { t: 1_000_000 };
    const { c } = controller({ mode: "full", clock });
    c.touch();
    clock.t += 31 * 60 * 1000;
    expect(c.current()).toBe("chat");
  });

  it("chat 闲置 121 分钟 → view", () => {
    const clock = { t: 1_000_000 };
    const { c } = controller({ mode: "chat", clock });
    c.touch();
    clock.t += 121 * 60 * 1000;
    expect(c.current()).toBe("view");
  });

  it("view 永不因空闲降级", () => {
    const clock = { t: 1_000_000 };
    const { c } = controller({ mode: "view", clock });
    clock.t += 999 * 60 * 60 * 1000;
    expect(c.current()).toBe("view");
  });

  it("touch() 本身就会触发降级（先判空闲再续命；顺序反了这条防线就静默失效）", () => {
    const clock = { t: 1_000_000 };
    const { c } = controller({ mode: "full", clock });
    c.touch();
    clock.t += 31 * 60 * 1000;
    // 关键：只调 touch()，不调 current()——远程请求走的就是这条路径
    expect(c.touch()).toBe("chat");
  });

  it("有请求就续命：刚 touch 过不会降级", () => {
    const clock = { t: 1_000_000 };
    const { c } = controller({ mode: "full", clock });
    clock.t += 29 * 60 * 1000;
    c.touch();
    clock.t += 29 * 60 * 1000;
    expect(c.current()).toBe("full");
  });

  it("降级会落盘（重启后不会偷偷回到 full）", () => {
    const clock = { t: 1_000_000 };
    const { c, box } = controller({ mode: "full", clock });
    clock.t += 31 * 60 * 1000;
    c.current();
    expect(box.state).toMatchObject({ mode: "chat" });
  });
});

describe("三档模式：持久化与跨进程", () => {
  it("mode.json 只存 mode 与 since（这个文件会被远程读到）", () => {
    const { c, box } = controller({ mode: "chat" });
    c.request("view");
    expect(Object.keys(box.state ?? {}).sort()).toEqual(["mode", "since"]);
  });

  it("新实例读到已落盘的档位", () => {
    const { c, store } = controller({ mode: "chat" });
    c.force("full");
    const again = new AccessModeController(store);
    expect(again.current()).toBe("full");
  });

  it("新实例读不到已被消费的 pending（批准是一次性的）", () => {
    const { c, store } = controller({ mode: "chat", codes: ["935138"] });
    c.request("full");
    c.approve("935138");
    const again = new AccessModeController(store);
    expect(again.status().pending).toBeNull();
    expect(again.pendingCode()).toBeNull();
  });

  it("外部改 mode.json 被感知（本机 CLI 批准 / 紧急降档，无需重启）", () => {
    const { c, box } = controller({ mode: "chat" });
    box.state = { mode: "full", since: 777 };
    expect(c.current()).toBe("full");
  });

  it("外部清掉 pending 后控制器不再认可旧码", () => {
    const { c, box } = controller({ mode: "chat", codes: ["935138"] });
    c.request("full");
    box.pending = null;
    expect(c.approve("935138")).toMatchObject({ ok: false, code: "no_pending" });
  });

  it("pending 落盘含 code / requestedAt / expiresAt / requester", () => {
    const { c, box } = controller({ mode: "chat", codes: ["935138"] });
    c.request("full", "203.0.113.9");
    expect(box.pending).toMatchObject({ code: "935138", requester: "203.0.113.9" });
    expect(box.pending?.expiresAt).toBeGreaterThan(box.pending?.requestedAt ?? 0);
  });

  it("坏掉的 mode.json 回落 view（不因文件损坏而放开）", () => {
    const { store, box } = memStore();
    box.state = { mode: "root", since: 1 };
    const c = new AccessModeController(store);
    expect(c.current()).toBe("view");
  });
});
