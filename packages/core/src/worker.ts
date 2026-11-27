export interface Worker {
  readonly id: string;
  start(signal: AbortSignal): Promise<void>;
  stop(): Promise<void>;
}

export interface ManagedWorker extends Worker {
  snapshot?(): Promise<unknown>;
  restore?(state: unknown): Promise<void>;
}

/**
 * Minimal in-process lifecycle supervisor. Dynamic worker creation is layered
 * on top of this later (WorkerTypeRegistry / SessionTemplate).
 */
export class Supervisor {
  private readonly workers = new Map<string, ManagedWorker>();

  add(worker: ManagedWorker): void {
    if (this.workers.has(worker.id)) {
      throw new Error(`supervisor: duplicate worker id: ${worker.id}`);
    }
    this.workers.set(worker.id, worker);
  }

  get(id: string): Worker | undefined {
    return this.workers.get(id);
  }

  list(): Worker[] {
    return [...this.workers.values()];
  }

  async startAll(signal: AbortSignal): Promise<void> {
    const started: Worker[] = [];
    try {
      for (const worker of this.workers.values()) {
        await worker.start(signal);
        started.push(worker);
      }
    } catch (err) {
      for (const worker of started.reverse()) {
        await worker.stop().catch(() => undefined);
      }
      throw err;
    }
  }

  async stopAll(): Promise<void> {
    const list = [...this.workers.values()].reverse();
    for (const worker of list) {
      await worker.stop().catch(() => undefined);
    }
  }

  async snapshotAll(): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    for (const worker of this.workers.values()) {
      if (worker.snapshot) out[worker.id] = await worker.snapshot();
    }
    return out;
  }

  async restoreAll(state: Record<string, unknown>): Promise<void> {
    for (const worker of this.workers.values()) {
      if (worker.restore && worker.id in state) {
        await worker.restore(state[worker.id]);
      }
    }
  }
}
