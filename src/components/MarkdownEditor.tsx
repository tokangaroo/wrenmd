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
import { EditorState, Compartment, RangeSet, RangeSetBuilder, StateEffect, StateField, type Text } from "@codemirror/state";
import { search } from "@codemirror/search";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
  syntaxTree,
  defaultHighlightStyle,
} from "@codemirror/language";
import { oneDark } from "@codemirror/theme-one-dark";
import { resolveLanguageExtension } from "../lib/editorLanguages";
import { findDeclaration, wordAt } from "../lib/gotoSymbol";

const lightTheme = EditorView.theme({
  "&": { backgroundColor: "#ffffff", color: "#1c1917" },
  ".cm-content": { caretColor: "#d97706" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
    { backgroundColor: "rgba(245, 158, 11, 0.2) !important" },
  ".cm-gutters": { backgroundColor: "#fafaf9", color: "#a8a29e", border: "none" },
  ".cm-activeLine": { backgroundColor: "rgba(0,0,0,0.03)" },
  ".cm-activeLineGutter": { backgroundColor: "rgba(0,0,0,0.04)" },
});

function buildMarkdownCodeDecorations(view: EditorView): DecorationSet {
  const doc = view.state.doc;
  const items: Array<{ from: number; to: number; deco: Decoration }> = [];
  const seenLines = new Set<number>();

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from,
      to,
      enter(node) {
        if (node.name === "FencedCode" || node.name === "CodeBlock") {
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
        if (node.name === "InlineCode") {
          items.push({
            from: node.from,
            to: node.to,
            deco: Decoration.mark({ class: "cm-md-inline-code" }),
          });
          return false;
        }
      },
    });
  }

  items.sort((a, b) => a.from - b.from || a.to - b.to);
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

/** 对比基准文本与当前文档，返回所有有变更的 1-based 行号 */
function computeModifiedLines(savedText: string | null, doc: Text): number[] {
  if (savedText === null) return [];
  const savedLines = savedText.replace(/\r\n/g, "\n").split("\n");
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
  if (m === 0 || m * n > 160_000) {
    const out: number[] = [];
    for (let j = 0; j < n; j++) out.push(p + 1 + j);
    return out;
  }

  const cols = n + 1;
  const dp = new Uint32Array((m + 1) * cols);
  for (let i = m - 1; i >= 0; i--) {
    const a = savedLines[p + i];
    for (let j = n - 1; j >= 0; j--) {
      if (a === doc.line(p + 1 + j).text) {
        dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)] + 1;
      } else {
        const down = dp[(i + 1) * cols + j];
        const right = dp[i * cols + (j + 1)];
        dp[i * cols + j] = down >= right ? down : right;
      }
    }
  }

  const modified: number[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (savedLines[p + i] === doc.line(p + 1 + j).text) {
      i++;
      j++;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
      i++;
    } else {
      modified.push(p + 1 + j);
      j++;
    }
  }
  while (j < n) {
    modified.push(p + 1 + j);
    j++;
  }
  return modified;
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

const savedTextField = StateField.define<string | null>({
  create: () => null,
  update(val, tr) {
    for (const e of tr.effects) {
      if (e.is(syncSavedValueEffect)) return e.value;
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
    const lines = computeModifiedLines(saved, tr.state.doc);
    return buildMarkersFromLines(lines, tr.state.doc);
  },
});

const changeHistoryGutter = gutter({
  class: "cm-change-gutter",
  markers: (view) => view.state.field(modifiedLinesField),
});

interface Props {
  value: string;
  theme: "light" | "dark";
  onChange: (value: string) => void;
  /** 语言模式：md 加载 Markdown，text 为纯文本，其余按扩展名高亮 */
  language?: string;
  /** 是否显示行号 */
  showLineNumbers?: boolean;
  /** Tab 缩进宽度（空格数） */
  tabSize?: number;
  /** 是否自动换行 */
  wrap?: boolean;
  /** 暴露 EditorView 实例给父组件（右键菜单复制/剪切/粘贴用） */
  editorRef?: { current: EditorView | null };
  /** 注册 CodeMirror 滚动容器（分屏滚动联动用） */
  onScroller?: (el: HTMLDivElement | null) => void;
  /** 是否只读（代码预览模式） */
  readOnly?: boolean;
  /** 处理剪贴板图片，返回要插入的 Markdown 字符串；未处理返回 null */
  onPasteImage?: (file: File) => Promise<string | null>;
  /** 选区变化时回调选中字符数 */
  onSelectionChange?: (selectedChars: number) => void;
  /** 文档基准内容（最近一次打开或保存时的文本，用于精确比对每行变更） */
  savedValue?: string;
}

export default function MarkdownEditor({
  value,
  theme,
  onChange,
  onScroller,
  editorRef,
  language = "md",
  showLineNumbers = true,
  tabSize = 4,
  wrap = true,
  readOnly = false,
  onPasteImage,
  onSelectionChange,
  savedValue,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeComp = useRef(new Compartment());
  const langComp = useRef(new Compartment());
  const lineNumComp = useRef(new Compartment());
  const tabSizeComp = useRef(new Compartment());
  const wrapComp = useRef(new Compartment());
  const readOnlyComp = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onScrollerRef = useRef(onScroller);
  onScrollerRef.current = onScroller;
  const onPasteImageRef = useRef(onPasteImage);
  onPasteImageRef.current = onPasteImage;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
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
        changeHistoryGutter,
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        syntaxHighlighting(defaultHighlightStyle),
        highlightActiveLine(),
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        tabSizeComp.current.of([indentUnit.of(" ".repeat(tabSize)), EditorState.tabSize.of(tabSize)]),
        langComp.current.of(resolveLanguageExtension(language)),
        wrapComp.current.of(wrap ? EditorView.lineWrapping : []),
        readOnlyComp.current.of([
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
        ]),
        // 页内查找：状态 + 命中高亮（无 keymap/panel，快捷键与 UI 由 App 层自绘）
        search(),
        markdownCodePlugin,
        dynamicGutterPlugin,
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !suppressOnChangeRef.current) {
            onChangeRef.current(update.state.doc.toString());
          }
          if (update.selectionSet || update.docChanged) {
            const count = update.state.selection.ranges.reduce((sum, r) => sum + (r.to - r.from), 0);
            onSelectionChangeRef.current?.(count);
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
        themeComp.current.of(theme === "dark" ? oneDark : lightTheme),
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current! });
    viewRef.current = view;
    if (editorRef) editorRef.current = view;
    onScrollerRef.current?.(view.scrollDOM as HTMLDivElement);
    return () => {
      onScrollerRef.current?.(null);
      if (editorRef) editorRef.current = null;
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeComp.current.reconfigure(theme === "dark" ? oneDark : lightTheme),
    });
  }, [theme]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: langComp.current.reconfigure(resolveLanguageExtension(language)),
    });
  }, [language]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: lineNumComp.current.reconfigure(showLineNumbers ? lineNumbers() : []),
    });
  }, [showLineNumbers]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: tabSizeComp.current.reconfigure([
        indentUnit.of(" ".repeat(tabSize)),
        EditorState.tabSize.of(tabSize),
      ]),
    });
  }, [tabSize]);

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

  useEffect(() => {
    const view = viewRef.current;
    if (view && view.state.doc.toString() !== value) {
      suppressOnChangeRef.current = true;
      try {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: value },
        });
      } finally {
        suppressOnChangeRef.current = false;
      }
    }
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: syncSavedValueEffect.of(savedValue ?? null) });
  }, [savedValue]);

  return <div className={`edit-container${readOnly ? " readonly" : ""}`} ref={hostRef} />;
}
