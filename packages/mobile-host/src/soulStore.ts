/**
 * 器魂账本（本机独立一份）。
 *
 * 产品决定（评审 §3 选项 A 的加强版）：移动端**开启**器魂，但账本不与桌面共用——
 * 两端各过各的日子。原因：桌面账本在 Electron userData 里，APK 进程读不到；
 * 强行同步需要并发写协议与冲突合并，属于下一版。这里把「为什么各过各的」写进账本文件，
 * 免得后来人以为是漏了同步。
 */
import fs from "node:fs";
import path from "node:path";
import type { PraxisRuleRow, SoulGaps } from "loopsoar-core/soul";

export interface SoulStore {
  gaps(): SoulGaps;
  saveGaps(next: SoulGaps): void;
  ledger(): Record<string, PraxisRuleRow> | undefined;
  saveLedger(ledger: Record<string, PraxisRuleRow>): void;
  /** health/设置页展示用：是否已有账本、账本在哪。 */
  describe(): { file: string; hasGaps: boolean; rules: number };
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function writeJson(file: string, value: unknown): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, file);
  } catch {
    // 账本是旁路：写失败不阻塞对话
  }
}

export function createSoulStore(dataDir: string): SoulStore {
  const dir = path.join(dataDir, "soul");
  const gapsFile = path.join(dir, "gaps.json");
  const ledgerFile = path.join(dir, "praxis-ledger.json");
  let gapsCache: SoulGaps = readJson<SoulGaps>(gapsFile) ?? {};
  let ledgerCache: Record<string, PraxisRuleRow> | undefined = readJson<Record<string, PraxisRuleRow>>(ledgerFile);
  return {
    gaps: () => gapsCache,
    saveGaps: (next) => {
      gapsCache = next ?? {};
      writeJson(gapsFile, gapsCache);
    },
    ledger: () => ledgerCache,
    saveLedger: (ledger) => {
      ledgerCache = ledger;
      writeJson(ledgerFile, ledger);
    },
    describe: () => ({
      file: dir,
      hasGaps: Object.keys(gapsCache ?? {}).length > 0,
      rules: ledgerCache ? Object.keys(ledgerCache).length : 0,
    }),
  };
}
