/**
 * 平台工具层：Windows 单平台下的路径工具与快捷键显示。
 * 路径处理统一兼容 / 与 \，比较时忽略大小写。
 */

/** 快捷键修饰键显示 */
export const mod = (): string => "Ctrl+";

/** 快捷键 Shift 显示 */
export const modShift = (): string => "Ctrl+Shift+";

/** 路径分隔符：Windows 兼容 \ */
const SEP_RE = /[\\/]/;

/** 取路径最后一段文件名（兼容 / 和 \） */
export function basename(p: string): string {
  if (!p) return p;
  const parts = p.split(SEP_RE).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : p;
}

/** 取路径目录部分（兼容 / 和 \），无分隔符返回 "" */
export function dirname(p: string): string {
  const idx = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return idx >= 0 ? p.slice(0, idx) : "";
}

/** 路径归一化为 / 分隔（供图片相对路径解析等场景） */
export function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

/** 路径比较用归一化键：统一分隔符并忽略大小写 */
export function pathKey(p: string): string {
  return toPosix(p).toLowerCase();
}

/** 判断两个路径是否指向同一位置（忽略大小写与分隔符差异） */
export function samePath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return pathKey(a) === pathKey(b);
}

/** 判断文件是否位于指定目录内（正确处理根目录 / 与大小写差异） */
export function isPathInDir(filePath: string, dirPath: string): boolean {
  const file = pathKey(filePath);
  const rawDir = pathKey(dirPath);
  if (!rawDir) return false;
  const dir = rawDir === "/" ? "/" : `${rawDir.replace(/\/+$/, "")}/`;
  return file.startsWith(dir);
}
