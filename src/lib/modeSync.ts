import type { EditorView } from "@codemirror/view";
import { revealFoldedElement } from "./markdown";

export interface ModeSyncAnchor {
  docId: string;
  /** 1-based 源码行号（支持小数，用于多行段落/代码块/块间插值） */
  line: number;
  /** 目标行在视口内距离滚动容器顶部的像素偏移 */
  viewportOffset: number;
  /** 是否处于文档最顶部 */
  atTop?: boolean;
}

const CONTAINER_TAGS = new Set([
  "UL",
  "OL",
  "BLOCKQUOTE",
  "TABLE",
  "THEAD",
  "TBODY",
  "TFOOT",
  "SECTION",
]);

interface BlockInfo {
  el: HTMLElement;
  top: number;
  bottom: number;
  start: number;
  end: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function isBlockVisible(el: HTMLElement): boolean {
  if (el.classList.contains("md-fold-hidden")) return false;
  if (el.getClientRects().length === 0) return false;
  const r = el.getBoundingClientRect();
  return r.height > 0 && r.width > 0;
}

/** 纯布局容器（ul/ol/blockquote/table 等）若包含可见子块，跳过容器本身以免遮盖更精确的子块 */
function isSkippableContainer(el: HTMLElement, requireVisibleChild: boolean): boolean {
  if (!CONTAINER_TAGS.has(el.tagName)) return false;
  const children = el.querySelectorAll<HTMLElement>("[data-line]");
  if (children.length === 0) return false;
  if (!requireVisibleChild) return true;
  for (const child of children) {
    if (isBlockVisible(child)) return true;
  }
  return false;
}

/** 列表项含嵌套子列表/引用/代码块时，将列表项自身有效高度截断到首个可见子块顶部 */
function getEffectiveBounds(el: HTMLElement, rect: DOMRect, start: number, end: number): BlockInfo {
  let bottom = rect.bottom;
  let effEnd = end;
  if (el.tagName === "LI") {
    for (const child of Array.from(el.children)) {
      const c = child as HTMLElement;
      if (!c.dataset.line || !isBlockVisible(c)) continue;
      const cr = c.getBoundingClientRect();
      if (cr.top > rect.top + 2 && cr.top < bottom) {
        bottom = cr.top;
        const cStart = Number(c.dataset.line) || 0;
        if (cStart > start) effEnd = Math.min(effEnd, cStart - 1);
      }
    }
  }
  return { el, top: rect.top, bottom, start, end: Math.max(start, effEnd) };
}

function probeOffsetFor(height: number): number {
  return Math.min(64, Math.max(28, height * 0.12));
}

/** 预览模式 → 捕获当前视口（或可见选区）对应的源码行锚点 */
export function capturePreviewAnchor(
  scrollEl: HTMLElement,
  host: HTMLElement,
  docId: string
): ModeSyncAnchor {
  if (scrollEl.scrollTop <= 4) {
    return { docId, line: 1, viewportOffset: 32, atTop: true };
  }

  const scrollRect = scrollEl.getBoundingClientRect();
  const maxOffset = Math.max(16, scrollRect.height - 24);

  // 1. 若用户在当前视口内有可见文本选区，优先以选区位置为锚点，进入编辑后光标直接落在该行
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.rangeCount > 0 && sel.anchorNode && host.contains(sel.anchorNode)) {
    const range = sel.getRangeAt(0);
    const selRect = range.getBoundingClientRect();
    if (selRect.height > 0 && selRect.top >= scrollRect.top + 4 && selRect.top <= scrollRect.bottom - 8) {
      const anchorEl =
        sel.anchorNode.nodeType === 1
          ? (sel.anchorNode as HTMLElement)
          : sel.anchorNode.parentElement;
      const blockEl = anchorEl?.closest<HTMLElement>("[data-line]");
      if (blockEl && host.contains(blockEl) && isBlockVisible(blockEl)) {
        const start = Number(blockEl.dataset.line) || 0;
        if (start > 0) {
          const end = Math.max(start, Number(blockEl.dataset.lineEnd) || start);
          const info = getEffectiveBounds(blockEl, blockEl.getBoundingClientRect(), start, end);
          const height = info.bottom - info.top;
          const line =
            info.end > info.start && height > 4
              ? info.start + clamp((selRect.top - info.top) / height, 0, 1) * (info.end - info.start)
              : info.start;
          return {
            docId,
            line,
            viewportOffset: clamp(selRect.top - scrollRect.top, 16, maxOffset),
          };
        }
      }
    }
  }

