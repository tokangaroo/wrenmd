import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { EditorView } from "@codemirror/view";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { listen } from "@tauri-apps/api/event";
import { currentMonitor, getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  resolveContentWidths,
  resolveFileFilter,
  type DocKind,
  type FileEntry,
  type FileFilter,
  type OpenDoc,
  type SessionDraft,
  type Settings,
} from "./types";
import { api } from "./lib/tauri";
import {
  renderMarkdown,
  enhanceRendered,
  scanTaskLines,
  extractMarkdownOutline,
  findHeadingAtOrBefore,
  revealFoldedElement,
  type OutlineItem,
} from "./lib/markdown";
import {
  capturePreviewAnchor,
  captureEditorAnchor,
  applyAnchorToPreview,
  applyAnchorToEditor,
  type ModeSyncAnchor,
} from "./lib/modeSync";
import Sidebar from "./components/Sidebar";
import {
  IconAdjustmentsHorizontal,
  IconDeviceFloppy,
  IconEye,
  IconFile,
  IconFolder,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarRightCollapse,
  IconPencil,
  IconPlus,
  IconX,
} from "@tabler/icons-react";
import ContextMenu, { type MenuItem } from "./components/ContextMenu";
import MarkdownEditor from "./components/MarkdownEditor";
import CsvTable from "./components/CsvTable";
import ImageView from "./components/ImageView";
import UnsupportedView from "./components/UnsupportedView";
import { detectCsvDelimiter, isCsvPath, parseCsv, serializeCsv, toTsv } from "./lib/csv";
import {
  MARKDOWN_EXTS as MD_EXTS,
  TEXT_EXTS,
  IMAGE_EXTS,
  fileIcon,
  isImagePath,
  isSupportedFile,
  isTextLike,
} from "./lib/fileTypes";
import { loadTextFile } from "./lib/textEncoding";
import SettingsView from "./components/SettingsView";
import WindowControls from "./components/WindowControls";
import { ConfirmDialog, PromptDialog, SaveConfirmDialog, type SaveChoice } from "./components/Dialog";
import QuickSwitcher from "./components/QuickSwitcher";
import SearchPanel from "./components/SearchPanel";
import GoToLine from "./components/GoToLine";
import Segmented from "./components/Segmented";
import ContentWidthPicker from "./components/ContentWidthPicker";
import TooltipLayer from "./components/TooltipLayer";
import { hideTip, showTip, tipProps } from "./lib/tooltip";
import logoTransparent from "../design/logo/wrenmd-transparent.png";
import { mod, modShift, basename, dirname, samePath, isPathInDir } from "./lib/platform";
import { languageNameForPath } from "./lib/editorLanguages";
import {
  DEFAULT_COLOR_THEME,
  applyColorTheme,
  asThemeSetting,
  isDarkTheme,
  resolveTheme,
  type ThemeId,
  type ThemeSetting,
} from "./lib/theme";
import "./App.css";

type Mode = "read" | "edit";

interface MenuState {
  x: number;
  y: number;
  items?: MenuItem[];
  header?: "contentWidth";
}

type DialogState =
  | {
      kind: "confirm";
      message: string;
      confirmText?: string;
      cancelText?: string;
      danger?: boolean;
      resolve: (v: boolean) => void;
    }
  | {
      kind: "saveConfirm";
      message: string;
      saveText?: string;
      discardText?: string;
      cancelText?: string;
      resolve: (v: SaveChoice) => void;
    }
  | {
      kind: "prompt";
      message: string;
      defaultValue?: string;
      placeholder?: string;
      selectStem?: boolean;
      resolve: (v: string | null) => void;
    }
  | null;

// 窗口身份：main 负责设置持久化与文档恢复；⌘N 新开的 win-N 窗口纯内存、关了即失
const isMain = getCurrentWindow().label === "main";

function ext(path: string): string {
  const m = path.match(/\.([^.]+)$/);
  return m ? m[1].toLowerCase() : "";
}

/** 按扩展名判定文档类型：md 走渲染，image 只读展示，其余按纯文本 */
function kindFromPath(path: string): DocKind {
  if (isImagePath(path)) return "image";
  return MD_EXTS.includes(ext(path)) ? "md" : "text";
}

function compileIgnoreMatchers(patterns: string[]): ((relPath: string, name: string, isDir: boolean) => boolean)[] {
  const matchers: ((relPath: string, name: string, isDir: boolean) => boolean)[] = [];
  for (const raw of patterns) {
    const rule = raw.trim();
    if (!rule) continue;
    // /pattern/flags 形式正则
    const slashRe = /^\/(.+)\/([gimsuy]*)$/.exec(rule);
    if (slashRe) {
      try {
        const re = new RegExp(slashRe[1], slashRe[2].replace(/[gy]/g, ""));
        matchers.push((relPath, name) => re.test(relPath) || re.test(name));
      } catch {
        // 忽略无效正则
      }
      continue;
    }
    // 含正则元字符（排除 Windows 路径反斜杠）时按正则匹配
    if (/[\^$()[\]{}|+]/.test(rule) || /\.\*/.test(rule)) {
      try {
        const re = new RegExp(rule);
        matchers.push((relPath, name) => re.test(relPath) || re.test(name));
      } catch {
        // 忽略无效正则
      }
      continue;
    }
    // 简单通配符 ** / * / ?（用占位符隔离 **，避免后续单 * 替换破坏 .*）
    if (/[*?]/.test(rule)) {
      const dirOnly = /[\\/]$/.test(rule);
      const cleaned = rule.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
      if (!cleaned) continue;
      const escaped = cleaned
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*\*\//g, "\0GLOBSTAR_DIR\0")
        .replace(/\*\*/g, "\0GLOBSTAR\0")
        .replace(/\*/g, "[^/]*")
        .replace(/\?/g, "[^/]")
        .replace(/\0GLOBSTAR_DIR\0/g, "(?:.+/)?")
        .replace(/\0GLOBSTAR\0/g, ".*");
      const re = new RegExp(`^${escaped}$`);
      matchers.push((relPath, name, isDir) => {
        if (dirOnly && !isDir) return false;
        return re.test(relPath) || re.test(name);
      });
      continue;
    }
    // 普通路径或文件/目录名（保留尾斜杠“仅目录”语义）
    const dirOnly = /[\\/]$/.test(rule);
    const norm = rule.replace(/\\/g, "/").replace(/^\.\/+|^\/+|\/+$/g, "");
    if (!norm) continue;
    matchers.push((relPath, name, isDir) => {
      if (relPath.startsWith(`${norm}/`)) return true;
      if (dirOnly && !isDir) return false;
      return relPath === norm || name === norm;
    });
  }
  return matchers;
}

function filterWorkspaceTree(
  entry: FileEntry,
  mode: FileFilter,
  ignoreMatchers: ((relPath: string, name: string, isDir: boolean) => boolean)[],
  parentRel = ""
): FileEntry {
  if (!entry.isDir) return entry;
  const children = entry.children
    ? entry.children
        .filter((c) => {
          const rel = parentRel ? `${parentRel}/${c.name}` : c.name;
          if (ignoreMatchers.some((m) => m(rel, c.name, c.isDir))) return false;
          if (mode === "all" || c.isDir) return true;
          if (mode === "md") return MD_EXTS.includes(ext(c.name));
          return isSupportedFile(c.name);
        })
        .map((c) => {
          const rel = parentRel ? `${parentRel}/${c.name}` : c.name;
          return filterWorkspaceTree(c, mode, ignoreMatchers, rel);
        })
    : undefined;
  return { ...entry, children };
}

/** 打开时的默认模式：image/binary 恒为 read，其余全部遵循设置里的默认打开模式（默认预览） */
function defaultModeFor(_path: string, k: DocKind, setting: Settings["defaultOpenMode"]): "read" | "edit" {
  if (k === "image" || k === "binary") return "read";
  return setting ?? "read";
}

/** 数行数：跳转到行面板仅在打开时调用，避免长文件常驻扫描。 */
function countLines(s: string): number {
  let n = 1;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) === 10) n++;
  }
  return n;
}

function suggestFileName(content: string): string {
  const m = content.match(/^#\s+(.+)/m) || content.match(/^(.+)/m);
  if (!m) return "未命名";
  return m[1].trim().replace(/[/\\:*?"<>|]/g, "").slice(0, 60) || "未命名";
}

const IMAGE_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "image/avif": "avif",
  "image/bmp": "bmp",
  "image/tiff": "tiff",
};

function imageExtForMime(type: string): string {
  return IMAGE_EXT[type.toLowerCase()] ?? "png";
}

function makeImageName(mime: string): string {
  const ts = Date.now();
  const rand = Math.random().toString(36).slice(2, 8);
  return `${ts}-${rand}.${imageExtForMime(mime)}`;
}

function blobToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result ?? "");
      const comma = raw.indexOf(",");
      resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

// 窗口标题统一用「完整路径；无路径（未保存）时用文件名」，避免同一文档标题在 name/path 间跳变
function docTitle(d: OpenDoc | null | undefined): string | null {
  return d ? (d.path ?? d.name) : null;
}

// 判断文档是否有需要提醒保存的修改：已有磁盘文件即使被删空也算未保存修改；新建未命名纯空白文档则忽略
function isUnsavedDirty(d: OpenDoc): boolean {
  return d.dirty && (d.path !== null || d.content.trim().length > 0);
}

function normalizeSlash(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "");
}

function isAbsoluteFsPath(p: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("/") || p.startsWith("\\\\");
}

/** 计算从 fromDir 到 toFile 的相对路径（跨盘符时返回绝对路径） */
function relativeMarkdownPath(fromDir: string, toFile: string): string {
  const fromNorm = normalizeSlash(fromDir);
  const toNorm = normalizeSlash(toFile);
  const fromDrive = fromNorm.match(/^([a-zA-Z]:)/)?.[1]?.toLowerCase() ?? "";
  const toDrive = toNorm.match(/^([a-zA-Z]:)/)?.[1]?.toLowerCase() ?? "";
  if (fromDrive !== toDrive) return toNorm;

  const fromParts = fromNorm.replace(/^[a-zA-Z]:/, "").split("/").filter(Boolean);
  const toParts = toNorm.replace(/^[a-zA-Z]:/, "").split("/").filter(Boolean);
  let i = 0;
  while (
    i < fromParts.length &&
    i < toParts.length &&
    (fromDrive ? fromParts[i].toLowerCase() === toParts[i].toLowerCase() : fromParts[i] === toParts[i])
  ) {
    i++;
  }
  const ups = Array(fromParts.length - i).fill("..");
  const rel = [...ups, ...toParts.slice(i)].join("/");
  return rel || toParts[toParts.length - 1] || toNorm;
}

/** 按单文件优先策略计算本地图片实际落盘路径与 Markdown 引用路径 */
function resolveAttachmentTarget(
  docDir: string,
  fileName: string,
  settings: Settings
): { savedPath: string; markdownSrc: string } {
  const loc = settings.attachmentLocation ?? "subfolder";
  const rawFolder = (settings.attachmentFolder ?? "").trim();
  const cleanRel = rawFolder.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const normDocDir = normalizeSlash(docDir);

  let targetDir: string;
  if (loc === "current") {
    targetDir = normDocDir;
  } else if (loc === "custom" && rawFolder) {
    targetDir = isAbsoluteFsPath(rawFolder)
      ? normalizeSlash(rawFolder)
      : normDocDir
        ? `${normDocDir}/${cleanRel}`
        : cleanRel;
  } else {
    // subfolder（默认：当前文件所在文件夹下指定子文件夹，留空默认 assets）
    const sub = cleanRel || "assets";
    targetDir = normDocDir ? `${normDocDir}/${sub}` : sub;
  }

  const savedPath = targetDir ? `${targetDir}/${fileName}` : fileName;
  const markdownSrc = normDocDir ? relativeMarkdownPath(normDocDir, savedPath) : savedPath;
  return { savedPath, markdownSrc };
}

/** 把另存为文档里的临时图片迁移到目标目录，并把路径改成相对路径 */
async function relocateTempImages(
  content: string,
  targetDir: string,
  settings: Settings
): Promise<string> {
  const tempDir = await api.getTempDir();
  const prefix = tempDir.endsWith("/") ? tempDir : `${tempDir}/`;
  if (!content.includes(prefix)) return content;

  const imageRe = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
  const copied = new Map<string, string>();
  const replacements: Array<{ from: string; to: string }> = [];
  let match: RegExpExecArray | null;

  while ((match = imageRe.exec(content))) {
    const src = match[2];
    if (!src.startsWith(prefix)) continue;
    const fileName = src.slice(prefix.length).split("/")[0];
    if (!fileName) continue;
    const { savedPath: dest, markdownSrc: rel } = resolveAttachmentTarget(
      targetDir,
      fileName,
      settings
    );
    if (!copied.has(src)) {
      try {
        await api.copyFile(src, dest);
        copied.set(src, rel);
      } catch {
        continue;
      }
    }
    replacements.push({ from: match[0], to: `![${match[1]}](${rel})` });
  }

  let result = content;
  for (const r of replacements) {
    result = result.split(r.from).join(r.to);
  }
  return result;
}

