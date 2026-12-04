import { useEffect, useMemo, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type { DocKind, FileEntry } from "../types";
import { api } from "../lib/tauri";
import { fileIcon, isImagePath, isSupportedFile } from "../lib/fileTypes";
import { isCsvPath } from "../lib/csv";
import { hideTip, showTip, tipProps } from "../lib/tooltip";
import { extractMarkdownOutline, type OutlineItem } from "../lib/markdown";
import ContextMenu from "./ContextMenu";
import {
  IconArrowDown,
  IconArrowUp,
  IconChevronRight,
  IconDatabaseImport,
  IconFolder,
  IconFolderUser,
  IconFolderOpen,
  IconFolderPlus,
  IconPin,
  IconPlus,
  IconH1,
  IconH2,
  IconH3,
  IconH4,
  IconH5,
  IconH6,
  IconLayoutBottombarExpand,
  IconLayoutNavbarExpand,
  IconRefresh,
  IconSearch,
  IconX,
} from "@tabler/icons-react";

const HEADING_ICONS = [IconH1, IconH2, IconH3, IconH4, IconH5, IconH6] as const;

/** 文件大小：统一按 KB 取整 */
function formatFileSize(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024))}kb`;
}

/** 底栏提示：向上弹、对齐整条底栏上边框，并把气泡限制在侧栏内（左右各 8px） */
const headerTip = (text: string) =>
  tipProps(text, { side: "top", alignBox: ".sidebar-header", rail: ".sidebar" });

/** 行内名称是否被省略号截断（大纲行与文件行共用同一判据） */
function isNameTruncated(el: HTMLElement): boolean {
  const name = el.querySelector<HTMLElement>(".name");
  return name ? name.scrollWidth > name.clientWidth + 1 : false;
}

/** 行级提示：仅当行内文字被省略号截断时才显示（文字完整可见时不弹，避免重复内容） */
function tipRow(el: HTMLElement, text: string) {
  if (!isNameTruncated(el)) return;
  const rect = el.getBoundingClientRect();
  const side = el.closest(".sidebar")?.getBoundingClientRect();
  showTip({
    title: text,
    side: "right",
    anchor: {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      right: side ? side.right : rect.right,
      bottom: rect.bottom,
    },
  });
}

/** 时间格式：2026年03月04日 06时09分 */
function formatStamp(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}年${pad(d.getMonth() + 1)}月${pad(d.getDate())}日 ${pad(d.getHours())}时${pad(d.getMinutes())}分`;
}

/** 递归统计目录下的文件数与子目录数（树已按显示范围过滤，统计结果与列表一致） */
function countTree(entry: FileEntry): { files: number; dirs: number } {
  let files = 0;
  let dirs = 0;
  const walk = (node: FileEntry) => {
    for (const child of node.children ?? []) {
      if (child.isDir) {
        dirs += 1;
        walk(child);
      } else {
        files += 1;
      }
    }
  };
  walk(entry);
  return { files, dirs };
}

interface SidebarProps {
  root: FileEntry | null;
  currentPath: string | null;
  onOpenFile: (path: string, preview?: boolean) => void;
  onOpenDir: () => void;
  onCloseDir: () => void;
  pinnedFolders?: string[];
  onSelectPinnedFolder?: (path: string) => void;
  onPinFolder?: (path: string) => void;
  onUnpinFolder?: (path: string) => void;
  /** 初始宽度（来自设置），拖动结束后通过 onWidthCommit 回写 */
  initialWidth?: number;
  onWidthCommit?: (width: number) => void;
  onRefresh: () => void;
  onTreeChanged: () => void;
  /** 侧边栏重命名成功后同步已打开的标签页与最近文件 */
  onPathRenamed?: (oldPath: string, newPath: string) => void;
  onReveal: (path: string) => void;
  askConfirm: (
    message: string,
    opts?: { danger?: boolean; confirmText?: string }
  ) => Promise<boolean>;
  askPrompt: (
    message: string,
    opts?: { defaultValue?: string; placeholder?: string }
  ) => Promise<string | null>;
  onToast: (msg: string) => void;
  /** 当前打开文档标识、类型与内容（用于大纲视图与折叠状态隔离） */
  activeDocId?: string | null;
  activeName?: string;
  activeKind?: DocKind;
  activeContent?: string;
  outlineItems?: OutlineItem[];
  activeWordCount?: number;
  folderCountMode?: "md" | "all";
  activeOutlineLine?: number | null;
  onActiveOutlineLineChange?: (line: number | null) => void;
  onJumpToLine?: (line: number) => void;
  onScrollEdge?: (edge: "top" | "bottom") => void;
}

const MD_EXT_RE = /\.(?:md|markdown|mdown|mkd)$/i;

/** 一次性预计算目录树中所有文件夹的文件数量，避免每次渲染递归重算 */
function buildFolderCountMap(root: FileEntry | null, mode: "md" | "all"): Map<string, number> {
  const counts = new Map<string, number>();
  if (!root) return counts;
  const walk = (entry: FileEntry): number => {
    if (!entry.isDir) {
      return mode === "md" ? (MD_EXT_RE.test(entry.name) ? 1 : 0) : 1;
    }
    let total = 0;
    for (const child of entry.children ?? []) {
      total += walk(child);
    }
    counts.set(entry.path, total);
    return total;
  };
  walk(root);
  return counts;
}

