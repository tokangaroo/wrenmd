import { useEffect, useRef } from "react";
import {
  EditorView,
  Decoration,
  ViewPlugin,
  gutter,
  GutterMarker,
  keymap,
  lineNumbers,
  drawSelection,
  highlightActiveLine,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import {
  EditorSelection,
  EditorState,
  Compartment,
  Prec,
  RangeSet,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Extension,
  type Text,
} from "@codemirror/state";
import { search } from "@codemirror/search";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
  syntaxTree,
  HighlightStyle,
} from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { resolveLanguageExtension } from "../lib/editorLanguages";
import { findDeclaration, wordAt } from "../lib/gotoSymbol";

/* 编辑器主题：全部引用编辑器语义层 --ed-*，浅深与配色主题自动切换。 */
const editorTheme = EditorView.theme({
  "&": { backgroundColor: "var(--ed-bg)", color: "var(--ed-fg)" },
  ".cm-content": { caretColor: "var(--ed-cursor)" },
  ".cm-gutters": { backgroundColor: "transparent", color: "var(--ed-gutter-fg)", border: "none" },
  ".cm-activeLine": { backgroundColor: "var(--ed-active-line-bg)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--ed-gutter-active-fg)" },
});

/* 语法高亮：Markdown 语义引用 --md-* / --ed-*，代码语法引用 --hlj-* */
const appHighlightStyle = HighlightStyle.define([
  { tag: tags.heading1, fontWeight: "700", color: "var(--md-h1)" },
  { tag: tags.heading2, fontWeight: "700", color: "var(--md-h2)" },
  { tag: tags.heading3, fontWeight: "700", color: "var(--md-h3)" },
  { tag: tags.heading4, fontWeight: "700", color: "var(--md-h4)" },
  { tag: tags.heading5, fontWeight: "700", color: "var(--md-h5)" },
  { tag: tags.heading6, fontWeight: "700", color: "var(--md-h6)" },
  { tag: tags.heading, fontWeight: "700" },
  { tag: tags.strong, fontWeight: "700", color: "var(--md-bold)" },
  { tag: tags.emphasis, fontStyle: "italic", color: "var(--md-italic)" },
  { tag: tags.strikethrough, textDecoration: "line-through", color: "var(--md-del)" },
  { tag: tags.link, color: "var(--md-link)" },
  { tag: tags.url, color: "var(--md-link)" },
  { tag: tags.quote, color: "var(--md-quote-fg)" },
  { tag: tags.contentSeparator, color: "var(--md-hr)" },
  { tag: tags.processingInstruction, color: "var(--ed-syntax-marker)" },
  { tag: tags.meta, color: "var(--ed-syntax-marker)" },
  { tag: tags.keyword, color: "var(--hlj-keyword)" },
  { tag: tags.self, color: "var(--hlj-keyword)" },
  { tag: tags.tagName, color: "var(--hlj-keyword)" },
  { tag: tags.operator, color: "var(--hlj-keyword)" },
  { tag: tags.string, color: "var(--hlj-string)" },
  { tag: tags.regexp, color: "var(--hlj-string)" },
  { tag: tags.special(tags.string), color: "var(--hlj-string)" },
  { tag: tags.escape, color: "var(--hlj-meta)" },
  { tag: tags.number, color: "var(--hlj-number)" },
  { tag: tags.bool, color: "var(--hlj-number)" },
  { tag: tags.null, color: "var(--hlj-number)" },
  { tag: tags.comment, color: "var(--hlj-comment)", fontStyle: "italic" },
  { tag: tags.typeName, color: "var(--hlj-type)" },
  { tag: tags.className, color: "var(--hlj-type)" },
  { tag: tags.namespace, color: "var(--hlj-type)" },
  { tag: tags.attributeName, color: "var(--hlj-attr)" },
  { tag: tags.propertyName, color: "var(--hlj-attr)" },
  { tag: tags.macroName, color: "var(--hlj-title)" },
  { tag: tags.function(tags.variableName), color: "var(--hlj-title)" },
  { tag: tags.definition(tags.variableName), color: "var(--hlj-title)" },
  { tag: tags.standard(tags.variableName), color: "var(--hlj-builtin)" },
]);

