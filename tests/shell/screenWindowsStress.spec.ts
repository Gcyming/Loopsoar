import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  WindowsAgentClient,
  type WindowsObservedFrame,
  type WindowsResolvedTarget,
} from "../../packages/shell/src/main/screen/windowsAgentClient.ts";

const enabled =
  process.platform === "win32" &&
  process.env.LOOPSOAR_WINDOWS_STRESS_TEST === "1";
const CSC = path.join(
  process.env.WINDIR ?? "C:\\Windows",
  "Microsoft.NET",
  "Framework64",
  "v4.0.30319",
  "csc.exe",
);
const FW = path.dirname(CSC);
const FIXTURE_EXE = path.resolve(".tmp/windows-agent-test/windows_stress_fixture.exe");
const CONTROL_EXE = path.resolve(".tmp/windows-agent-test/windows_fixture_control.exe");

function compileHelpers(): void {
  fs.mkdirSync(path.dirname(FIXTURE_EXE), { recursive: true });
  execFileSync(CSC, [
    "/nologo",
    "/target:winexe",
    `/out:${FIXTURE_EXE}`,
    `/r:${path.join(FW, "System.Drawing.dll")}`,
    `/r:${path.join(FW, "System.Windows.Forms.dll")}`,
    path.resolve("packages/shell/tools/screen/windows_fixture.cs"),
  ], { windowsHide: true, stdio: "ignore" });
  execFileSync(CSC, [
    "/nologo",
    "/target:exe",
    `/out:${CONTROL_EXE}`,
    path.resolve("packages/shell/tools/screen/windows_fixture_control.cs"),
  ], { windowsHide: true, stdio: "ignore" });
}

function killTree(child: ChildProcess | null): void {
  if (!child?.pid) return;
  spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
}

async function waitFor<T>(read: () => Promise<T | null>, timeoutMs = 12_000): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error("WINDOWS_STRESS_TIMEOUT");
}

function cursorPosition(): string {
  return execFileSync("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    'Add-Type -AssemblyName System.Windows.Forms; $p=[System.Windows.Forms.Cursor]::Position; "$($p.X),$($p.Y)"',
  ], { encoding: "utf8", windowsHide: true }).trim();
}

async function stableCursor(): Promise<string | null> {
  const before = cursorPosition();
  await new Promise((resolve) => setTimeout(resolve, 70));
  return before === cursorPosition() ? before : null;
}

async function startFixture(args: string[] = ["--adversarial"]): Promise<ChildProcess> {
  const child = spawn(FIXTURE_EXE, args, { stdio: "ignore", windowsHide: false });
  await new Promise((resolve) => setTimeout(resolve, 650));
  return child;
}

async function pickTarget(client: WindowsAgentClient, title: string) {
  return waitFor(async () => {
    const windows = await client.pick();
    return windows.find((item) => item.title === title) ?? null;
  });
}

function confirmOf(frame: WindowsObservedFrame) {
  const control = frame.controls.find((item) => item.role === "button" && item.name === "确认操作");
  if (!control) throw new Error("confirm control missing");
  return control;
}

function moveWindow(pid: number, x: number, y: number, width = 825, height = 550): void {
  execFileSync(CONTROL_EXE, [
    "move",
    String(pid),
    String(x),
    String(y),
    String(width),
    String(height),
  ], { windowsHide: true, stdio: "ignore" });
}