interface OutlineNode extends OutlineItem {
  children: OutlineNode[];
}

function buildOutlineTree(items: OutlineItem[]): OutlineNode[] {
  const roots: OutlineNode[] = [];
  const stack: OutlineNode[] = [];
  for (const item of items) {
    const node: OutlineNode = { ...item, children: [] };
    while (stack.length > 0 && stack[stack.length - 1].level >= node.level) {
      stack.pop();
    }
    if (stack.length === 0) {
      roots.push(node);
    } else {
      stack[stack.length - 1].children.push(node);
    }
    stack.push(node);
  }
  return roots;
}

function filterTreeByQuery(entry: FileEntry, q: string): FileEntry | null {
  const selfMatch = entry.name.toLowerCase().includes(q);
  if (!entry.isDir) {
    return selfMatch ? entry : null;
  }
  const filteredChildren = (entry.children ?? [])
    .map((c) => filterTreeByQuery(c, q))
    .filter((c): c is FileEntry => c !== null);
  if (selfMatch || filteredChildren.length > 0) {
    return {
      ...entry,
      children: filteredChildren.length > 0 ? filteredChildren : entry.children,
    };
  }
  return null;
}

function filterOutlineByQuery(node: OutlineNode, q: string): OutlineNode | null {
  const selfMatch = node.text.toLowerCase().includes(q);
  const filteredChildren = node.children
    .map((c) => filterOutlineByQuery(c, q))
    .filter((c): c is OutlineNode => c !== null);
  if (selfMatch || filteredChildren.length > 0) {
    return {
      ...node,
      children: filteredChildren.length > 0 ? filteredChildren : node.children,
    };
  }
  return null;
}

function collectDirPaths(entry: FileEntry | null, out = new Set<string>()): Set<string> {
  if (!entry || !entry.isDir) return out;
  out.add(entry.path);
  for (const c of entry.children ?? []) {
    if (c.isDir) collectDirPaths(c, out);
  }
  return out;
}

interface MenuState {
  x: number;
  y: number;
  entry: FileEntry | null;
}

