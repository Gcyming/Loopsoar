import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { WindowsAgentClient } from "../../packages/shell/src/main/screen/windowsAgentClient.ts";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const CSC = path.join(
  process.env.WINDIR ?? "C:\\Windows",
  "Microsoft.NET",
  "Framework64",
  "v4.0.30319",
  "csc.exe",
);
const CONTROL_EXE = path.resolve(".tmp/windows-agent-test/edge_fixture_control.exe");
const enabled =
  process.platform === "win32" &&
  process.env.LOOPSOAR_WINDOWS_UI_TEST === "1" &&
  fs.existsSync(EDGE);

async function waitFor<T>(read: () => Promise<T | null>, timeoutMs = 12_000): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("WINDOWS_EDGE_TIMEOUT");
}

function killTree(child: ChildProcess | null): void {
  if (!child?.pid) return;
  spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
}

function compileControl(): void {
  fs.mkdirSync(path.dirname(CONTROL_EXE), { recursive: true });
  execFileSync(CSC, [
    "/nologo",
    "/target:exe",
    `/out:${CONTROL_EXE}`,
    path.resolve("packages/shell/tools/screen/windows_fixture_control.cs"),
  ], { windowsHide: true, stdio: "ignore" });
}

function setTopmost(title: string, enabled: boolean): void {
  execFileSync(CONTROL_EXE, ["topmost", title, enabled ? "on" : "off"], {
    windowsHide: true,
    stdio: "ignore",
  });
}

describe("Windows 第三方应用 UIA 实测", () => {
  it.skipIf(!enabled)("在隔离配置的 Edge 中定位表单、输入中文并点击保存", async () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-edge-screen-"));
    const page = pathToFileURL(path.resolve("e2e-fixtures/screen.html")).href + "?case=ime";
    let child: ChildProcess | null = null;
    const client = new WindowsAgentClient({ requestTimeoutMs: 8_000 });
    try {
      compileControl();
      child = spawn(EDGE, [
        `--user-data-dir=${profile}`,
        "--no-first-run",
        "--disable-features=msEdgeFirstRunExperience",
        `--app=${page}`,
        "--window-size=1100,760",
      ], { stdio: "ignore", windowsHide: false });
      await new Promise((resolve) => setTimeout(resolve, 1_800));
      await client.start();
      const candidate = await waitFor(async () => {
        const windows = await client.pick();
        return windows.find((item) => item.title.includes("Loopsoar Screen Fixture")) ?? null;
      });
      setTopmost("Loopsoar Screen Fixture", true);
      await new Promise((resolve) => setTimeout(resolve, 180));
      const first = await client.observe(candidate.id, 1);
      expect(first.dpiAwareness).toBe("per-monitor-v2");
      expect(first.uiaComplete).toBe(true);
      expect(first.masked).toBe(true);
      expect(JSON.stringify(first)).not.toContain("SENTINEL-PASSWORD");
      const note = first.controls.find((control) => control.role === "edit" && control.name === "中文备注");
      const save = first.controls.find((control) => control.role === "button" && control.name === "保存备注");
      expect(note).toBeDefined();
      expect(save).toBeDefined();
      const noteTarget = await client.resolve(candidate.id, 1, { ref: note!.ref });
      expect(noteTarget.confidence).toBe("high");
      const typed = await client.act({
        windowId: candidate.id,
        epoch: 1,
        actionId: "edge-type-note",
        targetRef: note!.ref,
        targets: { target: noteTarget },
        action: {
          op: "type",
          mode: "replace",
          text: "你好，Edge",
          x: noteTarget.point.x,
          y: noteTarget.point.y,
        },
      });
      expect(typed).toMatchObject({ phase: "delivered_unverified", readback: true });

      const saveTarget = await client.resolve(candidate.id, 1, { ref: save!.ref });
      expect(saveTarget.confidence).toBe("high");
      const clicked = await client.act({
        windowId: candidate.id,
        epoch: 1,
        actionId: "edge-save-note",
        targetRef: save!.ref,
        targets: { target: saveTarget },
        action: { op: "click", x: saveTarget.point.x, y: saveTarget.point.y },
      });
      expect(clicked.phase).toBe("delivered_unverified");
      const after = await client.observe(candidate.id, 2);
      expect(after.controls.some((control) => control.name.includes("已保存：你好，Edge"))).toBe(true);
      await client.release();
    } finally {
      client.stop();
      try { setTopmost("Loopsoar Screen Fixture", false); } catch { /* already closed */ }
      killTree(child);
      const root = path.resolve(os.tmpdir()) + path.sep;
      const resolvedProfile = path.resolve(profile);
      if (resolvedProfile.startsWith(root)) {
        try { fs.rmSync(resolvedProfile, { recursive: true, force: true }); } catch { /* Chrome may still hold a lock. */ }
      }
    }
  }, 40_000);
});
