export type SlotPhase = "open" | "reserved" | "spent" | "closed";

/** 同一观察只允许一条动作完成预留、同步消费或撤销。 */
export class Slot {
  private current: SlotPhase = "open";

  get phase(): SlotPhase {
    return this.current;
  }

  reserve(): boolean {
    if (this.current !== "open") return false;
    this.current = "reserved";
    return true;
  }

  spend(): boolean {
    if (this.current !== "reserved") return false;
    this.current = "spent";
    return true;
  }

  cancel(): void {
    this.current = "closed";
  }
}
