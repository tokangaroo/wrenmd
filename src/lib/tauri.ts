import { invoke } from "@tauri-apps/api/core";
import type { ColorTheme, ContentHit, FileEntry, ImageRecord, PathResolution, Settings } from "../types";

export const api = {
  getSettings: () => invoke<Settings>("get_settings"),
  saveSettings: (settings: Settings) => invoke<void>("save_settings", { settings }),
  listSystemFonts: () => invoke<string[]>("list_system_fonts"),
  listCustomThemes: () => invoke<ColorTheme[]>("list_custom_themes"),
  openThemesDir: () => invoke<string>("open_themes_dir"),
  // ⌘N 新建独立窗口，返回新窗口 label（win-N）
  newWindow: () => invoke<string>("new_window"),
  openDirectory: (path: string) => invoke<FileEntry>("open_directory", { path }),
  readTextFile: (path: string) => invoke<string>("read_text_file", { path }),
  // 原始字节（base64）：非 UTF-8 文本（GBK / UTF-16）兜底解码用
  readFileBase64: (path: string) => invoke<string>("read_file_base64", { path }),
  writeTextFile: (path: string, content: string) =>
    invoke<void>("write_text_file", { path, content }),
  createTextFile: (parent: string, name: string, ext?: string) =>
    invoke<string>("create_text_file", { parent, name, ext }),
  isLikelyBinary: (path: string) => invoke<boolean>("is_likely_binary", { path }),
  // Cmd+P 万能打开：解析路径（~ 展开、相对路径基于 base）+ 搜索
  resolvePath: (input: string, base?: string) =>
    invoke<PathResolution>("resolve_path", { input, base: base ?? null }),
  // 工作区内容 grep（返回行号与片段）
  searchWorkspaceContent: (root: string, query: string) =>
    invoke<ContentHit[]>("search_workspace_content", { root, query }),
  createDirectory: (parent: string, name: string) =>
    invoke<string>("create_directory", { parent, name }),
  renamePath: (path: string, newName: string) =>
    invoke<string>("rename_path", { path, newName }),
  movePath: (src: string, targetDir: string) =>
    invoke<string>("move_path", { src, targetDir }),
  deletePath: (path: string) => invoke<void>("delete_path", { path }),
  getTempDir: () => invoke<string>("get_temp_dir"),
  writeBinaryFile: (path: string, dataBase64: string) =>
    invoke<void>("write_binary_file", { path, dataBase64 }),
  copyFile: (src: string, dst: string) =>
    invoke<void>("copy_file", { src, dst }),
  // 打开系统文件属性面板（Windows 资源管理器「属性」）
  showFileProperties: (path: string) => invoke<void>("show_file_properties", { path }),
  // 上报自绘最大化按钮矩形，供系统贴靠布局命中（Windows）
  setMaxButtonRect: (
    rect: {
      left: number;
      top: number;
      right: number;
      bottom: number;
      viewportWidth: number;
      viewportHeight: number;
    } | null
  ) => invoke<void>("set_max_button_rect", { rect }),
  listImages: () => invoke<ImageRecord[]>("list_images"),
  deleteImage: (id: string) => invoke<void>("delete_image", { id }),
  uploadImage: (
    dataBase64: string,
    mime: string,
    fileName: string,
    sourcePath: string | null
  ) =>
    invoke<ImageRecord>("upload_image", {
      dataBase64,
      mime,
      fileName,
      sourcePath,
    }),
  testImageHost: () => invoke<string>("test_image_host"),
  // 外部修改监听：全量替换已打开文件列表，变化时后端 emit "file-changed"
  watchFiles: (paths: string[]) => invoke<void>("watch_files", { paths }),
  // ===== 行为日志 =====
  getLogInfo: () =>
    invoke<{ dir: string | null; today_file: string; keep_days: number; max_entries: number }>(
      "get_log_info"
    ),
  openLogDir: () => invoke<void>("open_log_dir"),
  readRecentLog: (limit?: number) => invoke<string>("read_recent_log", { limit }),
  clearLogs: () => invoke<void>("clear_logs"),
  // 前端事件写进行为日志（Rust 侧自动加 "ui." 前缀），用于排查图片粘贴等 UI 链路
  logEvent: (op: string, data: unknown, project?: string | null) =>
    invoke<void>("log_event", { op, project: project ?? null, data }),
};
