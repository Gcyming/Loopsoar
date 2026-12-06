import { describe, expect, it } from "vitest";
import { createRuntimesApi } from "loopsoar-mobile-ui/api/runtimesApi";
import type { HostHttp } from "loopsoar-mobile-ui/api/http";

function recorder(result: unknown, calls: string[]): HostHttp {
  return {
    getJson: async <T>(path: string): Promise<T> => {
      calls.push(path);
      return result as T;
    },
    postJson: async <T>(): Promise<T> => {
      throw new Error("runtimesApi 不应 POST");
    },
  };
}

describe("createRuntimesApi.list（A7 ops_run_code 运行时）", () => {
  it("GET /api/runtimes → LanguageAvailability[]（available/reason/suggestion）", async () => {
    const calls: string[] = [];
    const api = createRuntimesApi(
      recorder(
        {
          runtimes: [
            { key: "node", label: "Node.js", command: "node", available: true },
            {
              key: "python3",
              label: "Python 3",
              command: "python3",
              available: false,
              reason: "未安装",
              suggestion: "请安装 python3，或改用 node",
            },
          ],
        },
        calls,
      ),
    );
    const runtimes = await api.list();
    expect(calls).toEqual(["/api/runtimes"]);
    expect(runtimes).toHaveLength(2);
    expect(runtimes[0]).toMatchObject({ key: "node", available: true });
    expect(runtimes[1]).toMatchObject({
      key: "python3",
      available: false,
      reason: "未安装",
      suggestion: "请安装 python3，或改用 node",
    });
  });

  it("坏回包 / 非数组 → 空数组（页面显示旧宿主占位）", async () => {
    expect(await createRuntimesApi(recorder({}, [])).list()).toEqual([]);
    expect(await createRuntimesApi(recorder({ runtimes: "oops" }, [])).list()).toEqual([]);
    expect(await createRuntimesApi(recorder({ runtimes: [{ label: "缺 key" }] }, [])).list()).toEqual([]);
  });
});
