export type Theme = "dark" | "light";

const STORAGE_KEY = "buddy.theme";

const THEME_COLOR: Record<Theme, string> = {
  dark: "#0b1110",
  light: "#e9e2d0",
};

/** Stored choice wins; otherwise follow the OS on first launch. */
export function initialTheme(): Theme {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // localStorage can be unavailable in a locked-down webview.
  }
  return window.matchMedia?.("(prefers-color-scheme: light)").matches
    ? "light"
    : "dark";
}

/** Write the theme to <html data-theme> so CSS can switch palettes. */
export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector<HTMLMetaElement>(
    'meta[name="theme-color"]',
  );
  if (meta) meta.content = THEME_COLOR[theme];
}

export function persistTheme(theme: Theme): void {
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Ignore; the theme still applies for this session.
  }
}

export function toggleTheme(current: Theme): Theme {
  return current === "dark" ? "light" : "dark";
}
