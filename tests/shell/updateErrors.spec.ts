import { describe, expect, it } from "vitest";
import { classifyUpdateError, updateErrorRawText } from "../../packages/shell/src/main/updateErrors.js";

describe("自动更新错误分类", () => {
  it("提取错误链并容忍循环引用与不可打印值", () => {
    const error = Object.assign(new Error("outer failure"), { code: "ECONNRESET" });
    (error as Error & { cause?: unknown }).cause = error;
    const raw = updateErrorRawText(error);
    expect(raw).toContain("outer failure");
    expect(raw).toContain("ECONNRESET");
    expect(raw).toContain("[circular]");
    expect(updateErrorRawText({ get message() { throw new Error("boom"); }, toString() { throw new Error("boom"); } })).toContain("unprintable");
  });

  it.each([
    [Object.assign(new Error("net::ERR_INTERNET_DISCONNECTED"), { code: "ENOTFOUND" }), "network", true],
    [new Error("HttpError: 503 Service Unavailable"), "network", true],
    [new Error("sha512 checksum mismatch"), "checksum", true],
    [Object.assign(new Error("write failed"), { code: "ENOSPC" }), "disk-space", true],
    [Object.assign(new Error("open cache"), { code: "EACCES" }), "permission", true],
    [new Error("HttpError: 429 Too Many Requests"), "rate-limit", true],
    [new Error("ERR_UPDATER_CHANNEL_FILE_NOT_FOUND"), "not-found", true],
    [new Error("ERR_UPDATER_INVALID_UPDATE_INFO: malformed metadata"), "invalid-source", true],
    [new Error("ENOENT: no such file or directory, open 'resources/app-update.yml'"), "invalid-source", false],
    [new Error("CancellationError: cancelled"), "cancelled", true],
  ])("识别 %s → %s", (error, code, retryable) => {
    const info = classifyUpdateError(error);
    expect(info.code).toBe(code);
    expect(info.retryable).toBe(retryable);
    expect(info.message.length).toBeGreaterThan(4);
  });

  it("未知错误截断底层技术文本", () => {
    const info = classifyUpdateError(new Error("x".repeat(500)));
    expect(info.code).toBe("unknown");
    expect(info.message).toContain("更新失败：");
    expect(info.message.length).toBeLessThan(210);
    expect(classifyUpdateError(null).message).toBe("更新失败，请稍后重试");
  });
});
