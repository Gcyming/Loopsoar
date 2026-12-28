/**
 * 浏览器登录凭据库 + 待保存快照 + 网页 preload 凭据通道：
 *   · 密码加密落盘（磁盘无明文）/ 按 origin 作用域 / 同用户名 upsert / 删除 / 系统加密不可用拒绝保存；
 *   · 待保存快照内存隔离、TTL、取走即消费；
 *   · IPC 发送者校验：非浏览器标签页、子帧、跨 origin 一律拒绝；提交通道允许导航竞态（senderFrame.url 已变）。
 */
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  CREDENTIAL_CHANNELS,
  CREDENTIAL_OPEN_MANAGER_CHANNEL,
  CredentialError,
  CredentialStore,
  PendingSubmissions,
  cleanCredentialUrl,
  normalizeOrigin,
  registerCredentialIpc,
  type CredentialCryptoBackend,
  type CredentialIpcEvent,
} from "../../packages/shell/src/main/credentialStore.ts";

const fakeBackend: CredentialCryptoBackend = {
  available: true,
  encrypt: (plain: string) => Buffer.from(`enc:${plain.split("").reverse().join("")}`, "utf8"),
  decrypt: (buf: Buffer) => buf.toString("utf8").replace(/^enc:/, "").split("").reverse().join(""),
};

const unavailableBackend: CredentialCryptoBackend = {
  available: false,
  encrypt: () => {
    throw new Error("should not be called");
  },
  decrypt: () => {
    throw new Error("should not be called");
  },
};

const ORIGIN = "https://www.lofter.com";
const ORIGIN_B = "https://example.com";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "loopsoar-cred-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("origin / url 规范化", () => {
  it("只接受 http(s) origin 并小写 host", () => {
    expect(normalizeOrigin("https://WWW.Lofter.com/front/login?x=1")).toBe("https://www.lofter.com");
    expect(normalizeOrigin("http://127.0.0.1:8080/login")).toBe("http://127.0.0.1:8080");
    expect(normalizeOrigin("file:///etc/passwd")).toBe("");
    expect(normalizeOrigin("javascript:alert(1)")).toBe("");
    expect(normalizeOrigin("about:blank")).toBe("");
    expect(normalizeOrigin("not a url")).toBe("");
  });

  it("清理登录地址：去 query/hash，跨 origin 回退到 origin", () => {
    expect(cleanCredentialUrl("https://www.lofter.com/front/login?token=secret#x", ORIGIN)).toBe(
      "https://www.lofter.com/front/login",
    );
    expect(cleanCredentialUrl("https://evil.example/steal", ORIGIN)).toBe(ORIGIN);
  });
});

