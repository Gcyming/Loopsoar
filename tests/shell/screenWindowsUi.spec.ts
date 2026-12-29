import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { WindowsAgentClient } from "../../packages/shell/src/main/screen/windowsAgentClient.ts";

const enabled = process.platform === "win32" && process.env.LOOPSOAR_WINDOWS_UI_TEST === "1";

function compileFixture(): string {
  const csc = path.join(process.env.WINDIR ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  const fw = path.dirname(csc);
  const out = path.resolve(".tmp/windows-agent-test/windows_fixture.exe");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync(csc, [
    "/nologo",
    "/target:winexe",
    `/out:${out}`,
    `/r:${path.join(fw, "System.Drawing.dll")}`,
    `/r:${path.join(fw, "System.Windows.Forms.dll")}`,
    path.resolve("packages/shell/tools/screen/windows_fixture.cs"),
  ], { windowsHide: true, stdio: "ignore" });
  return out;
}

function cursorPosition(): string {
  return execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      'Add-Type -AssemblyName System.Windows.Forms; $p=[System.Windows.Forms.Cursor]::Position; Write-Output "$($p.X),$($p.Y)"',
    ],
    { encoding: "utf8", windowsHide: true },
  ).trim();
}

async function waitFor<T>(read: () => Promise<T | null>, timeoutMs = 8_000): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("WINDOWS_FIXTURE_TIMEOUT");
}

