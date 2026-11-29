/**
 * 主题注册表：加新主题共两步 ——
 * 1. styles/tokens.css 加一个 :root[data-theme="X"] 块（只写与浅色默认值有差异的项）
 * 2. 在下面的 THEMES 数组加一行（dark 标记该主题是否深底，供 color-scheme 等行为使用）
 */

export const THEMES = [
  { id: "light", label: "亮色", dark: false },
  { id: "dark", label: "暗色", dark: true },
] as const;

export type ThemeId = (typeof THEMES)[number]["id"];

/** 用户设置值：跟随系统，或固定为某个主题 */
export type ThemeSetting = "system" | ThemeId;

export const DEFAULT_THEME_SETTING: ThemeSetting = "system";

/** 设置持久化校验：旧配置 / 脏数据兜底回 system */
export function asThemeSetting(v: unknown): ThemeSetting {
  if (v === "system") return "system";
  if (typeof v === "string" && THEMES.some((t) => t.id === v)) return v as ThemeId;
  return DEFAULT_THEME_SETTING;
}

/** 解析设置值为具体主题；跟随系统时按系统深浅偏好落到 light / dark */
export function resolveTheme(setting: ThemeSetting, systemDark: boolean): ThemeId {
  if (setting === "system") return systemDark ? "dark" : "light";
  return setting;
}

/** 主题是否深底（决定 color-scheme、.dark 类等行为） */
export function isDarkTheme(id: ThemeId): boolean {
  return THEMES.find((t) => t.id === id)?.dark ?? false;
}