/** 侧边栏：文件夹浏览树（点文件 → 开 Tab；右键 → 文件操作） */
export default function Sidebar({
  root,
  currentPath,
  initialWidth,
  onWidthCommit,
  onOpenFile,
  onOpenDir,
  onCloseDir,
  pinnedFolders = [],
  onSelectPinnedFolder,
  onPinFolder,
  onUnpinFolder,
  onRefresh,
  onTreeChanged,
  onPathRenamed,
  onReveal,
  askConfirm,
  askPrompt,
  onToast,
  activeDocId,
  activeName,
  activeKind,
  activeContent,
  outlineItems,
  activeWordCount,
  folderCountMode = "md",
  activeOutlineLine: externalOutlineLine,
  onActiveOutlineLineChange,
  onJumpToLine,
  onScrollEdge,
}: SidebarProps) {
  const [tab, setTab] = useState<"files" | "outline">("files");
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const [draggingEntry, setDraggingEntry] = useState<{ path: string; name: string; isDir: boolean } | null>(null);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const [dropTargetDir, setDropTargetDir] = useState<string | null>(null);
  const suppressClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanupRef.current?.(), []);
  const pinnedPopoverRef = useRef<HTMLDivElement>(null);
  const pinnedBtnRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!pinnedOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        pinnedPopoverRef.current?.contains(target) ||
        pinnedBtnRef.current?.contains(target)
      ) {
        return;
      }
      setPinnedOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPinnedOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [pinnedOpen]);
  const [fileSearchQuery, setFileSearchQuery] = useState("");
  const [outlineSearchQuery, setOutlineSearchQuery] = useState("");
  const [searchCollapsed, setSearchCollapsed] = useState<Set<string>>(() => new Set());
  const [collapsedOutline, setCollapsedOutline] = useState<Set<number>>(() => new Set());
  const [localOutlineLine, setLocalOutlineLine] = useState<number | null>(null);
  const activeOutlineLine = externalOutlineLine !== undefined ? externalOutlineLine : localOutlineLine;
  const setActiveOutlineLine = (line: number | null) => {
    setLocalOutlineLine(line);
    onActiveOutlineLineChange?.(line);
  };
  const docResetKey = activeDocId ?? currentPath;
  useEffect(() => {
    setCollapsedOutline(new Set());
    setLocalOutlineLine(null);
  }, [docResetKey]);
  const outlineTree = useMemo(() => {
    if (tab !== "outline" || activeKind !== "md") return [];
    if (outlineItems) return buildOutlineTree(outlineItems);
    if (!activeContent) return [];
    return buildOutlineTree(extractMarkdownOutline(activeContent));
  }, [tab, activeKind, outlineItems, activeContent]);
  const searchQuery = tab === "files" ? fileSearchQuery : outlineSearchQuery;
  const setSearchQuery = tab === "files" ? setFileSearchQuery : setOutlineSearchQuery;
  const trimmedFileQuery = fileSearchQuery.trim().toLowerCase();
  const trimmedOutlineQuery = outlineSearchQuery.trim().toLowerCase();
  useEffect(() => {
    setSearchCollapsed(new Set());
  }, [trimmedFileQuery]);
  const displayRoot = useMemo(() => {
    if (!root || !trimmedFileQuery) return root;
    return filterTreeByQuery(root, trimmedFileQuery);
  }, [root, trimmedFileQuery]);
  const folderCountMap = useMemo(
    () => buildFolderCountMap(displayRoot, folderCountMode),
    [displayRoot, folderCountMode]
  );
  const searchExpandedPaths = useMemo(() => {
    if (!trimmedFileQuery || !displayRoot) return null;
    const all = collectDirPaths(displayRoot);
    if (searchCollapsed.size > 0) {
      for (const p of searchCollapsed) all.delete(p);
    }
    return all;
  }, [trimmedFileQuery, displayRoot, searchCollapsed]);
  const displayOutlineTree = useMemo(() => {
    if (!trimmedOutlineQuery) return outlineTree;
    return outlineTree
      .map((n) => filterOutlineByQuery(n, trimmedOutlineQuery))
      .filter((n): n is OutlineNode => n !== null);
  }, [outlineTree, trimmedOutlineQuery]);
  const toggleOutlineNode = (line: number) => {
    setCollapsedOutline((prev) => {
      const next = new Set(prev);
      if (next.has(line)) next.delete(line);
      else next.add(line);
      return next;
    });
  };
  const outlineRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (outlineRef.current) outlineRef.current.scrollTop = 0;
  }, [docResetKey]);
  const collapsibleOutlineLines = useMemo(() => {
    const out: number[] = [];
    const walk = (nodes: OutlineNode[]) => {
      for (const n of nodes) {
        if (n.children.length > 0) {
          out.push(n.line);
          walk(n.children);
        }
      }
    };
    walk(outlineTree);
    return out;
  }, [outlineTree]);
  const outlineCollapsedAny =
    collapsibleOutlineLines.length > 0 && collapsedOutline.size > 0;
  const toggleExpandAllOutline = () => {
    if (outlineCollapsedAny) {
      setCollapsedOutline(new Set());
    } else {
      setCollapsedOutline(new Set(collapsibleOutlineLines));
    }
  };
  const clampWidth = (w: number) => Math.max(180, Math.min(600, Math.round(w)));

  const [menu, setMenu] = useState<MenuState | null>(null);
  const [renaming, setRenaming] = useState<{ path: string; name: string } | null>(null);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(() =>
    root ? new Set([root.path]) : new Set()
  );
  const [allExpanded, setAllExpanded] = useState(false);
  const [width, setWidth] = useState(() => clampWidth(initialWidth ?? 250));
  const widthRef = useRef(width);
  widthRef.current = width;

  useEffect(() => {
    setExpandedPaths(root ? new Set([root.path]) : new Set());
    setAllExpanded(false);
  }, [root?.path]);

  const toggleDir = (path: string) => {
    if (trimmedFileQuery) {
      setSearchCollapsed((prev) => {
        const next = new Set(prev);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        return next;
      });
      return;
    }
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
        setAllExpanded(false);
      } else {
        next.add(path);
      }
      return next;
    });
  };

  const toggleExpandAll = () => {
    if (!root) return;
    if (allExpanded) {
      setExpandedPaths(new Set([root.path]));
      setAllExpanded(false);
      return;
    }
    const allDirs = new Set<string>();
    const walk = (entry: FileEntry) => {
      if (!entry.isDir) return;
      allDirs.add(entry.path);
      entry.children?.forEach(walk);
    };
    walk(root);
    setExpandedPaths(allDirs);
    setAllExpanded(true);
  };

  /** 树节点提示：文件夹显示数量统计，文件显示创建/修改时间 */
  const hoverEntry = (entry: FileEntry, el: HTMLElement) => {
    const row = el.getBoundingClientRect();
    const side = el.closest(".sidebar")?.getBoundingClientRect();
    // 右边界取侧边栏外沿：提示层始终贴侧栏 8px，不受树的内边距影响
    const anchor = {
      left: row.left,
      top: row.top,
      width: row.width,
      height: row.height,
      right: side ? side.right : row.right,
      bottom: row.bottom,
    };
    if (!entry.isDir) {
      // 文件名被省略号截断时才补一行名称，否则只显示时间
      const truncated = isNameTruncated(el);
      const lines: string[] = [];
      if (entry.created) lines.push(`创建于 ${formatStamp(entry.created)}`);
      if (entry.modified) lines.push(`修改于 ${formatStamp(entry.modified)}`);
      if (lines.length === 0 && !truncated) return;
      showTip({ title: truncated ? entry.name : undefined, lines, anchor, side: "right" });
      return;
    }
    const { files, dirs } = countTree(entry);
    showTip({ title: entry.name, lines: [`${files} 个文件 | ${dirs} 个文件夹`], anchor, side: "right" });
  };
  // 只在「设置异步加载完成」时应用一次初始宽度；用户已开始拖动则不再覆盖
  const appliedWidthRef = useRef(false);

  useEffect(() => {
    // 用户尚未拖动过：跟随设置里的值（首次异步加载完成时生效）
    if (appliedWidthRef.current || !initialWidth) return;
    const clamped = clampWidth(initialWidth);
    widthRef.current = clamped;
    setWidth(clamped);
  }, [initialWidth]);

  const resizeRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    appliedWidthRef.current = true; // 用户开始拖动后，不再被设置里的旧值覆盖
    resizeRef.current = { startX: e.clientX, startWidth: widthRef.current };
    e.currentTarget.setPointerCapture(e.pointerId);
    document.body.classList.add("sidebar-resizing");
  };

  const moveResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!resizeRef.current) return;
    const next = clampWidth(resizeRef.current.startWidth + e.clientX - resizeRef.current.startX);
    widthRef.current = next;
    setWidth(next);
  };

  const endResize = () => {
    if (!resizeRef.current) return;
    const changed = widthRef.current !== resizeRef.current.startWidth;
    resizeRef.current = null;
    document.body.classList.remove("sidebar-resizing");
    if (changed) onWidthCommit?.(widthRef.current);
  };

  const copyPath = (entry: FileEntry) => {
    navigator.clipboard.writeText(entry.path);
    onToast("已复制路径");
  };

  const copyName = (entry: FileEntry) => {
    navigator.clipboard.writeText(entry.name);
    onToast(entry.isDir ? "已复制文件夹名" : "已复制文件名");
  };

  const handleRename = async (entry: FileEntry, newName: string) => {
    const name = newName.trim();
    if (!name || name === entry.name) return;
    try {
      const nextPath = await api.renamePath(entry.path, name);
      onPathRenamed?.(entry.path, nextPath);
      onTreeChanged();
    } catch (e) {
      console.error("rename failed", e);
      onToast(`重命名失败：${String(e)}`);
    }
  };

  const handleStartDrag = (e: React.PointerEvent, entry: FileEntry) => {
    if (e.button !== 0 || renaming) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let active = false;
    let latestDropDir: string | null = null;
    let expandTimer: number | null = null;
    let pendingExpandDir: string | null = null;

    const normPath = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const srcNorm = normPath(entry.path);
    const parentNorm = srcNorm.slice(0, Math.max(0, srcNorm.lastIndexOf("/")));

    const canDropInto = (targetDir: string) => {
      const dirNorm = normPath(targetDir);
      if (dirNorm === parentNorm) return false;
      if (entry.isDir && (dirNorm === srcNorm || dirNorm.startsWith(`${srcNorm}/`))) {
        return false;
      }
      return true;
    };

    const clearExpandTimer = () => {
      if (expandTimer !== null) {
        window.clearTimeout(expandTimer);
        expandTimer = null;
      }
      pendingExpandDir = null;
    };

    const prevUserSelect = document.body.style.userSelect;

    const onMove = (ev: PointerEvent) => {
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
        active = true;
        suppressClickRef.current = true;
        hideTip();
        document.body.style.userSelect = "none";
        setDraggingEntry({ path: entry.path, name: entry.name, isDir: entry.isDir });
      }
      setDragPos({ x: ev.clientX, y: ev.clientY });

      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const nodeEl = el?.closest<HTMLElement>(".tree-node[data-target-dir]");
      const hoveredDir = nodeEl?.dataset.dirPath ?? null;

      // 悬停在折叠文件夹上 500ms 自动展开，方便拖入深层子目录
      if (hoveredDir && canDropInto(hoveredDir)) {
        if (pendingExpandDir !== hoveredDir) {
          clearExpandTimer();
          pendingExpandDir = hoveredDir;
          expandTimer = window.setTimeout(() => {
            setExpandedPaths((prev) => {
              if (prev.has(hoveredDir)) return prev;
              const next = new Set(prev);
              next.add(hoveredDir);
              return next;
            });
            expandTimer = null;
          }, 500);
        }
      } else {
        clearExpandTimer();
      }

      let candidate: string | null = nodeEl?.dataset.targetDir ?? null;
      if (!candidate) {
        const scopeEl = el?.closest<HTMLElement>("[data-scope-dir]");
        if (scopeEl?.dataset.scopeDir) {
          candidate = scopeEl.dataset.scopeDir;
        } else if (el?.closest(".sidebar-tree") && root) {
          candidate = root.path;
        }
      }
      latestDropDir = candidate && canDropInto(candidate) ? candidate : null;
      setDropTargetDir(latestDropDir);
    };

    const cleanup = () => {
      clearExpandTimer();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      document.body.style.userSelect = prevUserSelect;
      setDraggingEntry(null);
      setDragPos(null);
      setDropTargetDir(null);
      dragCleanupRef.current = null;
      if (active) {
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
    };

    const onEnd = () => {
      const target = latestDropDir;
      const wasActive = active;
      cleanup();
      if (!wasActive || !target) return;
      void api
        .movePath(entry.path, target)
        .then((nextPath) => {
          if (nextPath !== entry.path) {
            onPathRenamed?.(entry.path, nextPath);
            setExpandedPaths((prev) => {
              const next = new Set(prev);
              next.add(target);
              return next;
            });
            onTreeChanged();
          }
        })
        .catch((err) => {
          onToast(`移动失败：${String(err)}`);
        });
    };

    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };

  const handleNewFile = async (parentPath: string, name: string) => {
    try {
      const p = await api.createTextFile(parentPath, name);
      onTreeChanged();
      onOpenFile(p);
    } catch (e) {
      console.error("create file failed", e);
    }
  };

  const handleNewDir = async (parentPath: string, name: string) => {
    try {
      await api.createDirectory(parentPath, name);
      onTreeChanged();
    } catch (e) {
      console.error("create dir failed", e);
    }
  };

  const handleDelete = async (entry: FileEntry) => {
    if (
      !(await askConfirm(`确定删除「${entry.name}」？`, { danger: true, confirmText: "删除" }))
    )
      return;
    try {
      await api.deletePath(entry.path);
      onTreeChanged();
      onToast("已删除");
    } catch (e) {
      console.error("delete failed", e);
    }
  };

  const fileMenu = (entry: FileEntry) => [
    { label: "打开", onClick: () => onOpenFile(entry.path) },
    { label: "在资源管理器中显示", onClick: () => onReveal(entry.path) },
    { label: "复制文件名", onClick: () => copyName(entry) },
    { label: "复制路径", onClick: () => copyPath(entry) },
    { label: "重命名", onClick: () => setRenaming({ path: entry.path, name: entry.name }) },
    { label: "separator", separator: true, onClick: () => {} },
    { label: "删除", danger: true, onClick: () => handleDelete(entry) },
  ];

  const isFolderPinned = (path: string) =>
    pinnedFolders.some(
      (p) => p.replace(/[\\/]+$/, "").toLowerCase() === path.replace(/[\\/]+$/, "").toLowerCase()
    );

  const pinMenuItem = (path: string) =>
    isFolderPinned(path)
      ? {
          label: "从快捷访问移除",
          onClick: () => {
            onUnpinFolder?.(path);
            onToast("已从快捷访问移除");
          },
        }
      : {
          label: "固定到快捷访问",
          onClick: () => {
            onPinFolder?.(path);
            onToast("已固定到快捷访问");
          },
        };

  const dirMenu = (entry: FileEntry) => [
    { label: "新建文件", onClick: async () => {
        const name = await askPrompt("新文件名：", { defaultValue: "未命名" });
        if (name) handleNewFile(entry.path, name);
      } },
    { label: "新建文件夹", onClick: async () => {
        const name = await askPrompt("新文件夹名：", { defaultValue: "新建文件夹" });
        if (name) handleNewDir(entry.path, name);
      } },
    { label: "separator", separator: true, onClick: () => {} },
    pinMenuItem(entry.path),
    { label: "在资源管理器中显示", onClick: () => onReveal(entry.path) },
    { label: "复制文件夹名", onClick: () => copyName(entry) },
    { label: "复制路径", onClick: () => copyPath(entry) },
    { label: "重命名", onClick: () => setRenaming({ path: entry.path, name: entry.name }) },
    { label: "separator", separator: true, onClick: () => {} },
    { label: "删除", danger: true, onClick: () => handleDelete(entry) },
  ];

  const emptyMenu = () =>
    root
      ? [
          {
            label: "新建文件",
            onClick: async () => {
              const name = await askPrompt("新文件名：", { defaultValue: "未命名" });
              if (name) handleNewFile(root.path, name);
            },
          },
          {
            label: "新建文件夹",
            onClick: async () => {
              const name = await askPrompt("新文件夹名：", { defaultValue: "新建文件夹" });
              if (name) handleNewDir(root.path, name);
            },
          },
          { label: "separator", separator: true, onClick: () => {} },
          pinMenuItem(root.path),
          { label: "在资源管理器中显示", onClick: () => onReveal(root.path) },
          { label: "复制文件夹名", onClick: () => copyName(root) },
          { label: "复制路径", onClick: () => copyPath(root) },
          { label: "separator", separator: true, onClick: () => {} },
          { label: "刷新", onClick: onRefresh },
          { label: "打开其他文件夹…", onClick: onOpenDir },
          { label: "关闭文件夹", onClick: onCloseDir },
        ]
      : [{ label: "打开文件夹…", onClick: onOpenDir }];

  const handleContextMenu = (e: React.MouseEvent, entry: FileEntry) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, entry });
  };

  return (
    <div className="sidebar" style={{ width }}>
      <div className="sidebar-tabs" role="tablist" aria-label="侧边栏视图">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "files"}
          className={`sidebar-tab${tab === "files" ? " active" : ""}`}
          onClick={() => setTab("files")}
        >
          文件
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "outline"}
          className={`sidebar-tab${tab === "outline" ? " active" : ""}`}
          onClick={() => setTab("outline")}
        >
          大纲
        </button>
      </div>

      <div className="sidebar-search">
        <IconSearch size={14} className="sidebar-search-icon" />
        <input
          type="text"
          className="sidebar-search-input"
          placeholder={tab === "files" ? "搜索文件…" : "搜索大纲…"}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && searchQuery) {
              e.stopPropagation();
              setSearchQuery("");
            }
          }}
        />
        {searchQuery && (
          <button
            type="button"
            className="sidebar-search-clear"
            aria-label="清空搜索"
            onClick={() => setSearchQuery("")}
          >
            <IconX size={12} />
          </button>
        )}
      </div>

      {tab === "files" ? (
        <>
          <div
            className={`sidebar-tree${displayRoot ? "" : " empty"}`}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setMenu({ x: e.clientX, y: e.clientY, entry: null });
            }}
          >
            {displayRoot ? (
              <TreeNode
                entry={displayRoot}
                isRoot
                currentPath={currentPath}
                onOpenFile={onOpenFile}
                onContextMenu={handleContextMenu}
                renaming={renaming}
                expandedPaths={searchExpandedPaths ?? expandedPaths}
                onToggleDir={toggleDir}
                onRenameEnd={handleRename}
                onRenameCancel={() => setRenaming(null)}
                folderCountMode={folderCountMode}
                folderCountMap={folderCountMap}
                activeWordCount={activeWordCount}
                onHoverEntry={hoverEntry}
                draggingPath={draggingEntry?.path ?? null}
                dropTargetDir={dropTargetDir}
                onStartDrag={handleStartDrag}
                suppressClickRef={suppressClickRef}
              />
            ) : (
              <div className="tree-empty">
                {root && trimmedFileQuery ? "无匹配文件" : "点击下方按钮或拖拽文件夹到窗口"}
              </div>
            )}
          </div>

          <div className="sidebar-header">
            <span className="title">
              {root ? (
                <span
                  className="title-link"
                  onClick={() => onReveal(root.path)}
                  {...headerTip("在资源管理器中显示")}
                >
                  {root.name}
                </span>
              ) : (
                "未打开文件夹"
              )}
            </span>
            <button
              className="icon-btn"
              aria-label="打开文件夹"
              onClick={onOpenDir}
              {...headerTip("打开文件夹")}
            >
              <IconFolderPlus size={16} stroke={1.8} />
            </button>
            <button
              ref={pinnedBtnRef}
              className={`icon-btn${pinnedOpen ? " active" : ""}`}
              aria-label="快捷访问"
              onClick={() => setPinnedOpen((v) => !v)}
              {...headerTip("快捷访问")}
            >
              <IconDatabaseImport size={16} stroke={1.8} />
            </button>
            {pinnedOpen && (
              <div ref={pinnedPopoverRef} className="pinned-folders-popover">
                <div className="pinned-folders-list">
                  {pinnedFolders.length > 0 ? (
                    pinnedFolders.map((p) => {
                      const folderName = p.split(/[\\/]/).filter(Boolean).pop() ?? p;
                      const isCurrent =
                        !!root &&
                        root.path.replace(/[\\/]+$/, "").toLowerCase() ===
                          p.replace(/[\\/]+$/, "").toLowerCase();
                      return (
                        <div
                          key={p}
                          className={`pinned-folder-item${isCurrent ? " active" : ""}`}
                          title={p}
                          onClick={() => {
                            setPinnedOpen(false);
                            onSelectPinnedFolder?.(p);
                          }}
                        >
                          <IconFolder size={14} stroke={1.8} className="pinned-folder-icon" />
                          <span className="pinned-folder-name">{folderName}</span>
                          <button
                            type="button"
                            className="pinned-folder-remove"
                            aria-label="取消固定"
                            title="取消固定"
                            onClick={(e) => {
                              e.stopPropagation();
                              onUnpinFolder?.(p);
                            }}
                          >
                            <IconX size={12} stroke={2} />
                          </button>
                        </div>
                      );
                    })
                  ) : (
                    <div className="pinned-folders-empty">暂无固定文件夹</div>
                  )}
                </div>
                <div className="pinned-folders-footer">
                  {root &&
                    !pinnedFolders.some(
                      (p) =>
                        p.replace(/[\\/]+$/, "").toLowerCase() ===
                        root.path.replace(/[\\/]+$/, "").toLowerCase()
                    ) && (
                      <button
                        type="button"
                        className="pinned-folder-action"
                        onClick={() => {
                          onPinFolder?.(root.path);
                        }}
                      >
                        <IconPin size={13} stroke={1.8} />
                        <span>固定当前文件夹</span>
                      </button>
                    )}
                  <button
                    type="button"
                    className="pinned-folder-action"
                    onClick={async () => {
                      const picked = await openDialog({
                        directory: true,
                        title: "选择要固定的文件夹",
                      });
                      if (picked && !Array.isArray(picked)) {
                        onPinFolder?.(picked);
                      }
                    }}
                  >
                    <IconPlus size={13} stroke={1.8} />
                    <span>添加文件夹…</span>
                  </button>
                </div>
              </div>
            )}
            <button
              className="icon-btn"
              aria-label={allExpanded ? "全部折叠" : "全部展开"}
              onClick={toggleExpandAll}
              disabled={!root}
              {...headerTip(allExpanded ? "全部折叠" : "全部展开")}
            >
              {allExpanded ? (
                <IconLayoutBottombarExpand size={16} stroke={1.8} />
              ) : (
                <IconLayoutNavbarExpand size={16} stroke={1.8} />
              )}
            </button>
            <button
              className="icon-btn"
              aria-label="刷新"
              onClick={onRefresh}
              disabled={!root}
              {...headerTip("刷新")}
            >
              <IconRefresh size={15} stroke={1.8} />
            </button>
            <button
              className="icon-btn"
              aria-label="关闭文件夹"
              onClick={onCloseDir}
              disabled={!root}
              {...headerTip("关闭文件夹")}
            >
              <IconX size={16} stroke={1.8} />
            </button>
          </div>
        </>
      ) : (
        <>
          <div ref={outlineRef} className={`sidebar-outline${displayOutlineTree.length === 0 ? " empty" : ""}`}>
            {displayOutlineTree.length > 0 ? (
              displayOutlineTree.map((node) => (
                <OutlineTreeNode
                  key={`${node.line}-${node.text}`}
                  node={node}
                  collapsed={trimmedOutlineQuery ? EMPTY_COLLAPSED : collapsedOutline}
                  activeLine={activeOutlineLine}
                  onToggle={toggleOutlineNode}
                  onSelect={(line) => {
                    setActiveOutlineLine(line);
                    onJumpToLine?.(line);
                  }}
                />
              ))
            ) : (
              <div className="tree-empty">
                {activeKind === undefined
                  ? "暂无打开的文件"
                  : trimmedOutlineQuery && outlineTree.length > 0
                    ? "无匹配大纲"
                    : "当前文件暂无大纲"}
              </div>
            )}
          </div>

          <div className="sidebar-header">
            <span className="title">
              <span className="title-text" {...headerTip(currentPath ?? "")}>
                {activeName ?? "未打开文件"}
              </span>
            </span>
            <button
              className="icon-btn"
              aria-label={outlineCollapsedAny ? "全部展开" : "全部折叠"}
              onClick={toggleExpandAllOutline}
              disabled={collapsibleOutlineLines.length === 0}
              {...headerTip(outlineCollapsedAny ? "全部展开" : "全部折叠")}
            >
              {outlineCollapsedAny ? (
                <IconLayoutNavbarExpand size={16} stroke={1.8} />
              ) : (
                <IconLayoutBottombarExpand size={16} stroke={1.8} />
              )}
            </button>
            <button
              className="icon-btn"
              aria-label="回到顶部"
              onClick={() => {
                outlineRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                onScrollEdge?.("top");
              }}
              disabled={!activeName}
              {...headerTip("回到顶部")}
            >
              <IconArrowUp size={15} stroke={1.8} />
            </button>
            <button
              className="icon-btn"
              aria-label="回到底部"
              onClick={() => {
                const el = outlineRef.current;
                if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
                onScrollEdge?.("bottom");
              }}
              disabled={!activeName}
              {...headerTip("回到底部")}
            >
              <IconArrowDown size={15} stroke={1.8} />
            </button>
          </div>
        </>
      )}

      <div
        className="sidebar-resizer"
        onPointerDown={startResize}
        onPointerMove={moveResize}
        onPointerUp={endResize}
        onPointerCancel={endResize}
      />

      {draggingEntry && dragPos && (
        <div
          className="tree-drag-ghost"
          style={{ left: dragPos.x + 12, top: dragPos.y + 12 }}
        >
          <span>{draggingEntry.name}</span>
          {dropTargetDir && (
            <>
              <IconChevronRight size={13} stroke={1.8} className="tree-drag-arrow" />
              <span className="tree-drag-target">
                {dropTargetDir.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || dropTargetDir}
              </span>
            </>
          )}
        </div>
      )}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={
            menu.entry
              ? menu.entry.isDir
                ? dirMenu(menu.entry)
                : fileMenu(menu.entry)
              : emptyMenu()
          }
        />
      )}
    </div>
  );
}