function buildMarkdownCodeDecorations(view: EditorView): DecorationSet {
  const doc = view.state.doc;
  const items: Array<{ from: number; to: number; deco: Decoration }> = [];
  const seenLines = new Set<number>();
  const seenListLines = new Set<number>();
  const seenInline = new Set<string>();

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from,
      to,
      enter(node) {
        if (node.name === "FencedCode") {
          const startLine = doc.lineAt(node.from).number;
          const endLine = doc.lineAt(Math.max(node.from, node.to - 1)).number;
          for (let ln = startLine; ln <= endLine; ln++) {
            if (seenLines.has(ln)) continue;
            seenLines.add(ln);
            const line = doc.line(ln);
            const cls = [
              "cm-md-codeblock",
              ln === startLine ? "cm-md-codeblock-start" : "",
              ln === endLine ? "cm-md-codeblock-end" : "",
            ]
              .filter(Boolean)
              .join(" ");
            items.push({ from: line.from, to: line.from, deco: Decoration.line({ class: cls }) });
          }
          return false;
        }
        if (node.name === "ListItem") {
          const line = doc.lineAt(node.from);
          if (!seenListLines.has(line.number)) {
            seenListLines.add(line.number);
            items.push({
              from: line.from,
              to: line.from,
              deco: Decoration.line({ class: "cm-md-list-item" }),
            });
          }
        }
        if (node.name === "InlineCode") {
          if (node.to > node.from) {
            const key = `${node.from}:${node.to}`;
            if (!seenInline.has(key)) {
              seenInline.add(key);
              items.push({
                from: node.from,
                to: node.to,
                deco: Decoration.mark({ class: "cm-md-inline-code" }),
              });
            }
          }
          return false;
        }
      },
    });
  }

  items.sort((a, b) => a.from - b.from || a.deco.startSide - b.deco.startSide || a.to - b.to);
  const builder = new RangeSetBuilder<Decoration>();
  for (const item of items) {
    builder.add(item.from, item.to, item.deco);
  }
  return builder.finish();
}

const markdownCodePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildMarkdownCodeDecorations(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.decorations = buildMarkdownCodeDecorations(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations }
);

function measureLeadingCols(text: string, tabSize: number): { cols: number; blank: boolean; hasTab: boolean } {
  let cols = 0;
  let hasTab = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === " ") {
      cols += 1;
    } else if (ch === "\t") {
      hasTab = true;
      cols += tabSize - (cols % tabSize);
    } else {
      return { cols, blank: false, hasTab };
    }
  }
  return { cols, blank: true, hasTab };
}

function detectIndentStep(doc: Text, tabSize: number): number {
  // 若文档中存在 2 空格缩进（如常见 Markdown 列表），优先按 2 列对齐，否则按 tabSize
  const sampleEnd = Math.min(doc.lines, 200);
  for (let ln = 1; ln <= sampleEnd; ln++) {
    const m = measureLeadingCols(doc.line(ln).text, tabSize);
    if (!m.blank && !m.hasTab && m.cols % 4 === 2) {
      return 2;
    }
  }
  return tabSize;
}

function buildIndentGuideDecorations(view: EditorView, tabSize: number, step: number): DecorationSet {
  const doc = view.state.doc;
  const builder = new RangeSetBuilder<Decoration>();
  const seen = new Set<number>();

  for (const { from, to } of view.visibleRanges) {
    const startLn = doc.lineAt(from).number;
    const endLn = doc.lineAt(to).number;

    const lineInfos: { ln: number; from: number; cols: number; blank: boolean }[] = [];
    for (let ln = startLn; ln <= endLn; ln++) {
      if (seen.has(ln)) continue;
      seen.add(ln);
      const line = doc.line(ln);
      const m = measureLeadingCols(line.text, tabSize);
      lineInfos.push({ ln, from: line.from, cols: m.cols, blank: m.blank });
    }

    // 向上/向下在视口外探查最近非空行，避免视口首尾的空行参考线断裂
    let prevCols = 0;
    for (let ln = startLn - 1, scanned = 0; ln >= 1 && scanned < 50; ln--, scanned++) {
      const m = measureLeadingCols(doc.line(ln).text, tabSize);
      if (!m.blank) {
        prevCols = m.cols;
        break;
      }
    }
    let nextCols = 0;
    for (let ln = endLn + 1, scanned = 0; ln <= doc.lines && scanned < 50; ln++, scanned++) {
      const m = measureLeadingCols(doc.line(ln).text, tabSize);
      if (!m.blank) {
        nextCols = m.cols;
        break;
      }
    }

    // 空行继承前后非空行的最小缩进层级，使参考线在空行处不断裂
    const nextColsArr = new Array<number>(lineInfos.length).fill(0);
    for (let i = lineInfos.length - 1; i >= 0; i--) {
      if (!lineInfos[i].blank) nextCols = lineInfos[i].cols;
      nextColsArr[i] = nextCols;
    }

    for (let i = 0; i < lineInfos.length; i++) {
      const info = lineInfos[i];
      const effectiveCols = info.blank ? Math.min(prevCols, nextColsArr[i]) : info.cols;
      if (!info.blank) prevCols = info.cols;

      const levels = Math.min(12, Math.floor(effectiveCols / step));
      if (levels <= 0) continue;

      const images: string[] = [];
      const positions: string[] = [];
      for (let k = 0; k < levels; k++) {
        images.push("linear-gradient(var(--ui-border), var(--ui-border))");
        positions.push(`calc(var(--cm-line-pad, 6px) + ${k * step + 0.5}ch) 0`);
      }
      const style = `background-image:${images.join(",")};background-position:${positions.join(",")};background-size:1px 100%;background-repeat:no-repeat;`;
      builder.add(info.from, info.from, Decoration.line({ attributes: { style } }));
    }
  }

  return builder.finish();
}