  // 2. 以视口上方阅读基准线探测当前可见块
  const probeY = scrollRect.top + probeOffsetFor(scrollRect.height);
  const all = host.querySelectorAll<HTMLElement>("[data-line]");

  let covering: BlockInfo | null = null;
  let lastAbove: BlockInfo | null = null;
  let firstBelow: BlockInfo | null = null;

  for (const el of all) {
    if (!isBlockVisible(el) || isSkippableContainer(el, true)) continue;
    const start = Number(el.dataset.line) || 0;
    if (start <= 0) continue;
    const end = Math.max(start, Number(el.dataset.lineEnd) || start);
    const info = getEffectiveBounds(el, el.getBoundingClientRect(), start, end);

    if (info.top <= probeY && info.bottom >= probeY) {
      // querySelectorAll 按文档先序遍历，后覆盖前自动取最深层子块
      covering = info;
    } else if (info.bottom < probeY) {
      if (
        !lastAbove ||
        info.bottom > lastAbove.bottom ||
        (info.bottom === lastAbove.bottom && info.start >= lastAbove.start)
      ) {
        lastAbove = info;
      }
    } else if (info.top > probeY) {
      if (
        !firstBelow ||
        info.top < firstBelow.top ||
        (info.top === firstBelow.top && info.start >= firstBelow.start)
      ) {
        firstBelow = info;
      }
    }
  }

  if (covering) {
    const height = covering.bottom - covering.top;
    if (covering.end > covering.start && height > 4) {
      const frac = clamp((probeY - covering.top) / height, 0, 1);
      return {
        docId,
        line: covering.start + frac * (covering.end - covering.start),
        viewportOffset: probeY - scrollRect.top,
      };
    }
    return {
      docId,
      line: covering.start,
      viewportOffset: clamp(covering.top - scrollRect.top, 0, maxOffset),
    };
  }

  // probeY 落在块间留白处：若下方块仍在视口内，直接锚定到该块并保留其精确像素高度
  if (firstBelow && firstBelow.top < scrollRect.bottom - 16) {
    return {
      docId,
      line: firstBelow.start,
      viewportOffset: clamp(firstBelow.top - scrollRect.top, 0, maxOffset),
    };
  }

  if (lastAbove) {
    return {
      docId,
      line: lastAbove.end,
      viewportOffset: clamp(lastAbove.bottom - scrollRect.top, 16, maxOffset),
    };
  }

  return { docId, line: 1, viewportOffset: 32, atTop: true };
}

