import type { ThemeSetting } from "./lib/theme";

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  children?: FileEntry[];
  wordCount?: number | null;
  /** 文件字节数（目录为 null）；字数统计不了时侧栏用它显示大小 */
  size?: number | null;
  /** 创建 / 修改时间（Unix 毫秒） */
  created?: number | null;
  modified?: number | null;
}

/** resolve_path 的返回：展开 ~ 后的绝对路径 + 存在性与类型 */
export interface PathResolution {
  path: string;
  exists: boolean;
  isDir: boolean;
  ext: string | null;
}

/** 工作区内容搜索命中：路径 + 行号 + 该行片段 */
export interface ContentHit {
  path: string;
  lineNo: number;
  snippet: string;
}

/** 文档类型：md 走 Markdown 渲染，text 走纯文本/表格视图，image 只读展示，binary 为不支持预览的占位页 */
export type DocKind = "md" | "text" | "image" | "binary";

/** 侧边栏与快速切换的文件显示范围 */
export type FileFilter = "md" | "supported" | "all";

/** 读取文件显示范围，兼容旧版 detectAllFiles 开关 */
export function resolveFileFilter(settings: Pick<Settings, "fileFilter" | "detectAllFiles">): FileFilter {
  if (settings.fileFilter) return settings.fileFilter;
  return settings.detectAllFiles === false ? "md" : "all";
}

/** 工作区里一个已打开的文档（内存管理，不碰磁盘） */
export interface OpenDoc {
  /** 文档唯一 id，等于 path */
  id: string;
  /** 已落盘文件的路径；新建未保存时为 null */
  path: string | null;
  name: string;
  content: string;
  dirty: boolean;
  mode: "read" | "edit";
  kind: DocKind;
  /** VS Code 式预览标签：单击侧栏打开时复用同一标签（斜体），编辑或双击侧栏文件后固定 */
  preview?: boolean;
}

/** 批量读文件的返回项 */
export interface FileContent {
  path: string;
  content: string;
}

export interface SessionDraft {
  id: string;
  path: string | null;
  name: string;
  content: string;
  kind: "md" | "text";
  mode: "read" | "edit";
  savedContent?: string;
}

