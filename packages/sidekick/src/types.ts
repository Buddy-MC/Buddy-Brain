export type SidekickState =
  | "off"
  | "following"
  | "catching_up"
  | "collecting"
  | "handoff"
  | "guarding"
  | "waiting";

export interface SidekickConfig {
  enabled: boolean;
  followDistance: number;
  catchUpDistance: number;
  maxDistance: number;
  collectDrops: boolean;
  collectRadius: number;
  collectOwnerDrops: boolean;
  handoff: boolean;
  guard: boolean;
  warnOwnerLowHp: boolean;
  quiet: boolean;
  maxCollectPerCycle: number;
}

export interface SidekickOwner {
  id: string;
  online: boolean;
  distance: number;
  lowHp?: boolean;
  attackedBy?: string;
}

export interface SidekickDrop {
  id: string;
  item: string;
  count?: number;
  distance: number;
  ownerDropped?: boolean;
}

export interface SidekickThreat {
  id: string;
  kind: string;
  distance: number;
}

export interface HandoffRequest {
  item: string;
  count?: number;
}

export interface SidekickObservation {
  owner: SidekickOwner | null;
  drops: SidekickDrop[];
  threats: SidekickThreat[];
  handoff?: HandoffRequest;
  /** True while the body is already running a bounded follow/task. */
  busy?: boolean;
}

export type SidekickAction =
  | { type: "follow"; owner: string; distance: number; seconds: number }
  | { type: "walk"; target: string }
  | { type: "pickup"; target: string }
  | { type: "handoff"; item: string; count?: number }
  | { type: "guard"; target: string }
  | { type: "say"; text: string }
  | { type: "wait"; seconds: number }
  | { type: "stop" };

export const DEFAULT_SIDEKICK: SidekickConfig = {
  enabled: false,
  followDistance: 3,
  catchUpDistance: 5,
  maxDistance: 32,
  collectDrops: true,
  collectRadius: 6,
  collectOwnerDrops: false,
  handoff: true,
  guard: false,
  warnOwnerLowHp: true,
  quiet: false,
  maxCollectPerCycle: 5,
};
