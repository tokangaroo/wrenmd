import { useEffect, useMemo, useRef, useState } from "react";
import type { DocKind, FileEntry } from "../types";
import { api } from "../lib/tauri";
import { isMac } from "../lib/platform";
import { fileIcon } from "../lib/fileTypes";
import { extractMarkdownOutline, type OutlineItem } from "../lib/markdown";
import ContextMenu from "./ContextMenu";
import { IconArrowDown, IconArrowUp, IconChevronRight, IconFoldDown, IconFoldUp, IconFolder, IconRefresh, IconSearch, IconX } from "@tabler/icons-react";

interface SidebarProps {
  root: FileEntry | null;
  currentPath: string | null;
  onOpenFile: (path: string, preview?: boolean) => void;
  onOpenDir: () => void;
  onCloseDir: () => void;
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
    { label: isMac ? "在 Finder 中显示" : "在资源管理器中显示", onClick: () => onReveal(entry.path) },
    { label: "复制文件名", onClick: () => copyName(entry) },
    { label: "复制路径", onClick: () => copyPath(entry) },
    { label: "重命名", onClick: () => setRenaming({ path: entry.path, name: entry.name }) },
    { label: "separator", separator: true, onClick: () => {} },
    { label: "删除", danger: true, onClick: () => handleDelete(entry) },
  ];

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
    { label: isMac ? "在 Finder 中显示" : "在资源管理器中显示", onClick: () => onReveal(entry.path) },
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
          { label: isMac ? "在 Finder 中显示" : "在资源管理器中显示", onClick: () => onReveal(root.path) },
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
        <IconSearch size={13} className="sidebar-search-icon" />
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
            <IconX size={11} />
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
              />
            ) : (
              <div className="tree-empty">
                {root && trimmedFileQuery ? "无匹配文件" : "点击下方按钮或拖拽文件夹到窗口"}
              </div>
            )}
          </div>

          <div className="sidebar-header">
            <span className="title" title={root?.path ?? ""}>
              {root ? root.name : "未打开文件夹"}
            </span>
            <button className="icon-btn" title="打开文件夹" aria-label="打开文件夹" onClick={onOpenDir}>
              <IconFolder size={15} />
            </button>
            <button
              className="icon-btn"
              title={allExpanded ? "全部折叠" : "全部展开"}
              aria-label={allExpanded ? "全部折叠" : "全部展开"}
              onClick={toggleExpandAll}
              disabled={!root}
            >
              {allExpanded ? <IconFoldDown size={15} /> : <IconFoldUp size={15} />}
            </button>
            <button className="icon-btn" title="刷新" aria-label="刷新" onClick={onRefresh} disabled={!root}>
              <IconRefresh size={15} />
            </button>
            <button
              className="icon-btn"
              title="关闭文件夹"
              aria-label="关闭文件夹"
              onClick={onCloseDir}
              disabled={!root}
            >
              <IconX size={15} />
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
            <span className="title" title={currentPath ?? activeName ?? ""}>
              {activeName ?? "未打开文件"}
            </span>
            <button
              className="icon-btn"
              title={outlineCollapsedAny ? "全部展开" : "全部折叠"}
              aria-label={outlineCollapsedAny ? "全部展开" : "全部折叠"}
              onClick={toggleExpandAllOutline}
              disabled={collapsibleOutlineLines.length === 0}
            >
              {outlineCollapsedAny ? <IconFoldUp size={15} /> : <IconFoldDown size={15} />}
            </button>
            <button
              className="icon-btn"
              title="回到顶部"
              aria-label="回到顶部"
              onClick={() => {
                outlineRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                onScrollEdge?.("top");
              }}
              disabled={!activeName}
            >
              <IconArrowUp size={15} />
            </button>
            <button
              className="icon-btn"
              title="回到底部"
              aria-label="回到底部"
              onClick={() => {
                const el = outlineRef.current;
                if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
                onScrollEdge?.("bottom");
              }}
              disabled={!activeName}
            >
              <IconArrowDown size={15} />
            </button>
          </div>
        </>
      )}

      <div
        className="sidebar-resizer"
        title="拖动调整侧边栏宽度"
        onPointerDown={startResize}
        onPointerMove={moveResize}
        onPointerUp={endResize}
        onPointerCancel={endResize}
      />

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
        title={node.text}
        onClick={() => onSelect(node.line)}
      >
        <span
          className={`arrow${hasChildren ? "" : " placeholder"}${open ? " open" : ""}`}
          onClick={(e) => {
            if (!hasChildren) return;
            e.stopPropagation();
            onToggle(node.line);
          }}
        >
          <IconChevronRight size={12} />
        </span>
        <span className="name">{node.text}</span>
        <span className="tree-stat">H{node.level}</span>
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
}

function TreeNode({
  entry,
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
}: TreeNodeProps) {
  const isDir = entry.isDir;
  const open = isDir && expandedPaths.has(entry.path);
  const isActive = currentPath === entry.path;
  const isRenaming = renaming?.path === entry.path;

  const handleClick = () => {
    if (isDir) onToggleDir(entry.path);
    else onOpenFile(entry.path, true);
  };

  const handleDoubleClick = () => {
    if (!isDir) onOpenFile(entry.path, false);
  };

  return (
    <div>
      <div
        className={`tree-node${isActive ? " active" : ""}${isDir ? " dir" : ""}`}
        style={{ paddingLeft: 6 }}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onContextMenu={(e) => onContextMenu(e, entry)}
        title={entry.path}
      >
        <span className={`arrow${isDir ? "" : " placeholder"}${open ? " open" : ""}`}>
          <IconChevronRight size={12} />
        </span>
        <span className="icon">
          {isDir ? <IconFolder size={14} /> : (() => { const F = fileIcon(entry.name); return <F size={14} />; })()}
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
                const wc = (isActive && activeWordCount !== undefined ? activeWordCount : entry.wordCount) as number | null | undefined;
                if (wc === undefined) return null;
                if (wc === null) return <span className="tree-stat">/</span>;
                return <span className="tree-stat">{wc}w</span>;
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
            />
          ))}
        </div>
      )}
    </div>
  );
}