function createIndentGuidesPlugin(tabSize: number) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private step: number;
      constructor(view: EditorView) {
        this.step = detectIndentStep(view.state.doc, tabSize);
        this.decorations = buildIndentGuideDecorations(view, tabSize, this.step);
      }
      update(update: ViewUpdate) {
        if (update.docChanged) {
          this.step = detectIndentStep(update.state.doc, tabSize);
          this.decorations = buildIndentGuideDecorations(update.view, tabSize, this.step);
        } else if (update.viewportChanged) {
          this.decorations = buildIndentGuideDecorations(update.view, tabSize, this.step);
        }
      }
    },
    { decorations: (v) => v.decorations }
  );
}

const dynamicGutterPlugin = ViewPlugin.fromClass(
  class {
    private wide = false;
    constructor(view: EditorView) {
      this.sync(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.sync(update.view);
      }
    }
    private sync(view: EditorView) {
      const to = Math.min(view.viewport.to, view.state.doc.length);
      const maxLine = view.state.doc.lineAt(to).number;
      const next = maxLine >= 1000;
      if (next !== this.wide) {
        this.wide = next;
        view.dom.classList.toggle("cm-gutter-4d", next);
      }
    }
  }
);

const syncSavedValueEffect = StateEffect.define<string | null>();

class ChangeMarker extends GutterMarker {
  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-change-mark";
    return el;
  }
}

const changeMarker = new ChangeMarker();

interface SavedSnapshot {
  raw: string;
  lines: string[];
}

