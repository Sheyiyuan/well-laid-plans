import { useCallback, useSyncExternalStore } from "react";

export type ThemeId = "light" | "parchment" | "tokyo-night" | "one-dark";

export const THEME_STORAGE_KEY = "wlp.theme";

export interface ThemeDefinition {
  id: ThemeId;
  name: string;
  colorScheme: "light" | "dark";
  themeColor: string;
  preview: {
    bg: string;
    sidebar: string;
    elevated: string;
    border: string;
    text: string;
    muted: string;
    accent: string;
    types: readonly [string, string, string, string];
  };
}

export const THEMES: readonly ThemeDefinition[] = [
  {
    id: "light",
    name: "Pure Light",
    colorScheme: "light",
    themeColor: "#FFFFFF",
    preview: {
      bg: "#FFFFFF",
      sidebar: "#F5F5F5",
      elevated: "#FFFFFF",
      border: "rgba(0, 0, 0, 0.10)",
      text: "#111111",
      muted: "#737373",
      accent: "#171717",
      types: ["#0EA5E9", "#F43F5E", "#10B981", "#8B5CF6"],
    },
  },
  {
    id: "parchment",
    name: "Parchment",
    colorScheme: "light",
    themeColor: "#EDE2CA",
    preview: {
      bg: "#EDE2CA",
      sidebar: "#E2D6BC",
      elevated: "#F3EAD8",
      border: "#D4C9B8",
      text: "#2C1810",
      muted: "#735D43",
      accent: "#8B3A3A",
      types: ["#2F6B8F", "#A63A3A", "#3B7A57", "#724E8C"],
    },
  },
  {
    id: "tokyo-night",
    name: "Tokyo Night",
    colorScheme: "dark",
    themeColor: "#1A1B26",
    preview: {
      bg: "#1A1B26",
      sidebar: "#16161E",
      elevated: "#1F2335",
      border: "#292E42",
      text: "#C0CAF5",
      muted: "#7882A8",
      accent: "#7AA2F7",
      types: ["#7AA2F7", "#F7768E", "#9ECE6A", "#BB9AF7"],
    },
  },
  {
    id: "one-dark",
    name: "One Dark Pro",
    colorScheme: "dark",
    themeColor: "#282C34",
    preview: {
      bg: "#282C34",
      sidebar: "#21252B",
      elevated: "#2C313C",
      border: "#363B46",
      text: "#D7DAE0",
      muted: "#9198A6",
      accent: "#61AFEF",
      types: ["#61AFEF", "#E06C75", "#98C379", "#C678DD"],
    },
  },
] as const;

const THEME_MAP: Record<ThemeId, ThemeDefinition> = {
  light: THEMES[0],
  parchment: THEMES[1],
  "tokyo-night": THEMES[2],
  "one-dark": THEMES[3],
};

export function isThemeId(value: unknown): value is ThemeId {
  return (
    value === "light" ||
    value === "parchment" ||
    value === "tokyo-night" ||
    value === "one-dark"
  );
}

const listeners = new Set<() => void>();

function notifyListeners() {
  for (const listener of listeners) {
    listener();
  }
}

let themeSwitchRaf = 0;

function applyThemeToDocument(theme: ThemeId, disableTransitions = false) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (disableTransitions) {
    if (themeSwitchRaf) {
      cancelAnimationFrame(themeSwitchRaf);
      themeSwitchRaf = 0;
    }
    root.dataset.themeSwitching = "1";
  }
  const def = THEME_MAP[theme];
  root.dataset.theme = theme;
  root.style.colorScheme = def.colorScheme;
  const metaThemeColor = document.querySelector('meta[name="theme-color"]');
  if (metaThemeColor) {
    metaThemeColor.setAttribute("content", def.themeColor);
  }
  if (disableTransitions) {
    void root.offsetHeight;
    themeSwitchRaf = requestAnimationFrame(() => {
      themeSwitchRaf = 0;
      delete root.dataset.themeSwitching;
    });
  }
}

export function getTheme(): ThemeId {
  if (typeof document !== "undefined") {
    const attr = document.documentElement.dataset.theme;
    if (isThemeId(attr)) return attr;
  }
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (isThemeId(stored)) return stored;
  } catch {
    // ignore storage errors
  }
  return "light";
}

export function setTheme(theme: ThemeId): void {
  const next: ThemeId = isThemeId(theme) ? theme : "light";
  applyThemeToDocument(next, true);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // ignore storage errors
  }
  notifyListeners();
}

function handleThemeStorage(e: StorageEvent) {
  if (e.key !== THEME_STORAGE_KEY) return;
  const next: ThemeId = isThemeId(e.newValue) ? e.newValue : "light";
  applyThemeToDocument(next, true);
  notifyListeners();
}

function subscribe(listener: () => void): () => void {
  const wasEmpty = listeners.size === 0;
  listeners.add(listener);
  if (wasEmpty && typeof window !== "undefined") {
    window.addEventListener("storage", handleThemeStorage);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") {
      window.removeEventListener("storage", handleThemeStorage);
    }
  };
}

export function useTheme(): [ThemeId, (theme: ThemeId) => void] {
  const theme = useSyncExternalStore<ThemeId>(
    subscribe,
    getTheme,
    () => "light"
  );
  const update = useCallback((next: ThemeId) => {
    setTheme(next);
  }, []);
  return [theme, update];
}
