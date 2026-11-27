import { randomUUID } from "node:crypto";

export function newId(): string {
  return randomUUID();
}

export function shortId(id: string, len = 8): string {
  const s = id.replace(/[^a-zA-Z0-9]/g, "");
  return s.slice(-len) || "x";
}

export function workerId(role: string, bodyId: string, companionId: string): string {
  return `${role}.${shortId(bodyId, 12)}.${shortId(companionId)}`;
}