export default function App() {
  const [settings, setSettings] = useState<Settings>({ recentFiles: [] });
  const [docs, setDocs] = useState<OpenDoc[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeOutlineLine, setActiveOutlineLine] = useState<number | null>(null);
  const ignoreScrollFollowRef = useRef(0);
  const [root, setRoot] = useState<FileEntry | null>(null);
  const [sidebarVisible, setSidebarVisible] = useState(false);
  const [theme, setTheme] = useState<ThemeSetting>("system");
  const [systemDark, setSystemDark] = useState(false);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showQuickSwitcher, setShowQuickSwitcher] = useState(false);
  // Cmd+P 面板的路径模式（菜单「按路径打开」进入；Cmd+P 输入路径同样触发）
  const [quickSwitcherPathOnly, setQuickSwitcherPathOnly] = useState(false);
  // Cmd+L 跳转到行
  const [showGoToLine, setShowGoToLine] = useState(false);
  const [dragHint, setDragHint] = useState<null | "open-file" | "open-image" | "insert-image">(null);
  const dragPathsRef = useRef<string[]>([]);
  // 标签拖动排序：被拖标签索引与当前落点索引（null 表示未在拖动）
  const [draggingTabIndex, setDraggingTabIndex] = useState<number | null>(null);
  const [tabDropIndex, setTabDropIndex] = useState<number | null>(null);
  // 被拖标签跟随指针的横向位移，以及单个标签占位宽度（用于其余标签让位）
  const [tabDragDx, setTabDragDx] = useState(0);
  // 落定那一帧关掉过渡：重排后 layout 已换位，再补一次位移过渡会「飞回去」
  const [tabDropSettle, setTabDropSettle] = useState(false);
  const tabDragStepRef = useRef(180);
  const [toast, setToast] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  // dialog 只由 enqueueDialog / finishDialog 修改，ref 在这两处同步，避免渲染期回退队列状态
  const dialogRef = useRef<DialogState>(null);
  const toastTimer = useRef<number | null>(null);

  const contentScrollRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const mdRef = useRef<HTMLDivElement>(null);
  // 标题栏文档名：只有被省略号截断时，悬停标题栏才弹出完整路径
  const tbTitleRef = useRef<HTMLDivElement>(null);
  // 预览/编辑模式切换时待同步定位的视口锚点
  const pendingModeSyncRef = useRef<ModeSyncAnchor | null>(null);
  const savedContentRef = useRef<Record<string, string>>({});
  // 正在异步读取中的文件路径（防止双击侧栏等并发调用打开重复 id 标签）
  const openingPathsRef = useRef<Map<string, Promise<void>>>(new Map());
  // 页内查找替换面板:seq 变化时重挂(重新预填/聚焦)
  const [searchPanel, setSearchPanel] = useState<{
    open: boolean;
    replace: boolean;
    query: string;
    seq: number;
  }>({ open: false, replace: false, query: "", seq: 0 });
  const editorViewRef = useRef<EditorView | null>(null);

  // 搜索面板与跳转行互斥：任一打开时自动关掉另一个
  useEffect(() => {
    if (searchPanel.open) setShowGoToLine(false);
  }, [searchPanel.open]);

  useEffect(() => {
    if (showGoToLine) setSearchPanel((p) => (p.open ? { ...p, open: false } : p));
  }, [showGoToLine]);

  // 没有打开的文档时，收起浮层，避免覆盖欢迎页
  useEffect(() => {
    if (docs.length > 0) return;
    setSearchPanel((p) => (p.open ? { ...p, open: false } : p));
    setShowGoToLine(false);
  }, [docs.length]);

  // 设置页层级低于浮层（1000 < 1500/1800），打开设置时先收起它们
  useEffect(() => {
    if (!showSettings) return;
    setSearchPanel((p) => (p.open ? { ...p, open: false } : p));
    setShowGoToLine(false);
    setShowQuickSwitcher(false);
    setMenu(null);
  }, [showSettings]);

  const docsRef = useRef<OpenDoc[]>([]);
  docsRef.current = docs;
  const activeIdRef = useRef<string | null>(activeId);
  activeIdRef.current = activeId;
  // 窗口关闭流程中（避免关窗再次被拦截）
  const closingRef = useRef(false);
  // 正在逐个询问保存中（期间重复点关闭直接忽略，避免并发弹窗）
  const closeBusyRef = useRef(false);
  // 关闭文件夹流程中（防连点触发两轮询问）
  const folderBusyRef = useRef(false);
  // settings 只由 init / saveSettings 修改，ref 在这两处同步，避免渲染期覆盖未落盘的新值
  const settingsRef = useRef<Settings>(settings);
  // 配置是否已从磁盘加载完成（未完成前的写入暂存到 pendingSettingsPatchRef，避免空对象覆写 config.json）
  const settingsLoadedRef = useRef(false);
  const pendingSettingsPatchRef = useRef<Partial<Settings> | null>(null);
  // 串行合并写盘队列（始终只落最新快照，避免并发乱序覆盖）
  const savePromiseRef = useRef<Promise<void> | null>(null);
  const queuedSettingsRef = useRef<Settings | null>(null);
  // 启动会话恢复完成后才允许自动持久化草稿，防止慢盘启动时用空 docs 清空 config.json
  const sessionRestoredRef = useRef(false);
  // 启动恢复窗口尺寸完成后才允许 onResized 落盘，并共享最新已知窗口状态
  const windowRestoredRef = useRef(false);
  const lastWindowStateRef = useRef({ max: false, w: 0, h: 0 });
  // 弹窗排队队列，防止并发调用覆盖前一个弹窗导致 Promise 永不 resolve（死锁）
  const dialogQueueRef = useRef<NonNullable<DialogState>[]>([]);
  // 快捷键处理里需要读到最新的设置页开关
  const showSettingsRef = useRef(showSettings);
  showSettingsRef.current = showSettings;

  const active = useMemo(() => docs.find((d) => d.id === activeId) ?? null, [docs, activeId]);
  const content = active?.content ?? "";
  const currentPath = active?.path ?? null;
  const mode: Mode = active?.mode ?? "read";
  const kind: DocKind = active?.kind ?? "md";
  const contentRef = useRef(content);
  contentRef.current = content;
  const currentPathRef = useRef(currentPath);
  currentPathRef.current = currentPath;
  // 选中字符数由 FloatingStats 独立维护，避免选区变化触发 App 重渲染从而打断 dangerouslySetInnerHTML 内的文本选择
  const setEditorSelectedRef = useRef<((n: number) => void) | null>(null);
  // 同步派生阅读模式 HTML，避免从编辑切回预览时首帧空白导致滚动定位落空
  const html = useMemo(() => {
    if (kind !== "md" || mode !== "read") return "";
    const fileDir = currentPath ? dirname(currentPath) : undefined;
    return renderMarkdown(content, fileDir);
  }, [content, mode, kind, currentPath]);
  const htmlObj = useMemo(() => ({ __html: html }), [html]);

  const resolvedTheme: ThemeId = useMemo(
    () => resolveTheme(theme, systemDark),
    [theme, systemDark]
  );
  const lineNumbersOn = settings.lineNumbers ?? true;
  const foldHeading = settings.foldHeading ?? true;
  const foldIndent = settings.foldIndent ?? true;
  const indentGuides = settings.indentGuides ?? true;
  const savedValue = active
    ? active.dirty
      ? (savedContentRef.current[active.id] ?? active.content)
      : (savedContentRef.current[active.id] = active.content)
    : undefined;
  const tabSize = settings.tabSize ?? 4;
  const indentWithTabs = settings.indentWithTabs ?? false;
  const autoCloseBrackets = settings.autoCloseBrackets ?? true;
  const autoCloseMarkdown = settings.autoCloseMarkdown ?? true;
  const smartLists = settings.smartLists ?? true;
  const zoomScale =
    typeof settings.zoomScale === "number" && Number.isFinite(settings.zoomScale)
      ? Math.min(150, Math.max(50, Math.round(settings.zoomScale)))
      : 100;
  useEffect(() => {
    void getCurrentWebview().setZoom(zoomScale / 100).catch(() => {});
  }, [zoomScale]);
  const fileFilter = resolveFileFilter(settings);
  const folderCountMode = settings.folderCountMode ?? "md";
  const ignoredFiles = settings.ignoredFiles ?? [];
  const visibleRoot = useMemo(() => {
    if (!root) return root;
    const matchers = compileIgnoreMatchers(ignoredFiles);
    if (fileFilter === "all" && matchers.length === 0) return root;
    return filterWorkspaceTree(root, fileFilter, matchers);
  }, [root, fileFilter, ignoredFiles]);
  const editorWrap = settings.editorWrap ?? true;
  const codeWrap = settings.codeWrap ?? false;
  const contentWidth = settings.contentWidth ?? "normal";
  const editorLanguage = kind === "md" ? "md" : (languageNameForPath(currentPath) ?? "text");

  /** csv/tsv 在阅读与编辑模式下默认使用表格视图，编辑模式可切换为源码视图 */
  const [csvEditMode, setCsvEditMode] = useState<"table" | "source">("table");
  const csvToggle = kind === "text" && isCsvPath(currentPath);
  const csvView = csvToggle && (mode === "read" || csvEditMode === "table");
  const csvRows = useMemo(
    () => (csvView && currentPath ? parseCsv(content, ext(currentPath)) : null),
    [csvView, currentPath, content]
  );

  const setTitle = useCallback((name: string | null) => {
    getCurrentWindow().setTitle(name ? `${name} - WrenMD` : "WrenMD");
  }, []);

  const flushSettingsToDisk = useCallback((snapshot: Settings): Promise<void> => {
    if (!isMain) return Promise.resolve();
    queuedSettingsRef.current = snapshot;
    if (savePromiseRef.current) return savePromiseRef.current;
    const runner = (async () => {
      try {
        while (queuedSettingsRef.current) {
          const next = queuedSettingsRef.current;
          queuedSettingsRef.current = null;
          await api.saveSettings(next);
        }
      } finally {
        savePromiseRef.current = null;
      }
    })();
    savePromiseRef.current = runner;
    runner.catch((e) => console.error("保存配置失败", e));
    return runner;
  }, []);

  // 设置页打开时窗口标题切换为「设置」，关闭后恢复当前文档
  useEffect(() => {
    const d = docsRef.current.find((x) => x.id === activeIdRef.current);
    setTitle(showSettings ? "设置" : docTitle(d));
  }, [showSettings, setTitle]);

  // 初始化：加载设置 + 主题 + 按配置恢复会话 / 启动文件夹 / 窗口尺寸
  useEffect(() => {
    let cancelled = false;
    api.getSettings().then(async (s) => {
      if (cancelled) return;
      // 合并初始化完成前产生的挂起更新，避免丢配置或被空对象覆写
      const pending = pendingSettingsPatchRef.current;
      pendingSettingsPatchRef.current = null;
      const effective: Settings = pending
        ? {
            ...s,
            ...pending,
            recentFiles: pending.recentFiles
              ? [
                  ...pending.recentFiles,
                  ...(s.recentFiles ?? []).filter(
                    (p) => !pending.recentFiles!.some((x) => samePath(x, p))
                  ),
                ].slice(0, 20)
              : s.recentFiles,
          }
        : s;
      settingsLoadedRef.current = true;
      settingsRef.current = effective;
      setSettings(effective);
      if (isMain && pending) flushSettingsToDisk(effective);

      setTheme(asThemeSetting(effective.theme));
      // 侧边栏可见性仅主窗口恢复；新窗口（⌘N）完全从零开始，像 VS Code 新窗口
      setSidebarVisible(isMain ? effective.sidebarVisible ?? false : false);
      // 会话恢复：仅在设置开启且为主窗口时，还原上次的标签（含未保存草稿）
      if (isMain && effective.restoreSession) {
        const paths = [...new Set((effective.openDocs ?? []).filter(Boolean))];
        const drafts = effective.sessionDrafts ?? [];
        const normKey = (p: string) => p.toLowerCase();
        const draftByPath = new Map<string, SessionDraft>();
        const untitledDrafts: SessionDraft[] = [];
        for (const d of drafts) {
          if (d.path) draftByPath.set(normKey(d.path), d);
          else untitledDrafts.push(d);
        }
        if (paths.length || untitledDrafts.length) {
          const textPaths = paths.filter((p) => {
            const k = kindFromPath(p);
            return k === "md" || k === "text";
          });
          const otherPaths = paths.filter((p) => {
            const k = kindFromPath(p);
            return k !== "md" && k !== "text";
          });
          // 并行读取文本 & 校验非文本文件存在性，避免恢复已删除文件的幽灵 Tab
          const [texts, otherExistence] = await Promise.all([
            Promise.all(
              textPaths.map(async (p) => {
                const loaded = await loadTextFile(p);
                return loaded ? { path: p, text: loaded.text } : null;
              })
            ),
            Promise.all(
              otherPaths.map(async (p) => {
                try {
                  const res = await api.resolvePath(p);
                  return res.exists && !res.isDir ? p : null;
                } catch {
                  return null;
                }
              })
            ),
          ]);
          if (cancelled) return;
          const textMap = new Map(
            texts
              .filter((t): t is { path: string; text: string } => Boolean(t))
              .map((t) => [t.path, t.text])
          );
          const existingOther = new Set(otherExistence.filter((p): p is string => Boolean(p)));
          const restored: OpenDoc[] = [];
          for (const p of paths) {
            const k = kindFromPath(p);
            if (k === "md" || k === "text") {
              const diskText = textMap.get(p);
              const draft = draftByPath.get(normKey(p));
              if (diskText === undefined && !draft) continue; // 文件已删除且无草稿，跳过
              if (draft) {
                savedContentRef.current[p] = draft.savedContent ?? diskText ?? draft.content;
                restored.push({
                  id: p,
                  path: p,
                  name: basename(p),
                  content: draft.content,
                  dirty: true,
                  mode: draft.mode,
                  kind: k,
                });
              } else {
                restored.push({
                  id: p,
                  path: p,
                  name: basename(p),
                  content: diskText!,
                  dirty: false,
                  mode: defaultModeFor(p, k, effective.defaultOpenMode),
                  kind: k,
                });
              }
            } else if (existingOther.has(p)) {
              restored.push({
                id: p,
                path: p,
                name: basename(p),
                content: "",
                dirty: false,
                mode: "read",
                kind: k === "image" ? "image" : "binary",
              });
            }
          }
          for (const d of untitledDrafts) {
            savedContentRef.current[d.id] = d.savedContent ?? "";
            restored.push({
              id: d.id,
              path: null,
              name: d.name,
              content: d.content,
              dirty: true,
              mode: d.mode,
              kind: d.kind,
            });
          }
          if (restored.length) {
            // 与启动期间（如双击文件冷启动）已打开的文档合并，而不是直接覆写
            const existing = docsRef.current;
            const merged = [
              ...restored.filter((r) => !existing.some((e) => (e.path && r.path ? samePath(e.path, r.path) : e.id === r.id))),
              ...existing,
            ];
            docsRef.current = merged;
            setDocs(merged);
            if (!activeIdRef.current) {
              const activeDoc =
                (effective.activeDocId
                  ? restored.find((d) => d.id === effective.activeDocId)
                  : undefined) ??
                (effective.activePath
                  ? restored.find((d) => samePath(d.path, effective.activePath))
                  : undefined) ??
                restored[0];
              activeIdRef.current = activeDoc.id;
              setActiveId(activeDoc.id);
              setTitle(docTitle(activeDoc));
            }
          }
        }
      }
      if (!cancelled) sessionRestoredRef.current = true;
      // 启动文件夹与会话独立：上次的 / 固定的 / 不打开
      if (isMain) {
        const mode = effective.startupFolder ?? "none";
        const dir =
          mode === "last"
            ? effective.workspaceDir
            : mode === "fixed"
            ? effective.startupFolderPath
            : undefined;
        if (dir) {
          try {
            const tree = await api.openDirectory(dir);
            if (!cancelled) {
              setRoot(tree);
              setSidebarVisible(true);
            }
          } catch {
            if (!cancelled) showToast("启动文件夹不可用，已跳过");
          }
        }
      }
      // 恢复上次的窗口尺寸与最大化状态（仅主窗口）
      if (isMain) {
        const win = getCurrentWindow();
        lastWindowStateRef.current = {
          max: effective.windowMaximized ?? false,
          w: effective.windowWidth ?? 0,
          h: effective.windowHeight ?? 0,
        };
        if (effective.windowWidth && effective.windowHeight && effective.windowWidth >= 720 && effective.windowHeight >= 500) {
          let w = effective.windowWidth;
          let h = effective.windowHeight;
          // 换过显示器/分辨率时，旧尺寸可能超出屏幕，按当前显示器裁剪
          try {
            const mon = await currentMonitor();
            if (mon) {
              const scale = mon.scaleFactor || 1;
              w = Math.max(720, Math.min(w, Math.round(mon.size.width / scale)));
              h = Math.max(500, Math.min(h, Math.round(mon.size.height / scale)));
            }
          } catch {
            /* 拿不到显示器信息，用原始尺寸 */
          }
          try {
            await win.setSize(new LogicalSize(w, h));
            lastWindowStateRef.current.w = w;
            lastWindowStateRef.current.h = h;
          } catch (e) {
            console.error("恢复窗口尺寸失败", e);
          }
        }
        if (effective.windowMaximized) {
          try {
            await win.maximize();
            lastWindowStateRef.current.max = true;
          } catch (e) {
            console.error("恢复窗口最大化失败", e);
          }
        }
        windowRestoredRef.current = true;
      }
    });
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    setSystemDark(mq.matches);
    const listener = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", listener);
    return () => {
      cancelled = true;
      mq.removeEventListener("change", listener);
    };
  }, [flushSettingsToDisk]);

  const [customThemes, setCustomThemes] = useState<import("./types").ColorTheme[]>([]);
  const reloadCustomThemes = useCallback(() => {
    api
      .listCustomThemes()
      .then(setCustomThemes)
      .catch(() => {});
  }, []);
  useEffect(() => {
    reloadCustomThemes();
  }, [reloadCustomThemes]);

  const allColorThemes = useMemo(
    () => [DEFAULT_COLOR_THEME, ...customThemes],
    [customThemes]
  );

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
    const activeId = settings.colorTheme ?? "default";
    const found = allColorThemes.find((t) => t.id === activeId) ?? DEFAULT_COLOR_THEME;
    applyColorTheme(found, resolvedTheme);
  }, [resolvedTheme, settings.colorTheme, allColorThemes]);

  useEffect(() => {
    const quoteFont = (name: string) => `"${name.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    const root = document.documentElement.style;
    const sansBase = '"MiSans", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
    const monoBase = '"JetBrains Maple Mono", "Segoe UI Emoji", "Noto Color Emoji", monospace';
    const uiFontStack = settings.uiFont ? `${quoteFont(settings.uiFont)}, ${sansBase}` : sansBase;
    const codeFontStack = settings.codeFont ? `${quoteFont(settings.codeFont)}, ${monoBase}` : monoBase;
    const editorFontStack = settings.editorFont ? `${quoteFont(settings.editorFont)}, ${monoBase}` : monoBase;
    const plainTextFontStack = settings.plainTextFont ? `${quoteFont(settings.plainTextFont)}, ${monoBase}` : monoBase;
    const bodyFontStack = settings.bodyFont ? `${quoteFont(settings.bodyFont)}, ${uiFontStack}` : monoBase;
    const size =
      typeof settings.fontSize === "number" && Number.isFinite(settings.fontSize)
        ? Math.round(Math.min(Math.max(settings.fontSize, 12), 24))
        : 14;
    root.setProperty("--font-sans", uiFontStack);
    root.setProperty("--font-mono", monoBase);
    root.setProperty("--font-code", codeFontStack);
    root.setProperty("--font-editor", editorFontStack);
    root.setProperty("--font-plain-text", plainTextFontStack);
    root.setProperty("--font-body", bodyFontStack);
    const tableSize =
      typeof settings.tableFontSize === "number" && Number.isFinite(settings.tableFontSize)
        ? Math.round(Math.min(Math.max(settings.tableFontSize, 12), 24))
        : 13;
    root.setProperty("--content-font-size", `${size}px`);
    root.setProperty("--table-font-size", `${tableSize}px`);
  }, [
    settings.uiFont,
    settings.bodyFont,
    settings.codeFont,
    settings.editorFont,
    settings.plainTextFont,
    settings.fontSize,
    settings.tableFontSize,
  ]);

  useEffect(() => {
    if (!activeId) return;
    const tab = tabsRef.current?.querySelector<HTMLElement>(
      `[data-tab-id="${CSS.escape(activeId)}"]`
    );
    tab?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
  }, [activeId, docs.length]);

  // 标签栏隐藏了滚动条：纵向滚轮映射成横向滚动，触控板横滑走原生行为。
  // 标签栏只在有文档时才渲染，用回调 ref 绑定，避免首帧 ref 为空导致监听丢失。
  const onTabsWheel = useCallback((e: WheelEvent) => {
    const el = tabsRef.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    e.preventDefault();
    el.scrollLeft += e.deltaY;
  }, []);

  const tabsWheelNode = useRef<HTMLDivElement | null>(null);
  const setTabsNode = useCallback(
    (el: HTMLDivElement | null) => {
      tabsRef.current = el;
      if (tabsWheelNode.current === el) return;
      tabsWheelNode.current?.removeEventListener("wheel", onTabsWheel);
      tabsWheelNode.current = el;
      el?.addEventListener("wheel", onTabsWheel, { passive: false });
    },
    [onTabsWheel]
  );

  const saveSettings = useCallback(
    (next: Partial<Settings>) => {
      // 用 ref 取最新值同步合并：连续调用（如拖动结束 + 尺寸变化）不会互相覆盖
      const merged = { ...settingsRef.current, ...next };
      settingsRef.current = merged;
      setSettings(merged);
      if (!isMain) return;
      // 配置尚未加载完成前只暂存 patch，避免拿默认空配置覆写磁盘上的 config.json
      if (!settingsLoadedRef.current) {
        pendingSettingsPatchRef.current = { ...(pendingSettingsPatchRef.current ?? {}), ...next };
        return;
      }
      flushSettingsToDisk(merged);
    },
    [flushSettingsToDisk]
  );

  const setContentWidth = useCallback(
    (value: Settings["contentWidth"]) => {
      if (!value) return;
      saveSettings({ contentWidth: value });
    },
    [saveSettings]
  );

  // 记住窗口尺寸：缩放停止后防抖落盘；忽略最小化（Windows 返回 0x0）与启动恢复前事件
  useEffect(() => {
    if (!isMain) return;
    const win = getCurrentWindow();
    let timer: number | null = null;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    const persist = async () => {
      if (!settingsLoadedRef.current || !windowRestoredRef.current) return;
      try {
        if (await win.isMinimized()) return;
        const maximized = await win.isMaximized();
        const prev = lastWindowStateRef.current;
        let w = prev.w;
        let h = prev.h;
        if (!maximized) {
          const scale = await win.scaleFactor();
          const size = (await win.innerSize()).toLogical(scale);
          w = Math.round(size.width);
          h = Math.round(size.height);
          // 过滤异常极小尺寸（如最小化/过渡帧的 0x0）
          if (w < 720 || h < 500) return;
        }
        if (maximized === prev.max && w === prev.w && h === prev.h) return;
        lastWindowStateRef.current = { max: maximized, w, h };
        const patch: Partial<Settings> = { windowMaximized: maximized };
        if (!maximized) {
          patch.windowWidth = w;
          patch.windowHeight = h;
        }
        saveSettings(patch);
      } catch {
        /* 窗口可能正在销毁，忽略 */
      }
    };
    void win
      .onResized(() => {
        if (timer) window.clearTimeout(timer);
        timer = window.setTimeout(() => void persist(), 400);
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    return () => {
      disposed = true;
      if (timer) window.clearTimeout(timer);
      unlisten?.();
    };
  }, [saveSettings]);

  const buildSessionDrafts = useCallback((list: OpenDoc[] = docsRef.current): SessionDraft[] => {
    return list
      .filter((d) => (d.kind === "md" || d.kind === "text") && d.dirty)
      .map((d) => ({
        id: d.id,
        path: d.path,
        name: d.name,
        content: d.content,
        kind: d.kind === "text" ? "text" : "md",
        mode: d.mode,
        savedContent: d.path ? savedContentRef.current[d.id] : undefined,
      }));
  }, []);

  // 持久化当前会话（是否在启动时恢复由设置 restoreSession 决定）
  const persistDocs = useCallback(
    (nextDocs: OpenDoc[], nextActiveId: string | null) => {
      saveSettings({
        openDocs: nextDocs.map((d) => d.path).filter((p): p is string => Boolean(p)),
        activePath: nextDocs.find((d) => d.id === nextActiveId)?.path ?? null,
        activeDocId: nextActiveId,
        sessionDrafts: settingsRef.current.restoreSession ? buildSessionDrafts(nextDocs) : [],
      });
    },
    [saveSettings, buildSessionDrafts]
  );

  // 开启「继续上一个会话」时，防抖自动同步未保存草稿，防止异常退出丢失；
  // 仅在启动会话恢复完成后才允许触发，且直接走串行写盘队列，避免每次击键引发 setSettings 全量重渲染
  useEffect(() => {
    if (!isMain || !settings.restoreSession || !sessionRestoredRef.current) return;
    const timer = window.setTimeout(() => {
      if (!sessionRestoredRef.current || !settingsRef.current.restoreSession) return;
      const snapshot: Settings = {
        ...settingsRef.current,
        openDocs: docsRef.current.map((d) => d.path).filter((p): p is string => Boolean(p)),
        activePath: docsRef.current.find((d) => d.id === activeIdRef.current)?.path ?? null,
        activeDocId: activeIdRef.current,
        sessionDrafts: buildSessionDrafts(),
      };
      settingsRef.current = snapshot;
      void flushSettingsToDisk(snapshot);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [docs, activeId, settings.restoreSession, flushSettingsToDisk, buildSessionDrafts]);

  const addRecent = useCallback(
    (path: string) => {
      if (settingsRef.current.showRecentFiles === false) return;
      const current = settingsRef.current.recentFiles ?? [];
      saveSettings({
        recentFiles: [path, ...current.filter((p) => !samePath(p, path))].slice(0, 20),
      });
    },
    [saveSettings]
  );

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 1800);
  }, []);

  /** CSV 表格复制：单格直接复制纯文本，多格/整表序列化为 TSV，可直接粘贴到 Excel / WPS / 飞书表格 */
  const copyCsvRows = useCallback(
    async (rows: string[][], label: string) => {
      const text = rows.length === 1 && rows[0].length === 1 ? rows[0][0] : toTsv(rows);
      try {
        await navigator.clipboard.writeText(text);
        showToast(
          rows.length === 1 && rows[0].length === 1
            ? `已复制「${text.slice(0, 24)}${text.length > 24 ? "…" : ""}」`
            : `已复制${label}，可粘贴到 Excel / WPS / 飞书表格`
        );
      } catch {
        showToast("复制失败");
      }
    },
    [showToast]
  );

  const persistImageData = useCallback(
    async (base64: string, mime: string, name: string): Promise<string> => {
      const currentPath = currentPathRef.current;
      const imageHost = settingsRef.current.imageHost;

      if (imageHost?.enabled) {
        void api.logEvent(
          "image.upload.start",
          { file: name, provider: imageHost.provider || "s3" },
          currentPath
        );
        const record = await api.uploadImage(base64, mime, name, currentPath);
        void api.logEvent("image.upload.ok", { file: name, url: record.url }, currentPath);
        return `![](${record.url})`;
      }

      void api.logEvent("image.saveLocal", { file: name, reason: "图床未启用" }, currentPath);
      let savedPath: string;
      let markdownSrc: string;
      if (currentPath) {
        const sep = Math.max(currentPath.lastIndexOf("/"), currentPath.lastIndexOf("\\"));
        const dir = sep < 0 ? "" : sep === 0 ? "/" : currentPath.slice(0, sep);
        const resolved = resolveAttachmentTarget(dir, name, settingsRef.current);
        savedPath = resolved.savedPath;
        markdownSrc = resolved.markdownSrc;
      } else {
        const tempDir = await api.getTempDir();
        savedPath = `${tempDir}/${name}`;
        markdownSrc = savedPath;
      }

      await api.writeBinaryFile(savedPath, base64);
      void api.logEvent("image.saveLocal.ok", { file: name, src: markdownSrc }, currentPath);
      return `![](${markdownSrc})`;
    },
    []
  );

  const pasteImage = useCallback(
    async (file: File): Promise<string | null> => {
      const currentPath = currentPathRef.current;
      const name = makeImageName(file.type || "image/png");
      const mime = file.type || "image/png";

      // 链路埋点：粘贴捕获（写行为日志，设置页可查）
      void api.logEvent("image.paste", { file: name, mime, size: file.size }, currentPath);

      try {
        const base64 = await blobToBase64(file);
        return await persistImageData(base64, mime, name);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        void api.logEvent("image.paste.error", { file: name, err: msg }, currentPath);
        console.error("粘贴图片失败", e);
        showToast(`粘贴图片失败：${msg.slice(0, 60)}`);
        return null;
      }
    },
    [persistImageData, showToast]
  );

  const insertDroppedImages = useCallback(
    async (paths: string[], position?: { x: number; y: number }) => {
      const view = editorViewRef.current;
      if (!view) return;

      const mimeByExt: Record<string, string> = {
        png: "image/png",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        gif: "image/gif",
        webp: "image/webp",
        svg: "image/svg+xml",
        bmp: "image/bmp",
        ico: "image/x-icon",
        avif: "image/avif",
      };

      const snippets: string[] = [];
      for (const filePath of paths) {
        const ext = filePath.split(".").pop()?.toLowerCase() ?? "png";
        const mime = mimeByExt[ext] ?? "image/png";
        const name = makeImageName(mime);
        try {
          const base64 = await api.readFileBase64(filePath);
          const md = await persistImageData(base64, mime, name);
          snippets.push(md);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          showToast(`插入图片失败：${msg.slice(0, 60)}`);
        }
      }
      if (snippets.length === 0) return;

      const insertText = snippets.join("\n");
      const currentView = editorViewRef.current;
      if (!currentView) return;
      let anchor = currentView.state.selection.main.from;
      let head = currentView.state.selection.main.to;
      if (position) {
        const dpr = window.devicePixelRatio || 1;
        const pos = currentView.posAtCoords({ x: position.x / dpr, y: position.y / dpr });
        if (pos !== null) {
          anchor = pos;
          head = pos;
        }
      }
      currentView.dispatch({
        changes: { from: anchor, to: head, insert: insertText },
        selection: { anchor: anchor + insertText.length },
      });
      currentView.focus();
    },
    [persistImageData, showToast]
  );

  // 设置页变更：持久化 + 同步派生 state（主题需同步 resolvedTheme）
  const updateSettings = useCallback(
    (patch: Partial<Settings>) => {
      const normalized = patch.restoreSession === false ? { ...patch, sessionDrafts: [] } : patch;
      saveSettings(normalized);
      if (patch.theme) setTheme(patch.theme);
    },
    [saveSettings]
  );

  // 弹窗串行队列：新请求绝不覆盖尚未结束的弹窗，杜绝 Promise 悬空与死锁
  const enqueueDialog = useCallback((item: NonNullable<DialogState>) => {
    if (!dialogRef.current) {
      dialogRef.current = item;
      setDialog(item);
    } else {
      dialogQueueRef.current.push(item);
    }
  }, []);

  const finishDialog = useCallback(() => {
    const next = dialogQueueRef.current.shift() ?? null;
    dialogRef.current = next;
    setDialog(next);
  }, []);

  const askConfirm = useCallback(
    (message: string, opts?: { danger?: boolean; confirmText?: string; cancelText?: string }) =>
      new Promise<boolean>((resolve) => {
        enqueueDialog({
          kind: "confirm",
          message,
          danger: opts?.danger,
          confirmText: opts?.confirmText,
          cancelText: opts?.cancelText,
          resolve,
        });
      }),
    [enqueueDialog]
  );

  const askSaveConfirm = useCallback(
    (message: string, opts?: { saveText?: string; discardText?: string; cancelText?: string }) =>
      new Promise<SaveChoice>((resolve) => {
        enqueueDialog({
          kind: "saveConfirm",
          message,
          saveText: opts?.saveText,
          discardText: opts?.discardText,
          cancelText: opts?.cancelText,
          resolve,
        });
      }),
    [enqueueDialog]
  );

  // 清除最近打开记录：欢迎页与快速切换共用同一份数据
  const clearRecentFiles = useCallback(async () => {
    const ok = await askConfirm("确定清除最近打开记录？", { danger: true, confirmText: "清除" });
    if (!ok) return;
    saveSettings({ recentFiles: [] });
    showToast("最近打开记录已清除");
  }, [askConfirm, saveSettings, showToast]);

  // 单条「删除记录」：只从最近列表移除，不动磁盘文件
  const removeRecentFile = useCallback(
    (path: string) => {
      const current = settingsRef.current.recentFiles ?? [];
      saveSettings({ recentFiles: current.filter((p) => !samePath(p, path)) });
    },
    [saveSettings]
  );

  const askPrompt = useCallback(
    (
      message: string,
      opts?: { defaultValue?: string; placeholder?: string; selectStem?: boolean }
    ) =>
      new Promise<string | null>((resolve) => {
        enqueueDialog({
          kind: "prompt",
          message,
          defaultValue: opts?.defaultValue,
          placeholder: opts?.placeholder,
          selectStem: opts?.selectStem,
          resolve,
        });
      }),
    [enqueueDialog]
  );

  const updateActive = useCallback((patch: Partial<OpenDoc>) => {
    const id = activeIdRef.current;
    // 编辑或产生未保存修改时，自动将预览标签固定为普通标签
    const nextPatch: Partial<OpenDoc> =
      patch.content !== undefined || patch.dirty ? { ...patch, preview: false } : patch;
    setDocs((ds) => {
      const next = ds.map((d) => (d.id === id ? { ...d, ...nextPatch } : d));
      docsRef.current = next;
      return next;
    });
  }, []);

  const switchDoc = useCallback(
    (id: string) => {
      activeIdRef.current = id;
      setActiveId(id);
      const d = docsRef.current.find((x) => x.id === id);
      setTitle(docTitle(d));
      persistDocs(docsRef.current, id);
    },
    [persistDocs, setTitle]
  );

  // 标签拖动排序：用指针事件而非 HTML5 DnD——WebView2 开着系统拖放（拖文件进窗口）时
  // HTML5 dragstart 会被拦截，指针方案两条链路互不影响
  const moveTab = useCallback(
    (from: number, to: number) => {
      const list = docsRef.current;
      if (to === from || from < 0 || to < 0 || from >= list.length || to >= list.length) return;
      const next = [...list];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      docsRef.current = next;
      setDocs(next);
      persistDocs(next, activeIdRef.current);
    },
    [persistDocs]
  );

  const beginTabDrag = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>, index: number) => {
      // 关闭按钮上的按压不参与拖动；只响应左键
      if (e.button !== 0 || (e.target as HTMLElement).closest(".tab-close")) return;
      const bar = tabsRef.current;
      if (!bar || docsRef.current.length < 2) return;
      const startX = e.clientX;
      // 落点按拖动开始时的静态布局计算：让位动画会改变实际 rect，边拖边量会来回抖
      const tabs = Array.from(bar.querySelectorAll<HTMLElement>("[data-tab-id]"));
      const rects = tabs.map((el) => el.getBoundingClientRect());
      const startScroll = bar.scrollLeft;
      // 让位位移按实际标签宽度算，改样式时不用同步改代码
      if (rects[0]) tabDragStepRef.current = rects[0].width || 180;
      let moved = false;
      let target = index;

      const onMove = (ev: PointerEvent) => {
        // 松手事件丢失（在窗口外松开等）时按结束处理，避免卡在拖动态
        if (ev.buttons === 0) {
          onUp();
          return;
        }
        if (!moved) {
          // 位移超过 5px 才进入拖动，避免影响单击切换/双击关闭
          if (Math.abs(ev.clientX - startX) < 5) return;
          moved = true;
          setDraggingTabIndex(index);
        }
        setTabDragDx(ev.clientX - startX);
        // 容器可能被横向滚动，换算回拖动开始时的坐标系
        const x = ev.clientX + (bar.scrollLeft - startScroll);
        let idx = rects.length;
        for (let i = 0; i < rects.length; i++) {
          if (x < rects[i].left + rects[i].width / 2) {
            idx = i;
            break;
          }
        }
        target = idx;
        setTabDropIndex(idx);
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        setDraggingTabIndex(null);
        setTabDropIndex(null);
        setTabDragDx(0);
        if (!moved) return;
        // 重排与清除位移在同一帧完成，这一帧禁用过渡，避免标签从旧位移处飞回
        setTabDropSettle(true);
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => setTabDropSettle(false));
        });
        // 落点索引基于拖动前的数组，向右移动时扣掉自身占的一位
        moveTab(index, target > index ? target - 1 : target);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [moveTab]
  );

  // 打开单个文件 → 开 Tab（已开则切换；preview=true 时复用唯一未修改的预览标签，与 VS Code 一致）
  const openPath = useCallback(
    async (path: string, activate = true, preview = false) => {
      const openKey = path.toLowerCase();
      const inFlight = openingPathsRef.current.get(openKey);
      if (inFlight) {
        await inFlight;
      }
      const existing = docsRef.current.find((d) => samePath(d.path, path));
      if (existing) {
        if (!preview && existing.preview) {
          const next = docsRef.current.map((d) =>
            d.id === existing.id ? { ...d, preview: false } : d
          );
          docsRef.current = next;
          setDocs(next);
          persistDocs(next, activate ? existing.id : activeIdRef.current);
        }
        if (activate) switchDoc(existing.id);
        return;
      }
      const task = (async () => {
        try {
          const k = kindFromPath(path);
          // 图片按扩展名直接展示（本身是二进制，不走文本链路）；
          // 文本类走编码兜底（GBK/UTF-16），其余二进制开占位页
          let isBinary = false;
          let text = "";
          let encoding = "UTF-8";
          if (k !== "image") {
            if (!isTextLike(path)) {
              // 未知扩展名 / 已知二进制：先探 8KB，确实是文本再整体读
              isBinary = await api.isLikelyBinary(path);
              if (!isBinary) text = await api.readTextFile(path);
            } else {
              const loaded = await loadTextFile(path);
              if (loaded) {
                text = loaded.text;
                encoding = loaded.encoding;
              } else {
                isBinary = true;
              }
            }
          }
          if (encoding !== "UTF-8") {
            showToast(`已按 ${encoding} 解码打开，保存后将转为 UTF-8`);
          }
          // 读盘期间若已被其他路径打开，直接复用并按需固定/激活，杜绝重复 id 标签
          const raced = docsRef.current.find((d) => samePath(d.path, path));
          if (raced) {
            if (!preview && raced.preview) {
              const next = docsRef.current.map((d) =>
                d.id === raced.id ? { ...d, preview: false } : d
              );
              docsRef.current = next;
              setDocs(next);
              persistDocs(next, activate ? raced.id : activeIdRef.current);
            }
            if (activate) switchDoc(raced.id);
            return;
          }
          const doc: OpenDoc = {
            id: path,
            path,
            name: basename(path),
            content: text,
            dirty: false,
            mode: defaultModeFor(path, isBinary ? "binary" : k, settingsRef.current.defaultOpenMode),
            kind: isBinary ? "binary" : k,
            ...(preview ? { preview: true } : {}),
          };
          const previewIdx = preview
            ? docsRef.current.findIndex((d) => d.preview && !d.dirty)
            : -1;
          if (previewIdx >= 0) {
            delete savedContentRef.current[docsRef.current[previewIdx].id];
          }
          const nextDocs =
            previewIdx >= 0
              ? docsRef.current.map((d, i) => (i === previewIdx ? doc : d))
              : [...docsRef.current, doc];
          docsRef.current = nextDocs;
          setDocs(nextDocs);
          if (activate) {
            activeIdRef.current = doc.id;
            setActiveId(doc.id);
            setTitle(docTitle(doc));
          }
          persistDocs(nextDocs, activate ? doc.id : activeIdRef.current);
          addRecent(path);
        } catch (e) {
          console.error("打开失败", e);
          showToast("打开失败：无法读取该文件");
        }
      })();
      openingPathsRef.current.set(openKey, task);
      try {
        await task;
      } finally {
        if (openingPathsRef.current.get(openKey) === task) {
          openingPathsRef.current.delete(openKey);
        }
      }
    },
    [switchDoc, persistDocs, setTitle, addRecent, showToast]
  );

  // 打开文件夹 → 侧边栏显示树（不自动开 Tab）
  const openFolder = useCallback(
    async (dirPath?: string): Promise<boolean> => {
      let dir = dirPath;
      if (!dir) {
        const picked = await openDialog({ directory: true, title: "打开文件夹" });
        if (!picked || Array.isArray(picked)) return false;
        dir = picked;
      }
      try {
        const tree = await api.openDirectory(dir);
        setRoot(tree);
        setSidebarVisible(true);
        saveSettings({ sidebarVisible: true, workspaceDir: dir });
        addRecent(dir);
        return true;
      } catch {
        return false; // 不是目录（拖入的是单文件）
      }
    },
    [saveSettings, addRecent]
  );

  const refreshTree = useCallback(async () => {
    if (!root) return;
    try {
      setRoot(await api.openDirectory(root.path));
    } catch (e) {
      console.error("刷新目录失败", e);
    }
  }, [root]);

  // 重命名成功后同步已打开标签页（支持单文件重命名与目录重命名前缀替换）、工作区根与最近文件列表
  const syncRenamedPath = useCallback(
    (oldPath: string, nextPath: string) => {
      const oldClean = oldPath.replace(/[\\/]+$/, "");
      const nextClean = nextPath.replace(/[\\/]+$/, "");
      const remapPath = (p: string): string | null => {
        if (samePath(p, oldPath)) return nextPath;
        if (isPathInDir(p, oldPath)) {
          return nextClean + p.slice(oldClean.length);
        }
        return null;
      };

      let nextActive = activeIdRef.current;
      let activeRenamed = false;
      let changed = false;
      const nextDocs = docsRef.current.map((d) => {
        if (!d.path) return d;
        const mapped = remapPath(d.path);
        if (!mapped) return d;
        changed = true;
        const nextName = basename(mapped);
        const nextKind = kindFromPath(mapped);
        if (d.id !== mapped && Object.prototype.hasOwnProperty.call(savedContentRef.current, d.id)) {
          savedContentRef.current[mapped] = savedContentRef.current[d.id];
          delete savedContentRef.current[d.id];
        }
        if (activeIdRef.current === d.id) {
          activeRenamed = true;
          nextActive = mapped;
        }
        return {
          ...d,
          id: mapped,
          path: mapped,
          name: nextName,
          kind: nextKind,
          mode: nextKind === "image" || nextKind === "binary" ? "read" : d.mode,
        };
      });
      if (changed) {
        docsRef.current = nextDocs;
        setDocs(nextDocs);
        if (activeRenamed && nextActive) {
          activeIdRef.current = nextActive;
          setActiveId(nextActive);
          setTitle(basename(nextActive));
        }
        persistDocs(nextDocs, nextActive);
      }
      if (root && samePath(root.path, oldPath)) {
        saveSettings({ workspaceDir: nextPath });
        void api.openDirectory(nextPath).then(setRoot).catch(() => {});
      }
      const recents = settingsRef.current.recentFiles ?? [];
      if (recents.some((p) => remapPath(p) !== null)) {
        saveSettings({
          recentFiles: recents.map((p) => remapPath(p) ?? p),
        });
      }
    },
    [persistDocs, root, saveSettings, setTitle]
  );

  // 标签页右键「重命名」：预选主文件名（保留扩展名供按需修改），并防止路径穿越与重复 Tab
  const renameDoc = useCallback(
    async (doc: OpenDoc) => {
      const input = (
        await askPrompt("重命名文件：", { defaultValue: doc.name, selectStem: true })
      )?.trim();
      if (!input || input === doc.name) return;
      if (input === "." || input === ".." || input.includes("/") || input.includes("\\")) {
        showToast("文件名不能包含路径分隔符或非法名称");
        return;
      }
      // 未落盘的新建标签页：直接更新内存中的标签名称，保存时作为默认文件名
      if (!doc.path) {
        const hasExt = ext(input).length > 0;
        const rawKind = hasExt ? kindFromPath(input) : doc.kind;
        const nextKind: DocKind = rawKind === "image" || rawKind === "binary" ? "text" : rawKind;
        const next = docsRef.current.map((d) =>
          d.id === doc.id ? { ...d, name: input, kind: nextKind } : d
        );
        docsRef.current = next;
        setDocs(next);
        persistDocs(next, activeIdRef.current);
        if (activeIdRef.current === doc.id) {
          const updated = next.find((d) => d.id === doc.id);
          setTitle(docTitle(updated));
        }
        showToast("已重命名");
        return;
      }
      const dir = dirname(doc.path);
      const sep = doc.path.includes("\\") ? "\\" : "/";
      const targetPath = dir ? `${dir}${sep}${input}` : input;
      if (docsRef.current.some((d) => d.id !== doc.id && samePath(d.path, targetPath))) {
        showToast("目标文件已在其他标签中打开");
        return;
      }
      try {
        const nextPath = await api.renamePath(doc.path, input);
        syncRenamedPath(doc.path, nextPath);
        await refreshTree();
        showToast("已重命名");
      } catch (e) {
        console.error("rename doc failed", e);
        showToast(`重命名失败：${String(e)}`);
      }
    },
    [askPrompt, persistDocs, refreshTree, setTitle, showToast, syncRenamedPath]
  );

  // 统一保存逻辑：保存指定 docId 到磁盘；as=true 强制走「另存为」对话框。返回是否写盘成功
  const saveDocToDisk = useCallback(
    async (docId: string, as = false): Promise<boolean> => {
      const initial = docsRef.current.find((d) => d.id === docId);
      if (!initial) return false;
      if (initial.kind === "image" || initial.kind === "binary") {
        showToast("该文件类型不支持文本保存");
        return false;
      }
      let target = as ? null : initial.path;
      if (!target) {
        const isCustomUntitledName =
          !initial.path && initial.name !== "未命名.md" && initial.name !== "未命名.txt";
        const defaultName = isCustomUntitledName
          ? ext(initial.name)
            ? initial.name
            : `${initial.name}.${initial.kind === "text" ? "txt" : "md"}`
          : `${suggestFileName(initial.content)}.${initial.kind === "text" ? "txt" : "md"}`;
        const picked = await saveDialog({
          title: as ? "另存为" : "保存",
          defaultPath: initial.path ?? defaultName,
          filters: [
            { name: "Markdown", extensions: [...MD_EXTS] },
            { name: "纯文本", extensions: TEXT_EXTS },
            { name: "所有文件", extensions: ["*"] },
          ],
        });
        if (!picked) return false;
        target = picked;
        if (docsRef.current.some((d) => d.id !== docId && samePath(d.path, picked))) {
          showToast("该文件已在其他标签中打开");
          return false;
        }
      }
      // 异步弹窗结束后重新读取最新内容，避免旧快照覆盖新编辑
      const latestBeforeWrite = docsRef.current.find((d) => d.id === docId);
      if (!latestBeforeWrite) return false;
      try {
        const contentToWrite = await relocateTempImages(
          latestBeforeWrite.content,
          dirname(target),
          settingsRef.current
        );
        await api.writeTextFile(target, contentToWrite);
        const newId = target;
        const nextKind = kindFromPath(newId);
        // 写盘期间该标签可能已被关闭，先确认仍存在
        const stillExists = docsRef.current.some((x) => x.id === docId);
        if (docId !== newId) {
          delete savedContentRef.current[docId];
        }
        if (stillExists) {
          savedContentRef.current[newId] = contentToWrite;
          const next = docsRef.current.map((x) =>
            x.id === docId
              ? {
                  ...x,
                  id: newId,
                  path: newId,
                  name: basename(newId),
                  kind: nextKind,
                  mode: nextKind === "image" || nextKind === "binary" ? "read" : x.mode,
                  content: contentToWrite,
                  dirty: false,
                }
              : x
          );
          docsRef.current = next;
          setDocs(next);
          const nextActive = activeIdRef.current === docId ? newId : activeIdRef.current;
          if (activeIdRef.current === docId) {
            activeIdRef.current = newId;
            setActiveId(newId);
            setTitle(basename(newId));
          }
          persistDocs(next, nextActive);
        }
        addRecent(newId);
        if (root && isPathInDir(newId, root.path)) {
          void refreshTree();
        }
        showToast("已保存");
        return true;
      } catch (e) {
        console.error("保存失败", e);
        showToast(`「${latestBeforeWrite.name}」保存失败`);
        return false;
      }
    },
    [addRecent, persistDocs, refreshTree, root, setTitle, showToast]
  );

  // 批量关闭：统一走这里而不是循环 closeDoc——docsRef 在渲染时才同步，
  // 同一轮事件里连关多个会读到旧列表。dirty 只弹一次确认；anchorId 是用户
  // 操作的那个 tab（可幸存），关闭波及当前激活 tab 时优先落在它上。
  const closeDocs = useCallback(
    async (ids: string[], anchorId: string, skipDirtyCheck = false, keepWindow = false) => {
      if (ids.length === 0) return;
      let idsToClose = [...ids];
      let resolvedAnchorId = anchorId;
      const targets = docsRef.current.filter((d) => idsToClose.includes(d.id));
      const dirty = targets.filter(isUnsavedDirty);
      if (!skipDirtyCheck && dirty.length > 0) {
        const msg =
          dirty.length === 1
            ? `「${dirty[0].name}」有未保存的修改，是否保存？`
            : `${dirty.length} 个标签页有未保存的修改（${dirty.map((d) => d.name).join("、")}），是否保存？`;
        const choice = await askSaveConfirm(msg);
        if (choice === "cancel") return;
        if (choice === "save") {
          for (const d of dirty) {
            const idx = docsRef.current.findIndex((x) => x.id === d.id);
            if (!(await saveDocToDisk(d.id))) return;
            // 若是新建文档首次保存，id 会从 untitled-* 变为文件路径，同步替换待关闭 id 与 anchorId
            const savedId = idx >= 0 ? docsRef.current[idx]?.id : undefined;
            if (savedId && savedId !== d.id) {
              idsToClose = idsToClose.map((x) => (x === d.id ? savedId : x));
              if (resolvedAnchorId === d.id) resolvedAnchorId = savedId;
            }
          }
        }
      }
      const anchorIdx = docsRef.current.findIndex((d) => d.id === resolvedAnchorId);
      const nextDocs = docsRef.current.filter((d) => !idsToClose.includes(d.id));
      for (const closedId of idsToClose) {
        delete savedContentRef.current[closedId];
      }
      docsRef.current = nextDocs;
      setDocs(nextDocs);
      let nextActive = activeIdRef.current;
      if (nextActive && idsToClose.includes(nextActive)) {
        const anchor = nextDocs.find((d) => d.id === resolvedAnchorId);
        const fallbackIdx = anchorIdx >= 0 ? Math.min(anchorIdx, nextDocs.length - 1) : nextDocs.length - 1;
        const neighbor = anchor ?? (fallbackIdx >= 0 ? nextDocs[fallbackIdx] : undefined);
        nextActive = neighbor?.id ?? null;
        activeIdRef.current = nextActive;
        setActiveId(nextActive);
        setTitle(docTitle(neighbor));
      }
      persistDocs(nextDocs, nextActive);
      // 新窗口关掉最后一个文档后不留空壳窗口（VS Code 行为）；main 保留空状态引导页
      if (!keepWindow && nextDocs.length === 0 && !isMain) {
        closingRef.current = true;
        void getCurrentWindow().destroy();
      }
    },
    [askSaveConfirm, persistDocs, saveDocToDisk, setTitle]
  );

  const closeDoc = useCallback((id: string) => closeDocs([id], id), [closeDocs]);

  // 关闭工作区：先处理该文件夹内未保存的文档（三态：保存 / 不保存 / 取消），再收起文件树并关掉这些标签
  const closeFolder = useCallback(async () => {
    if (!root || folderBusyRef.current) return;
    folderBusyRef.current = true;
    try {
      const affected = docsRef.current.filter((d) => d.path && isPathInDir(d.path, root.path));
      const dirtyDocs = affected.filter(isUnsavedDirty);

      if (affected.length > 0) {
        const ok = await askConfirm(
          `关闭文件夹将同时关闭该目录下的 ${affected.length} 个标签页，是否继续？`,
          { confirmText: "关闭" }
        );
        if (!ok) return;
      }

      if (dirtyDocs.length > 0) {
        const choice = await askSaveConfirm(
          dirtyDocs.length === 1
            ? `「${dirtyDocs[0].name}」有未保存的修改，关闭前是否保存？`
            : `${dirtyDocs.length} 个文件有未保存的修改，关闭前是否全部保存？`
        );
        if (choice === "cancel") return;
        if (choice === "save") {
          for (const d of dirtyDocs) {
            if (!(await saveDocToDisk(d.id))) return; // 保存失败或取消 → 中止关闭
          }
        }
      }

      await closeDocs(
        affected.map((d) => d.id),
        activeIdRef.current ?? affected[0]?.id ?? "",
        true,
        true
      );
      setRoot(null);
      saveSettings({ workspaceDir: undefined });
      showToast("已关闭文件夹");
    } finally {
      folderBusyRef.current = false;
    }
  }, [root, askConfirm, askSaveConfirm, closeDocs, saveDocToDisk, saveSettings, showToast]);

  // 关窗拦截：任何未保存的修改在关闭窗口前逐一提示（三态：保存 / 不保存 / 取消；Esc 与点遮罩均中止关窗）
  // 用 ref 持有最新处理函数，effect 只订阅一次（StrictMode 下也不会重复注册）
  const closeHandlerRef = useRef<(event: { preventDefault: () => void }) => Promise<void>>(
    async () => {}
  );
  closeHandlerRef.current = async (event) => {
    if (closingRef.current) return;
    // 开启「继续上一个会话」时：主窗口关闭不弹保存确认，直接持久化未保存草稿并关闭
    if (isMain && settingsRef.current.restoreSession) {
      event.preventDefault();
      if (closeBusyRef.current) return;
      closeBusyRef.current = true;
      try {
        const snapshot: Settings = {
          ...settingsRef.current,
          openDocs: docsRef.current.map((d) => d.path).filter((p): p is string => Boolean(p)),
          activePath: docsRef.current.find((d) => d.id === activeIdRef.current)?.path ?? null,
          activeDocId: activeIdRef.current,
          sessionDrafts: buildSessionDrafts(),
        };
        settingsRef.current = snapshot;
        await flushSettingsToDisk(snapshot);
        closingRef.current = true;
        await getCurrentWindow().destroy();
      } catch (e) {
        closingRef.current = false;
        console.error("关闭窗口保存会话失败", e);
        showToast("保存会话失败");
      } finally {
        closeBusyRef.current = false;
      }
      return;
    }
    const dirty = docsRef.current.filter(isUnsavedDirty);
    if (dirty.length === 0) return; // 没有未保存内容：交给 Tauri 正常销毁
    event.preventDefault();
    if (dialogRef.current) {
      showToast("请先完成当前对话框");
      return;
    }
    if (closeBusyRef.current) return;
    closeBusyRef.current = true;
    try {
      for (const d of dirty) {
        // 先切换高亮到当前询问的标签页，存在多个「未命名.md」时用户能明确看到是哪一篇
        activeIdRef.current = d.id;
        setActiveId(d.id);
        setTitle(docTitle(d));
        const choice = await askSaveConfirm(`「${d.name}」有未保存的修改，关闭前是否保存？`);
        if (choice === "cancel") return;
        if (choice === "discard") continue;
        if (!(await saveDocToDisk(d.id))) return; // 取消或失败 → 中止关窗
      }
      closingRef.current = true;
      // destroy 直接销毁，不再触发 close-requested，避免重入与二次确认
      await getCurrentWindow().destroy();
    } catch (e) {
      closingRef.current = false;
      console.error("关闭窗口失败", e);
      showToast("关闭失败");
    } finally {
      closeBusyRef.current = false;
    }
  };

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow()
      .onCloseRequested((event) => closeHandlerRef.current?.(event))
      .then((fn) => {
        // 订阅完成前组件已卸载：立刻退订，避免残留监听
        if (disposed) fn();
        else unlisten = fn;
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const pickFile = useCallback(async () => {
    const picked = await openDialog({
      multiple: false,
      title: "打开文件",
      filters: [
        { name: "Markdown", extensions: [...MD_EXTS] },
        { name: "纯文本", extensions: TEXT_EXTS },
        { name: "图片", extensions: [...IMAGE_EXTS] },
        { name: "所有文件", extensions: ["*"] },
      ],
    });
    if (!picked || Array.isArray(picked)) return;
    await openPath(picked);
  }, [openPath]);

  const openRecent = useCallback(
    async (path: string) => {
      const openedAsDir = await openFolder(path);
      if (!openedAsDir) await openPath(path);
    },
    [openPath, openFolder]
  );

  // Cmd+P 万能打开：按类型分发。目录→设为工作区；文本→应用内开 Tab；
  // 其余（图片/二进制/未知类型）→ Finder 中定位所在文件夹。
  const openAny = useCallback(
    async (rawPath: string) => {
      const res = await api.resolvePath(rawPath, root?.path ?? undefined);
      if (!res.exists) {
        showToast("路径不存在");
        return;
      }
      if (res.isDir) {
        await openFolder(res.path);
        return;
      }
      // 文本类即使不是 UTF-8 也交给 openPath（有编码兜底）；其余二进制定位到文件夹
      if (!isTextLike(res.path) && (await api.isLikelyBinary(res.path))) {
        import("@tauri-apps/plugin-opener")
          .then(({ revealItemInDir }) => revealItemInDir(res.path))
          .catch(() => showToast("无法在文件管理器中显示"));
        return;
      }
      await openPath(res.path);
    },
    [root, openFolder, openPath, showToast]
  );

  const newDoc = useCallback(() => {
    const id = `untitled-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const kind: DocKind = (settingsRef.current.newFileType ?? "md") === "txt" ? "text" : "md";
    const doc: OpenDoc = {
      id,
      path: null,
      name: kind === "md" ? "未命名.md" : "未命名.txt",
      content: "",
      dirty: false,
      mode: "edit",
      kind,
    };
    const nextDocs = [...docsRef.current, doc];
    setDocs(nextDocs);
    setActiveId(id);
    setTitle(docTitle(doc));
    persistDocs(nextDocs, id);
  }, [persistDocs, setTitle]);

  const saveAs = useCallback(async () => {
    const id = activeIdRef.current;
    if (!id) return;
    await saveDocToDisk(id, true);
  }, [saveDocToDisk]);

  const saveFile = useCallback(async () => {
    const id = activeIdRef.current;
    if (!id) return;
    await saveDocToDisk(id, false);
  }, [saveDocToDisk]);


  const toggleSource = useCallback(() => {
    const docId = activeIdRef.current;
    let anchor: ModeSyncAnchor | null = null;
    if (docId) {
      if (mode === "read") {
        if (kind === "md") {
          const scrollEl = contentScrollRef.current;
          const host = mdRef.current;
          if (scrollEl && host) {
            anchor = capturePreviewAnchor(scrollEl, host, docId);
          }
        }
      } else {
        // 代码文件 read/edit 共用同一个已挂载 CodeMirror 实例，滚动位置天然保留，无需二次定位
        const sameEditorInstance = kind === "text" && !csvToggle && editorLanguage !== "text";
        const view = editorViewRef.current;
        if (view && !sameEditorInstance) {
          anchor = captureEditorAnchor(view, docId);
        }
      }
    }
    pendingModeSyncRef.current = anchor;
    updateActive({ mode: mode === "read" ? "edit" : "read" });
  }, [updateActive, mode, kind, csvToggle, editorLanguage]);

  const toggleSidebar = useCallback(() => {
    setSidebarVisible((prev) => {
      const next = !prev;
      saveSettings({ sidebarVisible: next });
      return next;
    });
  }, [saveSettings]);

  const taskLines = useMemo(() => scanTaskLines(content), [content]);

  const toggleTask = useCallback(
    (line: number, checked: boolean) => {
      const path = currentPathRef.current;
      const cur = contentRef.current;
      if (!path) return;
      const lines = cur.split("\n");
      const target = lines[line];
      if (target === undefined) return;
      const taskRe = /^(\s*(?:[-*+]|\d+[.)])\s+)\[[ xX]\]/;
      const mark = checked ? "x" : " ";
      const nextLine = target.replace(taskRe, `$1[${mark}]`);
      if (nextLine === target) return;
      lines[line] = nextLine;
      // 同步勾选/取消勾选当前任务下的所有缩进子任务
      const baseIndent = target.match(/^(\s*)/)?.[1].length ?? 0;
      for (let i = line + 1; i < lines.length; i++) {
        const sub = lines[i];
        if (!sub.trim()) continue;
        const subIndent = sub.match(/^(\s*)/)?.[1].length ?? 0;
        if (subIndent <= baseIndent) break;
        if (taskRe.test(sub)) {
          lines[i] = sub.replace(taskRe, `$1[${mark}]`);
        }
      }
      const next = lines.join("\n");
      updateActive({ content: next });
      api.writeTextFile(path, next).catch(() => updateActive({ dirty: true }));
    },
    [updateActive]
  );

  useEffect(() => {
    setActiveOutlineLine(null);
  }, [activeId]);

  useLayoutEffect(() => {
    if (kind !== "md" || mode !== "read" || !mdRef.current) return;
    const host = mdRef.current;
    const scrollEl = contentScrollRef.current;
    const pending =
      pendingModeSyncRef.current && pendingModeSyncRef.current.docId === activeId
        ? pendingModeSyncRef.current
        : null;
    if (pending) {
      ignoreScrollFollowRef.current = performance.now() + 500;
    }

    let cancelled = false;
    let userInteracted = false;
    let consumeRaf = 0;
    let settleRaf = 0;
    const markInteracted = () => {
      userInteracted = true;
    };

    const enhancePromise = enhanceRendered(host, resolvedTheme, {
      taskLines,
      onTaskToggle: toggleTask,
      onToast: showToast,
      foldHeading,
      foldIndent,
    });

    const cleanupImgListeners: Array<() => void> = [];
    if (pending && scrollEl) {
      scrollEl.addEventListener("wheel", markInteracted, { passive: true, once: true });
      scrollEl.addEventListener("pointerdown", markInteracted, { passive: true, once: true });
      scrollEl.addEventListener("touchstart", markInteracted, { passive: true, once: true });
      // 首帧绘制前先同步定位，避免闪现文档顶部
      applyAnchorToPreview(scrollEl, host, pending);
      consumeRaf = requestAnimationFrame(() => {
        if (!cancelled && pendingModeSyncRef.current === pending) {
          pendingModeSyncRef.current = null;
        }
      });

      // 未完成加载的图片落定后若用户尚未手动滚动，自动补齐高度漂移
      host.querySelectorAll<HTMLImageElement>("img").forEach((img) => {
        if (img.complete) return;
        const onLoad = () => {
          if (!cancelled && !userInteracted) {
            applyAnchorToPreview(scrollEl, host, pending);
          }
        };
        img.addEventListener("load", onLoad, { once: true });
        cleanupImgListeners.push(() => img.removeEventListener("load", onLoad));
      });
    }

    // Mermaid 图表异步渲染完成后高度可能变化，需按同一锚点重新对齐
    void enhancePromise.then(() => {
      if (cancelled || !pending || !scrollEl || userInteracted) return;
      applyAnchorToPreview(scrollEl, host, pending);
      settleRaf = requestAnimationFrame(() => {
        if (!cancelled && !userInteracted) {
          applyAnchorToPreview(scrollEl, host, pending);
        }
      });
    });

    return () => {
      cancelled = true;
      if (consumeRaf) cancelAnimationFrame(consumeRaf);
      if (settleRaf) cancelAnimationFrame(settleRaf);
      if (pending && scrollEl) {
        scrollEl.removeEventListener("wheel", markInteracted);
        scrollEl.removeEventListener("pointerdown", markInteracted);
        scrollEl.removeEventListener("touchstart", markInteracted);
      }
      for (const fn of cleanupImgListeners) fn();
    };
  }, [html, mode, kind, activeId, resolvedTheme, taskLines, toggleTask, showToast, foldHeading, foldIndent]);

  // CodeMirror 挂载就绪时消费模式切换锚点（挂载期回调天然兼容 React StrictMode 双挂载）
  const handleEditorReady = useCallback(
    (view: EditorView) => {
      const pending = pendingModeSyncRef.current;
      if (!pending || pending.docId !== activeIdRef.current) return;
      ignoreScrollFollowRef.current = performance.now() + 500;
      return applyAnchorToEditor(view, pending, mode === "edit", () => {
        if (pendingModeSyncRef.current === pending) {
          pendingModeSyncRef.current = null;
        }
      });
    },
    [mode]
  );

  // 预览视图：选区变化或点击标题/段落时同步左侧大纲选中项
  const syncOutlineFromNode = useCallback((node: Node | null) => {
    const host = mdRef.current;
    if (!host || !node) return;
    const el = node instanceof Element ? node : node.parentElement;
    if (!el || !host.contains(el)) return;
    const block = el.closest<HTMLElement>("[data-line]");
    if (!block) return;
    const line = Number(block.dataset.line);
    if (!line) return;
    if (/^H[1-6]$/.test(block.tagName)) {
      setActiveOutlineLine(line);
      return;
    }
    const headings = Array.from(host.querySelectorAll<HTMLElement>("h1[data-line],h2[data-line],h3[data-line],h4[data-line],h5[data-line],h6[data-line]"));
    let best: number | null = null;
    for (const h of headings) {
      const hl = Number(h.dataset.line) || 0;
      if (hl <= line) best = hl;
      else break;
    }
    if (best !== null) setActiveOutlineLine(best);
  }, []);

  useEffect(() => {
    if (kind !== "md" || mode !== "read") return;
    const onSel = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) return;
      syncOutlineFromNode(sel.anchorNode);
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, [kind, mode, syncOutlineFromNode]);

  // 预览视图：滚动时自动高亮当前视口顶部的标题
  useEffect(() => {
    if (kind !== "md" || mode !== "read") return;
    const scrollEl = contentScrollRef.current;
    const host = mdRef.current;
    if (!scrollEl || !host) return;
    let raf = 0;
    const updateActiveHeading = () => {
      raf = 0;
      const headings = Array.from(
        host.querySelectorAll<HTMLElement>(
          "h1[data-line],h2[data-line],h3[data-line],h4[data-line],h5[data-line],h6[data-line]"
        )
      ).filter((h) => !h.classList.contains("md-fold-hidden") && h.getClientRects().length > 0);
      if (headings.length === 0) return;
      const rect = scrollEl.getBoundingClientRect();
      // 位于文档顶部时锚点在上方（选中第一个标题），向下滚动后平滑过渡到视口中线
      const ratio = Math.min(1, scrollEl.scrollTop / 240);
      const offset = 64 + Math.max(0, rect.height * 0.5 - 64) * ratio;
      const threshold = rect.top + offset;
      let best = Number(headings[0].dataset.line) || null;
      for (const h of headings) {
        if (h.getBoundingClientRect().top <= threshold) {
          best = Number(h.dataset.line) || best;
        } else {
          break;
        }
      }
      setActiveOutlineLine(best);
    };
    const onScroll = () => {
      if (performance.now() < ignoreScrollFollowRef.current) return;
      if (raf) return;
      raf = requestAnimationFrame(updateActiveHeading);
    };
    updateActiveHeading();
    scrollEl.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      scrollEl.removeEventListener("scroll", onScroll);
    };
  }, [kind, mode, html, activeId]);

  const canInsertImageRef = useRef(false);
  canInsertImageRef.current = Boolean(active && kind === "md" && mode === "edit");

  // 拖拽：编辑模式下把图片拖入编辑区→插入图片；其余落点或非图片→打开文件夹/新开 Tab
  useEffect(() => {
    const isPointInEditor = (pos?: { x: number; y: number }): boolean => {
      const view = editorViewRef.current;
      if (!view || !pos) return false;
      const dpr = window.devicePixelRatio || 1;
      const cx = pos.x / dpr;
      const cy = pos.y / dpr;
      const rect = view.dom.getBoundingClientRect();
      return cx >= rect.left && cx <= rect.right && cy >= rect.top && cy <= rect.bottom;
    };

    const resolveHint = (
      paths: string[],
      pos?: { x: number; y: number }
    ): "open-file" | "open-image" | "insert-image" => {
      const allImages = paths.length > 0 && paths.every((p) => isImagePath(p));
      if (allImages) {
        return canInsertImageRef.current && isPointInEditor(pos) ? "insert-image" : "open-image";
      }
      return "open-file";
    };

    const unlisten = getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type === "enter") {
        dragPathsRef.current = event.payload.paths;
        setDragHint(resolveHint(event.payload.paths, event.payload.position));
      } else if (event.payload.type === "over") {
        setDragHint(resolveHint(dragPathsRef.current, event.payload.position));
      } else if (event.payload.type === "drop") {
        const paths = event.payload.paths;
        const pos = event.payload.position;
        dragPathsRef.current = [];
        setDragHint(null);
        if (!paths.length) return;
        const allImages = paths.every((p) => isImagePath(p));
        if (allImages && canInsertImageRef.current && isPointInEditor(pos)) {
          void insertDroppedImages(paths, pos);
          return;
        }
        const path = paths[0];
        openFolder(path).then((ok) => {
          if (!ok) void openPath(path);
        });
      } else if (event.payload.type === "leave") {
        dragPathsRef.current = [];
        setDragHint(null);
      }
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [openFolder, openPath, insertDroppedImages]);

  // 外部唤起：双击关联文件（单实例转发 open-file-request）
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      unlisten = await listen<string>("open-file-request", (e) => {
        void openPath(e.payload);
      });
      if (cancelled) unlisten?.();
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [openPath]);

  // Tab 集合变化 → 全量上报监听列表（只监听可编辑的 md/text；后端变化时 emit file-changed）
  useEffect(() => {
    const paths = docs
      .filter((d) => d.path && (d.kind === "md" || d.kind === "text"))
      .map((d) => d.path as string);
    api.watchFiles(paths).catch(() => {});
  }, [docs]);

  // 外部修改到达：无未保存修改则静默重读；有冲突则让用户选（绝不静默覆盖本地编辑）。
  // 本应用自己的保存也会触发通知，重读后内容一致即忽略，等于空转。
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    (async () => {
      unlisten = await listen<string>("file-changed", async (e) => {
        const path = e.payload;
        const doc = docsRef.current.find((d) => samePath(d.path, path));
        if (!doc) return;
        const loaded = await loadTextFile(path);
        if (!loaded) {
          showToast(`「${doc.name}」已被外部删除或无法读取`);
          return;
        }
        const disk = loaded.text;
        if (disk === doc.content) return;
        if (doc.dirty) {
          const reload = await askConfirm(
            `「${doc.name}」已在磁盘上被其他程序修改，且本窗口有未保存的修改。\n重新加载将丢弃本地修改；保留本地则保存时会覆盖磁盘内容。`,
            { danger: true, confirmText: "重新加载", cancelText: "保留本地" }
          );
          if (!reload) return;
        }
        setDocs((ds) =>
          ds.map((d) => (d.id === doc.id ? { ...d, content: disk, dirty: false } : d))
        );
      });
    })();
    return () => {
      unlisten?.();
    };
  }, [askConfirm, showToast]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      // 屏蔽 WebView/浏览器原生快捷键（查找、打印、历史、下载、查看源码等），防止弹出浏览器 UI
      const isAppShortcut =
        key === "n" ||
        key === "t" ||
        key === "o" ||
        key === "w" ||
        key === "s" ||
        key === "p" ||
        key === "l" ||
        key === "e" ||
        key === "f" ||
        key === "," ||
        (key === "b" && e.shiftKey) ||
        key === "g" ||
        key === "h" ||
        key === "j" ||
        key === "u";
      // 模态对话框打开时屏蔽全部文档/设置快捷键，避免在弹窗背后误触发或弹出浏览器原生框
      if (dialogRef.current) {
        if (isAppShortcut) e.preventDefault();
        return;
      }
      // 设置页打开时只响应 Cmd/Ctrl+, 关闭；其余快捷键屏蔽并阻止浏览器默认行为
      if (showSettingsRef.current) {
        if (isAppShortcut) e.preventDefault();
        if (key === ",") {
          setShowSettings(false);
        }
        return;
      }
      if (key === "n") {
        e.preventDefault();
        void api.newWindow();
      } else if (key === "t") {
        e.preventDefault();
        newDoc();
      } else if (key === "o" && e.shiftKey) {
        e.preventDefault();
        void openFolder();
      } else if (key === "o") {
        e.preventDefault();
        void pickFile();
      } else if (key === "w") {
        e.preventDefault();
        if (activeIdRef.current) void closeDoc(activeIdRef.current);
      } else if (key === "s" && e.shiftKey) {
        e.preventDefault();
        if (activeIdRef.current) void saveAs();
      } else if (key === "s") {
        e.preventDefault();
        if (activeIdRef.current) void saveFile();
      } else if (key === "p") {
        e.preventDefault();
        // 已在搜索模式 → 关闭；在路径模式 → 切回搜索模式；未开 → 打开
        if (showQuickSwitcher && !quickSwitcherPathOnly) setShowQuickSwitcher(false);
        else {
          setQuickSwitcherPathOnly(false);
          setShowQuickSwitcher(true);
        }
      } else if (key === "l") {
        e.preventDefault();
        if (!activeIdRef.current) return;
        setShowGoToLine(true);
      } else if (key === "e") {
        e.preventDefault();
        if (!activeIdRef.current) return;
        toggleSource();
      } else if (key === "b" && e.shiftKey) {
        e.preventDefault();
        toggleSidebar();
      } else if (key === ",") {
        e.preventDefault();
        setShowSettings((s) => !s);
      } else if (key === "f") {
        e.preventDefault();
        e.stopPropagation();
        if (!activeIdRef.current) return;
        // 页内查找/替换:Option 同时按 = 直接展开替换行聚焦。面板已开时由面板自己的
        // capture 监听接管(Cmd+F 只聚焦查找框),不会走到这里。
        const view = editorViewRef.current;
        let q = "";
        if (view) {
          const { from, to } = view.state.selection.main;
          if (to > from && to - from < 200) q = view.state.sliceDoc(from, to).replace(/\n+/g, " ");
        } else {
          const s = (window.getSelection()?.toString() ?? "").split("\n")[0];
          if (s && s.length < 200) q = s;
        }
        setSearchPanel((p) => ({ open: true, replace: e.altKey, query: q || "", seq: p.seq + 1 }));
      } else if (key === "g" || key === "h" || key === "j" || key === "u") {
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openFolder, pickFile, closeDoc, saveFile, saveAs, toggleSource, toggleSidebar, newDoc, showQuickSwitcher, quickSwitcherPathOnly]);

  const copyFromEditor = useCallback(async () => {
    const view = editorViewRef.current;
    if (!view) return;
    const { from, to } = view.state.selection.main;
    const text = view.state.sliceDoc(from, to);
    if (!text) {
      showToast("未选中内容");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast("已复制");
    } catch {
      showToast("复制失败");
    }
  }, [showToast]);

  const cutFromEditor = useCallback(async () => {
    const view = editorViewRef.current;
    if (!view) return;
    const { from, to } = view.state.selection.main;
    const text = view.state.sliceDoc(from, to);
    if (!text) {
      showToast("未选中内容");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      view.dispatch({ changes: { from, to, insert: "" } });
      showToast("已剪切");
    } catch {
      showToast("剪切失败");
    }
  }, [showToast]);

  const pasteIntoEditor = useCallback(async () => {
    const view = editorViewRef.current;
    if (!view) return;
    try {
      const text = await navigator.clipboard.readText();
      const { from, to } = view.state.selection.main;
      view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
      });
      view.focus();
      showToast("已粘贴");
    } catch {
      showToast("无法读取剪贴板");
    }
  }, [showToast]);

  const copyLineAddress = useCallback(
    async (fallbackLine?: number | null) => {
      const path = currentPathRef.current;
      if (!path) {
        showToast("请先保存文件");
        return;
      }
      const view = editorViewRef.current;
      if (!view) return;
      const { from, to } = view.state.selection.main;
      const hasSel = from !== to;
      const startLine = hasSel
        ? view.state.doc.lineAt(from).number
        : (fallbackLine ?? view.state.doc.lineAt(from).number);
      const endLine = hasSel ? view.state.doc.lineAt(to).number : startLine;
      const address =
        startLine === endLine ? `${path}:${startLine}` : `${path}:${startLine}-${endLine}`;
      try {
        await navigator.clipboard.writeText(address);
        showToast("已复制行地址");
      } catch {
        showToast("复制失败");
      }
    },
    [showToast]
  );

  const copyPath = useCallback(async () => {
    const path = currentPathRef.current;
    if (!path) {
      showToast("文件尚未保存，暂无路径");
      return;
    }
    try {
      await navigator.clipboard.writeText(path);
      showToast("已复制文件路径");
    } catch {
      showToast("复制失败");
    }
  }, [showToast]);

  // 预览模式复制行地址：行号来自渲染时标记的 data-line（markdown.ts source_line 规则）
  const copyReadLineAddress = useCallback(
    async (line: number | null, endLine: number | null = null) => {
      const path = currentPathRef.current;
      if (!path) {
        showToast("请先保存文件");
        return;
      }
      const range = line && endLine && endLine !== line ? `:${line}-${endLine}` : line ? `:${line}` : "";
      try {
        await navigator.clipboard.writeText(path + range);
        showToast(range ? "已复制行地址" : "已复制文件路径");
      } catch {
        showToast("复制失败");
      }
    },
    [showToast]
  );

  const handleContextMenu = (e: React.MouseEvent) => {
    if (!active) return;
    e.preventDefault();

    if (mode === "edit") {
      setMenu({
        x: e.clientX,
        y: e.clientY,
        items: [
          { label: "剪切", onClick: cutFromEditor },
          { label: "复制", onClick: copyFromEditor },
          { label: "粘贴", onClick: pasteIntoEditor },
          { label: "separator", separator: true, onClick: () => {} },
          { label: "复制所在行地址", onClick: () => void copyLineAddress() },
          {
            label: "在文件夹中显示",
            onClick: () => {
              const p = currentPathRef.current;
              if (!p) {
                showToast("文件尚未保存，暂无路径");
                return;
              }
              revealInFinder(p);
            },
          },
        ],
      });
      return;
    }

    // 只读纯文本/代码预览（CodeMirror 渲染）：用编辑器的选区/点击坐标解析精确行号
    if (kind === "text" && !csvView) {
      const view = editorViewRef.current;
      const pos = view?.posAtCoords({ x: e.clientX, y: e.clientY }) ?? null;
      const clickedLine = pos !== null && view ? view.state.doc.lineAt(pos).number : null;
      setMenu({
        x: e.clientX,
        y: e.clientY,
        items: [
          { label: "复制", onClick: copyFromEditor },
          { label: "separator", separator: true, onClick: () => {} },
          { label: "复制所在行地址", onClick: () => void copyLineAddress(clickedLine) },
          {
            label: "在文件夹中显示",
            onClick: () => {
              const p = currentPathRef.current;
              if (!p) {
                showToast("文件尚未保存，暂无路径");
                return;
              }
              revealInFinder(p);
            },
          },
        ],
      });
      return;
    }

    // 图片/二进制：只有路径级操作
    if (kind === "image" || kind === "binary") {
      setMenu({
        x: e.clientX,
        y: e.clientY,
        items: [
          { label: "复制文件路径", onClick: () => void copyPath() },
          {
            label: "在文件夹中显示",
            onClick: () => {
              const p = currentPathRef.current;
              if (!p) {
                showToast("文件尚未保存，暂无路径");
                return;
              }
              revealInFinder(p);
            },
          },
          ...(kind === "image"
            ? [
                {
                  label: "查看属性",
                  onClick: () => {
                    const p = currentPathRef.current;
                    if (!p) return;
                    void api.showFileProperties(p).catch((err) => showToast(String(err)));
                  },
                },
              ]
            : []),
        ],
      });
      return;
    }

    // Markdown 预览模式：在图片上右键时显示图片文件级菜单
    const clickedImg = (e.target as HTMLElement).closest(".markdown-body img") as HTMLImageElement | null;
    if (clickedImg) {
      const absPath = clickedImg.dataset.abs || "";
      const origSrc = clickedImg.dataset.orig || clickedImg.getAttribute("src") || "";
      if (absPath) {
        setMenu({
          x: e.clientX,
          y: e.clientY,
          items: [
            {
              label: "复制文件路径",
              onClick: () => {
                void navigator.clipboard
                  .writeText(absPath)
                  .then(() => showToast("已复制路径"))
                  .catch(() => showToast("复制失败"));
              },
            },
            {
              label: "在文件夹中显示",
              onClick: () => revealInFinder(absPath),
            },
            {
              label: "查看属性",
              onClick: () => {
                void api.showFileProperties(absPath).catch((err) => showToast(String(err)));
              },
            },
          ],
        });
        return;
      }
      if (/^https?:\/\//i.test(origSrc)) {
        setMenu({
          x: e.clientX,
          y: e.clientY,
          items: [
            {
              label: "复制图片链接",
              onClick: () => {
                void navigator.clipboard
                  .writeText(origSrc)
                  .then(() => showToast("已复制图片链接"))
                  .catch(() => showToast("复制失败"));
              },
            },
            {
              label: "在浏览器中打开",
              onClick: () => {
                void import("@tauri-apps/plugin-opener")
                  .then(({ openUrl }) => openUrl(origSrc))
                  .catch(() => showToast("无法打开链接"));
              },
            },
          ],
        });
        return;
      }
    }

    // 预览模式：有跨块选区时取选区首尾所在行(范围地址)；否则取点击位置的块行
    const lineOfNode = (node: Node | null): number | null => {
      const el =
        node?.nodeType === 1
          ? (node as HTMLElement).closest("[data-line]")
          : node?.parentElement?.closest("[data-line]") ?? null;
      return el ? Number((el as HTMLElement).dataset.line) : null;
    };
    let line: number | null = null;
    let endLine: number | null = null;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
      const a = lineOfNode(sel.anchorNode);
      const f = lineOfNode(sel.focusNode);
      if (a != null && f != null) {
        line = Math.min(a, f);
        endLine = Math.max(a, f);
      } else {
        line = a ?? f;
      }
    }
    if (line == null) {
      const el = (e.target as HTMLElement).closest("[data-line]");
      line = el ? Number((el as HTMLElement).dataset.line) : null;
    }
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: "复制", onClick: copySelectionPlain },
        { label: "separator", separator: true, onClick: () => {} },
        { label: "复制所在行地址", onClick: () => void copyReadLineAddress(line, endLine) },
        {
          label: "在文件夹中显示",
          onClick: () => {
            const p = currentPathRef.current;
            if (!p) {
              showToast("文件尚未保存，暂无路径");
              return;
            }
            revealInFinder(p);
          },
        },
      ],
    });
  };

  const copySelectionPlain = async () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) {
      showToast("请先选中内容");
      return;
    }
    await navigator.clipboard.writeText(sel.toString());
    showToast("已复制选中文本");
  };

  // 复制指定文档的路径（供标签右键使用，不改变当前激活标签）
  const copyDocPath = useCallback(
    async (doc: OpenDoc) => {
      if (!doc.path) {
        showToast("文件尚未保存，暂无路径");
        return;
      }
      try {
        await navigator.clipboard.writeText(doc.path);
        showToast("已复制文件路径");
      } catch {
        showToast("复制失败");
      }
    },
    [showToast]
  );

  // 复制指定文档的文件名
  const copyDocName = useCallback(
    async (doc: OpenDoc) => {
      try {
        await navigator.clipboard.writeText(doc.name);
        showToast("已复制文件名");
      } catch {
        showToast("复制失败");
      }
    },
    [showToast]
  );

  const revealInFinder = (path: string | null) => {
    if (!path) return;
    import("@tauri-apps/plugin-opener").then(({ revealItemInDir }) => revealItemInDir(path));
  };

  // 跳转到行：编辑模式用 CodeMirror 精确定位；Markdown 阅读模式按 data-line 就近定位
  const jumpToLine = useCallback(
    (line: number) => {
      const view = editorViewRef.current;
      if (view) {
        const doc = view.state.doc;
        const target = doc.line(Math.max(1, Math.min(line, doc.lines)));
        view.dispatch({
          selection: { anchor: target.from, head: target.to },
          effects: EditorView.scrollIntoView(target.from, { y: "center" }),
        });
        view.focus();
        return;
      }
      if (mode === "read" && kind === "md") {
        const host = mdRef.current;
        if (host) {
          const blocks = Array.from(host.querySelectorAll<HTMLElement>("[data-line]"));
          let best: HTMLElement | null = null;
          let bestLine = 0;
          for (const b of blocks) {
            const l = Number(b.dataset.line) || 0;
            if (l <= line && l >= bestLine) {
              bestLine = l;
              best = b;
            }
          }
          if (best) {
            revealFoldedElement(host, best);
            best.scrollIntoView({ block: "center" });
            return;
          }
        }
      }
      showToast("跳转到行仅在编辑模式可用");
    },
    [mode, kind, showToast]
  );

  const openMoreMenu = (e: React.MouseEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const isEditableDoc = Boolean(active && kind !== "image" && kind !== "binary");
    setMenu({
      x: rect.right,
      y: rect.bottom + 4,
      header: "contentWidth",
      items: [
        // 1. 新建
        { label: "新建文件", kbd: mod() + "T", onClick: newDoc },
        { label: "新建窗口", kbd: mod() + "N", onClick: () => void api.newWindow() },
        // 2. 打开
        { label: "separator", separator: true, onClick: () => {} },
        { label: "打开文件", kbd: mod() + "O", onClick: pickFile },
        { label: "打开文件夹", kbd: modShift() + "O", onClick: () => void openFolder() },
        { label: "快速打开", kbd: mod() + "P", onClick: () => setShowQuickSwitcher(true) },
        {
          label: "按路径打开",
          onClick: () => {
            setQuickSwitcherPathOnly(true);
            setShowQuickSwitcher(true);
          },
        },
        // 2. 保存与关闭
        ...(active
          ? ([
              { label: "separator", separator: true, onClick: () => {} },
              ...(isEditableDoc
                ? ([
                    { label: "保存", kbd: mod() + "S", onClick: saveFile },
                    { label: "另存为", kbd: modShift() + "S", onClick: () => void saveAs() },
                  ] as MenuItem[])
                : []),
              {
                label: "关闭文档",
                kbd: mod() + "W",
                onClick: () => {
                  if (activeId) void closeDoc(activeId);
                },
              },
            ] as MenuItem[])
          : []),
        // 3. 视图与导航
        ...(isEditableDoc
          ? ([
              { label: "separator", separator: true, onClick: () => {} },
              {
                label: mode === "read" ? "查看源码" : "返回预览",
                kbd: mod() + "E",
                onClick: toggleSource,
              },
              {
                label: "查找替换",
                kbd: mod() + "F",
                onClick: () => {
                  const view = editorViewRef.current;
                  let q = "";
                  if (view) {
                    const { from, to } = view.state.selection.main;
                    if (to > from && to - from < 200)
                      q = view.state.sliceDoc(from, to).replace(/\n+/g, " ");
                  }
                  setSearchPanel((p) => ({
                    open: true,
                    replace: false,
                    query: q,
                    seq: p.seq + 1,
                  }));
                },
              },
              {
                label: "跳转到行",
                kbd: mod() + "L",
                onClick: () => setShowGoToLine(true),
              },
            ] as MenuItem[])
          : []),
        // 4. 应用设置
        { label: "separator", separator: true, onClick: () => {} },
        { label: "设置", kbd: mod() + ",", onClick: () => setShowSettings(true) },
      ],
    });
  };

  const charCount = content.length;
  const wordCount = useMemo(() => {
    const t = content.replace(/```[\s\S]*?```/g, " ").replace(/[#>*`~\-_\[\]()!|]/g, " ");
    const cjk = (t.match(/[\u4e00-\u9fff]/g) || []).length;
    const words = t.split(/\s+/).filter(Boolean).length;
    return cjk + words;
  }, [content]);
  const totalLines = useMemo(() => countLines(content), [content]);
  const outlineItems = useMemo<OutlineItem[]>(
    () => (kind === "md" && content ? extractMarkdownOutline(content) : []),
    [kind, content]
  );
  const outlineItemsRef = useRef<OutlineItem[]>(outlineItems);
  outlineItemsRef.current = outlineItems;
  const isCodeMirrorView =
    (mode === "edit" && !csvView) || (kind === "text" && !csvView);

  // 标题栏显示文案（文件名 + 应用名），同时用作悬停提示
  const headerLabel = showSettings
    ? "设置 - WrenMD"
    : active
    ? `${active.path ?? active.name} - WrenMD`
    : root
    ? `${root.path} - WrenMD`
    : "WrenMD";

  // 标签拖动落点：落在原位（自身左右边界）时不画提示线
  const tabDropLine =
    draggingTabIndex !== null &&
    tabDropIndex !== null &&
    tabDropIndex !== draggingTabIndex &&
    tabDropIndex !== draggingTabIndex + 1
      ? tabDropIndex
      : null;

  // 拖动时其余标签实时让位：落点在右侧则中间项左移，反之右移
  const tabShift = (i: number) => {
    if (draggingTabIndex === null || tabDropIndex === null) return 0;
    const step = tabDragStepRef.current;
    if (tabDropIndex > draggingTabIndex && i > draggingTabIndex && i < tabDropIndex) return -step;
    if (tabDropIndex <= draggingTabIndex && i >= tabDropIndex && i < draggingTabIndex) return step;
    return 0;
  };

  const tabStyle = (i: number): CSSProperties | undefined => {
    if (draggingTabIndex === null) return undefined;
    if (i === draggingTabIndex) return { transform: `translateX(${tabDragDx}px) scale(1.03)` };
    const shift = tabShift(i);
    return shift ? { transform: `translateX(${shift}px)` } : undefined;
  };

  return (
    <div className={`app${dragHint ? " dragging" : ""}`}>
      {dragHint && (
        <div className="drag-drop-badge">
          {dragHint === "insert-image"
            ? settings.imageHost?.enabled
              ? "松开以上传并插入图片"
              : "松开以插入图片到文档"
            : dragHint === "open-image"
              ? "松开以打开图片"
              : "松开以打开文件"}
        </div>
      )}
      {/* 窗口级标题栏：左侧文档名 + 右侧按钮与自绘窗口控制键 */}
      <div
        className="titlebar"
        data-tauri-drag-region
        onMouseEnter={(e) => {
          // 标题文字区域 pointer-events: none，事件目标是条本身；文字未截断则不弹
          if (e.target !== e.currentTarget) return;
          const title = tbTitleRef.current;
          const rect = title?.getBoundingClientRect();
          if (!title || !rect || title.scrollWidth <= title.clientWidth + 1) return;
          // 垂直方向对齐整条标题栏的下边框，水平方向与标题文字左对齐
          const bar = e.currentTarget.getBoundingClientRect();
          // DOMRect 的取值器在原型上，展开会得到空对象，必须逐字段取
          showTip({
            title: headerLabel,
            anchor: {
              left: rect.left,
              right: rect.right,
              width: rect.width,
              top: bar.top,
              bottom: bar.bottom,
              height: bar.height,
            },
            side: "bottom",
            align: "start",
          });
        }}
        onMouseLeave={hideTip}
        onDoubleClick={(e) => {
          // 双击标题栏空白处最大化/还原
          if ((e.target as HTMLElement).hasAttribute("data-tauri-drag-region")) {
            void getCurrentWindow().toggleMaximize();
          }
        }}
      >
        <svg
          className="tb-app-icon"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="wrenmd-tb-grad" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#f59e0b" />
              <stop offset="100%" stopColor="#b45309" />
            </linearGradient>
          </defs>
          <rect width="24" height="24" rx="6" fill="url(#wrenmd-tb-grad)" />
          <path
            d="M5.5 8.5 L8.8 15.8 L12 10.2 L15.2 15.8 L18.5 8.5"
            fill="none"
            stroke="#ffffff"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <div className="tb-title" ref={tbTitleRef}>
          {headerLabel}
        </div>
        <div className="tb-actions">
          {!showSettings && active && kind !== "image" && kind !== "binary" && (
            <button
              className="tb-toggle"
              {...tipProps(`${mode === "read" ? "编辑" : "预览"} (${mod()}E)`, { side: "bottom", alignBox: ".titlebar" })}
              aria-label={mode === "read" ? "编辑" : "预览"}
              onClick={toggleSource}
            >
              {mode === "read" ? <IconPencil size={14} /> : <IconEye size={14} />}
              <span>{mode === "read" ? "编辑" : "预览"}</span>
            </button>
          )}
          {!showSettings && (
            <>
              <button
                className="tb-icon"
                {...tipProps(`侧边栏 (${modShift()}B)`, { side: "bottom", alignBox: ".titlebar" })}
                aria-label="侧边栏"
                onClick={toggleSidebar}
              >
                {sidebarVisible ? (
                  <IconLayoutSidebarLeftCollapse size={18} stroke={1.6} />
                ) : (
                  <IconLayoutSidebarRightCollapse size={18} stroke={1.6} />
                )}
              </button>
              <button className="tb-icon" {...tipProps("更多", { side: "bottom", alignBox: ".titlebar" })} aria-label="更多" onClick={openMoreMenu}>
                <IconAdjustmentsHorizontal size={18} stroke={1.6} />
              </button>
            </>
          )}
        </div>
        <WindowControls />
      </div>

      <div className="app-body">
        {sidebarVisible && (
          <Sidebar
            root={visibleRoot}
            initialWidth={Math.max(180, settings.sidebarWidth ?? 250)}
            onWidthCommit={(w) => updateSettings({ sidebarWidth: w })}
            currentPath={currentPath}
            onOpenFile={(p, preview) => void openPath(p, true, preview ?? false)}
            onOpenDir={() => void openFolder()}
            onCloseDir={closeFolder}
            pinnedFolders={settings.pinnedFolders ?? []}
            onSelectPinnedFolder={(p) => void openFolder(p)}
            onPinFolder={(p) => {
              const cur = settings.pinnedFolders ?? [];
              if (!cur.some((x) => samePath(x, p))) {
                updateSettings({ pinnedFolders: [...cur, p] });
              }
            }}
            onUnpinFolder={(p) => {
              const cur = settings.pinnedFolders ?? [];
              updateSettings({ pinnedFolders: cur.filter((x) => !samePath(x, p)) });
            }}
            onRefresh={refreshTree}
            onTreeChanged={refreshTree}
            onPathRenamed={syncRenamedPath}
            onReveal={(p) => revealInFinder(p)}
            askConfirm={askConfirm}
            askPrompt={askPrompt}
            onToast={showToast}
            activeDocId={activeId}
            activeName={active?.name}
            activeKind={active ? kind : undefined}
            activeContent={active ? content : undefined}
            outlineItems={outlineItems}
            activeWordCount={active && (kind === "md" || kind === "text") ? wordCount : undefined}
            folderCountMode={folderCountMode}
            activeOutlineLine={activeOutlineLine}
            onActiveOutlineLineChange={setActiveOutlineLine}
            onJumpToLine={(line) => {
              ignoreScrollFollowRef.current = performance.now() + 350;
              jumpToLine(line);
            }}
            onScrollEdge={(edge) => {
              const scroller = editorViewRef.current?.scrollDOM ?? contentScrollRef.current;
              if (!scroller) return;
              scroller.scrollTo({
                top: edge === "top" ? 0 : scroller.scrollHeight,
                behavior: "smooth",
              });
            }}
          />
        )}
        <div
          className={`content ${contentWidth ?? "normal"}`}
          style={(() => {
            const w = resolveContentWidths(settings.contentWidths);
            return {
              "--content-max-compact": `${w.compact}px`,
              "--content-max-normal": `${w.normal}px`,
              "--content-max-wide": w.wide ? `${w.wide}px` : "none",
            } as CSSProperties;
          })()}
          onContextMenu={handleContextMenu}
        >
          {docs.length > 0 && (
            <div
              className="tabbar"
              onContextMenu={(e) => {
                e.preventDefault();
                // 不让冒泡到 .content 的内容区菜单
                e.stopPropagation();
                const anchor = activeId ?? docs[0]?.id ?? "";
                const cleanIds = docs.filter((x) => !isUnsavedDirty(x)).map((x) => x.id);
                setMenu({
                  x: e.clientX,
                  y: e.clientY,
                  items: [
                    { label: "新建文件", kbd: `${mod()}T`, onClick: newDoc },
                    { label: "打开文件…", kbd: `${mod()}O`, onClick: pickFile },
                    { label: "separator", separator: true, onClick: () => {} },
                    ...(cleanIds.length > 0 && cleanIds.length < docs.length
                      ? ([
                          {
                            label: "关闭未修改标签页",
                            onClick: () => void closeDocs(cleanIds, anchor),
                          },
                        ] as MenuItem[])
                      : []),
                    {
                      label: "关闭所有标签页",
                      onClick: () => void closeDocs(docs.map((x) => x.id), anchor),
                    },
                  ],
                });
              }}
            >
              <div className="tabbar-tabs" ref={setTabsNode}>
                {docs.map((d, i) => (
                  <div
                    key={d.id}
                    data-tab-id={d.id}
                    className={`tab${d.id === activeId ? " active" : ""}${d.preview ? " preview" : ""}${
                      draggingTabIndex === i ? " dragging" : ""
                    }${tabDropLine === i ? " drop-before" : ""}${
                      tabDropLine === docs.length && i === docs.length - 1 ? " drop-end" : ""
                    }${tabDropSettle ? " no-anim" : ""}`}
                    {...tipProps(d.path ?? "", { side: "bottom", alignBox: ".tabbar", rail: ".tabbar" })}
                    style={tabStyle(i)}
                    onPointerDown={(e) => beginTabDrag(e, i)}
                    onClick={() => switchDoc(d.id)}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      void closeDoc(d.id);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      // 不让冒泡到 .content 的内容区菜单
                      e.stopPropagation();
                      const idx = docs.findIndex((x) => x.id === d.id);
                      const isText = d.kind !== "image" && d.kind !== "binary";
                      setMenu({
                        x: e.clientX,
                        y: e.clientY,
                        items: [
                          ...(isText
                            ? ([
                                { label: "保存", kbd: `${mod()}S`, onClick: () => void saveDocToDisk(d.id) },
                                {
                                  label: "另存为…",
                                  kbd: `${modShift()}S`,
                                  onClick: () => void saveDocToDisk(d.id, true),
                                },
                              ] as MenuItem[])
                            : []),
                          { label: "重命名…", onClick: () => void renameDoc(d) },
                          { label: "复制文件名", onClick: () => void copyDocName(d) },
                          ...(d.path
                            ? ([
                                { label: "复制路径", onClick: () => void copyDocPath(d) },
                                { label: "separator", separator: true, onClick: () => {} },
                                { label: "在文件夹中显示", onClick: () => revealInFinder(d.path) },
                              ] as MenuItem[])
                            : []),
                          { label: "separator", separator: true, onClick: () => {} },
                          {
                            label: "关闭标签页",
                            kbd: `${mod()}W`,
                            onClick: () => void closeDocs([d.id], d.id),
                          },
                          {
                            label: "关闭其他标签页",
                            onClick: () =>
                              void closeDocs(
                                docs.filter((x) => x.id !== d.id).map((x) => x.id),
                                d.id
                              ),
                          },
                          {
                            label: "关闭右侧标签页",
                            onClick: () => void closeDocs(docs.slice(idx + 1).map((x) => x.id), d.id),
                          },
                        ],
                      });
                    }}
                  >
                    <IconDeviceFloppy
                      size={15}
                      className={`tab-save${d.dirty ? " dirty" : ""}`}
                    />
                    <span className="tab-name">{d.name}</span>
                    <button
                      className="tab-close"
                      {...tipProps("关闭", { side: "bottom", alignBox: ".tabbar", rail: ".tabbar" })}
                      onClick={(e) => {
                        e.stopPropagation();
                        void closeDoc(d.id);
                      }}
                      onDoubleClick={(e) => e.stopPropagation()}
                    >
                      <IconX size={12} />
                    </button>
                  </div>
                ))}
              </div>
              <button
                className="tab-new"
                {...tipProps(`新建文件 (${mod()}T)`, { side: "bottom", alignBox: ".tabbar", rail: ".tabbar" })}
                aria-label="新建文件"
                onClick={newDoc}
              >
                <IconPlus size={15} />
              </button>
            </div>
          )}

          <div className="content-main">
            {active ? (
              kind === "image" ? (
                <ImageView path={currentPath!} onReveal={(p) => revealInFinder(p)} />
              ) : kind === "binary" ? (
                <UnsupportedView path={currentPath!} onReveal={(p) => revealInFinder(p)} />
              ) : kind === "text" ? (
                csvView && csvRows ? (
                  <CsvTable
                    key={active.id}
                    rows={csvRows}
                    editable={mode === "edit"}
                    editViewMode={csvEditMode}
                    onEditViewModeChange={setCsvEditMode}
                    onChangeRows={(nextRows) => {
                      const delim = detectCsvDelimiter(content, ext(currentPath!));
                      updateActive({ content: serializeCsv(nextRows, delim), dirty: true });
                    }}
                    onCopy={(picked, label) => void copyCsvRows(picked, label)}
                  />
                ) : (
                  <>
                    {csvToggle && mode === "edit" && (
                      <div className="csv-source-bar">
                        <Segmented<"table" | "source">
                          value={csvEditMode}
                          onChange={setCsvEditMode}
                          options={[
                            { value: "table", label: "表格" },
                            { value: "source", label: "源码" },
                          ]}
                        />
                      </div>
                    )}
                    <MarkdownEditor
                      key={active.id}
                      className="plain-text"
                      value={content}
                    language={editorLanguage}
                    editorRef={editorViewRef}
                    onEditorReady={handleEditorReady}
                    showLineNumbers={lineNumbersOn}
                    tabSize={tabSize}
                    indentWithTabs={indentWithTabs}
                    wrap={codeWrap}
                    autoCloseBrackets={autoCloseBrackets}
                    autoCloseMarkdown={autoCloseMarkdown}
                    smartLists={smartLists}
                    readOnly={mode === "read"}
                    savedValue={savedValue}
                    onChange={(v) => updateActive({ content: v, dirty: true })}
                    onSelectionChange={(n) => setEditorSelectedRef.current?.(n)}
                  />
                  </>
                )
              ) : mode === "read" ? (
                <div key={active.id} className="content-scroll" ref={contentScrollRef}>
                  <div
                    className={`md-container markdown-body${isDarkTheme(resolvedTheme) ? " dark" : ""}${
                      codeWrap ? " code-wrap" : ""
                    }${indentGuides ? " indent-guides" : ""}`}
                    ref={mdRef}
                    onClick={(e) => syncOutlineFromNode(e.target as Node)}
                    dangerouslySetInnerHTML={htmlObj}
                  />
                </div>
              ) : (
                <MarkdownEditor
                  key={active.id}
                  value={content}
                  editorRef={editorViewRef}
                  onEditorReady={handleEditorReady}
                  showLineNumbers={lineNumbersOn}
                  showIndentGuides={indentGuides}
                  tabSize={tabSize}
                  indentWithTabs={indentWithTabs}
                  wrap={editorWrap}
                  autoCloseBrackets={autoCloseBrackets}
                  autoCloseMarkdown={autoCloseMarkdown}
                  smartLists={smartLists}
                  savedValue={savedValue}
                  onChange={(v) => updateActive({ content: v, dirty: true })}
                  onPasteImage={pasteImage}
                  onSelectionChange={(n) => setEditorSelectedRef.current?.(n)}
                  onCursorLineChange={(line) =>
                    setActiveOutlineLine(findHeadingAtOrBefore(outlineItemsRef.current, line))
                  }
                  onScrollLineChange={(line) => {
                    if (performance.now() < ignoreScrollFollowRef.current) return;
                    setActiveOutlineLine(findHeadingAtOrBefore(outlineItemsRef.current, line));
                  }}
                />
              )
            ) : (
              <WelcomeScreen
                onNewFile={newDoc}
                onOpenFile={pickFile}
                onOpenDir={() => void openFolder()}
                recentFiles={settings.recentFiles ?? []}
                showRecent={settings.showRecentFiles !== false}
                onOpenRecent={(p) => void openRecent(p)}
                onRemoveRecent={removeRecentFile}
                onClearRecent={() => void clearRecentFiles()}
                onReveal={revealInFinder}
                onToast={showToast}
              />
            )}
            {searchPanel.open && (
              <SearchPanel
                key={searchPanel.seq}
                viewRef={editorViewRef}
                previewRef={mdRef}
                isRead={mode === "read"}
                useEditor={isCodeMirrorView}
                content={content}
                initialQuery={searchPanel.query}
                initialFocus={searchPanel.replace ? "replace" : "find"}
                onToast={showToast}
                onClose={() => setSearchPanel((p) => ({ ...p, open: false }))}
              />
            )}
            {showGoToLine && (
              <GoToLine
                totalLines={totalLines}
                onJump={(n) => jumpToLine(n)}
                onClose={() => setShowGoToLine(false)}
              />
            )}
            {/* 统计栏只服务 Markdown 与普通文本；表格视图、图片、不支持格式不显示 */}
            {active && (kind === "md" || (kind === "text" && !isCsvPath(currentPath))) && (
              <FloatingStats
                docId={active.id}
                mode={mode}
                totalLines={totalLines}
                wordCount={wordCount}
                charCount={charCount}
                mdRef={mdRef}
                setEditorSelectedRef={setEditorSelectedRef}
              />
            )}
          </div>
          {!showSettings && toast && <div className="toast">{toast}</div>}
        </div>
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          header={
            menu.header === "contentWidth" ? (
              <ContentWidthPicker
                value={contentWidth ?? "normal"}
                onChange={(v) => setContentWidth(v)}
              />
            ) : undefined
          }
          items={menu.items ?? []}
          onClose={() => setMenu(null)}
        />
      )}

      {showQuickSwitcher && (
        <QuickSwitcher
          recentFiles={settings.showRecentFiles !== false ? (settings.recentFiles ?? []) : []}
          workspaceTree={visibleRoot}
          pathOnly={quickSwitcherPathOnly}
          onOpen={(path) => {
            setShowQuickSwitcher(false);
            void openAny(path);
          }}
          onClose={() => setShowQuickSwitcher(false)}
        />
      )}

      {showSettings && toast && <div className="toast">{toast}</div>}

      <TooltipLayer />

      {dialog?.kind === "confirm" && (
        <ConfirmDialog
          message={dialog.message}
          danger={dialog.danger}
          confirmText={dialog.confirmText}
          cancelText={dialog.cancelText}
          onConfirm={() => {
            dialog.resolve(true);
            finishDialog();
          }}
          onClose={() => {
            dialog.resolve(false);
            finishDialog();
          }}
        />
      )}
      {dialog?.kind === "saveConfirm" && (
        <SaveConfirmDialog
          message={dialog.message}
          saveText={dialog.saveText}
          discardText={dialog.discardText}
          cancelText={dialog.cancelText}
          onChoice={(choice) => {
            dialog.resolve(choice);
            finishDialog();
          }}
        />
      )}
      {dialog?.kind === "prompt" && (
        <PromptDialog
          message={dialog.message}
          defaultValue={dialog.defaultValue}
          placeholder={dialog.placeholder}
          selectStem={dialog.selectStem}
          onConfirm={(v) => {
            dialog.resolve(v);
            finishDialog();
          }}
          onClose={() => {
            dialog.resolve(null);
            finishDialog();
          }}
        />
      )}

      {showSettings && (
        <SettingsView
          settings={settings}
          colorThemes={allColorThemes}
          onReloadThemes={reloadCustomThemes}
          onChange={updateSettings}
          onClose={() => setShowSettings(false)}
          onClearRecent={() => void clearRecentFiles()}
          askConfirm={askConfirm}
          onOpenRecent={async (path) => {
            setShowSettings(false);
            await openRecent(path);
          }}
        />
      )}
    </div>
  );
}

