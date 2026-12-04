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

/** 读取文件显示范围 */
export function resolveFileFilter(settings: Pick<Settings, "fileFilter">): FileFilter {
  return settings.fileFilter ?? "all";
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
  /** 文件列表与快速切换的显示范围：Markdown / 可预览编辑的文件 / 全部 */
  fileFilter?: FileFilter;
  /** 侧边栏忽略的路径或正则表达式列表 */
  ignoredFiles?: string[];
  /** 侧边栏文件夹统计数量模式：仅 Markdown 或所有文件 */
  folderCountMode?: "md" | "all";
  theme?: ThemeSetting;
  /** 配色主题 ID（内置如 "default" | "prism" | "paper" | "forest"，或 "custom:<id>"） */
  colorTheme?: string;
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
  /** 侧边栏快捷访问的固定文件夹列表 */
  pinnedFolders?: string[];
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
  /** 编辑器是否显示行号 */
  lineNumbers?: boolean;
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
  /** 自定义界面字体（空表示内置 MiSans） */
  uiFont?: string;
  /** 自定义正文字体（空表示内置 JetBrains Maple Mono） */
  bodyFont?: string;
  /** 自定义代码字体（正文行内代码与代码块，空表示内置 JetBrains Maple Mono） */
  codeFont?: string;
  /** 自定义源码字体（Markdown 源码编辑器，空表示内置 JetBrains Maple Mono） */
  editorFont?: string;
  /** 自定义文本文档字体（纯文本视图，空表示内置 JetBrains Maple Mono） */
  plainTextFont?: string;
  /** 正文与编辑区字体大小（px，默认 14） */
  fontSize?: number;
  /** CSV/TSV 表格字体大小（px，默认 13） */
  tableFontSize?: number;
  /** 应用程序整体缩放比例（百分比，50-150，默认 100） */
  zoomScale?: number;
  /** 新建文件默认类型 */
  newFileType?: "md" | "txt";
  /** 图片存放路径：current 当前文件夹 / subfolder 当前下子文件夹 / custom 指定文件夹 */
  attachmentLocation?: "current" | "subfolder" | "custom";
  /** 图片文件夹路径（subfolder 时为子文件夹名，默认 assets；custom 时为本地绝对目录） */
  attachmentFolder?: string;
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

/** 支持的图床类型 */
export type S3ImageHostProvider =
  | "r2"
  | "aliyun"
  | "tencent"
  | "qiniu"
  | "bitiful"
  | "minio"
  | "s3";

export type ImageHostProvider =
  | S3ImageHostProvider
  | "github"
  | "picgo"
  | "lsky"
  | "smms"
  | "custom";

export interface S3ProviderConfig {
  accountId?: string;
  region: string;
  endpoint: string;
  accessKeyId: string;
  secretKey: string;
  bucket: string;
  prefix: string;
  publicUrlBase: string;
  forcePathStyle: boolean;
}

export interface GitHubImageHostConfig {
  token: string;
  repo: string;
  branch: string;
  path: string;
  customUrl: string;
}

export interface PicGoImageHostConfig {
  serverUrl: string;
  apiKey: string;
}

export interface LskyImageHostConfig {
  endpoint: string;
  token: string;
  strategyId: string;
  albumId: string;
}

export interface SmmsImageHostConfig {
  token: string;
  endpoint: string;
}

export interface CustomImageHostConfig {
  uploadUrl: string;
  method: "POST" | "PUT";
  fieldName: string;
  headersJson: string;
  jsonPath: string;
}

export interface ImageHostProfile {
  id: string;
  name: string;
  provider: ImageHostProvider;
  s3?: S3ProviderConfig;
  github?: GitHubImageHostConfig;
  picgo?: PicGoImageHostConfig;
  lsky?: LskyImageHostConfig;
  smms?: SmmsImageHostConfig;
  custom?: CustomImageHostConfig;
  updatedAt: number;
}

/** 图床配置（按厂商独立保存，支持多份已保存方案，兼容旧版扁平 S3 字段） */
export interface ImageHostConfig {
  enabled: boolean;
  provider: ImageHostProvider;
  activeProfileId?: string | null;
  profiles?: ImageHostProfile[];
  /** 兼容旧版扁平 S3 字段 */
  region?: string;
  endpoint?: string;
  accessKeyId?: string;
  secretKey?: string;
  bucket?: string;
  prefix?: string;
  publicUrlBase?: string;
  forcePathStyle?: boolean;
  s3Configs?: Partial<Record<S3ImageHostProvider, S3ProviderConfig>>;
  github?: GitHubImageHostConfig;
  picgo?: PicGoImageHostConfig;
  lsky?: LskyImageHostConfig;
  smms?: SmmsImageHostConfig;
  custom?: CustomImageHostConfig;
}

/** 双模式配色主题（受亮色/暗色外观模式控制，分别应用 light / dark 变量覆盖） */
export interface ColorTheme {
  id: string;
  name: string;
  light?: Record<string, string>;
  dark?: Record<string, string>;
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
