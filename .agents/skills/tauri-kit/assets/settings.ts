export const defaults = { theme: "system", language: "system" } as const;

export type ThemeMode = "system" | "light" | "dark";
export type CloseBehavior = "tray" | "quit";

export function preferences<T extends Record<string, unknown>>(saved: T, languages: readonly string[]) {
  const { theme, language } = saved;
  return {
    ...(saved as Omit<T, "theme" | "language">),
    theme: theme === "light" || theme === "dark" ? theme : defaults.theme,
    language: typeof language === "string" && languages.includes(language) ? language : defaults.language,
  };
}

export function resolveTheme(mode: ThemeMode): "light" | "dark" {
  if (mode === "light" || mode === "dark") return mode;
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function applyTheme(mode: ThemeMode) {
  const root = document.documentElement;
  root.dataset.theme = mode;
  root.classList.toggle("dark", resolveTheme(mode) === "dark");
}