import type { SidekickController } from "./controller.ts";
import type { SidekickAction, SidekickObservation } from "./types.ts";

/** Host-side execution of one sidekick action. */
export interface SidekickExecutor {
  follow(action: Extract<SidekickAction, { type: "follow" }>): Promise<void> | void;
  walk(action: Extract<SidekickAction, { type: "walk" }>): Promise<void> | void;
  pickup(action: Extract<SidekickAction, { type: "pickup" }>): Promise<void> | void;
  handoff(action: Extract<SidekickAction, { type: "handoff" }>): Promise<void> | void;
  guard(action: Extract<SidekickAction, { type: "guard" }>): Promise<void> | void;
  say(action: Extract<SidekickAction, { type: "say" }>): Promise<void> | void;
  wait(action: Extract<SidekickAction, { type: "wait" }>): Promise<void> | void;
  stop(action: Extract<SidekickAction, { type: "stop" }>): Promise<void> | void;
}

export interface SidekickLoopOptions {
  controller: SidekickController;
  observe: () => Promise<SidekickObservation> | SidekickObservation;
  execute: SidekickExecutor;
  intervalMs?: number;
  onError?: (error: unknown) => void;
}

/**
 * Timer-driven host loop.
 *
 * The controller decides, the executor performs, this class only prevents
 * overlapping ticks and guarantees the loop stops. It never calls an LLM.
 */
export class SidekickLoop {
  private readonly controller: SidekickController;
  private readonly observe: SidekickLoopOptions["observe"];
  private readonly execute: SidekickExecutor;
  private readonly intervalMs: number;
  private readonly onError?: (error: unknown) => void;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private ticking = false;
  private stopped = false;

  constructor(opts: SidekickLoopOptions) {
    this.controller = opts.controller;
    this.observe = opts.observe;
    this.execute = opts.execute;
    this.intervalMs = Math.max(250, opts.intervalMs ?? 1_000);
    this.onError = opts.onError;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopped = false;
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** One cycle, exposed for tests and for a host that drives its own clock. */
  async tick(): Promise<SidekickAction | null> {
    if (this.stopped || this.ticking) return null;
    this.ticking = true;
    try {
      const observation = await this.observe();
      const action = this.controller.next(observation);
      await this.dispatch(action);
      if (action.type === "stop") this.stop();
      return action;
    } catch (error) {
      this.onError?.(error);
      return null;
    } finally {
      this.ticking = false;
    }
  }

  private async dispatch(action: SidekickAction): Promise<void> {
    switch (action.type) {
      case "follow": return this.execute.follow(action);
      case "walk": return this.execute.walk(action);
      case "pickup": return this.execute.pickup(action);
      case "handoff": return this.execute.handoff(action);
      case "guard": return this.execute.guard(action);
      case "say": return this.execute.say(action);
      case "wait": return this.execute.wait(action);
      case "stop": return this.execute.stop(action);
    }
  }
}