describe("CredentialStore", () => {
  it("保存后磁盘无明文；list 不含密码；getSecret 还原；同用户名 upsert", () => {
    const file = path.join(root, "browser-credentials.json");
    const store = new CredentialStore(file, fakeBackend);
    const saved = store.save({ origin: ORIGIN, username: "alice", password: "p@ssw0rd!", url: `${ORIGIN}/front/login?a=1` });

    const raw = readFileSync(file, "utf8");
    expect(raw).not.toContain("p@ssw0rd!");
    expect(raw).not.toContain("p@ssw0rd!".split("").reverse().join("")); // 密文也被 base64 包裹
    const list = store.list(ORIGIN);
    expect(list).toHaveLength(1);
    expect(list[0]).toEqual({ id: saved.id, username: "alice", url: `${ORIGIN}/front/login`, updatedAt: expect.any(Number) });
    expect(JSON.stringify(list)).not.toContain("p@ssw0rd");
    expect(store.getSecret(ORIGIN, saved.id).password).toBe("p@ssw0rd!");
    expect(store.getSecret(ORIGIN, saved.id).url).toBe(`${ORIGIN}/front/login`);

    const updated = store.save({ origin: ORIGIN, username: "alice", password: "new-secret", url: `${ORIGIN}/signin` });
    expect(updated.id).toBe(saved.id);
    expect(store.list(ORIGIN)).toHaveLength(1);
    expect(store.getSecret(ORIGIN, saved.id).password).toBe("new-secret");
  });

  it("按 origin 隔离：不同站点互不可见，不能跨站读取/删除", () => {
    const store = new CredentialStore(path.join(root, "browser-credentials.json"), fakeBackend);
    const a = store.save({ origin: ORIGIN, username: "alice", password: "a-secret" });
    store.save({ origin: ORIGIN_B, username: "bob", password: "b-secret" });
    expect(store.list(ORIGIN).map((e) => e.username)).toEqual(["alice"]);
    expect(store.list(ORIGIN_B).map((e) => e.username)).toEqual(["bob"]);
    expect(store.list("https://sub.lofter.com").length).toBe(0);
    expect(() => store.getSecret(ORIGIN_B, a.id)).toThrow(CredentialError);
    expect(store.remove(ORIGIN_B, a.id)).toBe(false);
    expect(store.remove(ORIGIN, a.id)).toBe(true);
    expect(store.list(ORIGIN)).toHaveLength(0);
  });

  it("系统加密不可用时拒绝保存，且不创建文件", () => {
    const file = path.join(root, "browser-credentials.json");
    const store = new CredentialStore(file, unavailableBackend);
    expect(store.available()).toBe(false);
    expect(() => store.save({ origin: ORIGIN, username: "alice", password: "x" })).toThrow(/安全存储不可用/);
    expect(existsSync(file)).toBe(false);
  });

  it("解密失败 / 不存在的记录抛可读错误", () => {
    const file = path.join(root, "browser-credentials.json");
    const store = new CredentialStore(file, fakeBackend);
    const saved = store.save({ origin: ORIGIN, username: "alice", password: "secret" });
    const broken = new CredentialStore(file, {
      available: true,
      encrypt: fakeBackend.encrypt,
      decrypt: () => {
        throw new Error("dpapi failed");
      },
    });
    expect(() => broken.getSecret(ORIGIN, saved.id)).toThrow(/解密失败/);
    expect(() => store.getSecret(ORIGIN, "missing-id")).toThrow(/未找到/);
  });

  it("损坏的文件当空库处理；上限淘汰最旧记录且保留刚写入的", () => {
    const file = path.join(root, "browser-credentials.json");
    const store = new CredentialStore(file, fakeBackend, { maxPerOrigin: 2, now: () => 1000 });
    store.save({ origin: ORIGIN, username: "u1", password: "p1" });
    store.save({ origin: ORIGIN, username: "u2", password: "p2" });
    store.save({ origin: ORIGIN, username: "u3", password: "p3" });
    const names = store.list(ORIGIN).map((e) => e.username);
    expect(names).toContain("u3");
    expect(names.length).toBe(2);

    const brokenFile = path.join(root, "broken.json");
    const brokenStore = new CredentialStore(brokenFile, fakeBackend);
    // 先 save 触发建立文件再直接写入坏 JSON（模拟半写/手动损坏）
    brokenStore.save({ origin: ORIGIN, username: "u", password: "p" });
    require_write(brokenFile, "{not json");
    const reloaded = new CredentialStore(brokenFile, fakeBackend);
    expect(reloaded.list(ORIGIN)).toEqual([]);
    expect(() => reloaded.save({ origin: ORIGIN, username: "u", password: "p" })).not.toThrow();
  });

  it("密码库整页：跨站只列元数据，按站点与时间排序，输出永不含密文或旧密码", () => {
    const file = path.join(root, "vault.json");
    const store = new CredentialStore(file, fakeBackend, { now: () => 5000 });
    const a = store.save({ origin: ORIGIN, username: "alice", password: "first-secret", url: `${ORIGIN}/login` });
    store.save({ origin: ORIGIN_B, username: "bob", password: "second-secret", url: `${ORIGIN_B}/login` });
    const all = store.listAll();
    expect(all.map((entry) => entry.origin)).toEqual([ORIGIN_B, ORIGIN]);
    expect(all.find((entry) => entry.id === a.id)).toMatchObject({
      username: "alice", origin: ORIGIN, url: `${ORIGIN}/login`, createdAt: 5000, updatedAt: 5000,
    });
    expect(JSON.stringify(all)).not.toContain("first-secret");
    expect(JSON.stringify(all)).not.toContain("cipher");
    // 旧的按站点的列表格式保持兼容。
    expect(store.list(ORIGIN)[0]).toEqual({ id: a.id, username: "alice", url: `${ORIGIN}/login`, updatedAt: 5000 });
  });

  it("密码库更新：只改用户名不动密码；只改密码不动账号，加密落盘且可重载", () => {
    let clock = 1000;
    const file = path.join(root, "vault-update.json");
    const store = new CredentialStore(file, fakeBackend, { now: () => clock });
    const original = store.save({ origin: ORIGIN, username: "alice", password: "old-password", url: `${ORIGIN}/signin` });
    clock = 2000;
    const renamed = store.updateById(original.id, { username: "  alice-new  " });
    expect(renamed).toMatchObject({ id: original.id, origin: ORIGIN, username: "alice-new", updatedAt: 2000 });
    expect(store.getSecret(ORIGIN, original.id).password).toBe("old-password");

    clock = 3000;
    const changed = store.updateById(original.id, { password: " new password " });
    expect(changed).toMatchObject({ username: "alice-new", updatedAt: 3000 });
    expect(store.getSecret(ORIGIN, original.id).password).toBe(" new password ");
    const raw = readFileSync(file, "utf8");
    expect(raw).not.toContain("old-password");
    expect(raw).not.toContain("new password");
    const reloaded = new CredentialStore(file, fakeBackend);
    expect(reloaded.getSecret(ORIGIN, original.id).password).toBe(" new password ");
    expect(reloaded.listAll()).toHaveLength(1);
  });

  it("密码库更新拒绝空密码/过长输入/同站重名/无修改；失败后原数据不变", () => {
    const store = new CredentialStore(path.join(root, "vault-invalid.json"), fakeBackend);
    const a = store.save({ origin: ORIGIN, username: "alice", password: "secret-a" });
    const b = store.save({ origin: ORIGIN, username: "bob", password: "secret-b" });
    expect(() => store.updateById(a.id, { username: "" })).not.toThrow();
    expect(store.getSecret(ORIGIN, a.id).username).toBe("");
    expect(() => store.updateById(a.id, { username: "bob" })).toThrow(/同名/);
    expect(() => store.updateById(a.id, { password: "" })).toThrow(/不能为空|为空/);
    expect(() => store.updateById(a.id, { password: "x".repeat(4097) })).toThrow(/长度/);
    expect(() => store.updateById("missing", { username: "nobody" })).toThrow(/未找到/);
    expect(store.getSecret(ORIGIN, a.id)).toMatchObject({ username: "", password: "secret-a" });
    expect(store.getSecret(ORIGIN, b.id).password).toBe("secret-b");
    // 后端为空但空串相等时，也没有需要持久化的修改。
    expect(() => store.updateById(a.id, {})).toThrow(/没有需要保存/);
  });

  it("落盘失败时 save / update / remove 均不污染内存，下一次读取仍是旧值", () => {
    const file = path.join(root, "vault-persist-fail.json");
    const store = new CredentialStore(file, fakeBackend);
    const saved = store.save({ origin: ORIGIN, username: "alice", password: "old-secret" });
    // 用同名目录堵住 rename 目标，稳定制造落盘失败（不依赖 Windows 只读位/权限行为）。
    rmSync(file, { force: true });
    mkdirSync(file);
    expect(() => store.updateById(saved.id, { username: "changed", password: "new-secret" })).toThrow();
    expect(store.getSecret(ORIGIN, saved.id)).toMatchObject({ username: "alice", password: "old-secret" });
    expect(() => store.save({ origin: ORIGIN, username: "alice", password: "second-secret" })).toThrow();
    expect(store.getSecret(ORIGIN, saved.id).password).toBe("old-secret");
    expect(() => store.save({ origin: ORIGIN, username: "bob", password: "b-secret" })).toThrow();
    expect(store.list(ORIGIN).map((entry) => entry.username)).toEqual(["alice"]);
    expect(() => store.removeById(saved.id)).toThrow();
    expect(store.listAll().map((entry) => entry.id)).toEqual([saved.id]);
  });

  it("密码库按 id 删除：不依赖来源站点，幂等且不误删其它账号", () => {
    const file = path.join(root, "vault-remove.json");
    const store = new CredentialStore(file, fakeBackend);
    const a = store.save({ origin: ORIGIN, username: "alice", password: "a" });
    const b = store.save({ origin: ORIGIN_B, username: "bob", password: "b" });
    expect(store.removeById(a.id)).toBe(true);
    expect(store.removeById(a.id)).toBe(false);
    expect(store.listAll().map((entry) => entry.id)).toEqual([b.id]);
    expect(new CredentialStore(file, fakeBackend).getSecret(ORIGIN_B, b.id).password).toBe("b");
    expect(() => store.getSecret(ORIGIN, a.id)).toThrow(/未找到/);
  });
});