/** 对比基准文本与当前文档，返回所有有变更的 1-based 行号（Myers O(ND) diff + 大改动线性频次兜底） */
function computeModifiedLines(savedLines: string[] | null, doc: Text): number[] {
  if (savedLines === null) return [];
  const currCount = doc.lines;
  let p = 0;
  while (p < savedLines.length && p < currCount && savedLines[p] === doc.line(p + 1).text) {
    p++;
  }
  if (p === savedLines.length && p === currCount) return [];

  let s = 0;
  while (
    s < savedLines.length - p &&
    s < currCount - p &&
    savedLines[savedLines.length - 1 - s] === doc.line(currCount - s).text
  ) {
    s++;
  }

  const m = savedLines.length - p - s;
  const n = currCount - p - s;
  if (n === 0) {
    return m > 0 ? [Math.min(p + 1, currCount)] : [];
  }
  if (m === 0) {
    const out: number[] = [];
    for (let j = 0; j < n; j++) out.push(p + 1 + j);
    return out;
  }

  // 一次性提取差异区间的当前行，避免在 diff 循环内反复对 Rope 做 O(log N) 查询
  const currLines: string[] = new Array(n);
  for (let j = 0; j < n; j++) {
    currLines[j] = doc.line(p + 1 + j).text;
  }

  // Myers O(ND) diff：即使在大文件首尾同时改动（跨度上千行），只要实际改动行数 D 较小也只需毫秒内精确完成
  const maxD = Math.min(m + n, 256);
  const off = maxD;
  const v = new Int32Array(2 * maxD + 1);
  const trace: Int32Array[] = [];
  let foundD = -1;

  for (let d = 0; d <= maxD; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[k - 1 + off] < v[k + 1 + off])) {
        x = v[k + 1 + off];
      } else {
        x = v[k - 1 + off] + 1;
      }
      let y = x - k;
      while (x < m && y < n && savedLines[p + x] === currLines[y]) {
        x++;
        y++;
      }
      v[k + off] = x;
      if (x >= m && y >= n) {
        foundD = d;
        break;
      }
    }
    if (foundD >= 0) break;
  }

  if (foundD >= 0) {
    const modified: number[] = [];
    let x = m;
    let y = n;
    for (let d = foundD; d >= 1; d--) {
      const prevV = trace[d];
      const k = x - y;
      const prevK =
        k === -d || (k !== d && prevV[k - 1 + off] < prevV[k + 1 + off]) ? k + 1 : k - 1;
      const prevX = prevV[prevK + off];
      const prevY = prevX - prevK;
      while (x > prevX && y > prevY) {
        x--;
        y--;
      }
      if (y > prevY) {
        modified.push(p + 1 + prevY);
      }
      x = prevX;
      y = prevY;
    }
    modified.reverse();
    return modified;
  }

  // 改动超过 256 行的极端情况：线性频次比对，避免把中间大量未改动行全标黄
  const savedCounts = new Map<string, number>();
  for (let i = 0; i < m; i++) {
    const line = savedLines[p + i];
    savedCounts.set(line, (savedCounts.get(line) ?? 0) + 1);
  }
  const fallback: number[] = [];
  for (let j = 0; j < n; j++) {
    const line = currLines[j];
    const rem = savedCounts.get(line) ?? 0;
    if (rem > 0) {
      savedCounts.set(line, rem - 1);
    } else {
      fallback.push(p + 1 + j);
    }
  }
  return fallback;
}

function buildMarkersFromLines(lines: number[], doc: Text): RangeSet<GutterMarker> {
  if (lines.length === 0) return RangeSet.empty;
  const builder = new RangeSetBuilder<GutterMarker>();
  for (const ln of lines) {
    if (ln >= 1 && ln <= doc.lines) {
      const pos = doc.line(ln).from;
      builder.add(pos, pos, changeMarker);
    }
  }
  return builder.finish();
}

const savedTextField = StateField.define<SavedSnapshot | null>({
  create: () => null,
  update(val, tr) {
    for (const e of tr.effects) {
      if (e.is(syncSavedValueEffect)) {
        if (e.value === null) return null;
        if (val && val.raw === e.value) return val;
        return { raw: e.value, lines: e.value.replace(/\r\n/g, "\n").split("\n") };
      }
    }
    return val;
  },
});

const modifiedLinesField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    const hasSync = tr.effects.some((e) => e.is(syncSavedValueEffect));
    if (!hasSync && !tr.docChanged) return set;
    const saved = tr.state.field(savedTextField);
    if (saved === null) return RangeSet.empty;
    const lines = computeModifiedLines(saved.lines, tr.state.doc);
    return buildMarkersFromLines(lines, tr.state.doc);
  },
});

const changeHistoryGutter = gutter({
  class: "cm-change-gutter",
  markers: (view) => view.state.field(modifiedLinesField),
});

const BRACKET_PAIRS: Record<string, string> = {
  "(": ")",
  "[": "]",
  "{": "}",
  '"': '"',
  "'": "'",
  "`": "`",
};
const BRACKET_CLOSERS = new Set([")", "]", "}", '"', "'", "`"]);
const MD_SYNTAX_CHARS = new Set(["*", "_", "~"]);

