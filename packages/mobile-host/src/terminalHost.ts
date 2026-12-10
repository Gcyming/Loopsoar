/**
 * 终端宿主装配：内置 shell（优先）/ 系统终端 + 持久终端管理器。
 *
 * 抽出来的原因：这段是"选后端 + 建三条管理器"的纯装配，和组合根里的
 * 请求管线没有关系；而 server.ts 有体量天花板，把它留在这儿只是挤占预算。
 */
import { TerminalManager, type ShellProfileRegistry } from "loopsoar-mobile-terminal";
import { ShellSession } from "loopsoar-shell-js";
import { ShellTerminalManager } from "./shellTerminal.js";

export interface TerminalHostOptions {
  rootDir: string;
  shellRegistry: ShellProfileRegistry;
  /** 历史文件读写（宿主注入，内核不做 IO 策略）。 */
  readHistory: () => string[];
  writeHistory: (lines: string[]) => void;
  /** LOOPSOAR_TERMINAL=system 时用系统终端。 */
  useSystemTerminal: boolean;
}

export interface TerminalHost {
  shellTerminal: ShellTerminalManager | null;
  terminal: TerminalManager;
}

export function createTerminalHost(opts: TerminalHostOptions): TerminalHost {
  const shellSessionFor = (cwd: string, env: Record<string, string>, onOutput: (text: string) => void): ShellSession =>
    new ShellSession({
      rootDir: opts.rootDir,
      cwd,
      env,
      onOutput,
      historyStore: { load: opts.readHistory, save: opts.writeHistory },
    });
  const shellTerminal = opts.useSystemTerminal
    ? null
    : new ShellTerminalManager({
        rootDir: opts.rootDir,
        env: { ...process.env } as Record<string, string>,
        createEngine: ({ cwd, env, onOutput }: { cwd: string; env: Record<string, string>; onOutput: (text: string) => void }) => {
          const session = shellSessionFor(cwd, env, onOutput);
          return {
            run: async (line: string) => {
              const result = await session.feed(line);
              return { code: result.code ?? 0, ...(result.exit ? { exit: true } : {}) };
            },
            prompt: () => session.prompt(),
            cwd: () => session.cwd,
            complete: (line: string, cursor: number) => session.complete(line, cursor),
            dispose: () => session.dispose(),
          };
        },
      });
  return { shellTerminal, terminal: new TerminalManager({ rootDir: opts.rootDir, registry: opts.shellRegistry }) };
}