import { mkdirSync, writeFileSync } from "node:fs";
function require_write(file: string, content: string): void {
  writeFileSync(file, content, "utf8");
}

describe("PendingSubmissions", () => {
  it("按 webContentsId + origin 隔离；取走即消费；TTL 过期清理", () => {
    let clock = 10_000;
    const pending = new PendingSubmissions({ now: () => clock, ttlMs: 5000 });
    pending.put(1, { origin: ORIGIN, username: "alice", password: "secret", url: `${ORIGIN}/login` });
    expect(pending.take(2, ORIGIN)).toBeNull();
    expect(pending.take(1, ORIGIN_B)).toBeNull(); // origin 不符不消费
    expect(pending.size()).toBe(1);
    const taken = pending.take(1, ORIGIN);
    expect(taken && taken.password).toBe("secret");
    expect(pending.take(1, ORIGIN)).toBeNull(); // 已消费

    pending.put(3, { origin: ORIGIN, username: "b", password: "p", url: ORIGIN });
    clock += 5001;
    expect(pending.take(3, ORIGIN)).toBeNull();
    expect(pending.size()).toBe(0);

    pending.put(4, { origin: ORIGIN, username: "c", password: "p", url: ORIGIN });
    pending.clear(4);
    expect(pending.take(4, ORIGIN)).toBeNull();
  });

  it("跨站登录：主帧跳转或 referrer 可授权取回一次；保存授权仅对原登录站点生效", () => {
    let clock = 20_000;
    const pending = new PendingSubmissions({ now: () => clock, ttlMs: 10_000 });
    pending.put(11, { origin: ORIGIN, username: "alice", password: "secret", url: `${ORIGIN}/login` });
    expect(pending.take(11, ORIGIN_B)).toBeNull(); // 没发生跨站导航 / 没有 referrer，拒绝
    pending.markNavigated(11, `${ORIGIN_B}/home`);
    expect(pending.take(11, ORIGIN_B)?.password).toBe("secret");
    expect(pending.canSaveTaken(11, ORIGIN_B, ORIGIN)).toBe(true);
    expect(pending.canSaveTaken(11, ORIGIN_B, "https://evil.example")).toBe(false);
    expect(pending.canSaveTaken(11, ORIGIN, ORIGIN)).toBe(false);
    pending.completeSave(11);
    expect(pending.canSaveTaken(11, ORIGIN_B, ORIGIN)).toBe(false);

    // referrer 兜底：即便 IPC 晚于导航提交，只要新文档 referrer 指向原登录站点且仍在宽限期内即可。
    pending.put(12, { origin: ORIGIN, username: "bob", password: "pw", url: `${ORIGIN}/login` });
    expect(pending.take(12, ORIGIN_B, { referrer: "https://evil.example/" })).toBeNull();
    expect(pending.take(12, ORIGIN_B, { referrer: `${ORIGIN}/login` })?.username).toBe("bob");
    pending.clear(12);
    expect(pending.canSaveTaken(12, ORIGIN_B, ORIGIN)).toBe(false);

    // 宽限期过后，referrer / 导航都不能再取旧提交。
    pending.put(13, { origin: ORIGIN, username: "carol", password: "pw", url: `${ORIGIN}/login` });
    clock += 60_001;
    expect(pending.take(13, ORIGIN_B, { referrer: `${ORIGIN}/login` })).toBeNull();
  });
});