function createAutoCloseExtension(brackets: boolean, mdSyntax: boolean): Extension {
  if (!brackets && !mdSyntax) return [];
  return [
    EditorView.inputHandler.of((view, _from, _to, text) => {
      if (view.state.readOnly || text.length !== 1) return false;
      const doc = view.state.doc;

      // 行首输入 `* ` 启动无序列表时，自动去掉先前补全的尾随 `*`
      if (mdSyntax && text === " ") {
        const main = view.state.selection.main;
        if (main.empty && main.from >= 1) {
          const line = doc.lineAt(main.from);
          const beforeInLine = doc.sliceString(line.from, main.from);
          const nextChar = doc.sliceString(main.from, main.from + 1);
          if (/^\s*\*$/.test(beforeInLine) && nextChar === "*") {
            view.dispatch({
              changes: { from: main.from, to: main.from + 1, insert: " " },
              selection: EditorSelection.cursor(main.from + 1),
              userEvent: "input.type",
            });
            return true;
          }
        }
        return false;
      }

      const isBracketOpen = brackets && text in BRACKET_PAIRS;
      const isBracketClose = brackets && BRACKET_CLOSERS.has(text);
      const isMdChar = mdSyntax && MD_SYNTAX_CHARS.has(text);
      if (!isBracketOpen && !isBracketClose && !isMdChar) return false;

      let handled = false;
      const tr = view.state.changeByRange((range) => {
        if (!range.empty) {
          const pair = isMdChar ? text : isBracketOpen ? BRACKET_PAIRS[text] : undefined;
          if (!pair) return { range };
          handled = true;
          return {
            changes: [
              { from: range.from, insert: text },
              { from: range.to, insert: pair },
            ],
            range: EditorSelection.range(range.from + 1, range.to + 1),
          };
        }

        const nextChar = doc.sliceString(range.from, range.from + 1);
        const prevChar = range.from > 0 ? doc.sliceString(range.from - 1, range.from) : "";

        if (isMdChar) {
          // 刚补全成 *|* / _|_ 后继续输入同符号（用于加粗 **|**），扩展为成对双标记
          if (prevChar === text && nextChar === text) {
            handled = true;
            return {
              changes: { from: range.from, insert: text + text },
              range: EditorSelection.cursor(range.from + 1),
            };
          }
          // 光标紧邻右侧结束标记时直接跳过，避免重复插入
          if (nextChar === text && prevChar !== text) {
            handled = true;
            return { range: EditorSelection.cursor(range.from + 1) };
          }
          // 单词内部输入 `_`（如 snake_case）不自动补全
          if (text === "_" && /\w/.test(prevChar)) {
            return { range };
          }
          handled = true;
          return {
            changes: { from: range.from, insert: text + text },
            range: EditorSelection.cursor(range.from + 1),
          };
        }

        // 先判断越过右括号/右引号，再判断成对补全
        if (isBracketClose && nextChar === text) {
          handled = true;
          return { range: EditorSelection.cursor(range.from + 1) };
        }
        if (isBracketOpen) {
          if ((text === '"' || text === "'" || text === "`") && /\w/.test(prevChar)) {
            return { range };
          }
          const close = BRACKET_PAIRS[text];
          handled = true;
          return {
            changes: { from: range.from, insert: text + close },
            range: EditorSelection.cursor(range.from + 1),
          };
        }
        return { range };
      });

      if (!handled) return false;
      view.dispatch(tr, { userEvent: "input.type" });
      return true;
    }),
    Prec.high(
      keymap.of([
        {
          key: "Backspace",
          run: (view) => {
            if (view.state.readOnly) return false;
            const doc = view.state.doc;
            let handled = false;
            const tr = view.state.changeByRange((range) => {
              if (!range.empty || range.from === 0 || range.from >= doc.length) {
                return { range };
              }
              const pair = doc.sliceString(range.from - 1, range.from + 1);
              const isBracketPair = brackets && BRACKET_PAIRS[pair[0]] === pair[1];
              const isMdPair = mdSyntax && MD_SYNTAX_CHARS.has(pair[0]) && pair[0] === pair[1];
              if (!isBracketPair && !isMdPair) return { range };
              handled = true;
              return {
                changes: { from: range.from - 1, to: range.from + 1 },
                range: EditorSelection.cursor(range.from - 1),
              };
            });
            if (!handled) return false;
            view.dispatch(tr, { userEvent: "delete.backward" });
            return true;
          },
        },
      ])
    ),
  ];
}

/** 计算给定缩进宽度下的前一个同级有序列表编号 */
function findPrevOrderedNumber(doc: Text, lineNo: number, targetIndentLen: number): number | null {
  for (let n = lineNo - 1; n >= 1; n--) {
    const text = doc.line(n).text;
    if (!text.trim()) continue;
    const indentLen = text.match(/^(\s*)/)?.[1].length ?? 0;
    if (indentLen < targetIndentLen) return null;
    if (indentLen > targetIndentLen) continue;
    const m = /^\s*(\d+)([.)])\s/.exec(text);
    if (m) return Number(m[1]);
    return null;
  }
  return null;
}

