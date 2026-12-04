import { useEffect, useMemo, useRef, useState } from "react";
import {
  IconAlignCenter,
  IconAlignLeft,
  IconAlignRight,
  IconCopy,
  IconPlus,
  IconSearch,
  IconTextWrap,
  IconTrash,
  IconX,
} from "@tabler/icons-react";
import Segmented from "./Segmented";
import ContextMenu, { type MenuItem } from "./ContextMenu";
import { parseCsv } from "../lib/csv";
import { tipProps } from "../lib/tooltip";

type CellAlign = "left" | "center" | "right";
const CSV_ALIGN_KEY = "wrenmd.csvAlign";
const CSV_WRAP_KEY = "wrenmd.csvWrap";

function loadCsvAlign(): CellAlign {
  try {
    const v = window.localStorage.getItem(CSV_ALIGN_KEY);
    if (v === "center" || v === "right") return v;
  } catch {
    // ignore
  }
  return "left";
}

function loadCsvWrap(): boolean {
  try {
    return window.localStorage.getItem(CSV_WRAP_KEY) === "1";
  } catch {
    return false;
  }
}

/** 表格最大渲染行数：超出只渲染前 N 行（复制仍然作用于全部行） */
const MAX_RENDER_ROWS = 5000;

interface CellPos {
  /** -1 表示表头，0..filteredBody.length-1 表示可见行索引（editing 时存原始 body 索引） */
  r: number;
  c: number;
}

interface CellRange {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

type DragMode = null | "cell" | "row" | "col";

interface Props {
  rows: string[][];
  editable?: boolean;
  editViewMode?: "table" | "source";
  onEditViewModeChange?: (mode: "table" | "source") => void;
  onChangeRows?: (nextRows: string[][]) => void;
  onCopy: (rows: string[][], label: string) => void;
}

function normalizeRange(r: CellRange): CellRange {
  return {
    r1: Math.min(r.r1, r.r2),
    c1: Math.min(r.c1, r.c2),
    r2: Math.max(r.r1, r.r2),
    c2: Math.max(r.c1, r.c2),
  };
}

/** CSV/TSV 表格视图：支持单元格/行列/全表选区、键盘导航、Ctrl+C 复制、搜索过滤与多行可视化编辑 */
export default function CsvTable({
  rows,
  editable = false,
  editViewMode = "table",
  onEditViewModeChange,
  onChangeRows,
  onCopy,
}: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [align, setAlign] = useState<CellAlign>(loadCsvAlign);
  const [wrapCells, setWrapCells] = useState<boolean>(loadCsvWrap);
  const [colWidths, setColWidths] = useState<Record<number, number>>({});
  const [sortState, setSortState] = useState<{ col: number; dir: "asc" | "desc" } | null>(null);
  const [range, setRange] = useState<CellRange | null>(null);
  const [anchor, setAnchor] = useState<CellPos | null>(null);
  const [editing, setEditing] = useState<CellPos | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    vi: number; // -1 表示表头
    c: number;
  } | null>(null);
  const undoStackRef = useRef<string[][][]>([]);
  const redoStackRef = useRef<string[][][]>([]);
  const dragModeRef = useRef<DragMode>(null);
  const dragAnchorRef = useRef<CellPos | null>(null);
  const pointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const filteredLenRef = useRef(0);
  const colCountRef = useRef(1);

  const commitRows = (nextRows: string[][]) => {
    if (!onChangeRows) return;
    undoStackRef.current.push(rows.map((r) => [...r]));
    if (undoStackRef.current.length > 50) undoStackRef.current.shift();
    redoStackRef.current = [];
    onChangeRows(nextRows);
  };

  const handleUndo = () => {
    if (!editable || !onChangeRows || undoStackRef.current.length === 0) return;
    const prev = undoStackRef.current.pop()!;
    redoStackRef.current.push(rows.map((r) => [...r]));
    onChangeRows(prev);
  };

  const handleRedo = () => {
    if (!editable || !onChangeRows || redoStackRef.current.length === 0) return;
    const next = redoStackRef.current.pop()!;
    undoStackRef.current.push(rows.map((r) => [...r]));
    onChangeRows(next);
  };

  const colCount = useMemo(
    () => Math.max(1, rows.reduce((m, r) => Math.max(m, r.length), 0)),
    [rows]
  );
  const header = useMemo(() => rows[0] ?? [], [rows]);
  const body = useMemo(() => rows.slice(1), [rows]);