/** 编辑模式 → 捕获当前视口（或可见光标）对应的源码行锚点 */
export function captureEditorAnchor(view: EditorView, docId: string): ModeSyncAnchor {
  if (view.scrollDOM.scrollTop <= 4) {
    return { docId, line: 1, viewportOffset: 32, atTop: true };
  }

  const scrollRect = view.scrollDOM.getBoundingClientRect();
  const maxOffset = Math.max(16, scrollRect.height - 24);

  // 1. 若光标就在当前视口内，锚定光标行及其精确视口纵坐标（实现往返切换零漂移 + 编辑位直达）
  const head = view.state.selection.main.head;
  const headCoords = view.coordsAtPos(head);
  if (headCoords && headCoords.top >= scrollRect.top + 8 && headCoords.bottom <= scrollRect.bottom - 8) {
    const lineObj = view.state.doc.lineAt(head);
    const lineBlock = view.lineBlockAt(lineObj.from);
    const blockTopOffset = view.documentTop + lineBlock.top - scrollRect.top;
    const headOffset = headCoords.top - scrollRect.top;
    const frac =
      lineBlock.height > 28
        ? clamp((headOffset - blockTopOffset) / lineBlock.height, 0, 0.99)
        : 0;
    return {
      docId,
      line: lineObj.number + frac,
      viewportOffset: clamp(headOffset, 0, maxOffset),
    };
  }

  // 2. 光标不在视口内（用户仅滚轮浏览）：以视口上方基准线对应的文档行作为锚点
  const probeY = scrollRect.top + probeOffsetFor(scrollRect.height);
  const heightInDoc = Math.max(0, probeY - view.documentTop);
  const block = view.lineBlockAtHeight(heightInDoc);
  const lineObj = view.state.doc.lineAt(block.from);
  const blockTopOffset = view.documentTop + block.top - scrollRect.top;
  if (block.height > 28 && probeY > scrollRect.top + blockTopOffset) {
    const frac = clamp((probeY - (scrollRect.top + blockTopOffset)) / block.height, 0, 0.99);
    return {
      docId,
      line: lineObj.number + frac,
      viewportOffset: probeY - scrollRect.top,
    };
  }
  return {
    docId,
    line: lineObj.number,
    viewportOffset: clamp(blockTopOffset, 0, maxOffset),
  };
}

/** 将锚点应用到 Markdown 预览区，支持展开折叠、块内插值与块间空行插值 */
export function applyAnchorToPreview(
  scrollEl: HTMLElement,
  host: HTMLElement,
  anchor: ModeSyncAnchor
): boolean {
  if (anchor.atTop || anchor.line <= 1) {
    scrollEl.scrollTop = 0;
    return true;
  }

  const all = host.querySelectorAll<HTMLElement>("[data-line]");
  let exact: { el: HTMLElement; start: number; end: number } | null = null;
  let before: { el: HTMLElement; start: number; end: number } | null = null;
  let after: { el: HTMLElement; start: number; end: number } | null = null;

  for (const el of all) {
    if (isSkippableContainer(el, false)) continue;
    const start = Number(el.dataset.line) || 0;
    if (start <= 0) continue;
    const end = Math.max(start, Number(el.dataset.lineEnd) || start);

    if (start <= anchor.line && anchor.line <= end) {
      exact = { el, start, end };
    }
    if (start <= anchor.line) {
      if (!before || start >= before.start) {
        before = { el, start, end };
      }
    } else if (!after || start < after.start) {
      after = { el, start, end };
    }
  }

  if (exact) {
    revealFoldedElement(host, exact.el);
  } else {
    if (before) revealFoldedElement(host, before.el);
    if (after) revealFoldedElement(host, after.el);
  }

  const scrollRect = scrollEl.getBoundingClientRect();
  let targetY: number | null = null;

  if (exact && isBlockVisible(exact.el)) {
    const info = getEffectiveBounds(
      exact.el,
      exact.el.getBoundingClientRect(),
      exact.start,
      exact.end
    );
    const height = info.bottom - info.top;
    if (info.end > info.start && height > 4) {
      const frac = clamp((anchor.line - info.start) / (info.end - info.start), 0, 1);
      targetY = info.top + frac * height;
    } else {
      targetY = info.top;
    }
  } else {
    const beforeInfo =
      before && isBlockVisible(before.el)
        ? getEffectiveBounds(before.el, before.el.getBoundingClientRect(), before.start, before.end)
        : null;
    const afterInfo =
      after && isBlockVisible(after.el)
        ? getEffectiveBounds(after.el, after.el.getBoundingClientRect(), after.start, after.end)
        : null;

    if (beforeInfo && afterInfo) {
      const span = Math.max(1, afterInfo.start - beforeInfo.end);
      const frac = clamp((anchor.line - beforeInfo.end) / span, 0, 1);
      targetY = beforeInfo.bottom + frac * (afterInfo.top - beforeInfo.bottom);
    } else if (beforeInfo) {
      targetY = beforeInfo.bottom;
    } else if (afterInfo) {
      targetY = afterInfo.top;
    }
  }

  if (targetY === null) return false;
  const delta = targetY - (scrollRect.top + anchor.viewportOffset);
  scrollEl.scrollTop = Math.max(0, scrollEl.scrollTop + delta);
  return true;
}

