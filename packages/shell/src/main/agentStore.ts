/**
 * 智能体档案持久化（薄再导出）。
 *
 * 实现已下沉到 core（packages/core/src/agentProfile.ts）：桌面主进程与外部 CLI
 * 必须读写**同一份** agents/<id>.json，放在哪一方都会让另一方依赖 shell/electron。
 * 这里只保留旧导入路径，避免改动所有调用点。
 */
export { AgentProfileStore, type AgentProfile } from "loopsoar-core/agentProfile";
