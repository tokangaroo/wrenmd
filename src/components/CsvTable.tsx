import { useEffect, useMemo, useRef, useState } from "react";
import { IconCopy, IconPlus, IconSearch, IconTrash, IconX } from "@tabler/icons-react";
import Segmented from "./Segmented";
import { tipProps } from "../lib/tooltip";

/** 表格最大渲染行数：超出只渲染前 N 行（复制仍然作用于全部行） */
const MAX_RENDER_ROWS = 5000;

interface CellPos {
  r: number; // -1 表示表头，0..body.length-1 表示数据行（原始索引）
  c: number;
}

interface CellRange {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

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

/** CSV/TSV 表格视图：支持单元格/行列/全表选区、Ctrl+C 复制、搜索过滤与可视化编辑 */
export default function CsvTable({
  rows,
  editable = false,
  editViewMode = "table",
  onEditViewModeChange,
  onChangeRows,
  onCopy,
}: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [range, setRange] = useState<CellRange | null>(null);
  const [anchor, setAnchor] = useState<CellPos | null>(null);
  const [editing, setEditing] = useState<CellPos | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const draggingRef = useRef(false);

  const colCount = useMemo(
    () => Math.max(1, rows.reduce((m, r) => Math.max(m, r.length), 0)),
    [rows]
  );
  const header = rows[0] ?? [];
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
    return list;
  }, [body, query]);

  const truncated = body.length - Math.min(body.length, MAX_RENDER_ROWS);

  useEffect(() => {
    const stopDrag = () => {
      draggingRef.current = false;
    };
    window.addEventListener("pointerup", stopDrag);
    return () => window.removeEventListener("pointerup", stopDrag);
  }, []);

  const norm = useMemo(() => (range ? normalizeRange(range) : null), [range]);

  const selectionSummary = useMemo(() => {
    if (!norm) return null;
    const rowCount = norm.r2 - norm.r1 + 1;
    const cols = norm.c2 - norm.c1 + 1;
    if (rowCount === 1 && cols === 1) return "1 格";
    if (cols === colCount && rowCount === filteredBody.length) return "全表";
    if (cols === colCount) return `${rowCount} 行`;
    if (rowCount === filteredBody.length) return `${cols} 列`;
    return `${rowCount}×${cols}`;
  }, [norm, colCount, filteredBody.length]);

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

  const startEdit = (r: number, c: number) => {
    if (!editable) return;
    const val = r === -1 ? (header[c] ?? "") : (body[r]?.[c] ?? "");
    setEditing({ r, c });
    setEditDraft(val);
  };

  const commitEdit = (nextMove?: "down" | "next" | "prev") => {
    if (!editing || !onChangeRows) {
      setEditing(null);
      return;
    }
    const targetRow = editing.r === -1 ? 0 : editing.r + 1;
    const nextRows = rows.map((r) => [...r]);
    while (nextRows.length <= targetRow) nextRows.push([]);
    while (nextRows[targetRow].length < colCount) nextRows[targetRow].push("");
    nextRows[targetRow][editing.c] = editDraft;
    onChangeRows(nextRows);

    if (nextMove === "down") {
      const nextOrig = editing.r + 1;
      if (nextOrig < body.length) {
        startEdit(nextOrig, editing.c);
        return;
      }
    } else if (nextMove === "next") {
      const nextC = editing.c + 1;
      if (nextC < colCount) {
        startEdit(editing.r, nextC);
        return;
      }
      if (editing.r + 1 < body.length) {
        startEdit(editing.r + 1, 0);
        return;
      }
    } else if (nextMove === "prev") {
      const prevC = editing.c - 1;
      if (prevC >= 0) {
        startEdit(editing.r, prevC);
        return;
      }
      if (editing.r > 0) {
        startEdit(editing.r - 1, colCount - 1);
        return;
      }
    }
    setEditing(null);
  };

  const addRow = () => {
    if (!onChangeRows) return;
    const nextRows = [...rows.map((r) => [...r]), Array.from({ length: colCount }, () => "")];
    onChangeRows(nextRows);
  };

  const addColumn = () => {
    if (!onChangeRows) return;
    const nextRows = rows.map((r, idx) => {
      const copy = [...r];
      while (copy.length < colCount) copy.push("");
      copy.push(idx === 0 ? `列 ${colCount + 1}` : "");
      return copy;
    });
    onChangeRows(nextRows);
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
    onChangeRows(nextRows);
    setRange(null);
    setAnchor(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (editing) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c" && norm) {
      e.preventDefault();
      copySelection();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a" && filteredBody.length > 0) {
      e.preventDefault();
      setRange({ r1: 0, c1: 0, r2: filteredBody.length - 1, c2: colCount - 1 });
      setAnchor({ r: 0, c: 0 });
    } else if (e.key === "Escape") {
      setRange(null);
      setAnchor(null);
    } else if (editable && e.key === "Enter" && norm) {
      const item = filteredBody[norm.r1];
      if (item) {
        e.preventDefault();
        startEdit(item.origIdx, norm.c1);
      }
    }
  };

  const isCellSelected = (vi: number, c: number) =>
    !!norm && vi >= norm.r1 && vi <= norm.r2 && c >= norm.c1 && c <= norm.c2;

  const isRowSelected = (vi: number) => !!norm && vi >= norm.r1 && vi <= norm.r2;

  return (
    <div
      ref={rootRef}
      className="csv-view"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      <div className="csv-toolbar">
        <div className="csv-meta">
          <span className="csv-info">
            {body.length} 行 · {colCount} 列
            {truncated > 0 ? ` · 仅渲染前 ${MAX_RENDER_ROWS} 行` : ""}
          </span>
          {selectionSummary && <span className="csv-selection-pill">已选 {selectionSummary}</span>}
        </div>
        <div className="csv-actions">
          <div className="csv-search">
            <IconSearch size={13} className="csv-search-icon" />
            <input
              type="text"
              placeholder="筛选行…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setRange(null);
              }}
            />
            {query && (
              <button
                type="button"
                className="csv-search-clear"
                aria-label="清空筛选"
                onClick={() => {
                  setQuery("");
                  setRange(null);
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
        <div className="csv-scroll">
          <table className="csv-table">
            <thead>
              <tr>
                <th
                  className="csv-rowno csv-corner"
                  {...tipProps("点击全选")}
                  onClick={() => {
                    if (filteredBody.length === 0) return;
                    setRange({ r1: 0, c1: 0, r2: filteredBody.length - 1, c2: colCount - 1 });
                    setAnchor({ r: 0, c: 0 });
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
                      className={colSelected ? "col-selected" : ""}
                      onClick={(e) => {
                        if (isEditingHeader || filteredBody.length === 0) return;
                        if (e.shiftKey && anchor) {
                          setRange({ r1: 0, c1: anchor.c, r2: filteredBody.length - 1, c2: c });
                        } else {
                          setRange({ r1: 0, c1: c, r2: filteredBody.length - 1, c2: c });
                          setAnchor({ r: 0, c });
                        }
                        rootRef.current?.focus();
                      }}
                      onDoubleClick={() => startEdit(-1, c)}
                    >
                      {isEditingHeader ? (
                        <input
                          className="csv-cell-input"
                          autoFocus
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
                            }
                          }}
                        />
                      ) : (
                        header[c] ?? ""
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
                  <tr key={origIdx} className={isRowSelected(vi) ? "row-selected" : ""}>
                    <td
                      className="csv-rowno"
                      onClick={(e) => {
                        if (e.shiftKey && anchor) {
                          setRange({ r1: anchor.r, c1: 0, r2: vi, c2: colCount - 1 });
                        } else {
                          setRange({ r1: vi, c1: 0, r2: vi, c2: colCount - 1 });
                          setAnchor({ r: vi, c: 0 });
                        }
                        rootRef.current?.focus();
                      }}
                    >
                      {origIdx + 1}
                    </td>
                    {Array.from({ length: colCount }, (_, c) => {
                      const isEditingCell = editing?.r === origIdx && editing.c === c;
                      const selected = isCellSelected(vi, c);
                      return (
                        <td
                          key={c}
                          className={selected ? "cell-selected" : ""}
                          onPointerDown={(e) => {
                            if (e.button !== 0 || isEditingCell) return;
                            if (e.shiftKey && anchor) {
                              setRange({ r1: anchor.r, c1: anchor.c, r2: vi, c2: c });
                            } else {
                              draggingRef.current = true;
                              setRange({ r1: vi, c1: c, r2: vi, c2: c });
                              setAnchor({ r: vi, c });
                            }
                            rootRef.current?.focus();
                          }}
                          onPointerEnter={() => {
                            if (!draggingRef.current || !anchor) return;
                            setRange({ r1: anchor.r, c1: anchor.c, r2: vi, c2: c });
                          }}
                          onDoubleClick={() => startEdit(origIdx, c)}
                        >
                          {isEditingCell ? (
                            <input
                              className="csv-cell-input"
                              autoFocus
                              value={editDraft}
                              onChange={(e) => setEditDraft(e.target.value)}
                              onBlur={() => commitEdit()}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  commitEdit("down");
                                } else if (e.key === "Tab") {
                                  e.preventDefault();
                                  commitEdit(e.shiftKey ? "prev" : "next");
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  setEditing(null);
                                }
                              }}
                            />
                          ) : (
                            r[c] ?? ""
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
    </div>
  );
}
