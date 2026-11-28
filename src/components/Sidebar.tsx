import { useEffect, useRef, useState } from "react";
import type { FileEntry } from "../types";
import { api } from "../lib/tauri";
import { isMac } from "../lib/platform";
import ContextMenu from "./ContextMenu";
import Icon from "./Icon";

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
}: SidebarProps) {
  const clampWidth = (w: number) => {
    const max = Math.max(180, window.innerWidth - 320);
    return Math.max(180, Math.min(max, Math.round(w)));
  };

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

  // 窗口缩小时同步约束侧边栏最大宽度，防止把主内容区挤出视野
  useEffect(() => {
    const onWinResize = () => {
      const clamped = clampWidth(widthRef.current);
      if (clamped !== widthRef.current) {
        widthRef.current = clamped;
        setWidth(clamped);
      }
    };
    window.addEventListener("resize", onWinResize);
    return () => window.removeEventListener("resize", onWinResize);
  }, []);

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
      <div
        className={`sidebar-tree${root ? "" : " empty"}`}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenu({ x: e.clientX, y: e.clientY, entry: null });
        }}
      >
        {root ? (
          <TreeNode
            entry={root}
            currentPath={currentPath}
            onOpenFile={onOpenFile}
            onContextMenu={handleContextMenu}
            renaming={renaming}
            expandedPaths={expandedPaths}
            onToggleDir={toggleDir}
            onRenameEnd={handleRename}
            onRenameCancel={() => setRenaming(null)}
          />
        ) : (
          <div className="tree-empty">点击下方按钮或拖拽文件夹到窗口</div>
        )}
      </div>

      <div className="sidebar-header">
        <span className="title" title={root?.path ?? ""}>
          {root ? root.name : "未打开文件夹"}
        </span>
        <button className="icon-btn" title="打开文件夹" aria-label="打开文件夹" onClick={onOpenDir}>
          <Icon name="folder" size={15} />
        </button>
        <button
          className="icon-btn"
          title={allExpanded ? "全部折叠" : "全部展开"}
          aria-label={allExpanded ? "全部折叠" : "全部展开"}
          onClick={toggleExpandAll}
          disabled={!root}
        >
          <Icon name={allExpanded ? "collapseAll" : "expandAll"} size={15} />
        </button>
        <button className="icon-btn" title="刷新" aria-label="刷新" onClick={onRefresh} disabled={!root}>
          <Icon name="refresh" size={15} />
        </button>
        <button
          className="icon-btn"
          title="关闭文件夹"
          aria-label="关闭文件夹"
          onClick={onCloseDir}
          disabled={!root}
        >
          <Icon name="close" size={15} />
        </button>
      </div>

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
          <Icon name="chevronRight" size={12} />
        </span>
        <span className="icon">
          <Icon name={isDir ? "folder" : "file"} size={14} />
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
          <span className="name">{entry.name}</span>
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
            />
          ))}
        </div>
      )}
    </div>
  );
}
