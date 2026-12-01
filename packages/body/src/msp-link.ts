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
  /** The MSP node id of the body/mod endpoint (default "buddy"). */
  peerId?: string;
  connectPolicy?: "eager" | "lazy";
  /** Optional direct dial fallback; discovery still works. */
  endpoint?: { host: string; port: number };
  /** Rebuild the node and redial after losing the Buddy. Default: true. */
  reconnect?: boolean;
  /** First retry delay (doubles per attempt). */
  reconnectBaseMs?: number;
  /** Retry delay ceiling. */
  reconnectMaxMs?: number;
}

type SignalHandler = (sig: Signal) => void;
type LinkHandler = () => void | Promise<void>;

/**
 * One MSP connection per endpoint. Not a worker: BodyFacade instances register
 * per-companion handlers on it.
 *
 * msp-ts has no reconnect of its own. When the Buddy connection drops this
 * link rebuilds its MSP node (fresh listener, presence, transport), redials
 * with exponential backoff, and then tells its facades to re-claim. Companion
 * handlers live here, so they survive a node rebuild.
 */
export class MspLink {
  private node: MSPNode;
  private readonly opts: MspLinkOptions;
  private readonly peerId: string;
  private connectedPeerId: string | null = null;
  private targetPeerId: string | null = null;
  private readonly globalHandlers = new Set<SignalHandler>();
  private readonly companionHandlers = new Map<string, Set<SignalHandler>>();
  private readonly reconnectHandlers = new Set<LinkHandler>();
  private readonly disconnectHandlers = new Set<LinkHandler>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private reconnecting = false;
  private connected = false;
  private lostConnection = false;
  private started = false;
  private stopped = false;

  constructor(opts: MspLinkOptions) {
    this.opts = opts;
    this.peerId = opts.peerId ?? "buddy";
    this.node = this.createNode();
  }

  async start(): Promise<Endpoint> {
    if (this.started) throw new Error("MspLink.start() can only be called once");
    this.started = true;
    const ep = await this.node.start();
    if (this.opts.endpoint) {
      const connected = await this.tryDial();
      if (!connected) this.scheduleReconnect(3_000);
    }
    return ep;
  }

  async waitForBuddy(timeoutMs = 10_000): Promise<void> {
    if (await this.waitForBuddyQuiet(timeoutMs)) return;
    throw new Error(
      `timeout waiting for buddy (${this.opts.host ?? "127.0.0.1"}:${this.opts.port ?? "?"})`,
    );
  }

  /**
   * Switch the active world/Hand without recreating the link object.
   * Companion handlers stay registered; callers should stop old sessions
   * before retargeting.
   */
  /** Lock the link to one Hand, even if other Hands discover this Brain. */
  pinPeer(peerId: string): void {
    const id = peerId.trim();
    if (!id) return;
    this.targetPeerId = id;
    this.closeOtherPeers();
  }

