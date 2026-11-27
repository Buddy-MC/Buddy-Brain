import {
  MSPNode,
  type Endpoint,
  type Signal,
} from "@buddy/msp";

export interface MspLinkOptions {
  nodesDir: string;
  host?: string;
  port?: number;
  nodeId?: string;
  connectPolicy?: "eager" | "lazy";
  /** Optional direct dial fallback; discovery still works. */
  endpoint?: { host: string; port: number };
}

type SignalHandler = (sig: Signal) => void;

/**
 * One MSP connection per endpoint. Not a worker: BodyFacade instances register
 * per-companion handlers on it.
 */
export class MspLink {
  readonly node: MSPNode;
  private readonly opts: MspLinkOptions;
  private readonly globalHandlers = new Set<SignalHandler>();
  private readonly companionHandlers = new Map<string, Set<SignalHandler>>();
  private started = false;

  constructor(opts: MspLinkOptions) {
    this.opts = opts;
    this.node = new MSPNode(opts.nodeId ?? "buddy-brain", {
      nodesDir: opts.nodesDir,
      host: opts.host ?? "127.0.0.1",
      port: opts.port ?? 0,
      connectPolicy: opts.connectPolicy ?? "lazy",
    });
    this.node.on("buddy.**", (sig) => this.route(sig));
  }

  async start(): Promise<Endpoint> {
    if (this.started) throw new Error("MspLink.start() can only be called once");
    this.started = true;
    const ep = await this.node.start();
    if (this.opts.endpoint) {
      const { host, port } = this.opts.endpoint;
      void this.node.protocol
        .dial({ host, port })
        .catch(() => undefined);
    }
    return ep;
  }

  async waitForBuddy(timeoutMs = 10_000): Promise<void> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (this.node.connections().includes("buddy")) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(
      `timeout waiting for buddy (${this.opts.host ?? "127.0.0.1"}:${this.opts.port ?? "?"})`,
    );
  }

  addCompanionHandler(companionId: string, fn: SignalHandler): () => void {
    const set =
      this.companionHandlers.get(companionId) ?? new Set<SignalHandler>();
    set.add(fn);
    this.companionHandlers.set(companionId, set);
    return () => {
      set.delete(fn);
      if (set.size === 0) this.companionHandlers.delete(companionId);
    };
  }

  onSignal(fn: SignalHandler): () => void {
    this.globalHandlers.add(fn);
    return () => this.globalHandlers.delete(fn);
  }

  async call(
    tool: string,
    args: Record<string, unknown> = {},
    timeoutMs = 10_000,
  ): Promise<unknown> {
    const result = await this.node.call("buddy", tool, args, timeoutMs);
    if (result.is_error) {
      throw new Error(`${tool}: ${result.error ?? "unknown error"}`);
    }
    return result.unwrap();
  }

  connections(): string[] {
    return this.node.connections();
  }

  stop(): void {
    this.node.stop();
  }

  private route(sig: Signal): void {
    for (const fn of this.globalHandlers) fn(sig);
    const companion = sig.payload?.companion;
    if (typeof companion !== "string") return;
    const handlers = this.companionHandlers.get(companion);
    if (!handlers) return;
    for (const fn of handlers) fn(sig);
  }
}
