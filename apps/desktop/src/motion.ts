const STORAGE_KEY = "buddy.reduceMotion";

export function initialReducedMotion(): boolean {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "1" || saved === "0") return saved === "1";
  } catch {
    // localStorage can be unavailable in a locked-down webview.
  }
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** `<html data-motion>` lets CSS turn off pulse/scan/transition effects. */
export function applyReducedMotion(value: boolean): void {
  document.documentElement.dataset.motion = value ? "reduced" : "full";
}

export function persistReducedMotion(value: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, value ? "1" : "0");
  } catch {
    // The setting still applies for this session.
  }
}