describe("Windows 屏幕操纵极端压力", () => {
  it.skipIf(!enabled)("并发解析、篡改证据、陈旧代数和连续有效动作均不误点或崩溃", async () => {
    compileHelpers();
    let child: ChildProcess | null = null;
    const client = new WindowsAgentClient({ requestTimeoutMs: 12_000 });
    try {
      const cursorBefore = await stableCursor();
      child = await startFixture();
      await client.start();
      const candidate = await pickTarget(client, "Loopsoar Screen Fixture");
      const first = await client.observe(candidate.id, 1);
      const confirm = confirmOf(first);
      const target = await client.resolve(candidate.id, 1, { ref: confirm.ref });
      expect(target.confidence).toBe("high");

      const resolutions = await Promise.all(
        Array.from({ length: 40 }, () => client.resolve(candidate.id, 1, { ref: confirm.ref })),
      );
      expect(new Set(resolutions.map((item) => `${item.identity}:${item.point.x}:${item.point.y}`))).toEqual(
        new Set([`${target.identity}:${target.point.x}:${target.point.y}`]),
      );

      const stale = await Promise.all(
        Array.from({ length: 20 }, (_, index) =>
          client.resolve(candidate.id, index + 2, { ref: confirm.ref }).then(
            () => "unexpected",
            (error: Error) => error.message,
          )),
      );
      expect(stale.every((code) => code === "STALE_SESSION")).toBe(true);

      const tampered = await Promise.all(
        Array.from({ length: 30 }, (_, index) => client.act({
          windowId: candidate.id,
          epoch: 1,
          actionId: `tampered-${index}`,
          targetRef: confirm.ref,
          targets: {
            target: {
              ...target,
              identity: `rid:tampered-${index}`,
            },
          },
          action: { op: "click", x: target.point.x, y: target.point.y },
        }).then(() => "unexpected", (error: Error) => error.message)),
      );
      expect(tampered.every((code) => code === "TARGET_MOVED")).toBe(true);

      const second = await client.observe(candidate.id, 2);
      expect(second.controls.some((control) => control.name.includes("状态：等待操作"))).toBe(true);
      const confirm2 = confirmOf(second);
      const target2: WindowsResolvedTarget = await client.resolve(candidate.id, 2, { ref: confirm2.ref });
      const duplicate = {
        windowId: candidate.id,
        epoch: 2,
        actionId: "duplicate-once",
        targetRef: confirm2.ref,
        targets: { target: target2 },
        action: { op: "click", x: target2.point.x, y: target2.point.y },
      };
      await expect(client.act(duplicate)).resolves.toMatchObject({ phase: "delivered_unverified" });
      await expect(client.act(duplicate)).rejects.toThrow("DUPLICATE_ACTION");
      const bursts = await Promise.all(
        Array.from({ length: 60 }, (_, index) => client.act({
          windowId: candidate.id,
          epoch: 2,
          actionId: `valid-${index}`,
          targetRef: confirm2.ref,
          targets: { target: target2 },
          action: { op: "click", x: target2.point.x, y: target2.point.y },
        })),
      );
      expect(bursts.every((result) => result.phase === "delivered_unverified")).toBe(true);
      const third = await client.observe(candidate.id, 3);
      expect(third.controls.some((control) => control.name.includes("状态：已确认"))).toBe(true);
      const cursorAfter = await stableCursor();
      if (cursorBefore && cursorAfter) expect(cursorAfter).toBe(cursorBefore);
      await client.release();
    } finally {
      client.stop();
      killTree(child);
    }
  }, 60_000);

  it.skipIf(!enabled)("窗口快速移动时旧证据全部失效，重新观察后可继续且不会点击", async () => {
    compileHelpers();
    let child: ChildProcess | null = null;
    const client = new WindowsAgentClient({ requestTimeoutMs: 12_000 });
    try {
      child = await startFixture();
      await client.start();
      const candidate = await pickTarget(client, "Loopsoar Screen Fixture");
      for (let index = 0; index < 10; index += 1) {
        const epoch = index + 1;
        const frame = await client.observe(candidate.id, epoch);
        const confirm = confirmOf(frame);
        const staleTarget = await client.resolve(candidate.id, epoch, { ref: confirm.ref });
        moveWindow(
          frame.processId,
          150 + (index % 4) * 28,
          140 + (index % 3) * 22,
        );
        await new Promise((resolve) => setTimeout(resolve, 60));
        await expect(client.act({
          windowId: candidate.id,
          epoch,
          actionId: `moved-${index}`,
          targetRef: confirm.ref,
          targets: { target: staleTarget },
          action: { op: "click", x: staleTarget.point.x, y: staleTarget.point.y },
        })).rejects.toThrow("WINDOW_CHANGED");
      }
      const final = await client.observe(candidate.id, 11);
      expect(final.controls.some((control) => control.name.includes("状态：等待操作"))).toBe(true);
      const confirm = confirmOf(final);
      const fresh = await client.resolve(candidate.id, 11, { ref: confirm.ref });
      expect(fresh.confidence).toBe("high");
      await client.release();
    } finally {
      client.stop();
      killTree(child);
    }
  }, 45_000);

  it.skipIf(!enabled)("外部窗口覆盖目标点时动作在发送前被拒绝，移开后恢复", async () => {
    compileHelpers();
    let targetChild: ChildProcess | null = null;
    let blockerChild: ChildProcess | null = null;
    const client = new WindowsAgentClient({ requestTimeoutMs: 12_000 });
    try {
      targetChild = await startFixture();
      await client.start();
      const candidate = await pickTarget(client, "Loopsoar Screen Fixture");
      const first = await client.observe(candidate.id, 1);
      const confirm = confirmOf(first);
      const target = await client.resolve(candidate.id, 1, { ref: confirm.ref });

      blockerChild = await startFixture([
        "--title=Loopsoar Stress Blocker",
        "--x=140",
        "--y=170",
        "--width=200",
        "--height=140",
      ]);
      await new Promise((resolve) => setTimeout(resolve, 250));
      await expect(client.act({
        windowId: candidate.id,
        epoch: 1,
        actionId: "blocked-click",
        targetRef: confirm.ref,
        targets: { target },
        action: { op: "click", x: target.point.x, y: target.point.y },
      })).rejects.toThrow("TARGET_OCCLUDED");
      killTree(blockerChild);
      blockerChild = null;
      await new Promise((resolve) => setTimeout(resolve, 250));
      const fresh = await client.resolve(candidate.id, 1, { ref: confirm.ref });
      expect(fresh.confidence).toBe("high");
      const second = await client.observe(candidate.id, 2);
      expect(second.controls.some((control) => control.name.includes("状态：等待操作"))).toBe(true);
      await client.release();
    } finally {
      client.stop();
      killTree(blockerChild);
      killTree(targetChild);
    }
  }, 45_000);
});