const EMPTY_COLLAPSED = new Set<number>();

function OutlineTreeNode({
  node,
  collapsed,
  activeLine,
  onToggle,
  onSelect,
}: {
  node: OutlineNode;
  collapsed: Set<number>;
  activeLine: number | null;
  onToggle: (line: number) => void;
  onSelect: (line: number) => void;
}) {
  const hasChildren = node.children.length > 0;
  const open = hasChildren && !collapsed.has(node.line);
  return (
    <div>
      <div
        className={`tree-node${activeLine === node.line ? " active" : ""}`}
        style={{ paddingLeft: 6 }}
        onClick={() => onSelect(node.line)}
        onMouseEnter={(e) => tipRow(e.currentTarget, node.text)}
        onMouseLeave={hideTip}
      >
        <span
          className={`arrow${hasChildren ? "" : " placeholder"}${open ? " open" : ""}`}
          onClick={(e) => {
            if (!hasChildren) return;
            e.stopPropagation();
            onToggle(node.line);
          }}
        >
          <IconChevronRight size={13} stroke={1.8} />
        </span>
        <span className="name">{node.text}</span>
        <span className="tree-stat outline-h-icon">
          {(() => {
            // 选中的标题层级加粗 + 强调色（强调色见 .tree-node.active .outline-h-icon）
            const HIcon = HEADING_ICONS[Math.min(5, Math.max(0, node.level - 1))];
            return <HIcon size={14} stroke={activeLine === node.line ? 2.4 : 1.8} />;
          })()}
        </span>
      </div>
      {hasChildren && open && (
        <div className="tree-children">
          {node.children.map((child) => (
            <OutlineTreeNode
              key={`${child.line}-${child.text}`}
              node={child}
              collapsed={collapsed}
              activeLine={activeLine}
              onToggle={onToggle}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </div>
  );
}

interface TreeNodeProps {
  entry: FileEntry;
  isRoot?: boolean;
  currentPath: string | null;
  onOpenFile: (path: string, preview?: boolean) => void;
  onContextMenu: (e: React.MouseEvent, entry: FileEntry) => void;
  renaming: { path: string; name: string } | null;
  expandedPaths: Set<string>;
  onToggleDir: (path: string) => void;
  onRenameEnd: (entry: FileEntry, name: string) => void;
  onRenameCancel: () => void;
  folderCountMode: "md" | "all";
  folderCountMap: Map<string, number>;
  activeWordCount?: number;
  onHoverEntry: (entry: FileEntry, el: HTMLElement) => void;
  draggingPath: string | null;
  dropTargetDir: string | null;
  onStartDrag: (e: React.PointerEvent, entry: FileEntry) => void;
  suppressClickRef: React.MutableRefObject<boolean>;
}

function TreeNode({
  entry,
  isRoot = false,
  currentPath,
  onOpenFile,
  onContextMenu,
  renaming,
  expandedPaths,
  onToggleDir,
  onRenameEnd,
  onRenameCancel,
  folderCountMode,
  folderCountMap,
  activeWordCount,
  onHoverEntry,
  draggingPath,
  dropTargetDir,
  onStartDrag,
  suppressClickRef,
}: TreeNodeProps) {
  const isDir = entry.isDir;
  const open = isDir && expandedPaths.has(entry.path);
  const isActive = currentPath === entry.path;
  const isRenaming = renaming?.path === entry.path;
  const isDragging = draggingPath === entry.path;
  const isDropTarget = isDir && dropTargetDir === entry.path;

  const handleClick = () => {
    if (suppressClickRef.current) return;
    if (isDir) onToggleDir(entry.path);
    else onOpenFile(entry.path, true);
  };

  const handleDoubleClick = () => {
    if (suppressClickRef.current) return;
    if (!isDir) onOpenFile(entry.path, false);
  };

  const parentDir = (() => {
    const sep = Math.max(entry.path.lastIndexOf("/"), entry.path.lastIndexOf("\\"));
    return sep > 0 ? entry.path.slice(0, sep) : entry.path;
  })();

  return (
    <div
      className={isDropTarget ? "tree-dir-drop-scope" : undefined}
      data-scope-dir={isDir ? entry.path : undefined}
    >
      <div
        className={`tree-node${isActive ? " active" : ""}${isDir ? " dir" : ""}${isRoot ? " root" : ""}${isDragging ? " dragging-source" : ""}`}
        data-dir-path={isDir ? entry.path : undefined}
        data-target-dir={isDir ? entry.path : parentDir}
        style={{ paddingLeft: 6 }}
        onPointerDown={(e) => {
          if (!isRoot && !isRenaming) onStartDrag(e, entry);
        }}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onContextMenu={(e) => onContextMenu(e, entry)}
        onMouseEnter={(e) => onHoverEntry(entry, e.currentTarget)}
        onMouseLeave={hideTip}
      >
        <span className={`arrow${isDir ? "" : " placeholder"}${open ? " open" : ""}`}>
          <IconChevronRight size={13} stroke={1.8} />
        </span>
        <span className="icon">
          {isDir
            ? isRoot
              ? <IconFolderUser size={15} stroke={1.8} fill="var(--ui-accent-soft)" />
              : open
                ? <IconFolderOpen size={15} stroke={1.8} />
                : <IconFolder size={15} stroke={1.8} />
            : (() => {
                // 选中态加粗（强调色由 .tree-node.active .icon 提供）
                const F = fileIcon(entry.name);
                return <F size={15} stroke={isActive ? 2.3 : 1.75} />;
              })()}
        </span>
        {isRenaming ? (
          <input
            className="name rename-input"
            autoFocus
            defaultValue={entry.name}
            onBlur={(e) => {
              onRenameEnd(entry, e.target.value);
              onRenameCancel();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                onRenameEnd(entry, (e.target as HTMLInputElement).value);
                onRenameCancel();
              } else if (e.key === "Escape") {
                onRenameCancel();
              }
            }}
            onClick={(e) => e.stopPropagation()}
          />
        ) : (
          <>
            <span className="name">{entry.name}</span>
            {isDir ? (
              (() => {
                const count = folderCountMap.get(entry.path) ?? 0;
                if (count <= 0) return null;
                return (
                  <span className="tree-stat">
                    {count}
                    {folderCountMode === "md" ? "n" : "f"}
                  </span>
                );
              })()
            ) : (
              (() => {
                // 不支持的格式：占位符
                if (!isSupportedFile(entry.name)) return <span className="tree-stat">/</span>;
                // 图片与 csv/tsv 不看字数，统一显示文件大小
                const sizeOnly = isImagePath(entry.name) || isCsvPath(entry.name);
                if (!sizeOnly && entry.wordCount !== null && entry.wordCount !== undefined) {
                  const wc = isActive && activeWordCount !== undefined ? activeWordCount : entry.wordCount;
                  return <span className="tree-stat">{wc}w</span>;
                }
                // 其余（统计不了字数的文本、图片、表格）：显示文件大小
                if (typeof entry.size === "number") {
                  return <span className="tree-stat">{formatFileSize(entry.size)}</span>;
                }
                return <span className="tree-stat">/</span>;
              })()
            )}
          </>
        )}
      </div>
      {isDir && open && entry.children && (
        <div className="tree-children">
          {entry.children.map((child) => (
            <TreeNode
              key={child.path}
              entry={child}
              currentPath={currentPath}
              onOpenFile={onOpenFile}
              onContextMenu={onContextMenu}
              renaming={renaming}
              expandedPaths={expandedPaths}
              onToggleDir={onToggleDir}
              onRenameEnd={onRenameEnd}
              onRenameCancel={onRenameCancel}
              folderCountMode={folderCountMode}
              folderCountMap={folderCountMap}
              activeWordCount={activeWordCount}
              onHoverEntry={onHoverEntry}
              draggingPath={draggingPath}
              dropTargetDir={dropTargetDir}
              onStartDrag={onStartDrag}
              suppressClickRef={suppressClickRef}
            />
          ))}
        </div>
      )}
    </div>
  );
}
