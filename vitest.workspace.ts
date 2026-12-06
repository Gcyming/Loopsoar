import { defineWorkspace } from "vitest/config";
import { aliases, sourcePlugin } from "./vitest.shared";

// 工作区只收 tests/**（守卫与集成用例）；包内源码由 vitest 直接加载。
// 注意：workspace 存在时根 vitest.config.ts 不生效，源码解析必须在这里挂载。
export default defineWorkspace([
  {
    resolve: { alias: aliases },
    plugins: [sourcePlugin],
    ssr: { noExternal: [/^loopsoar-/] },
    test: {
      name: "loopsoar-tests",
      environment: "node",
      include: ["tests/**/*.spec.ts"],
      /**
       * tests/mobile-terminal 断言的是**真 POSIX 环境**（dash/zsh 可用、cmd 不存在、
       * 真 bash -i、真 python3）。在 Windows 上这些断言必然失败，但它们失败的原因
       * 与代码无关，是宿主机形态不同——所以按平台排除，而不是把它们改成"能过"的弱断言。
       * CI 与 Android 打包机（Linux）上仍然全量执行。
       */
      exclude: process.platform === "win32" ? ["**/node_modules/**", "tests/mobile-terminal/**"] : ["**/node_modules/**"],
      // 防止间接 import electron 时触发二进制下载（见文件内说明）。
      setupFiles: ["tests/setup/electron-env.ts"],
      server: { deps: { inline: [/^loopsoar-/] } },
    },
  },
]);