function WelcomeScreen({
  onNewFile,
  onOpenFile,
  onOpenDir,
  recentFiles = [],
  showRecent = true,
  onOpenRecent,
  onRemoveRecent,
  onClearRecent,
  onReveal,
  onToast,
}: {
  onNewFile: () => void;
  onOpenFile: () => void;
  onOpenDir: () => void;
  recentFiles?: string[];
  showRecent?: boolean;
  onOpenRecent: (path: string) => void;
  onRemoveRecent?: (path: string) => void;
  onClearRecent?: () => void;
  onReveal?: (path: string) => void;
  onToast?: (msg: string) => void;
}) {
  const recent = recentFiles.slice(0, 8);
  // 最近打开的右键菜单（打开 / 删除记录）
  const [menu, setMenu] = useState<{ x: number; y: number; path: string } | null>(null);
  return (
    <div className="welcome" data-tauri-drag-region>
      <div className="welcome-brand">
        <img className="welcome-brand-icon" src={logoTransparent} alt="" draggable={false} />
        <div className="welcome-brand-text">
          <div className="welcome-brand-title">
            Wren<span>MD</span>
          </div>
          <div className="welcome-brand-sub">轻巧的Markdown编辑器</div>
        </div>
      </div>
      <div className="welcome-actions">
        <button className="welcome-btn primary" onClick={onNewFile}>
          <IconPlus size={15} />
          <span>新建文件</span>
          <kbd>{mod()}T</kbd>
        </button>
        <button className="welcome-btn secondary" onClick={onOpenFile}>
          <IconFile size={15} />
          <span>打开文件</span>
          <kbd>{mod()}O</kbd>
        </button>
        <button className="welcome-btn secondary" onClick={onOpenDir}>
          <IconFolder size={15} />
          <span>打开文件夹</span>
          <kbd>{modShift()}O</kbd>
        </button>
      </div>
      {showRecent && recent.length > 0 && (
        <div className="welcome-recent">
          <div className="welcome-recent-list">
            {recent.map((p) => (
              <button
                key={p}
                className="welcome-recent-item"
                {...tipProps(p)}
                onClick={() => onOpenRecent(p)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ x: e.clientX, y: e.clientY, path: p });
                }}
              >
                {(() => {
                  const RecentIcon = fileIcon(basename(p));
                  return <RecentIcon size={14} />;
                })()}
                <span className="welcome-recent-name">{basename(p)}</span>
                <span className="welcome-recent-path">{p}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: "打开", onClick: () => onOpenRecent(menu.path) },
            { label: "在资源管理器中显示", onClick: () => onReveal?.(menu.path) },
            {
              label: "复制文件名",
              onClick: () => {
                void navigator.clipboard.writeText(basename(menu.path)).then(
                  () => onToast?.("已复制文件名"),
                  () => onToast?.("复制失败")
                );
              },
            },
            {
              label: "复制路径",
              onClick: () => {
                void navigator.clipboard.writeText(menu.path).then(
                  () => onToast?.("已复制路径"),
                  () => onToast?.("复制失败")
                );
              },
            },
            { label: "separator", separator: true, onClick: () => {} },
            { label: "删除记录", onClick: () => onRemoveRecent?.(menu.path) },
            { label: "清除记录", onClick: () => onClearRecent?.() },
          ]}
        />
      )}
      <div className="welcome-hint">也可拖拽任意文本文件或文件夹到窗口</div>
    </div>
  );
}

