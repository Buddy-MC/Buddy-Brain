import { DirectoryDiscovery, type DiscoveredEndpoint } from "@buddy/msp";

export interface WorldCandidate {
  node_id: string;
  host: string;
  port: number;
  seen_at: number;
}

/**
 * A read-only view of MSP neighbours that look like Buddy Hand nodes.
 *
 * Discovery is deliberately separate from connection: we can list many
 * worlds while keeping at most one active MSP link. The endpoint is only a
 * current address; node_id is the stable identity.
 */
export class WorldDiscovery {
  private readonly discovery: DirectoryDiscovery;
  private readonly peerPrefix: string;
  private readonly candidates = new Map<string, WorldCandidate>();
  private started = false;

  constructor(
    nodesDir: string,
    selfNodeId: string,
    peerPrefix = "buddy",
  ) {
    this.peerPrefix = peerPrefix;
    this.discovery = new DirectoryDiscovery(nodesDir, selfNodeId);
    this.discovery.onAdd = (endpoint) => this.add(endpoint);
    this.discovery.onRemove = (nodeId) => {
      this.candidates.delete(nodeId);
    };
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.discovery.start();
  }

  stop(): void {
    this.started = false;
    this.discovery.stop();
  }

  list(): WorldCandidate[] {
    return [...this.candidates.values()].sort((a, b) =>
      a.node_id.localeCompare(b.node_id),
    );
  }

  get(nodeId: string): WorldCandidate | undefined {
    return this.candidates.get(nodeId);
  }

  private add(endpoint: DiscoveredEndpoint): void {
    if (!this.matches(endpoint.nodeId)) return;
    this.candidates.set(endpoint.nodeId, {
      node_id: endpoint.nodeId,
      host: endpoint.host,
      port: endpoint.port,
      seen_at: Date.now(),
    });
  }

  private matches(nodeId: string): boolean {
    // Runtime nodes are also called buddy-brain/…; they are not Hands.
    if (nodeId.startsWith(`${this.peerPrefix}-brain`)) return false;
    return (
      nodeId === this.peerPrefix ||
      nodeId.startsWith(`${this.peerPrefix}-`)
    );
  }
}
