/**
 * 启动预热：把已接入的外部 CLI 提前拉起（进程 + 握手 + 探测会话）。
 *
 * 为什么需要它：ACP 的冷启动是实打实的等待（opencode 3.6s：进程 ~1s + 握手 ~0.2s + 建会话 ~1s +
 * 模型解析 ~1.4s）。用户要的是「添加过的 CLI 算启动加载项」——启动时就唤醒，
 * 之后打开模型菜单、读档位、发第一条消息都是即时。
 *
 * 两条刻意的约束：
 *   · 延迟 1.5s 再跑：预热是「让后面更快」，绝不能挡住首屏；
 *   · 失败静默：某个 CLI 装坏了不该在启动时弹一堆错，用到它时再报。
 */
import { useEffect } from "react";
import type { LoopsoarAPI } from "./types.js";

export function useAgentPrewarm(api: LoopsoarAPI | null): void {
  useEffect(() => {
    if (!api) return;
    const timer = setTimeout(() => {
      void api.agents.prewarm({}).catch(() => undefined);
    }, 1500);
    return () => clearTimeout(timer);
  }, [api]);
}