/** 右下角独立统计角标：自行管理 selectedChars，避免选区变化导致 App 与阅读区重渲染 */
function FloatingStats({
  docId,
  mode,
  totalLines,
  wordCount,
  charCount,
  mdRef,
  setEditorSelectedRef,
}: {
  docId: string;
  mode: Mode;
  totalLines: number;
  wordCount: number;
  charCount: number;
  mdRef: { current: HTMLDivElement | null };
  setEditorSelectedRef: { current: ((n: number) => void) | null };
}) {
  const [selectedChars, setSelectedChars] = useState(0);

  useEffect(() => {
    setEditorSelectedRef.current = setSelectedChars;
    return () => {
      if (setEditorSelectedRef.current === setSelectedChars) {
        setEditorSelectedRef.current = null;
      }
    };
  }, [setEditorSelectedRef]);

  useEffect(() => {
    setSelectedChars(0);
    if (mode !== "read") return;
    const onSel = () => {
      const container = mdRef.current;
      // 代码文件在预览态由 CodeMirror（readOnly）渲染，交由 onSelectionChange 统计，不让全局 selectionchange 清零
      if (!container) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        setSelectedChars(0);
        return;
      }
      if (sel.anchorNode && container.contains(sel.anchorNode)) {
        setSelectedChars(sel.toString().length);
      } else {
        setSelectedChars(0);
      }
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, [docId, mode, mdRef]);

  return (
    <div className="floating-stats">
      已选 {selectedChars} 字符 &nbsp; {totalLines} 行 &nbsp; {charCount} 字符 &nbsp; {wordCount} 字数
    </div>
  );
}