  async retarget(
    endpoint: { host: string; port: number },
    peerId?: string,
  ): Promise<void> {
    if (this.stopped) throw new Error("MspLink.retarget() after stop");
    this.opts.endpoint = { host: endpoint.host, port: endpoint.port };
    this.targetPeerId = peerId?.trim() || null;
    if (!this.started) return;

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.connected = false;
    this.connectedPeerId = null;
    this.lostConnection = false;
    this.reconnectAttempt = 0;
    this.node.stop();
    this.node = this.createNode();
    await this.node.start();
    const connected = await this.tryDial();
    if (!connected) this.scheduleReconnect(1_000);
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

  /** Fired after a rebuild reached Buddy again. */
  onReconnect(fn: LinkHandler): () => void {
    this.reconnectHandlers.add(fn);
    return () => this.reconnectHandlers.delete(fn);
  }

  /** Fired once when the Buddy connection is lost. */
  onDisconnect(fn: LinkHandler): () => void {
    this.disconnectHandlers.add(fn);
    return () => this.disconnectHandlers.delete(fn);
  }

  async call(
    tool: string,
    args: Record<string, unknown> = {},
    timeoutMs = 10_000,
  ): Promise<unknown> {
    // connectedPeerId is only filled by onPeerConnected. Discovery can hand us
    // a live suffixed peer (buddy-ab12) before that callback runs, and an old
    // peer's disconnect can null it again. Never fall back to the bare "buddy"
    // name while a matching connection is actually present.
    const peer = (this.targetPeerId
      ? this.node.connections().find((id) => this.matchesTarget(id))
      : undefined)
      ?? this.connectedPeerId
      ?? this.node.connections().find((id) => this.matchesPeer(id))
      ?? this.peerId;
    const result = await this.node.call(peer, tool, args, timeoutMs);
    if (result.is_error) {
      throw new Error(`${tool}: ${result.error ?? "unknown error"}`);
    }
    return result.unwrap();
  }

  connections(): string[] {
    return this.node.connections();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.connected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.node.stop();
  }

  // ── reconnect supervisor ───────────────────────────────────────────────

  private createNode(): MSPNode {
    const opts = this.opts;
    const node = new MSPNode(opts.nodeId ?? "buddy-brain", {
      nodesDir: opts.nodesDir,
      host: opts.host ?? "127.0.0.1",
      port: opts.port ?? 0,
      connectPolicy: opts.connectPolicy ?? "lazy",
    });
    node.on("buddy.**", (sig) => this.route(sig));
    node.protocol.onPeerConnected = (peerId) => {
      if (!this.matchesPeer(peerId) || node !== this.node) return;
      // With multiple Hands online, an incoming neighbour must not steal the
      // active peer from the one the user selected.
      if (this.targetPeerId && !this.matchesTarget(peerId)) {
        node.protocol.connections.get(peerId)?.close();
        return;
      }
      this.connectedPeerId = peerId;
      this.handleConnected();
    };
    node.protocol.onPeerDisconnected = (peerId) => {
      if (!this.matchesPeer(peerId) || node !== this.node) return;
      if (this.connectedPeerId === peerId) this.connectedPeerId = null;
      this.handleDisconnect();
    };
    return node;
  }

  private async tryDial(): Promise<boolean> {
    if (!this.opts.endpoint) {
      if (this.connected || this.hasPeer()) return true;
      // Discovery (eager) may connect a moment after start; give it one beat.
      return this.waitForBuddyQuiet(1_000);
    }
    const { host, port } = this.opts.endpoint;
    const peer = await this.node.protocol.dial({ host, port });
    // Pin the peer selected by the endpoint. Without this, another Hand that
    // discovers this Brain can win connectedPeerId and serve the wrong world.
    if (peer && !this.targetPeerId) this.targetPeerId = peer;
    if (this.targetPeerId) this.closeOtherPeers();
    // A direct dial can be the non-canonical direction and be closed by
    // dedup; the eager-discovery side may still be opening. Wait briefly for
    // whichever connection wins.
    if (this.connected) return true;
    return this.waitForBuddyQuiet(500);
  }

  private async waitForBuddyQuiet(timeoutMs: number): Promise<boolean> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (this.hasPeer()) return true;
      await sleep(25);
    }
    return this.hasPeer();
  }

  private matchesPeer(id: string): boolean {
    return id === this.peerId || id.startsWith(`${this.peerId}-`);
  }

  private matchesTarget(id: string): boolean {
    return this.targetPeerId === id || id.startsWith(`${this.targetPeerId}-`);
  }

  private closeOtherPeers(): void {
    if (!this.targetPeerId) return;
    for (const id of this.node.connections()) {
      if (!this.matchesTarget(id)) this.node.protocol.connections.get(id)?.close();
    }
  }

  private hasPeer(): boolean {
    return this.node.connections().some((id) => this.matchesPeer(id));
  }

  private handleConnected(): void {
    if (this.stopped) return;
    this.connected = true;
    this.reconnectAttempt = 0;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (!this.lostConnection) return;
    this.lostConnection = false;
    this.fire(this.reconnectHandlers);
  }

  private handleDisconnect(): void {
    if (this.stopped || this.reconnecting) return;
    if (!this.connected) return;
    this.connected = false;
    this.lostConnection = true;
    this.reconnectAttempt = 0;
    this.fire(this.disconnectHandlers);
    this.scheduleReconnect();
  }

  private scheduleReconnect(delayMs?: number): void {
    if (
      this.stopped ||
      this.opts.reconnect === false ||
      this.reconnectTimer
    ) {
      return;
    }
    const base = this.opts.reconnectBaseMs ?? 250;
    const max = this.opts.reconnectMaxMs ?? 15_000;
    const delay =
      delayMs ?? Math.min(base * 2 ** this.reconnectAttempt, max);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.reconnect();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private async reconnect(): Promise<void> {
    if (this.stopped || this.reconnecting) return;
    this.reconnecting = true;
    try {
      // Fresh node: the old transport/listener may be in an unknown state.
      this.node.stop();
      this.connectedPeerId = null;
      this.node = this.createNode();
      await this.node.start();
      if (await this.tryDial()) return;
      if (this.connected) return;
      // The peer may still need to discover this rebuilt node. handleConnected
      // clears this timer and fires the re-claim handlers if it arrives.
      this.scheduleReconnect(3_000);
    } catch {
      this.scheduleReconnect();
    } finally {
      this.reconnecting = false;
    }
  }

  private fire(handlers: Set<LinkHandler>): void {
    for (const fn of [...handlers]) {
      try {
        void Promise.resolve(fn()).catch(() => undefined);
      } catch {
        // Listener errors must not break routing.
      }
    }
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}