/** 智能列表：Tab / Shift-Tab 缩进时自动重算有序列表编号 */
function createSmartListIndentExtension(tabSize: number, indentWithTabs: boolean): Extension {
  const unit = indentWithTabs ? "\t" : " ".repeat(tabSize);
  const adjustOrderedList = (view: EditorView, dir: 1 | -1): boolean => {
    if (view.state.readOnly) return false;
    const main = view.state.selection.main;
    if (!main.empty) return false;
    const doc = view.state.doc;
    const line = doc.lineAt(main.from);
    const m = /^(\s*)(\d+)([.)])(\s.*)$/.exec(line.text);
    if (!m) return false;
    const [, indent, numStr, punct, rest] = m;
    let nextIndent = indent;
    if (dir === 1) {
      nextIndent = indent + unit;
    } else {
      if (!indent) return false;
      if (indent.startsWith("\t")) {
        nextIndent = indent.slice(1);
      } else {
        const removeLen = Math.min(indent.length, tabSize);
        nextIndent = indent.slice(removeLen);
      }
    }
    const prevNum = findPrevOrderedNumber(doc, line.number, nextIndent.length);
    const nextNum = prevNum !== null ? prevNum + 1 : 1;
    const nextNumStr = String(nextNum);
    const newText = `${nextIndent}${nextNumStr}${punct}${rest}`;
    const indentDelta = nextIndent.length - indent.length;
    const numDelta = nextNumStr.length - numStr.length;
    const newCursor = Math.max(
      line.from + nextIndent.length,
      Math.min(line.from + newText.length, main.from + indentDelta + numDelta)
    );
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: newText },
      selection: EditorSelection.cursor(newCursor),
      userEvent: dir === 1 ? "input.indent" : "delete.dedent",
    });
    return true;
  };

  return Prec.high(
    keymap.of([
      { key: "Tab", run: (view) => adjustOrderedList(view, 1) },
      { key: "Shift-Tab", run: (view) => adjustOrderedList(view, -1) },
    ])
  );
}

interface Props {
  value: string;
  onChange: (value: string) => void;
  className?: string;
  /** 语言模式：md 加载 Markdown，text 为纯文本，其余按扩展名高亮 */
  language?: string;
  /** 是否显示行号 */
  showLineNumbers?: boolean;
  /** 是否显示缩进参考线（Markdown 编辑） */
  showIndentGuides?: boolean;
  /** Tab 缩进宽度（空格数） */
  tabSize?: number;
  /** Tab 键是否使用制表符缩进 */
  indentWithTabs?: boolean;
  /** 是否自动换行 */
  wrap?: boolean;
  /** 自动补全英文括号与引号 */
  autoCloseBrackets?: boolean;
  /** 自动补全 Markdown 粗体/斜体等语法标记 */
  autoCloseMarkdown?: boolean;
  /** 智能列表（回车续行与缩进重编号） */
  smartLists?: boolean;
  /** 暴露 EditorView 实例给父组件（右键菜单复制/剪切/粘贴用） */
  editorRef?: { current: EditorView | null };
  /** EditorView 挂载就绪回调（支持返回清理函数，兼容 StrictMode 双挂载） */
  onEditorReady?: (view: EditorView) => (() => void) | void;
  /** 是否只读（代码预览模式） */
  readOnly?: boolean;
  /** 处理剪贴板图片，返回要插入的 Markdown 字符串；未处理返回 null */
  onPasteImage?: (file: File) => Promise<string | null>;
  /** 选区变化时回调选中字符数 */
  onSelectionChange?: (selectedChars: number) => void;
  /** 光标所在行变化时回调 1-based 行号 */
  onCursorLineChange?: (line: number) => void;
  /** 滚动时顶部可见行变化回调 1-based 行号 */
  onScrollLineChange?: (line: number) => void;
  /** 文档基准内容（最近一次打开或保存时的文本，用于精确比对每行变更） */
  savedValue?: string;
}

