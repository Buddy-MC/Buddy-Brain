import {
  DEFAULT_SIDEKICK,
  type SidekickAction,
  type SidekickConfig,
  type SidekickObservation,
  type SidekickState,
} from "./types.ts";

/**
 * Pure sidekick policy. It never calls the LLM and never executes a body
 * action; the host turns the returned action into the existing body APIs.
 */
export class SidekickController {
  private config: SidekickConfig;
  private state: SidekickState = "off";

  constructor(config: Partial<SidekickConfig> = {}) {
    this.config = { ...DEFAULT_SIDEKICK, ...config };
  }

  getConfig(): SidekickConfig {
    return { ...this.config };
  }

  getState(): SidekickState {
    return this.state;
  }

  enable(): void {
    this.config.enabled = true;
    this.state = "following";
  }

  disable(): void {
    this.config.enabled = false;
    this.state = "off";
  }

  update(patch: Partial<SidekickConfig>): SidekickConfig {
    this.config = { ...this.config, ...patch };
    if (!this.config.enabled) this.state = "off";
    return this.getConfig();
  }

  /** Decide one action for this cycle; the host calls this on a timer. */
  next(obs: SidekickObservation): SidekickAction {
    if (!this.config.enabled) return { type: "stop" };

    const owner = obs.owner;
    if (!owner || !owner.online) {
      this.state = "waiting";
      return { type: "wait", seconds: 2 };
    }

    if (this.config.warnOwnerLowHp && owner.lowHp && !this.config.quiet) {
      this.state = "waiting";
      return { type: "say", text: "你血量很低，先退一下。" };
    }

    if (this.config.guard && owner.attackedBy) {
      this.state = "guarding";
      return { type: "guard", target: owner.attackedBy };
    }

    if (owner.distance > this.config.maxDistance) {
      this.state = "waiting";
      return { type: "say", text: "太远了，我追不上。" };
    }

    if (owner.distance > this.config.catchUpDistance) {
      this.state = "catching_up";
      return {
        type: "follow",
        owner: owner.id,
        distance: this.config.followDistance,
        seconds: 5,
      };
    }

    if (this.config.handoff && obs.handoff) {
      this.state = "handoff";
      return { type: "handoff", item: obs.handoff.item, count: obs.handoff.count };
    }

    if (this.config.collectDrops) {
      const drop = this.pickDrop(obs);
      if (drop) {
        this.state = "collecting";
        return { type: "pickup", target: drop.id };
      }
    }

    this.state = "waiting";
    return { type: "wait", seconds: 2 };
  }

  private pickDrop(obs: SidekickObservation) {
    let taken = 0;
    for (const drop of obs.drops) {
      if (taken >= this.config.maxCollectPerCycle) return null;
      if (drop.distance > this.config.collectRadius) continue;
      if (!this.config.collectOwnerDrops && drop.ownerDropped) continue;
      return drop;
    }
    return null;
  }
}