export interface Settings {
  recentFiles: string[];
  /** 欢迎页是否显示「最近打开」列表，默认显示 */
  showRecentFiles?: boolean;
  /** 文件列表与快速切换的显示范围：Markdown / 可预览编辑的文件 / 全部（旧版为 detectAllFiles 开关） */
  fileFilter?: FileFilter;
  /** @deprecated 旧版布尔开关，读取时兼容为 fileFilter */
  detectAllFiles?: boolean;
  /** 侧边栏忽略的路径或正则表达式列表 */
  ignoredFiles?: string[];
  /** 侧边栏文件夹统计数量模式：仅 Markdown 或所有文件 */
  folderCountMode?: "md" | "all";
  theme?: ThemeSetting;
  /** 侧边栏是否显示（⌘⇧B 开关） */
  sidebarVisible?: boolean;
  /** 持久化的打开文档路径列表（重启恢复） */
  openDocs?: string[];
  /** 上次激活的文档路径 */
  activePath?: string | null;
  /** 上次激活的文档 ID（兼容未命名草稿） */
  activeDocId?: string | null;
  /** 上次会话未保存的草稿内容（开启 restoreSession 时保留） */
  sessionDrafts?: SessionDraft[];
  /** 上次打开的文件夹路径（重启时恢复左侧文件树） */
  workspaceDir?: string;
  /** 启动时是否继续上一个会话（恢复上次的标签与文件夹），默认关闭 */
  restoreSession?: boolean;
  /** 启动时的文件夹：上次的 / 固定的 / 不打开（默认不打开） */
  startupFolder?: "last" | "fixed" | "none";
  /** startupFolder 为 fixed 时使用的目录 */
  startupFolderPath?: string;
  /** 侧边栏宽度（px），拖动后记住 */
  sidebarWidth?: number;
  /** 主窗口内尺寸与最大化状态（下次启动恢复） */
  windowWidth?: number;
  windowHeight?: number;
  windowMaximized?: boolean;
  /** 打开文件时的默认模式（仅影响 Markdown；纯文本始终默认编辑） */
  defaultOpenMode?: "read" | "edit";
  /** 纯文本视图换行 */
  plainTextWrap?: boolean;
  /** 编辑器是否显示行号 */
  lineNumbers?: boolean;
  /** 阅读视图是否显示标题与缩进折叠（旧配置兼容） */
  foldable?: boolean;
  /** 阅读视图是否支持折叠标题 */
  foldHeading?: boolean;
  /** 阅读视图是否支持折叠缩进 */
  foldIndent?: boolean;
  /** Markdown 阅读与编辑视图是否显示缩进参考线 */
  indentGuides?: boolean;
  /** 编辑器 Tab 缩进宽度（空格数） */
  tabSize?: number;
  /** Tab 键是否使用制表符缩进（默认关闭，使用空格） */
  indentWithTabs?: boolean;
  /** 编辑器自动换行（Markdown 编辑，默认开启） */
  editorWrap?: boolean;
  /** 代码与纯文本自动换行（默认关闭，横向滚动） */
  codeWrap?: boolean;
  /** 自动补全英文括号和引号（默认开启） */
  autoCloseBrackets?: boolean;
  /** 自动补全 Markdown 粗体/斜体等语法标记（默认开启） */
  autoCloseMarkdown?: boolean;
  /** 智能列表：根据换行和缩进自动调整列表符号（默认开启） */
  smartLists?: boolean;
  /** 内容区宽度模式：compact 紧凑、normal 正常、wide 宽屏 */
  contentWidth?: "compact" | "normal" | "wide";
  /** 各内容宽度模式的最大宽度（px；wide 为 null/0 时铺满） */
  contentWidths?: ContentWidths;
  /** Markdown 阅读正文使用等宽还是无衬线字体（默认 mono） */
  markdownFont?: "mono" | "sans";
  /** 自定义界面字体（空表示内置 MiSans） */
  uiFont?: string;
  /** 自定义正文字体（空表示跟随 markdownFont） */
  bodyFont?: string;
  /** 自定义等宽字体（空表示内置 JetBrainsMapleMono） */
  monoFont?: string;
  /** 正文与编辑区字体大小（px，默认 14） */
  fontSize?: number;
  /** 应用程序整体缩放比例（百分比，50-150，默认 100） */
  zoomScale?: number;
  /** 新建文件默认类型 */
  newFileType?: "md" | "txt";
  /** 图床配置 */
  imageHost?: ImageHostConfig;
}

/** 内容区各模式最大宽度配置 */
export interface ContentWidths {
  compact: number;
  normal: number;
  wide: number | null;
}

export const DEFAULT_CONTENT_WIDTHS: ContentWidths = {
  compact: 680,
  normal: 900,
  wide: null,
};

/** 补全内容宽度配置默认值（兼容旧版 settings.json） */
export function resolveContentWidths(raw?: Partial<ContentWidths> | null): ContentWidths {
  const clampPx = (v: unknown, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) && v >= 320 ? Math.round(Math.min(v, 3000)) : fallback;
  const wide =
    typeof raw?.wide === "number" && Number.isFinite(raw.wide) && raw.wide > 0
      ? Math.round(Math.min(Math.max(raw.wide, 320), 4000))
      : null;
  return {
    compact: clampPx(raw?.compact, DEFAULT_CONTENT_WIDTHS.compact),
    normal: clampPx(raw?.normal, DEFAULT_CONTENT_WIDTHS.normal),
    wide,
  };
}

/** S3 兼容图床配置 */
export interface ImageHostConfig {
  enabled: boolean;
  provider: "s3";
  region: string;
  endpoint: string;
  accessKeyId: string;
  secretKey: string;
  bucket: string;
  prefix: string;
  publicUrlBase: string;
  forcePathStyle: boolean;
}

/** 图片上传记录（相册） */
export interface ImageRecord {
  id: string;
  fileName: string;
  url: string;
  uploadedAt: number;
  sourcePath: string | null;
  size: number;
}
