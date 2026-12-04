import type { ColorTheme } from "../types";

/**
 * 外观模式注册表（亮色 / 暗色 / 跟随系统）
 */
export const THEMES = [
  { id: "light", label: "亮色", dark: false },
  { id: "dark", label: "暗色", dark: true },
] as const;

export type ThemeId = (typeof THEMES)[number]["id"];

/** 用户设置值：跟随系统，或固定为亮色/暗色 */
export type ThemeSetting = "system" | ThemeId;

const DEFAULT_THEME_SETTING: ThemeSetting = "system";

export function asThemeSetting(v: unknown): ThemeSetting {
  if (v === "system") return "system";
  if (typeof v === "string" && THEMES.some((t) => t.id === v)) return v as ThemeId;
  return DEFAULT_THEME_SETTING;
}

export function resolveTheme(setting: ThemeSetting, systemDark: boolean): ThemeId {
  if (setting === "system") return systemDark ? "dark" : "light";
  return setting;
}

export function isDarkTheme(id: ThemeId): boolean {
  return THEMES.find((t) => t.id === id)?.dark ?? false;
}

/** 唯一内置兜底主题（其余所有主题均来自 ~/.wrenmd/themes/*.json，用户可自由增删改） */
export const DEFAULT_COLOR_THEME: ColorTheme = {
  id: "default",
  name: "默认主题",
  light: {},
  dark: {},
};

let appliedTokenKeys: string[] = [];

/**
 * 将配色主题按当前生效的亮/暗模式注入到 :root，并自动清理上一个主题的残留变量
 */
export function applyColorTheme(theme: ColorTheme | undefined, mode: ThemeId): void {
  const style = document.documentElement.style;
  for (const key of appliedTokenKeys) {
    style.removeProperty(key);
  }
  appliedTokenKeys = [];
  if (!theme) return;
  const overrides = mode === "dark" ? theme.dark : theme.light;
  if (!overrides) return;
  for (const [key, value] of Object.entries(overrides)) {
    if (key.startsWith("--") && typeof value === "string" && value.trim()) {
      style.setProperty(key, value);
      appliedTokenKeys.push(key);
    }
  }
}
