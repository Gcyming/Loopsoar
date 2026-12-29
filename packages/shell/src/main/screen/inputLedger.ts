interface HeldResource {
  readonly id: string;
  readonly release: () => void | Promise<void>;
}

/** 追踪本轮实际按下的键和鼠标按钮；清理不依赖普通动作权限。 */
export class InputLedger {
  private readonly held = new Map<symbol, HeldResource[]>();

  hold(token: symbol, id: string, release: () => void | Promise<void>): void {
    const list = this.held.get(token) ?? [];
    if (list.some((item) => item.id === id)) return;
    list.push({ id, release });
    this.held.set(token, list);
  }

  forget(token: symbol, id: string): void {
    const list = this.held.get(token);
    if (!list) return;
    const next = list.filter((item) => item.id !== id);
    if (next.length > 0) this.held.set(token, next);
    else this.held.delete(token);
  }

  async release(token: symbol): Promise<void> {
    const list = this.held.get(token);
    if (!list) return;
    this.held.delete(token);
    const failures: unknown[] = [];
    for (let index = list.length - 1; index >= 0; index -= 1) {
      try {
        await list[index]!.release();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) throw new Error("INPUT_RELEASE_UNCONFIRMED");
  }

  async releaseAll(): Promise<void> {
    const failures: unknown[] = [];
    for (const token of [...this.held.keys()].reverse()) {
      try {
        await this.release(token);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) throw new Error("INPUT_RELEASE_UNCONFIRMED");
  }

  size(): number {
    let count = 0;
    for (const list of this.held.values()) count += list.length;
    return count;
  }
}