/** 将锚点应用到 CodeMirror 编辑器：先粗定位触发真实行高测量，再连续两帧像素级收敛 */
export function applyAnchorToEditor(
  view: EditorView,
  anchor: ModeSyncAnchor,
  focusEditor: boolean,
  onConsumed?: () => void
): () => void {
  const doc = view.state.doc;
  const baseLineNo = clamp(Math.floor(anchor.line), 1, doc.lines);
  const cursorLineNo = clamp(Math.round(anchor.line), 1, doc.lines);
  const frac = clamp(anchor.line - Math.floor(anchor.line), 0, 0.99);
  const baseLine = doc.line(baseLineNo);
  const cursorLine = doc.line(cursorLineNo);

  // 先落光标但不触发 scrollIntoView，避免浏览器自动滚动破坏视口对齐
  view.dispatch({
    selection: { anchor: cursorLine.from },
  });

  if (anchor.atTop || anchor.line <= 1) {
    view.scrollDOM.scrollTop = 0;
    if (focusEditor) view.contentDOM.focus({ preventScroll: true });
    let raf = requestAnimationFrame(() => {
      raf = 0;
      onConsumed?.();
    });
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }

  let cancelled = false;
  let userInteracted = false;
  let raf1 = 0;
  let raf2 = 0;
  let raf3 = 0;

  const markInteracted = () => {
    userInteracted = true;
  };
  view.scrollDOM.addEventListener("wheel", markInteracted, { passive: true, once: true });
  view.scrollDOM.addEventListener("pointerdown", markInteracted, { passive: true, once: true });
  view.scrollDOM.addEventListener("touchstart", markInteracted, { passive: true, once: true });

  const alignOnce = (useDomCoords: boolean) => {
    if (cancelled || userInteracted) return;
    const scrollRect = view.scrollDOM.getBoundingClientRect();
    const block = view.lineBlockAt(baseLine.from);
    if (useDomCoords) {
      const coords = view.coordsAtPos(baseLine.from);
      if (coords) {
        const currentY = coords.top + frac * block.height;
        const delta = currentY - (scrollRect.top + anchor.viewportOffset);
        if (Math.abs(delta) > 1) {
          view.scrollDOM.scrollTop = Math.max(0, view.scrollDOM.scrollTop + delta);
        }
        return;
      }
    }
    const padTop = view.documentTop - scrollRect.top + view.scrollDOM.scrollTop;
    const desired = Math.max(0, padTop + block.top + frac * block.height - anchor.viewportOffset);
    view.scrollDOM.scrollTop = desired;
    view.requestMeasure();
  };

  alignOnce(false);
  if (focusEditor) view.contentDOM.focus({ preventScroll: true });

  raf1 = requestAnimationFrame(() => {
    if (cancelled) return;
    // 在首帧真正存活后才消费锚点，兼容 React StrictMode 开发态双挂载
    onConsumed?.();
    alignOnce(false);
    if (focusEditor) view.contentDOM.focus({ preventScroll: true });
    raf2 = requestAnimationFrame(() => {
      alignOnce(true);
      raf3 = requestAnimationFrame(() => {
        alignOnce(true);
      });
    });
  });

  return () => {
    cancelled = true;
    if (raf1) cancelAnimationFrame(raf1);
    if (raf2) cancelAnimationFrame(raf2);
    if (raf3) cancelAnimationFrame(raf3);
    view.scrollDOM.removeEventListener("wheel", markInteracted);
    view.scrollDOM.removeEventListener("pointerdown", markInteracted);
    view.scrollDOM.removeEventListener("touchstart", markInteracted);
  };
}