describe("registerCredentialIpc", () => {
  const handlers = new Map<string, (event: CredentialIpcEvent, ...args: unknown[]) => unknown>();
  const ipc = {
    handle(channel: string, listener: (event: CredentialIpcEvent, ...args: unknown[]) => unknown) {
      handlers.set(channel, listener);
    },
  };
  const frame = (url: string) => ({ url, parent: null });
  const eventFor = (senderId: number, url: string) =>
    ({ sender: { id: senderId, getURL: () => url, mainFrame: frame(url) }, senderFrame: frame(url) }) as CredentialIpcEvent;
  const call = async (channel: string, event: CredentialIpcEvent, payload: unknown) => {
    const fn = handlers.get(channel);
    if (!fn) throw new Error(`no handler ${channel}`);
    return (await fn(event, payload)) as Record<string, unknown>;
  };

  let store: CredentialStore;
  let pending: PendingSubmissions;
  let clock: number;
  beforeEach(() => {
    handlers.clear();
    clock = 50_000;
    store = new CredentialStore(path.join(root, "browser-credentials.json"), fakeBackend, { now: () => clock });
    pending = new PendingSubmissions({ now: () => clock });
    registerCredentialIpc({ ipc, hasWebContents: (id) => id === 101 || id === 102, store, pending });
  });

  it("注册 7 个凭据通道与独立的打开密码库通道", () => {
    expect([...handlers.keys()].sort()).toEqual([...Object.values(CREDENTIAL_CHANNELS), CREDENTIAL_OPEN_MANAGER_CHANNEL].sort());
  });

  it("非浏览器标签页发送者全部拒绝", async () => {
    const ev = eventFor(999, `${ORIGIN}/login`);
    for (const channel of [...Object.values(CREDENTIAL_CHANNELS), CREDENTIAL_OPEN_MANAGER_CHANNEL]) {
      const res = await call(channel, ev, { url: `${ORIGIN}/login`, username: "a", password: "b" });
      expect(res.ok).toBe(false);
      expect(String(res.error)).toContain("来源");
    }
  });

  it("网页请求打开密码库：仅浏览器主帧可触发回调，非网页来源拒绝且不冒泡到壳层", async () => {
    let opened = 0;
    handlers.clear();
    registerCredentialIpc({
      ipc, hasWebContents: (id) => id === 101, store, pending,
      onOpenManager: () => { opened += 1; },
    });
    expect(await call(CREDENTIAL_OPEN_MANAGER_CHANNEL, eventFor(101, `${ORIGIN}/login`), {})).toEqual({ ok: true });
    expect(opened).toBe(1);
    // 不可解析为 http(s) 的页面不能打开应用内部管理页。
    expect((await call(CREDENTIAL_OPEN_MANAGER_CHANNEL, eventFor(101, "about:blank"), {})).ok).toBe(false);
    expect((await call(CREDENTIAL_OPEN_MANAGER_CHANNEL, eventFor(101, "file:///tmp/a.html"), {})).ok).toBe(false);
    expect(opened).toBe(1);
    const sub = {
      sender: { id: 101, getURL: () => `${ORIGIN}/login`, mainFrame: frame(`${ORIGIN}/login`) },
      senderFrame: { ...frame(`${ORIGIN}/login`), parent: {} },
    } as unknown as CredentialIpcEvent;
    expect((await call(CREDENTIAL_OPEN_MANAGER_CHANNEL, sub, {})).ok).toBe(false);
    expect(opened).toBe(1);
  });

  it("子帧 / 跨 origin 拒绝；list 响应不含密码", async () => {
    const sub = {
      sender: { id: 101, getURL: () => `${ORIGIN}/login`, mainFrame: frame(`${ORIGIN}/login`) },
      senderFrame: { ...frame(`${ORIGIN}/inner`), parent: {} },
    } as unknown as CredentialIpcEvent;
    expect((await call(CREDENTIAL_CHANNELS.list, sub, { url: `${ORIGIN}/login` })).ok).toBe(false);

    await call(CREDENTIAL_CHANNELS.save, eventFor(101, `${ORIGIN}/login`), {
      username: "alice",
      password: "secret",
      url: `${ORIGIN}/login`,
    });
    const crossed = await call(CREDENTIAL_CHANNELS.list, eventFor(101, `${ORIGIN}/login`), { url: `${ORIGIN_B}/x` });
    expect(crossed.ok).toBe(false);
    const list = await call(CREDENTIAL_CHANNELS.list, eventFor(101, `${ORIGIN}/login`), { url: `${ORIGIN}/login` });
    expect(list.ok).toBe(true);
    expect(JSON.stringify(list)).not.toContain("secret");
    expect((list.entries as unknown[]).length).toBe(1);
  });

  it("pending-put 允许导航竞态（发送帧 origin 已变）；随后目标页 pending-take 取走并消费；fill/save/delete 端到端", async () => {
    const loginEv = eventFor(101, `${ORIGIN}/login`);
    const put = await call(CREDENTIAL_CHANNELS.pendingPut, loginEv, {
      username: " alice ",
      password: " secret ",
      url: `${ORIGIN}/login?from=home`,
    });
    expect(put.ok).toBe(true);

    // 另一标签页取不到
    const otherTab = await call(CREDENTIAL_CHANNELS.pendingTake, eventFor(102, `${ORIGIN}/home`), { url: `${ORIGIN}/home` });
    expect(otherTab.pending).toBeNull();

    // 同标签页跳到 /home（new document）后取走
    const homeEv = eventFor(101, `${ORIGIN}/home`);
    const take = await call(CREDENTIAL_CHANNELS.pendingTake, homeEv, { url: `${ORIGIN}/home` });
    expect(take.ok).toBe(true);
    expect(take.pending).toEqual({ origin: ORIGIN, username: "alice", password: " secret ", url: `${ORIGIN}/login` });
    const again = await call(CREDENTIAL_CHANNELS.pendingTake, homeEv, { url: `${ORIGIN}/home` });
    expect(again.pending).toBeNull();

    // 用户同意保存（密码保留首尾空格）
    const save = await call(CREDENTIAL_CHANNELS.save, homeEv, { username: "alice", password: " secret ", url: `${ORIGIN}/login` });
    expect(save.ok).toBe(true);
    const id = (save.entry as { id: string }).id;
    const fill = await call(CREDENTIAL_CHANNELS.fill, homeEv, { url: `${ORIGIN}/home`, id });
    expect(fill.ok).toBe(true);
    expect(fill.password).toBe(" secret ");
    expect(fill.username).toBe("alice");

    const del = await call(CREDENTIAL_CHANNELS.remove, homeEv, { url: `${ORIGIN}/home`, id });
    expect(del).toEqual({ ok: true, removed: true });
    expect((await call(CREDENTIAL_CHANNELS.list, homeEv, { url: `${ORIGIN}/home` })).entries).toEqual([]);
  });

  it("跨站 SSO 跳转后可在新页面取回快照并保存到原登录 origin", async () => {
    const navListeners = new Map<string, (...args: unknown[]) => void>();
    const loginEvent = {
      sender: {
        id: 101,
        getURL: () => `${ORIGIN}/login`,
        mainFrame: frame(`${ORIGIN}/login`),
        on: (name: string, listener: (...args: unknown[]) => void) => {
          navListeners.set(name, listener);
        },
      },
      senderFrame: frame(`${ORIGIN}/login`),
    } as unknown as CredentialIpcEvent;
    expect((await call(CREDENTIAL_CHANNELS.pendingPut, loginEvent, {
      username: "alice",
      password: "secret",
      url: `${ORIGIN}/login`,
    })).ok).toBe(true);

    const destination = eventFor(101, `${ORIGIN_B}/home`);
    expect((await call(CREDENTIAL_CHANNELS.pendingTake, destination, {
      url: `${ORIGIN_B}/home`,
      referrer: "",
    })).pending).toBeNull();
    expect(navListeners.has("did-navigate")).toBe(true);
    navListeners.get("did-navigate")?.({}, `${ORIGIN_B}/home`);

    const take = await call(CREDENTIAL_CHANNELS.pendingTake, destination, {
      url: `${ORIGIN_B}/home`,
      referrer: "",
    });
    expect(take.ok).toBe(true);
    expect(take.pending).toEqual({
      origin: ORIGIN,
      username: "alice",
      password: "secret",
      url: `${ORIGIN}/login`,
    });

    const saved = await call(CREDENTIAL_CHANNELS.save, destination, {
      url: `${ORIGIN}/login`,
      username: "alice",
      password: "secret",
    });
    expect(saved.ok).toBe(true);
    expect((await call(CREDENTIAL_CHANNELS.list, eventFor(101, `${ORIGIN}/login`), {
      url: `${ORIGIN}/login`,
    })).entries).toHaveLength(1);
    expect((await call(CREDENTIAL_CHANNELS.list, destination, {
      url: `${ORIGIN_B}/home`,
    })).entries).toEqual([]);
  });

  it("未取回快照时跨 origin 保存被拒绝，不能借此写入其它站点凭据", async () => {
    const wrong = await call(CREDENTIAL_CHANNELS.save, eventFor(101, `${ORIGIN_B}/home`), {
      url: `${ORIGIN}/login`,
      username: "mallory",
      password: "secret",
    });
    expect(wrong.ok).toBe(false);
    expect(String(wrong.error)).toContain("来源不匹配");
    expect((await call(CREDENTIAL_CHANNELS.list, eventFor(101, `${ORIGIN}/login`), {
      url: `${ORIGIN}/login`,
    })).entries).toEqual([]);
  });

  it("加密不可用时 save 返回可读错误，不落盘", async () => {
    handlers.clear();
    const file = path.join(root, "unavailable.json");
    registerCredentialIpc({
      ipc,
      hasWebContents: () => true,
      store: new CredentialStore(file, unavailableBackend),
      pending,
    });
    const res = await call(CREDENTIAL_CHANNELS.save, eventFor(1, `${ORIGIN}/login`), {
      username: "a",
      password: "b",
      url: `${ORIGIN}/login`,
    });
    expect(res.ok).toBe(false);
    expect(String(res.error)).toContain("安全存储不可用");
    expect(existsSync(file)).toBe(false);
  });
});