  const filteredBody = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list: Array<{ row: string[]; origIdx: number }> = [];
    const limit = Math.min(body.length, MAX_RENDER_ROWS);
    for (let i = 0; i < limit; i++) {
      const r = body[i];
      if (!q || r.some((cell) => cell.toLowerCase().includes(q))) {
        list.push({ row: r, origIdx: i });
      }
    }
    if (sortState) {
      const { col, dir } = sortState;
      list.sort((a, b) => {
        const va = (a.row[col] ?? "").trim();
        const vb = (b.row[col] ?? "").trim();
        if (va === "" && vb === "") return a.origIdx - b.origIdx;
        if (va === "") return 1;
        if (vb === "") return -1;
        const na = Number(va);
        const nb = Number(vb);
        const cmp =
          Number.isFinite(na) && Number.isFinite(nb)
            ? na - nb
            : va.localeCompare(vb, "zh-Hans-CN", { numeric: true });
        return dir === "asc" ? cmp : -cmp;
      });
    }
    return list;
  }, [body, query, sortState]);

  const truncated = body.length - Math.min(body.length, MAX_RENDER_ROWS);
  filteredLenRef.current = filteredBody.length;
  colCountRef.current = colCount;

  // 行列数变化（切换标签、删行、筛选）时自动裁剪或清空越界选区
  useEffect(() => {
    const maxR = filteredBody.length - 1;
    const maxC = colCount - 1;
    if (maxR < 0 || maxC < 0) {
      setRange(null);
      setAnchor(null);
      return;
    }
    setRange((prev) => {
      if (!prev) return null;
      const clamped: CellRange = {
        r1: Math.min(Math.max(prev.r1, 0), maxR),
        c1: Math.min(Math.max(prev.c1, 0), maxC),
        r2: Math.min(Math.max(prev.r2, 0), maxR),
        c2: Math.min(Math.max(prev.c2, 0), maxC),
      };
      if (
        clamped.r1 === prev.r1 &&
        clamped.c1 === prev.c1 &&
        clamped.r2 === prev.r2 &&
        clamped.c2 === prev.c2
      ) {
        return prev;
      }
      return clamped;
    });
    setAnchor((prev) => {
      if (!prev) return null;
      const r = Math.min(Math.max(prev.r, 0), maxR);
      const c = Math.min(Math.max(prev.c, 0), maxC);
      return r === prev.r && c === prev.c ? prev : { r, c };
    });
  }, [filteredBody.length, colCount]);

  useEffect(() => {
    let rafId: number | null = null;

    const tickAutoScroll = () => {
      rafId = null;
      const mode = dragModeRef.current;
      const anchorPos = dragAnchorRef.current;
      const ptr = pointerPosRef.current;
      const scroller = scrollRef.current;
      if (!mode || !anchorPos || !ptr || !scroller) return;

      const rect = scroller.getBoundingClientRect();
      const edge = 36;
      const maxSpeed = 18;
      let vx = 0;
      let vy = 0;

      if (mode === "cell" || mode === "col") {
        if (ptr.x > rect.right - edge) {
          vx = Math.min(maxSpeed, Math.max(4, Math.round(((ptr.x - (rect.right - edge)) / edge) * maxSpeed)));
        } else if (ptr.x < rect.left + 46 + edge) {
          vx = -Math.min(maxSpeed, Math.max(4, Math.round(((rect.left + 46 + edge - ptr.x) / edge) * maxSpeed)));
        }
      }
      if (mode === "cell" || mode === "row") {
        if (ptr.y > rect.bottom - edge) {
          vy = Math.min(maxSpeed, Math.max(4, Math.round(((ptr.y - (rect.bottom - edge)) / edge) * maxSpeed)));
        } else if (ptr.y < rect.top + 34 + edge) {
          vy = -Math.min(maxSpeed, Math.max(4, Math.round(((rect.top + 34 + edge - ptr.y) / edge) * maxSpeed)));
        }
      }

      if (vx !== 0 || vy !== 0) {
        const prevLeft = scroller.scrollLeft;
        const prevTop = scroller.scrollTop;
        scroller.scrollLeft += vx;
        scroller.scrollTop += vy;
        if (scroller.scrollLeft !== prevLeft || scroller.scrollTop !== prevTop) {
          const cx = Math.min(rect.right - 8, Math.max(rect.left + 50, ptr.x));
          const cy = Math.min(rect.bottom - 8, Math.max(rect.top + 38, ptr.y));
          const el = document.elementFromPoint(cx, cy) as HTMLElement | null;
          if (mode === "cell") {
            const td = el?.closest<HTMLElement>("td[data-cell-r]");
            if (td) {
              const r = Number(td.dataset.cellR);
              const c = Number(td.dataset.cellC);
              if (Number.isFinite(r) && Number.isFinite(c)) {
                setRange({ r1: anchorPos.r, c1: anchorPos.c, r2: r, c2: c });
              }
            }
          } else if (mode === "col") {
            const th = el?.closest<HTMLElement>("th[data-col-c], td[data-cell-c]");
            const rawC = th?.dataset.colC ?? th?.dataset.cellC;
            if (rawC !== undefined) {
              const c = Number(rawC);
              if (Number.isFinite(c)) {
                setRange({ r1: 0, c1: anchorPos.c, r2: filteredLenRef.current - 1, c2: c });
              }
            }
          } else if (mode === "row") {
            const tr = el?.closest<HTMLElement>("tr[data-row-r]");
            if (tr) {
              const r = Number(tr.dataset.rowR);
              if (Number.isFinite(r)) {
                setRange({ r1: anchorPos.r, c1: 0, r2: r, c2: colCountRef.current - 1 });
              }
            }
          }
        }
        rafId = window.requestAnimationFrame(tickAutoScroll);
      }
    };

    const onMove = (ev: PointerEvent) => {
      if (!dragModeRef.current) return;
      pointerPosRef.current = { x: ev.clientX, y: ev.clientY };
      if (rafId === null) {
        rafId = window.requestAnimationFrame(tickAutoScroll);
      }
    };

    const stopDrag = () => {
      dragModeRef.current = null;
      dragAnchorRef.current = null;
      pointerPosRef.current = null;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stopDrag);
    window.addEventListener("pointercancel", stopDrag);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stopDrag);
      window.removeEventListener("pointercancel", stopDrag);
    };
  }, []);

  const norm = useMemo(() => (range ? normalizeRange(range) : null), [range]);

  const isAllSelected = useMemo(
    () =>
      !!norm &&
      filteredBody.length > 0 &&
      norm.r1 === 0 &&
      norm.r2 === filteredBody.length - 1 &&
      norm.c1 === 0 &&
      norm.c2 === colCount - 1,
    [norm, filteredBody.length, colCount]
  );

  const selectionSummary = useMemo(() => {
    if (!norm) return null;
    const rowCount = norm.r2 - norm.r1 + 1;
    const cols = norm.c2 - norm.c1 + 1;
    if (rowCount === 1 && cols === 1) return "1 格";
    if (isAllSelected) return "全表";
    if (cols === colCount) return `${rowCount} 行`;
    if (rowCount === filteredBody.length) return `${cols} 列`;
    return `${rowCount}×${cols}`;
  }, [norm, colCount, filteredBody.length, isAllSelected]);

  const updateAlign = (next: CellAlign) => {
    setAlign(next);
    try {
      window.localStorage.setItem(CSV_ALIGN_KEY, next);
    } catch {
      // ignore
    }
  };

  const toggleWrapCells = () => {
    setWrapCells((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(CSV_WRAP_KEY, next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  };

  const startColResize = (e: React.PointerEvent<HTMLSpanElement>, c: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const th = e.currentTarget.parentElement;
    if (!th) return;
    const startX = e.clientX;
    const startW = Math.round(th.getBoundingClientRect().width);
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMove = (ev: PointerEvent) => {
      const nextW = Math.max(60, Math.min(600, Math.round(startW + (ev.clientX - startX))));
      setColWidths((prev) => ({ ...prev, [c]: nextW }));
    };
    const onEnd = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };

  const clearSelection = () => {
    setRange(null);
    setAnchor(null);
  };

  const selectSingle = (vi: number, c: number) => {
    setRange({ r1: vi, c1: c, r2: vi, c2: c });
    setAnchor({ r: vi, c });
  };

  const copySelection = () => {
    if (!norm) return;
    const picked: string[][] = [];
    for (let vi = norm.r1; vi <= norm.r2; vi++) {
      const item = filteredBody[vi];
      if (!item) continue;
      const slice: string[] = [];
      for (let c = norm.c1; c <= norm.c2; c++) {
        slice.push(item.row[c] ?? "");
      }
      picked.push(slice);
    }
    if (picked.length === 0) return;
    onCopy(picked, `已选 ${selectionSummary ?? `${picked.length} 行`}`);
  };

  const copyAll = () => {
    onCopy(rows, `全部 ${body.length} 行`);
  };

  const startEdit = (origR: number, c: number, visibleVi?: number, initialText?: string) => {
    if (!editable) return;
    const val =
      initialText !== undefined
        ? initialText
        : origR === -1
          ? (header[c] ?? "")
          : (body[origR]?.[c] ?? "");
    setEditing({ r: origR, c });
    setEditDraft(val);
    if (origR >= 0 && typeof visibleVi === "number") {
      selectSingle(visibleVi, c);
    }
  };

  const commitEdit = (nextMove?: "down" | "next" | "prev") => {
    if (!editing || !onChangeRows) {
      setEditing(null);
      return;
    }
    const targetRow = editing.r === -1 ? 0 : editing.r + 1;
    const prevVal = editing.r === -1 ? (header[editing.c] ?? "") : (body[editing.r]?.[editing.c] ?? "");
    if (editDraft !== prevVal) {
      const nextRows = rows.map((r) => [...r]);
      while (nextRows.length <= targetRow) nextRows.push([]);
      while (nextRows[targetRow].length < colCount) nextRows[targetRow].push("");
      nextRows[targetRow][editing.c] = editDraft;
      commitRows(nextRows);
    }

    if (editing.r >= 0 && nextMove) {
      // 按当前可见列表顺序跳转，避免筛选状态下跳到隐藏行
      const curVi = filteredBody.findIndex((item) => item.origIdx === editing.r);
      if (curVi >= 0) {
        if (nextMove === "down") {
          const nextItem = filteredBody[curVi + 1];
          if (nextItem) {
            startEdit(nextItem.origIdx, editing.c, curVi + 1);
            return;
          }
        } else if (nextMove === "next") {
          if (editing.c + 1 < colCount) {
            startEdit(editing.r, editing.c + 1, curVi);
            return;
          }
          const nextItem = filteredBody[curVi + 1];
          if (nextItem) {
            startEdit(nextItem.origIdx, 0, curVi + 1);
            return;
          }
        } else if (nextMove === "prev") {
          if (editing.c - 1 >= 0) {
            startEdit(editing.r, editing.c - 1, curVi);
            return;
          }
          const prevItem = filteredBody[curVi - 1];
          if (prevItem) {
            startEdit(prevItem.origIdx, colCount - 1, curVi - 1);
            return;
          }
        }
      }
    }
    setEditing(null);
    rootRef.current?.focus();
  };

  const clearSelectedCells = () => {
    if (!editable || !onChangeRows || !norm) return;
    const nextRows = rows.map((r) => [...r]);
    let changed = false;
    for (let vi = norm.r1; vi <= norm.r2; vi++) {
      const item = filteredBody[vi];
      if (!item) continue;
      const targetRow = item.origIdx + 1;
      while (nextRows.length <= targetRow) nextRows.push([]);
      while (nextRows[targetRow].length < colCount) nextRows[targetRow].push("");
      for (let c = norm.c1; c <= norm.c2; c++) {
        if (nextRows[targetRow][c] !== "") {
          nextRows[targetRow][c] = "";
          changed = true;
        }
      }
    }
    if (changed) commitRows(nextRows);
  };

  const pasteFromClipboard = async () => {
    if (!editable || !onChangeRows || !anchor) return;
    try {
      const text = await navigator.clipboard.readText();
      if (!text) return;
      const grid = parseCsv(text, "tsv");
      if (grid.length === 0) return;

      const startItem = filteredBody[anchor.r];
      const startOrigR = startItem ? startItem.origIdx : body.length;
      const startC = anchor.c;
      const nextRows = rows.map((r) => [...r]);

      for (let dr = 0; dr < grid.length; dr++) {
        const targetRow = startOrigR + dr + 1;
        while (nextRows.length <= targetRow) {
          nextRows.push(Array.from({ length: colCount }, () => ""));
        }
        const needCols = Math.max(colCount, startC + grid[dr].length);
        for (let rIdx = 0; rIdx < nextRows.length; rIdx++) {
          while (nextRows[rIdx].length < needCols) {
            nextRows[rIdx].push(rIdx === 0 ? `列 ${nextRows[rIdx].length + 1}` : "");
          }
        }
        for (let dc = 0; dc < grid[dr].length; dc++) {
          nextRows[targetRow][startC + dc] = grid[dr][dc] ?? "";
        }
      }
      commitRows(nextRows);
    } catch {
      // 剪贴板读取失败时静默忽略
    }
  };

  const insertRowAt = (vi: number, where: "above" | "below") => {
    if (!editable || !onChangeRows) return;
    const item = filteredBody[vi];
    const insertBodyIdx = item ? (where === "above" ? item.origIdx : item.origIdx + 1) : body.length;
    const nextRows = rows.map((r) => [...r]);
    if (nextRows.length === 0) nextRows.push(Array.from({ length: colCount }, (_, i) => `列 ${i + 1}`));
    nextRows.splice(insertBodyIdx + 1, 0, Array.from({ length: colCount }, () => ""));
    commitRows(nextRows);
  };

  const insertColumnAt = (c: number, where: "left" | "right") => {
    if (!editable || !onChangeRows) return;
    const insertIdx = where === "left" ? c : c + 1;
    const nextRows = rows.map((r, idx) => {
      const copy = [...r];
      while (copy.length < colCount) copy.push("");
      copy.splice(insertIdx, 0, idx === 0 ? `列 ${colCount + 1}` : "");
      return copy;
    });
    commitRows(nextRows);
  };

  const deleteColumnAt = (c: number) => {
    if (!editable || !onChangeRows || colCount <= 1) return;
    const startC = norm ? norm.c1 : c;
    const endC = norm ? norm.c2 : c;
    const removeCount = endC - startC + 1;
    if (removeCount >= colCount) return;
    const nextRows = rows.map((r) => {
      const copy = [...r];
      while (copy.length < colCount) copy.push("");
      copy.splice(startC, removeCount);
      return copy;
    });
    commitRows(nextRows);
    clearSelection();
  };

  const sortByColumn = (c: number, asc: boolean) => {
    setSortState({ col: c, dir: asc ? "asc" : "desc" });
  };

  const addRow = () => {
    if (!onChangeRows) return;
    const nextRows = [...rows.map((r) => [...r]), Array.from({ length: colCount }, () => "")];
    commitRows(nextRows);
  };

  const addColumn = () => {
    if (!onChangeRows) return;
    const nextRows = rows.map((r, idx) => {
      const copy = [...r];
      while (copy.length < colCount) copy.push("");
      copy.push(idx === 0 ? `列 ${colCount + 1}` : "");
      return copy;
    });
    commitRows(nextRows);
  };

  const deleteSelectedRows = () => {
    if (!onChangeRows || !norm || body.length === 0) return;
    const removeOrig = new Set<number>();
    for (let vi = norm.r1; vi <= norm.r2; vi++) {
      const item = filteredBody[vi];
      if (item) removeOrig.add(item.origIdx);
    }
    if (removeOrig.size === 0) return;
    const nextRows = [header, ...body.filter((_, idx) => !removeOrig.has(idx))];
    commitRows(nextRows);
    clearSelection();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (editing) return;
    // 焦点在搜索输入框等控件内时，不拦截 Ctrl+A / Ctrl+C / 方向键 / Backspace
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

    const maxR = filteredBody.length - 1;
    const maxC = colCount - 1;

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c" && norm) {
      e.preventDefault();
      copySelection();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "x" && editable && norm) {
      e.preventDefault();
      copySelection();
      clearSelectedCells();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "v" && editable && anchor) {
      e.preventDefault();
      void pasteFromClipboard();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && editable) {
      e.preventDefault();
      if (e.shiftKey) handleRedo();
      else handleUndo();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y" && editable) {
      e.preventDefault();
      handleRedo();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a" && filteredBody.length > 0) {
      e.preventDefault();
      setRange({ r1: 0, c1: 0, r2: maxR, c2: maxC });
      setAnchor({ r: 0, c: 0 });
      return;
    }
    if (e.key === "Escape") {
      clearSelection();
      return;
    }

    if (filteredBody.length === 0) return;

    // 方向键导航（Shift + 方向键扩展选区）
    if (
      e.key === "ArrowUp" ||
      e.key === "ArrowDown" ||
      e.key === "ArrowLeft" ||
      e.key === "ArrowRight"
    ) {
      e.preventDefault();
      const dr = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
      const dc = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
      if (!range || !anchor) {
        selectSingle(0, 0);
        return;
      }
      if (e.shiftKey) {
        const nextR2 = Math.min(Math.max(range.r2 + dr, 0), maxR);
        const nextC2 = Math.min(Math.max(range.c2 + dc, 0), maxC);
        setRange({ r1: anchor.r, c1: anchor.c, r2: nextR2, c2: nextC2 });
      } else {
        const nextR = Math.min(Math.max(anchor.r + dr, 0), maxR);
        const nextC = Math.min(Math.max(anchor.c + dc, 0), maxC);
        selectSingle(nextR, nextC);
      }
      return;
    }

    // Tab / Shift+Tab 切换单元格
    if (e.key === "Tab" && anchor) {
      e.preventDefault();
      if (e.shiftKey) {
        if (anchor.c > 0) selectSingle(anchor.r, anchor.c - 1);
        else if (anchor.r > 0) selectSingle(anchor.r - 1, maxC);
      } else {
        if (anchor.c < maxC) selectSingle(anchor.r, anchor.c + 1);
        else if (anchor.r < maxR) selectSingle(anchor.r + 1, 0);
      }
      return;
    }

    if (editable && (e.key === "Enter" || e.key === "F2") && anchor) {
      const item = filteredBody[anchor.r];
      if (item) {
        e.preventDefault();
        startEdit(item.origIdx, anchor.c, anchor.r);
      }
      return;
    }

    if (editable && (e.key === "Delete" || e.key === "Backspace") && norm) {
      e.preventDefault();
      clearSelectedCells();
      return;
    }

    // Excel 手感：选中单元格后直接输入可见字符立即进入编辑
    if (
      editable &&
      anchor &&
      e.key.length === 1 &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey
    ) {
      const item = filteredBody[anchor.r];
      if (item) {
        e.preventDefault();
        startEdit(item.origIdx, anchor.c, anchor.r, e.key);
      }
    }
  };

  const openCellContextMenu = (e: React.MouseEvent, vi: number, c: number) => {
    e.preventDefault();
    e.stopPropagation();
    // 如果右键位置不在当前选区内，自动选中该单元格/整列/整行（与 Excel 一致）
    if (vi === -1 && c >= 0) {
      if (!norm || c < norm.c1 || c > norm.c2) {
        if (filteredBody.length > 0) {
          setRange({ r1: 0, c1: c, r2: filteredBody.length - 1, c2: c });
          setAnchor({ r: 0, c });
        }
      }
    } else if (vi >= 0 && c === -1) {
      if (!norm || vi < norm.r1 || vi > norm.r2) {
        setRange({ r1: vi, c1: 0, r2: vi, c2: colCount - 1 });
        setAnchor({ r: vi, c: 0 });
      }
    } else if (vi >= 0 && c >= 0) {
      const inRange = !!norm && vi >= norm.r1 && vi <= norm.r2 && c >= norm.c1 && c <= norm.c2;
      if (!inRange) selectSingle(vi, c);
    }
    setCtxMenu({ x: e.clientX, y: e.clientY, vi, c });
    rootRef.current?.focus();
  };

  const buildContextMenuItems = (): MenuItem[] => {
    if (!ctxMenu) return [];
    const { vi, c } = ctxMenu;
    const items: MenuItem[] = [];
    if (norm) {
      items.push({ label: "复制", kbd: "Ctrl+C", onClick: copySelection });
    }
    if (editable) {
      if (norm) {
        items.push({
          label: "剪切",
          kbd: "Ctrl+X",
          onClick: () => {
            copySelection();
            clearSelectedCells();
          },
        });
      }
      if (anchor) {
        items.push({
          label: "粘贴",
          kbd: "Ctrl+V",
          onClick: () => void pasteFromClipboard(),
        });
      }
      if (norm) {
        items.push({ label: "清空单元格", kbd: "Del", onClick: clearSelectedCells });
      }
      if (items.length > 0) {
        items.push({ label: "sep-1", separator: true, onClick: () => {} });
      }
      if (vi >= 0) {
        items.push(
          { label: "上方插入行", onClick: () => insertRowAt(vi, "above") },
          { label: "下方插入行", onClick: () => insertRowAt(vi, "below") }
        );
        if (norm && body.length > 0) {
          items.push({
            label: "删除选中行",
            danger: true,
            onClick: deleteSelectedRows,
          });
        }
      }
      if (c >= 0) {
        if (vi >= 0) items.push({ label: "sep-2", separator: true, onClick: () => {} });
        items.push(
          { label: "左侧插入列", onClick: () => insertColumnAt(c, "left") },
          { label: "右侧插入列", onClick: () => insertColumnAt(c, "right") }
        );
        if (colCount > 1) {
          items.push({
            label: "删除选中列",
            danger: true,
            onClick: () => deleteColumnAt(c),
          });
        }
        items.push(
          { label: "sep-3", separator: true, onClick: () => {} },
          { label: "按此列升序排序", onClick: () => sortByColumn(c, true) },
          { label: "按此列降序排序", onClick: () => sortByColumn(c, false) },
          ...(sortState
            ? [{ label: "恢复默认顺序", onClick: () => setSortState(null) }]
            : [])
        );
      }
    } else if (c >= 0) {
      if (items.length > 0) items.push({ label: "sep-sort", separator: true, onClick: () => {} });
      items.push(
        { label: "按此列升序排序", onClick: () => sortByColumn(c, true) },
        { label: "按此列降序排序", onClick: () => sortByColumn(c, false) },
        ...(sortState
          ? [{ label: "恢复默认顺序", onClick: () => setSortState(null) }]
          : [])
      );
    }
    return items;
  };

  const isRowSelected = (vi: number) => !!norm && vi >= norm.r1 && vi <= norm.r2;

  return (
    <div
      ref={rootRef}
      className="csv-view"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) clearSelection();
      }}
    >
      <div className="csv-toolbar">
        <div className="csv-actions">
          <div className="csv-search">
            <IconSearch size={13} className="csv-search-icon" />
            <input
              type="text"
              placeholder="搜索表格…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                clearSelection();
              }}
            />
            {query && (
              <button
                type="button"
                className="csv-search-clear"
                aria-label="清空搜索"
                onClick={() => {
                  setQuery("");
                  clearSelection();
                }}
              >
                <IconX size={11} />
              </button>
            )}
          </div>
          {editable && (
            <>
              <button type="button" className="toolbar-btn" onClick={addRow} {...tipProps("在末尾添加一行")}>
                <IconPlus size={14} />
                <span>行</span>
              </button>
              <button type="button" className="toolbar-btn" onClick={addColumn} {...tipProps("在右侧添加一列")}>
                <IconPlus size={14} />
                <span>列</span>
              </button>
              <button
                type="button"
                className="toolbar-btn"
                onClick={deleteSelectedRows}
                disabled={!norm}
                {...tipProps("删除选中行")}
              >
                <IconTrash size={14} />
                <span>删行</span>
              </button>
            </>
          )}
          <div className="csv-align-group" role="group" aria-label="表格对齐">
            <button
              type="button"
              className={`csv-align-btn${align === "left" ? " active" : ""}`}
              onClick={() => updateAlign("left")}
              {...tipProps("左对齐")}
              aria-label="左对齐"
            >
              <IconAlignLeft size={14} />
            </button>
            <button
              type="button"
              className={`csv-align-btn${align === "center" ? " active" : ""}`}
              onClick={() => updateAlign("center")}
              {...tipProps("居中对齐")}
              aria-label="居中对齐"
            >
              <IconAlignCenter size={14} />
            </button>
            <button
              type="button"
              className={`csv-align-btn${align === "right" ? " active" : ""}`}
              onClick={() => updateAlign("right")}
              {...tipProps("右对齐")}
              aria-label="右对齐"
            >
              <IconAlignRight size={14} />
            </button>
          </div>
          <button
            type="button"
            className={`toolbar-btn${wrapCells ? " active" : ""}`}
            onClick={toggleWrapCells}
            {...tipProps(wrapCells ? "关闭自动换行（单行紧凑）" : "开启自动换行（多行展开）")}
          >
            <IconTextWrap size={14} />
            <span>换行</span>
          </button>
          <button
            type="button"
            className={`toolbar-btn${norm ? " active" : ""}`}
            onClick={copySelection}
            disabled={!norm}
            {...tipProps("复制选中单元格/区域 (Ctrl+C)")}
          >
            <IconCopy size={14} />
            <span>复制选中</span>
          </button>
          <button
            type="button"
            className="toolbar-btn"
            onClick={copyAll}
            {...tipProps("复制整张表格")}
          >
            <IconCopy size={14} />
            <span>复制全部</span>
          </button>
        </div>
        <div className="csv-meta">
          {selectionSummary && (
            <button
              type="button"
              className="csv-selection-pill"
              onClick={() => {
                setRange(null);
                setAnchor(null);
                setEditing(null);
              }}
              {...tipProps("清除选中")}
            >
              已选 {selectionSummary}
            </button>
          )}
          <span className="csv-info">
            {body.length} 行 | {colCount} 列
            {truncated > 0 ? ` | 仅渲染前 ${MAX_RENDER_ROWS} 行` : ""}
          </span>
          {editable && onEditViewModeChange && (
            <Segmented<"table" | "source">
              value={editViewMode}
              onChange={onEditViewModeChange}
              options={[
                { value: "table", label: "表格" },
                { value: "source", label: "源码" },
              ]}
            />
          )}
        </div>
      </div>

      <div className="csv-table-card">
        <div
          ref={scrollRef}
          className="csv-scroll"
          onPointerDown={(e) => {
            // 点击表格下方空白区时取消选区
            if (e.target === e.currentTarget) {
              clearSelection();
            }
          }}
        >
          <table className={`csv-table align-${align}${wrapCells ? "" : " nowrap"}`}>
            <thead>
              <tr>
                <th
                  className={`csv-rowno csv-corner${isAllSelected ? " all-selected" : ""}`}
                  {...tipProps(isAllSelected ? "点击取消全选" : "点击全选")}
                  onClick={() => {
                    if (filteredBody.length === 0) return;
                    if (isAllSelected) {
                      clearSelection();
                    } else {
                      setRange({ r1: 0, c1: 0, r2: filteredBody.length - 1, c2: colCount - 1 });
                      setAnchor({ r: 0, c: 0 });
                    }
                    rootRef.current?.focus();
                  }}
                >
                  #
                </th>
                {Array.from({ length: colCount }, (_, c) => {
                  const isEditingHeader = editing?.r === -1 && editing.c === c;
                  const colSelected = !!norm && c >= norm.c1 && c <= norm.c2;
                  return (
                    <th
                      key={c}
                      data-col-c={c}
                      className={colSelected ? "col-selected" : ""}
                      style={
                        colWidths[c]
                          ? { width: colWidths[c], minWidth: colWidths[c], maxWidth: colWidths[c] }
                          : undefined
                      }
                      onPointerDown={(e) => {
                        if (e.button !== 0 || isEditingHeader || filteredBody.length === 0) return;
                        e.preventDefault();
                        if (e.shiftKey && anchor) {
                          setRange({ r1: 0, c1: anchor.c, r2: filteredBody.length - 1, c2: c });
                        } else {
                          dragModeRef.current = "col";
                          dragAnchorRef.current = { r: 0, c };
                          setRange({ r1: 0, c1: c, r2: filteredBody.length - 1, c2: c });
                          setAnchor({ r: 0, c });
                        }
                        rootRef.current?.focus();
                      }}
                      onPointerEnter={() => {
                        if (dragModeRef.current !== "col" || !dragAnchorRef.current) return;
                        setRange({
                          r1: 0,
                          c1: dragAnchorRef.current.c,
                          r2: filteredBody.length - 1,
                          c2: c,
                        });
                      }}
                      onDoubleClick={() => startEdit(-1, c)}
                      onContextMenu={(e) => openCellContextMenu(e, -1, c)}
                    >
                      {header[c] || "\u00A0"}
                      {sortState?.col === c && (
                        <span className="csv-sort-badge">
                          {sortState.dir === "asc" ? " ↑" : " ↓"}
                        </span>
                      )}
                      <span
                        className="csv-col-resizer"
                        onPointerDown={(e) => startColResize(e, c)}
                        onClick={(e) => e.stopPropagation()}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          setColWidths((prev) => {
                            const next = { ...prev };
                            delete next[c];
                            return next;
                          });
                        }}
                      />
                      {isEditingHeader && (
                        <input
                          className="csv-cell-input"
                          autoFocus
                          onFocus={(e) => {
                            const len = e.currentTarget.value.length;
                            e.currentTarget.setSelectionRange(len, len);
                          }}
                          value={editDraft}
                          onChange={(e) => setEditDraft(e.target.value)}
                          onBlur={() => commitEdit()}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitEdit();
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              setEditing(null);
                              rootRef.current?.focus();
                            }
                          }}
                        />
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {filteredBody.length === 0 ? (
                <tr>
                  <td colSpan={colCount + 1} className="csv-empty">
                    {query.trim() ? "没有匹配的数据行" : "暂无数据行"}
                  </td>
                </tr>
              ) : (
                filteredBody.map(({ row: r, origIdx }, vi) => (
                  <tr key={origIdx} data-row-r={vi} className={isRowSelected(vi) ? "row-selected" : ""}>
                    <td
                      className="csv-rowno"
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        e.preventDefault();
                        if (e.shiftKey && anchor) {
                          setRange({ r1: anchor.r, c1: 0, r2: vi, c2: colCount - 1 });
                        } else {
                          dragModeRef.current = "row";
                          dragAnchorRef.current = { r: vi, c: 0 };
                          setRange({ r1: vi, c1: 0, r2: vi, c2: colCount - 1 });
                          setAnchor({ r: vi, c: 0 });
                        }
                        rootRef.current?.focus();
                      }}
                      onPointerEnter={() => {
                        if (dragModeRef.current !== "row" || !dragAnchorRef.current) return;
                        setRange({
                          r1: dragAnchorRef.current.r,
                          c1: 0,
                          r2: vi,
                          c2: colCount - 1,
                        });
                      }}
                      onContextMenu={(e) => openCellContextMenu(e, vi, -1)}
                    >
                      {origIdx + 1}
                    </td>
                    {Array.from({ length: colCount }, (_, c) => {
                      const isEditingCell = editing?.r === origIdx && editing.c === c;
                      const selected =
                        !!norm && vi >= norm.r1 && vi <= norm.r2 && c >= norm.c1 && c <= norm.c2;
                      const isAnchor = !!anchor && anchor.r === vi && anchor.c === c;
                      const cellClasses = [
                        selected ? "cell-selected" : "",
                        selected && vi === norm.r1 ? "sel-top" : "",
                        selected && vi === norm.r2 ? "sel-bottom" : "",
                        selected && c === norm.c1 ? "sel-left" : "",
                        selected && c === norm.c2 ? "sel-right" : "",
                        selected && isAnchor ? "cell-anchor" : "",
                      ]
                        .filter(Boolean)
                        .join(" ");

                      return (
                        <td
                          key={c}
                          data-cell-r={vi}
                          data-cell-c={c}
                          className={cellClasses}
                          style={
                            colWidths[c]
                              ? { width: colWidths[c], minWidth: colWidths[c], maxWidth: colWidths[c] }
                              : undefined
                          }
                          onPointerDown={(e) => {
                            if (e.button !== 0 || isEditingCell) return;
                            if (editing) commitEdit();
                            if (e.shiftKey && anchor) {
                              setRange({ r1: anchor.r, c1: anchor.c, r2: vi, c2: c });
                            } else {
                              dragModeRef.current = "cell";
                              dragAnchorRef.current = { r: vi, c };
                              setRange({ r1: vi, c1: c, r2: vi, c2: c });
                              setAnchor({ r: vi, c });
                            }
                            rootRef.current?.focus();
                          }}
                          onPointerEnter={() => {
                            if (dragModeRef.current !== "cell" || !dragAnchorRef.current) return;
                            setRange({
                              r1: dragAnchorRef.current.r,
                              c1: dragAnchorRef.current.c,
                              r2: vi,
                              c2: c,
                            });
                          }}
                          onDoubleClick={() => startEdit(origIdx, c, vi)}
                          onContextMenu={(e) => openCellContextMenu(e, vi, c)}
                        >
                          <div className="csv-cell-text">{r[c] || "\u00A0"}</div>
                          {isEditingCell && (
                            <textarea
                              className="csv-cell-input csv-cell-textarea"
                              autoFocus
                              onFocus={(e) => {
                                const len = e.currentTarget.value.length;
                                e.currentTarget.setSelectionRange(len, len);
                              }}
                              value={editDraft}
                              onChange={(e) => setEditDraft(e.target.value)}
                              onBlur={() => commitEdit()}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && !e.shiftKey && !e.altKey) {
                                  e.preventDefault();
                                  commitEdit("down");
                                } else if (e.key === "Tab") {
                                  e.preventDefault();
                                  commitEdit(e.shiftKey ? "prev" : "next");
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  setEditing(null);
                                  rootRef.current?.focus();
                                }
                              }}
                            />
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={buildContextMenuItems()}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </div>
  );
}