export default function MarkdownEditor({
  value,
  onChange,
  className,
  editorRef,
  onEditorReady,
  language = "md",
  showLineNumbers = true,
  showIndentGuides = false,
  tabSize = 4,
  indentWithTabs = false,
  wrap = true,
  autoCloseBrackets = true,
  autoCloseMarkdown = true,
  smartLists = true,
  readOnly = false,
  onPasteImage,
  onSelectionChange,
  onCursorLineChange,
  onScrollLineChange,
  savedValue,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langComp = useRef(new Compartment());
  const mdCodeComp = useRef(new Compartment());
  const indentGuidesComp = useRef(new Compartment());
  const lineNumComp = useRef(new Compartment());
  const changeGutterComp = useRef(new Compartment());
  const tabSizeComp = useRef(new Compartment());
  const wrapComp = useRef(new Compartment());
  const readOnlyComp = useRef(new Compartment());
  const autoCloseComp = useRef(new Compartment());
  const smartListsComp = useRef(new Compartment());
  const lastSavedSyncedRef = useRef<string | null | undefined>(undefined);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onEditorReadyRef = useRef(onEditorReady);
  onEditorReadyRef.current = onEditorReady;
  const onPasteImageRef = useRef(onPasteImage);
  onPasteImageRef.current = onPasteImage;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  const onCursorLineChangeRef = useRef(onCursorLineChange);
  onCursorLineChangeRef.current = onCursorLineChange;
  const onScrollLineChangeRef = useRef(onScrollLineChange);
  onScrollLineChangeRef.current = onScrollLineChange;
  const suppressOnChangeRef = useRef(false);
  const valueRef = useRef(value);
  valueRef.current = value;
  const languageRef = useRef(language);
  languageRef.current = language;

  useEffect(() => {
    const state = EditorState.create({
      doc: valueRef.current,
      extensions: [
        lineNumComp.current.of(showLineNumbers ? lineNumbers() : []),
        savedTextField,
        modifiedLinesField,
        changeGutterComp.current.of(showLineNumbers ? changeHistoryGutter : []),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        syntaxHighlighting(appHighlightStyle),
        highlightActiveLine(),
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        tabSizeComp.current.of([
          indentUnit.of(indentWithTabs ? "\t" : " ".repeat(tabSize)),
          EditorState.tabSize.of(tabSize),
        ]),
        langComp.current.of(resolveLanguageExtension(language, { smartLists })),
        wrapComp.current.of(wrap ? EditorView.lineWrapping : []),
        readOnlyComp.current.of([
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
        ]),
        autoCloseComp.current.of(
          readOnly ? [] : createAutoCloseExtension(autoCloseBrackets, language === "md" && autoCloseMarkdown)
        ),
        smartListsComp.current.of(
          !readOnly && language === "md" && smartLists
            ? createSmartListIndentExtension(tabSize, indentWithTabs)
            : []
        ),
        // 页内查找：状态 + 命中高亮（无 keymap/panel，快捷键与 UI 由 App 层自绘）
        search(),
        mdCodeComp.current.of(language === "md" ? markdownCodePlugin : []),
        indentGuidesComp.current.of(
          language === "md" && showIndentGuides ? createIndentGuidesPlugin(tabSize) : []
        ),
        dynamicGutterPlugin,
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !suppressOnChangeRef.current) {
            onChangeRef.current(update.state.doc.toString());
          }
          if (update.selectionSet || update.docChanged) {
            const count = update.state.selection.ranges.reduce((sum, r) => sum + (r.to - r.from), 0);
            onSelectionChangeRef.current?.(count);
            if (onCursorLineChangeRef.current) {
              const line = update.state.doc.lineAt(update.state.selection.main.head).number;
              onCursorLineChangeRef.current(line);
            }
          }
        }),
        EditorView.domEventHandlers({
          paste: (event, view) => {
            const file = Array.from(event.clipboardData?.items ?? [])
              .map((item) => item.getAsFile())
              .find((f) => f?.type.startsWith("image/"));
            if (!file) return false;
            event.preventDefault();
            void onPasteImageRef.current?.(file).then((insert) => {
              if (!insert) return;
              const { from, to } = view.state.selection.main;
              view.dispatch({
                changes: { from, to, insert },
                selection: { anchor: from + insert.length },
              });
            });
            return true;
          },
          mousedown: (event, view) => {
            // 仅左键 + Cmd/Ctrl：点击方法名跳转到同文件声明
            if (event.button !== 0 || !(event.metaKey || event.ctrlKey)) return false;
            const lang = languageRef.current;
            if (!lang || lang === "md" || lang === "text") return false;
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
            if (pos === null) return false;
            const word = wordAt(view.state.doc.toString(), pos);
            if (!word) return false;
            const def = findDeclaration(view.state.doc.toString(), lang, word.word, word.from);
            if (!def) return false;
            view.dispatch({
              selection: { anchor: def.from, head: def.to },
              effects: EditorView.scrollIntoView(def.from, { y: "center" }),
            });
            view.focus();
            return true;
          },
        }),
        editorTheme,
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current! });
    viewRef.current = view;
    if (editorRef) editorRef.current = view;
    const cleanupReady = onEditorReadyRef.current?.(view);
    let scrollRaf = 0;
    const onScroll = () => {
      if (!onScrollLineChangeRef.current || scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        const cb = onScrollLineChangeRef.current;
        if (!cb) return;
        const st = view.scrollDOM.scrollTop;
        const ratio = Math.min(1, st / 240);
        const offset = 40 + Math.max(0, view.scrollDOM.clientHeight * 0.5 - 40) * ratio;
        const block = view.lineBlockAtHeight(st + offset);
        const line = view.state.doc.lineAt(block.from).number;
        cb(line);
      });
    };
    view.scrollDOM.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cleanupReady?.();
      if (scrollRaf) cancelAnimationFrame(scrollRaf);
      view.scrollDOM.removeEventListener("scroll", onScroll);
      if (editorRef) editorRef.current = null;
      lastSavedSyncedRef.current = undefined;
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: [
        langComp.current.reconfigure(resolveLanguageExtension(language, { smartLists })),
        mdCodeComp.current.reconfigure(language === "md" ? markdownCodePlugin : []),
      ],
    });
  }, [language, smartLists]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: [
        autoCloseComp.current.reconfigure(
          readOnly ? [] : createAutoCloseExtension(autoCloseBrackets, language === "md" && autoCloseMarkdown)
        ),
        smartListsComp.current.reconfigure(
          !readOnly && language === "md" && smartLists
            ? createSmartListIndentExtension(tabSize, indentWithTabs)
            : []
        ),
      ],
    });
  }, [readOnly, language, autoCloseBrackets, autoCloseMarkdown, smartLists, tabSize, indentWithTabs]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: indentGuidesComp.current.reconfigure(
        language === "md" && showIndentGuides ? createIndentGuidesPlugin(tabSize) : []
      ),
    });
  }, [language, showIndentGuides, tabSize]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: [
        lineNumComp.current.reconfigure(showLineNumbers ? lineNumbers() : []),
        changeGutterComp.current.reconfigure(showLineNumbers ? changeHistoryGutter : []),
      ],
    });
  }, [showLineNumbers, readOnly]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: tabSizeComp.current.reconfigure([
        indentUnit.of(indentWithTabs ? "\t" : " ".repeat(tabSize)),
        EditorState.tabSize.of(tabSize),
      ]),
    });
  }, [tabSize, indentWithTabs]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: wrapComp.current.reconfigure(wrap ? EditorView.lineWrapping : []),
    });
  }, [wrap]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: readOnlyComp.current.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    });
  }, [readOnly]);

  // 合并文档切换与基准内容同步到同一事务，避免切换标签时先拿旧基准和新文档误比对一遍
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    // CodeMirror 内部会将 CRLF 归一为 LF，对比前先归一避免 Windows CRLF 文件挂载时误整篇重写导致光标归零
    const normalizedValue = value.replace(/\r\n?/g, "\n");
    const docChanged = view.state.doc.toString() !== normalizedValue;
    const nextSaved = savedValue ?? null;
    const savedChanged = lastSavedSyncedRef.current !== nextSaved;
    if (!docChanged && !savedChanged) return;
    lastSavedSyncedRef.current = nextSaved;
    suppressOnChangeRef.current = true;
    try {
      view.dispatch({
        ...(docChanged ? { changes: { from: 0, to: view.state.doc.length, insert: normalizedValue } } : {}),
        ...(savedChanged ? { effects: syncSavedValueEffect.of(nextSaved) } : {}),
      });
    } finally {
      suppressOnChangeRef.current = false;
    }
  }, [value, savedValue]);

  return <div className={`edit-container${readOnly ? " readonly" : ""}${className ? ` ${className}` : ""}`} ref={hostRef} />;
}