describe("Windows 原生捕获与输入真机夹具", () => {
  it.skipIf(!enabled)("只捕获选中窗口、遮住密码字段，并能按 UIA 引用点击和输入", async () => {
    const fixture = compileFixture();
    let child: ChildProcess | null = null;
    const client = new WindowsAgentClient({ requestTimeoutMs: 5_000 });
    try {
      child = spawn(fixture, [], { stdio: "ignore", windowsHide: false });
      await new Promise((resolve) => setTimeout(resolve, 700));
      await client.start();
      const candidate = await waitFor(async () => {
        const windows = await client.pick();
        return windows.find((item) => item.title.includes("Loopsoar Screen Fixture")) ?? null;
      });
      const first = await client.observe(candidate.id, 1);
      expect(first.width).toBeGreaterThan(100);
      expect(first.height).toBeGreaterThan(100);
      expect(first.image.length).toBeGreaterThan(500);
      expect(first.masked).toBe(true);
      expect(first.dpiAwareness).toBe("per-monitor-v2");
      const wire = JSON.stringify(first);
      expect(wire).not.toContain("SENTINEL-WINDOWS-PASSWORD");
      expect(wire).not.toContain("SENTINEL-HIDDEN-WINDOWS");
      expect(first.controls).toEqual(expect.arrayContaining([
        expect.objectContaining({ role: "button", name: "确认操作" }),
        expect.objectContaining({ role: "edit", name: "备注" }),
      ]));
      expect(first.controls.some((control) => control.name === "测试密码")).toBe(false);

      const confirm = first.controls.find((control) => control.name === "确认操作")!;
      const target = await client.resolve(candidate.id, 1, { ref: confirm.ref });
      expect(target).toMatchObject({
        enabled: true,
        password: false,
        role: "button",
        confidence: "high",
      });
      expect(target.identity.length).toBeGreaterThan(3);
      expect(target.point.x).toBeGreaterThanOrEqual(target.box.left);
      expect(target.point.x).toBeLessThan(target.box.left + target.box.width);
      expect(target.point.y).toBeGreaterThanOrEqual(target.box.top);
      expect(target.point.y).toBeLessThan(target.box.top + target.box.height);
      const cursorBefore = cursorPosition();
      const clicked = await client.act({
        windowId: candidate.id,
        epoch: 1,
        actionId: "click-confirm",
        targetRef: confirm.ref,
        targets: { target },
        action: {
          op: "click",
          x: target.point.x,
          y: target.point.y,
        },
      });
      expect(clicked).toMatchObject({ phase: "delivered_unverified" });
      const second = await client.observe(candidate.id, 2);
      expect(second.controls.some((control) => control.name.includes("状态：已确认"))).toBe(true);

      const note = second.controls.find((control) => control.name === "备注")!;
      const noteTarget = await client.resolve(candidate.id, 2, { ref: note.ref });
      const typed = await client.act({
        windowId: candidate.id,
        epoch: 2,
        actionId: "type-note",
        targetRef: note.ref,
        targets: { target: noteTarget },
        action: {
          op: "type",
          mode: "replace",
          text: "你好，Windows",
          x: noteTarget.point.x,
          y: noteTarget.point.y,
        },
      });
      expect(typed).toMatchObject({ phase: "delivered_unverified", readback: true });
      const save = second.controls.find((control) => control.name === "保存备注")!;
      const saveTarget = await client.resolve(candidate.id, 2, { ref: save.ref });
      await client.act({
        windowId: candidate.id,
        epoch: 2,
        actionId: "click-save",
        targetRef: save.ref,
        targets: { target: saveTarget },
        action: {
          op: "click",
          x: saveTarget.point.x,
          y: saveTarget.point.y,
        },
      });
      const third = await client.observe(candidate.id, 3);
      expect(third.controls.some((control) => control.name.includes("已保存 你好，Windows"))).toBe(true);
      expect(cursorPosition()).toBe(cursorBefore);
      await client.release();
    } finally {
      client.stop();
      try {
        child?.kill();
      } catch {
        // Already closed.
      }
    }
  }, 30_000);

  it.skipIf(!enabled)("目标移动或被遮挡时在动作前拒绝，旧坐标不会继续落到新位置", async () => {
    const fixture = compileFixture();
    let child: ChildProcess | null = null;
    const client = new WindowsAgentClient({ requestTimeoutMs: 5_000 });
    try {
      child = spawn(fixture, ["--adversarial"], { stdio: "ignore", windowsHide: false });
      await new Promise((resolve) => setTimeout(resolve, 700));
      await client.start();
      const candidate = await waitFor(async () => {
        const windows = await client.pick();
        return windows.find((item) => item.title.includes("Loopsoar Screen Fixture")) ?? null;
      });
      const first = await client.observe(candidate.id, 1);
      const confirm = first.controls.find((control) => control.name === "确认操作")!;
      const oldConfirm = await client.resolve(candidate.id, 1, { ref: confirm.ref });

      const move = first.controls.find((control) => control.name === "移动确认")!;
      const moveTarget = await client.resolve(candidate.id, 1, { ref: move.ref });
      await client.act({
        windowId: candidate.id,
        epoch: 1,
        actionId: "move-confirm",
        targetRef: move.ref,
        targets: { target: moveTarget },
        action: { op: "click", x: moveTarget.point.x, y: moveTarget.point.y },
      });
      await expect(client.act({
        windowId: candidate.id,
        epoch: 1,
        actionId: "stale-confirm",
        targetRef: confirm.ref,
        targets: { target: oldConfirm },
        action: { op: "click", x: oldConfirm.point.x, y: oldConfirm.point.y },
      })).rejects.toThrow("TARGET_MOVED");

      const second = await client.observe(candidate.id, 2);
      expect(second.controls.some((control) => control.name.includes("状态：等待操作"))).toBe(true);
      const movedConfirm = second.controls.find((control) => control.name === "确认操作")!;
      expect(movedConfirm.y).not.toBe(confirm.y);
      const movedTarget = await client.resolve(candidate.id, 2, { ref: movedConfirm.ref });

      const occlude = second.controls.find((control) => control.name === "遮挡确认")!;
      const occludeTarget = await client.resolve(candidate.id, 2, { ref: occlude.ref });
      await client.act({
        windowId: candidate.id,
        epoch: 2,
        actionId: "occlude-confirm",
        targetRef: occlude.ref,
        targets: { target: occludeTarget },
        action: { op: "click", x: occludeTarget.point.x, y: occludeTarget.point.y },
      });
      await expect(client.resolve(candidate.id, 2, { ref: movedConfirm.ref }))
        .rejects.toThrow("TARGET_OCCLUDED");
      await expect(client.act({
        windowId: candidate.id,
        epoch: 2,
        actionId: "occluded-confirm",
        targetRef: movedConfirm.ref,
        targets: { target: movedTarget },
        action: { op: "click", x: movedTarget.point.x, y: movedTarget.point.y },
      })).rejects.toThrow("TARGET_OCCLUDED");
      const third = await client.observe(candidate.id, 3);
      expect(third.controls.some((control) => control.name.includes("状态：等待操作"))).toBe(true);
      await client.release();
    } finally {
      client.stop();
      try {
        child?.kill();
      } catch {
        // Already closed.
      }
    }
  }, 30_000);
});
