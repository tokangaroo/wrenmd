import MarkdownIt from "markdown-it";
import footnote from "markdown-it-footnote";
import hljs from "highlight.js/lib/common";
import { renderMermaidSVG, type RenderOptions as BeautifulMermaidOptions } from "beautiful-mermaid";

import { convertFileSrc } from "@tauri-apps/api/core";
import { isDarkTheme, type ThemeId } from "./theme";

interface MarkdownEnv {
  fileDir?: string;
}

export interface TaskLine {
  /** 0-based 行号，对应源文件内容 */
  line: number;
  checked: boolean;
}

export interface OutlineItem {
  level: number;
  text: string;
  /** 1-based 行号 */
  line: number;
}

/** 严格按 CommonMark 围栏规则提取 Markdown 标题大纲（App 与 Sidebar 共用） */
export function extractMarkdownOutline(content: string): OutlineItem[] {
  const items: OutlineItem[] = [];
  const lines = content.split(/\r?\n/);
  let fence: { char: string; len: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trimStart();
    if (fence) {
      let run = 0;
      while (run < trimmed.length && trimmed[run] === fence.char) run++;
      if (run >= fence.len && trimmed.slice(run).trim() === "") {
        fence = null;
      }
      continue;
    }
    const openMatch = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (openMatch) {
      const char = openMatch[1][0];
      // CommonMark：反引号围栏的 info string 不能包含反引号
      if (char === "~" || !openMatch[2].includes("`")) {
        fence = { char, len: openMatch[1].length };
        continue;
      }
    }
    const h = /^(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(trimmed);
    if (h) {
      const text = h[2]
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .trim();
      if (text) {
        items.push({ level: h[1].length, text, line: i + 1 });
      }
    }
  }
  return items;
}

/** O(log N) 二分查找：返回不晚于 targetLine（1-based）的最近标题行号 */
export function findHeadingAtOrBefore(items: OutlineItem[], targetLine: number): number | null {
  if (items.length === 0) return null;
  let lo = 0;
  let hi = items.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid].line <= targetLine) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans >= 0 ? items[ans].line : null;
}

const md = new MarkdownIt({
  html: true,
  linkify: true,
  typographer: false,
  highlight: (str, lang) => {
    if (lang && hljs.getLanguage(lang)) {
      try {
        return hljs.highlight(str, { language: lang, ignoreIllegals: true }).value;
      } catch {
        /* fall through */
      }
    }
    return "";
  },
}).use(footnote);

// 块级元素带源码行号（data-line / data-line-end）：
// 用于预览模式右键「复制所在行地址」及预览↔编辑双向位置同步。map 为 [起始行, 结束行)（0-based）。
md.core.ruler.push("source_line", (state) => {
  for (const t of state.tokens) {
    if (t.map && (t.nesting === 1 || t.type === "hr")) {
      const start = t.map[0] + 1;
      const end = Math.max(start, t.map[1]);
      t.attrSet("data-line", String(start));
      t.attrSet("data-line-end", String(end));
    }
  }
});

const defaultCodeBlock = md.renderer.rules.code_block;
md.renderer.rules.code_block = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const rendered = defaultCodeBlock
    ? defaultCodeBlock(tokens, idx, options, env, self)
    : `<pre><code>${md.utils.escapeHtml(token.content)}</code></pre>\n`;
  if (!token.map) return rendered;
  const start = token.map[0] + 1;
  const end = Math.max(start, token.map[1]);
  return rendered.replace("<pre", `<pre data-line="${start}" data-line-end="${end}"`);
};

const TASK_RE = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\]\s+/;

/** 扫描源文件里的任务列表行（- [ ] / - [x] / 1. [ ] 等），按文档顺序返回 */
export function scanTaskLines(content: string): TaskLine[] {
  const out: TaskLine[] = [];
  content.split("\n").forEach((line, i) => {
    const m = TASK_RE.exec(line);
    if (m) out.push({ line: i, checked: m[2] === "x" || m[2] === "X" });
  });
  return out;
}

// 自定义 fence：mermaid 代码块渲染成占位容器，由渲染后处理加载
const defaultFence = md.renderer.rules.fence!;
md.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const info = token.info ? token.info.trim() : "";
  const lang = info.split(/\s+/)[0].toLowerCase();
  // fence 走自定义 renderer，token 自身 attrs 不会被默认实现输出，这里手动补 data-line / data-line-end
  const line = token.map
    ? ` data-line="${token.map[0] + 1}" data-line-end="${Math.max(token.map[0] + 1, token.map[1])}"`
    : "";
  if (lang === "mermaid") {
    const encoded = encodeURIComponent(token.content);
    return `<div class="mermaid-block"${line} data-code="${encoded}"></div>`;
  }
  const rendered = defaultFence(tokens, idx, options, env, self);
  if (lang && hljs.getLanguage(lang)) {
    return rendered
      .replace("<code", `<code class="hljs"`)
      .replace("<pre", `<pre data-lang="${md.utils.escapeHtml(lang)}"${line}`);
  }
  if (info) {
    return rendered.replace("<pre", `<pre data-lang="${md.utils.escapeHtml(lang)}"${line}`);
  }
  return line ? rendered.replace("<pre", `<pre${line}`) : rendered;
};

// 本地图片路径 → Tauri asset URL（同步实现，兼容 POSIX 与 Windows 盘符路径）
function resolveImagePath(src: string, fileDir?: string): string | null {
  let abs: string;
  if (/^([a-zA-Z]:)?[\\/]/.test(src)) {
    abs = src; // 绝对路径：POSIX / 开头或 Windows 盘符
  } else if (fileDir) {
    abs = /[\\/]$/.test(fileDir) ? fileDir + src : fileDir + "/" + src;
  } else {
    return null;
  }
  // normalize: 处理 ./ ../ 与重复斜杠；统一为 / 分隔
  const posix = abs.replace(/\\/g, "/");
  const drive = posix.match(/^[a-zA-Z]:/)?.[0];
  const parts: string[] = [];
  for (const seg of posix.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  const joined = parts.filter((s) => s !== drive).join("/");
  return drive ? `${drive}/${joined}` : `/${joined}`;
}

const defaultImage = md.renderer.rules.image!;
md.renderer.rules.image = (tokens, idx, options, env: MarkdownEnv, self) => {
  const token = tokens[idx];
  const src = token.attrGet("src") || "";
  if (src) token.attrSet("data-orig", src);
  if (src && !/^(https?:|data:)/.test(src)) {
    const abs = resolveImagePath(src, env.fileDir);
    if (abs) {
      token.attrSet("data-abs", abs);
      token.attrSet("src", convertFileSrc(abs));
    }
  }
  token.attrSet("loading", "lazy");
  const imgHtml = defaultImage(tokens, idx, options, env, self);
  const caption = token.attrGet("title") || token.attrGet("alt");
  if (caption) {
    return `<figure>${imgHtml}<figcaption>${md.utils.escapeHtml(caption)}</figcaption></figure>`;
  }
  return imgHtml;
};

export function renderMarkdown(content: string, fileDir?: string): string {
  const env: MarkdownEnv = { fileDir };
  return md.render(content, env);
}

export interface EnhanceOptions {
  taskLines?: TaskLine[];
  onTaskToggle?: (line: number, checked: boolean) => void;
  onToast?: (msg: string) => void;
  foldable?: boolean;
  foldHeading?: boolean;
  foldIndent?: boolean;
}

// 渲染后处理：任务列表 checkbox + 折叠标题/缩进 + mermaid + 图片兜底
export async function enhanceRendered(root: HTMLElement, theme: ThemeId, opts?: EnhanceOptions) {
  enhanceTaskLists(root, opts);
  if (opts?.foldHeading ?? opts?.foldable ?? true) {
    enhanceHeadingFold(root);
  } else {
    cleanupHeadingFold(root);
  }
  if (opts?.foldIndent ?? opts?.foldable ?? true) {
    enhanceIndentFold(root);
  } else {
    cleanupIndentFold(root);
  }
  enhanceImages(root);
  enhanceCodeBlocks(root, opts);
  await renderMermaid(root, theme);
}

const FOLD_CHEVRON_SVG =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6l6 -6"/></svg>';

function createFoldButton(label: string, extraClass?: string): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = extraClass ? `md-fold-btn ${extraClass}` : "md-fold-btn";
  btn.setAttribute("aria-label", label);
  btn.innerHTML = FOLD_CHEVRON_SVG;
  // 阻止按下/快速连击折叠按钮时触发相邻正文文本选中
  btn.addEventListener("mousedown", (e) => {
    e.preventDefault();
  });
  return btn;
}

function headingLevel(el: Element): number {
  const m = /^H([1-6])$/.exec(el.tagName);
  return m ? Number(m[1]) : 0;
}

/** 根据所有已折叠标题重新计算每个直属子元素的显隐（正确处理嵌套 H1 > H2 > H3） */
function syncHeadingFoldVisibility(root: HTMLElement) {
  const foldedStack: number[] = [];
  for (const child of Array.from(root.children)) {
    const level = headingLevel(child);
    if (level > 0) {
      while (foldedStack.length > 0 && foldedStack[foldedStack.length - 1] >= level) {
        foldedStack.pop();
      }
      child.classList.toggle("md-fold-hidden", foldedStack.length > 0);
      if (child.classList.contains("md-folded")) {
        foldedStack.push(level);
      }
    } else {
      child.classList.toggle("md-fold-hidden", foldedStack.length > 0);
    }
  }
}

/** 标题折叠：悬停显示折叠箭头，折叠后常显并收起至下一个同级/更高级标题前 */
function enhanceHeadingFold(root: HTMLElement) {
  for (const child of Array.from(root.children)) {
    const level = headingLevel(child);
    if (level === 0) continue;
    const h = child as HTMLElement;
    if (h.dataset.foldInit) continue;
    // 仅当标题后有归属内容时才显示折叠按钮
    const next = h.nextElementSibling;
    if (!next || (headingLevel(next) > 0 && headingLevel(next) <= level)) continue;
    h.dataset.foldInit = "1";
    h.classList.add("md-foldable-heading");
    const btn = createFoldButton("折叠标题");
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      h.classList.toggle("md-folded");
      syncHeadingFoldVisibility(root);
    });
    h.insertBefore(btn, h.firstChild);
  }
}

/** 若目标元素位于被折叠的标题或列表项内，自动展开所有遮挡它的折叠祖先 */
export function revealFoldedElement(root: HTMLElement, target: Element): void {
  if (!root.contains(target)) return;
  let cur: Element | null = target;
  let topChild: Element = target;
  while (cur && cur !== root) {
    if (cur.classList.contains("md-foldable-li") && cur.classList.contains("md-folded")) {
      cur.classList.remove("md-folded");
    }
    topChild = cur;
    cur = cur.parentElement;
  }
  if (!topChild.classList.contains("md-fold-hidden")) return;
  // 按标题栈回溯，只展开真正遮挡 topChild 的祖先折叠标题
  const foldedStack: { el: Element; level: number }[] = [];
  for (const child of Array.from(root.children)) {
    const level = headingLevel(child);
    if (level > 0) {
      while (foldedStack.length > 0 && foldedStack[foldedStack.length - 1].level >= level) {
        foldedStack.pop();
      }
    }
    if (child === topChild) {
      for (const item of foldedStack) {
        item.el.classList.remove("md-folded");
      }
      syncHeadingFoldVisibility(root);
      return;
    }
    if (level > 0 && child.classList.contains("md-folded")) {
      foldedStack.push({ el: child, level });
    }
  }
}

/** 缩进折叠：含子列表或嵌套块（ul/ol/blockquote/pre/mermaid）的列表项可折叠 */
function enhanceIndentFold(root: HTMLElement) {
  root.querySelectorAll("li").forEach((li) => {
    const el = li as HTMLElement;
    if (el.dataset.foldInit) return;
    const hasNested = Array.from(el.children).some(
      (c) =>
        c.tagName === "UL" ||
        c.tagName === "OL" ||
        c.tagName === "BLOCKQUOTE" ||
        c.tagName === "PRE" ||
        c.classList.contains("mermaid-block")
    );
    if (!hasNested) return;
    el.dataset.foldInit = "1";
    el.classList.add("md-foldable-li");
    let depth = 0;
    let p: HTMLElement | null = el.parentElement;
    while (p && p !== root) {
      if (p.tagName === "UL" || p.tagName === "OL") depth++;
      p = p.parentElement;
    }
    const btn = createFoldButton("折叠缩进", "md-fold-indent-btn");
    btn.style.setProperty("--fold-depth", String(Math.max(1, depth)));
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.classList.toggle("md-folded");
    });
    el.insertBefore(btn, el.firstChild);
  });
}

/** 关闭标题折叠时清理已注入的标题折叠按钮与状态 */
function cleanupHeadingFold(root: HTMLElement) {
  root.querySelectorAll<HTMLElement>(".md-foldable-heading").forEach((el) => {
    el.querySelector(":scope > .md-fold-btn")?.remove();
    delete el.dataset.foldInit;
    el.classList.remove("md-foldable-heading", "md-folded");
  });
  root.querySelectorAll(".md-fold-hidden").forEach((el) => {
    el.classList.remove("md-fold-hidden");
  });
}

/** 关闭缩进折叠时清理已注入的缩进折叠按钮与状态 */
function cleanupIndentFold(root: HTMLElement) {
  root.querySelectorAll(".md-fold-indent-btn").forEach((btn) => btn.remove());
  root.querySelectorAll<HTMLElement>(".md-foldable-li").forEach((el) => {
    delete el.dataset.foldInit;
    el.classList.remove("md-foldable-li", "md-folded");
  });
}

function enhanceTaskLists(root: HTMLElement, opts?: EnhanceOptions) {
  let taskIndex = 0;
  root.querySelectorAll("li").forEach((li) => {
    // 松散列表（项间有空行）会渲染成 <li><p>[ ] xxx</p></li>，需取直接子元素 p
    const container =
      (Array.from(li.children).find((el) => el.tagName === "P") as HTMLElement | null) ?? li;
    const textNode = Array.from(container.childNodes).find(
      (n) => n.nodeType === Node.TEXT_NODE
    ) as Text | undefined;
    if (!textNode) return;
    const m = /^\[([ xX])\]\s*/.exec(textNode.textContent || "");
    if (!m) return;
    textNode.textContent = textNode.textContent!.slice(m[0].length);
    li.classList.add("task-list-item");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "task-checkbox";
    input.checked = m[1] === "x" || m[1] === "X";
    if (opts?.onTaskToggle) {
      input.disabled = false;
      const target = opts.taskLines?.[taskIndex];
      if (target) {
        li.dataset.taskLine = String(target.line);
        input.addEventListener("change", () => {
          opts.onTaskToggle?.(target.line, input.checked);
        });
      }
    } else {
      input.disabled = true;
    }
    container.insertBefore(input, container.firstChild);
    // 已完成项：文本划线置灰
    if (input.checked) {
      const span = document.createElement("span");
      span.className = "task-done";
      textNode.replaceWith(span);
      span.appendChild(textNode);
    }
    taskIndex++;
  });
}

function enhanceImages(root: HTMLElement) {
  root.querySelectorAll("img").forEach((img) => {
    if (img.dataset.errHandled) return;
    img.dataset.errHandled = "1";
    img.addEventListener("error", () => {
      const label = img.alt || img.getAttribute("src") || "未知图片";
      const span = document.createElement("span");
      span.className = "img-error";
      span.textContent = `🖼 图片加载失败：${label}`;
      img.replaceWith(span);
    });
    img.addEventListener("click", () => {
      openLightbox(img.currentSrc || img.src, img.alt);
    });
  });
}

let lightboxEl: HTMLDivElement | null = null;
let lightboxEsc: ((e: KeyboardEvent) => void) | null = null;

function closeLightbox() {
  if (lightboxEl) {
    lightboxEl.remove();
    lightboxEl = null;
  }
  if (lightboxEsc) {
    document.removeEventListener("keydown", lightboxEsc);
    lightboxEsc = null;
  }
}

function openLightbox(src: string, alt?: string) {
  closeLightbox();
  const overlay = document.createElement("div");
  overlay.className = "md-lightbox";
  const img = document.createElement("img");
  img.src = src;
  img.alt = alt ?? "";
  overlay.appendChild(img);
  if (alt) {
    const cap = document.createElement("div");
    cap.className = "md-lightbox-cap";
    cap.textContent = alt;
    overlay.appendChild(cap);
  }
  overlay.addEventListener("click", closeLightbox);
  const onEsc = (e: KeyboardEvent) => {
    if (e.key === "Escape") closeLightbox();
  };
  document.addEventListener("keydown", onEsc);
  lightboxEsc = onEsc;
  document.body.appendChild(overlay);
  lightboxEl = overlay;
}

const COPY_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 7m0 2.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667z"/><path d="M4.012 16.737a2.005 2.005 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1"/></svg>';
const CHECK_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5l10 -10"/></svg>';

// 代码块：悬停显示一键复制图标
function enhanceCodeBlocks(root: HTMLElement, opts?: EnhanceOptions) {
  root.querySelectorAll("pre").forEach((pre) => {
    if (pre.classList.contains("mermaid-error")) return;
    if (pre.querySelector(".code-copy")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "code-copy";
    btn.title = "复制代码";
    btn.setAttribute("aria-label", "复制代码");
    btn.innerHTML = COPY_SVG;
    let timer = 0;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const code = (pre.querySelector("code") as HTMLElement | null)?.innerText ?? pre.innerText;
      navigator.clipboard.writeText(code);
      btn.innerHTML = CHECK_SVG;
      btn.classList.add("copied");
      opts?.onToast?.("已复制代码");
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        btn.innerHTML = COPY_SVG;
        btn.classList.remove("copied");
      }, 1200);
    });
    pre.appendChild(btn);
  });
}

let mermaidPromise: Promise<typeof import("mermaid")> | null = null;
const mermaidCache = new Map<string, string>();
let mermaidConfigKey: string | null = null;

type MermaidFlowCurve = "bumpX" | "bumpY" | "basis";

/** 缓存占位前缀：存缓存时把随机 id 前缀归一，插入 DOM 时再换回唯一前缀，避免重复 id */
const MERMAID_CACHE_PREFIX = "mermaid-cache";

/** 按图方向选择默认曲线：横向图用 bumpX（水平进出），纵向图用 bumpY（垂直进出），尊重用户显式配置 */
function detectMermaidCurve(code: string): MermaidFlowCurve {
  if (/["']?curve["']?\s*:/.test(code)) {
    return "basis";
  }
  const stripped = code
    .replace(/^\uFEFF?---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/, "")
    .replace(/%%.*$/gm, "")
    .trim();

  const flowMatch = /^(?:flowchart|graph)(?:-[a-z0-9]+)?(?:\s+(LR|RL|TD|TB|BT))?\b/i.exec(stripped);
  if (flowMatch) {
    const dir = (flowMatch[1] || "TB").toUpperCase();
    return dir === "LR" || dir === "RL" ? "bumpX" : "bumpY";
  }

  if (/^stateDiagram(?:-v2)?\b/i.test(stripped)) {
    const dirMatch = /^\s*direction\s+(LR|RL|TD|TB|BT)\b/im.exec(stripped);
    const dir = (dirMatch?.[1] || "TB").toUpperCase();
    return dir === "LR" || dir === "RL" ? "bumpX" : "bumpY";
  }

  return "basis";
}

interface ParsedCubic {
  x0: number;
  y0: number;
  cx1: number;
  cy1: number;
  cx2: number;
  cy2: number;
  x1: number;
  y1: number;
}

function fmtNum(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/** 解析 d3.curveBumpX / curveBumpY 生成的 M + 若干 C 路径 */
function parseBumpPath(
  d: string
): { start: { x: number; y: number }; cubics: ParsedCubic[] } | null {
  const trimmed = d.trim();
  const cmdRe = /([MC])\s*([^MC]+)/g;
  let m: RegExpExecArray | null;
  let start: { x: number; y: number } | null = null;
  let curX = 0;
  let curY = 0;
  const cubics: ParsedCubic[] = [];
  let matchedLen = 0;

  while ((m = cmdRe.exec(trimmed))) {
    matchedLen += m[0].length;
    const nums = m[2].match(/-?\d*\.?\d+(?:e[+-]?\d+)?/gi)?.map(Number) ?? [];
    if (m[1] === "M") {
      if (nums.length !== 2 || start !== null) return null;
      start = { x: nums[0], y: nums[1] };
      curX = nums[0];
      curY = nums[1];
    } else if (m[1] === "C") {
      if (!start || nums.length < 6 || nums.length % 6 !== 0) return null;
      for (let i = 0; i < nums.length; i += 6) {
        const [cx1, cy1, cx2, cy2, x1, y1] = nums.slice(i, i + 6);
        cubics.push({ x0: curX, y0: curY, cx1, cy1, cx2, cy2, x1, y1 });
        curX = x1;
        curY = y1;
      }
    }
  }
  if (!start || cubics.length === 0 || matchedLen !== trimmed.length) return null;
  return { start, cubics };
}

/**
 * 在 S 形连线（bumpX / bumpY）进出边标签文字前提前拉直：
 * 避免弯曲段紧贴文字左侧/上方出现斜线，视觉效果对齐 Obsidian。
 */
function refineMermaidEdgeCurves(svgEl: SVGSVGElement, curve: MermaidFlowCurve, diagramId: string) {
  if (curve !== "bumpX" && curve !== "bumpY") return;

  interface EdgeLabelBox {
    lx: number;
    ly: number;
    lw: number;
    lh: number;
  }

  const labelById = new Map<string, EdgeLabelBox>();
  const allLabels: EdgeLabelBox[] = [];
  const translateRe = /translate\(\s*(-?\d*\.?\d+(?:e[+-]?\d+)?)(?:[\s,]+(-?\d*\.?\d+(?:e[+-]?\d+)?))?\s*\)/i;

  svgEl.querySelectorAll<SVGGElement>("g.edgeLabel").forEach((g) => {
    const tr = translateRe.exec(g.getAttribute("transform") || "");
    if (!tr) return;
    const lx = Number(tr[1]);
    const ly = tr[2] !== undefined ? Number(tr[2]) : 0;
    if (!Number.isFinite(lx) || !Number.isFinite(ly)) return;

    const fo = g.querySelector("foreignObject");
    const rect = g.querySelector("rect");
    const lw = Number(fo?.getAttribute("width") ?? rect?.getAttribute("width") ?? 0);
    const lh = Number(fo?.getAttribute("height") ?? rect?.getAttribute("height") ?? 0);
    if (lw <= 0 || lh <= 0) return;

    const box: EdgeLabelBox = { lx, ly, lw, lh };
    allLabels.push(box);
    const dataId = g.querySelector(".label")?.getAttribute("data-id");
    if (dataId) labelById.set(dataId, box);
  });

  if (allLabels.length === 0) return;

  const idPrefix = `${diagramId}-`;
  const paths = svgEl.querySelectorAll<SVGPathElement>(
    "g.edgePaths path, path.flowchart-link, path.transition"
  );

  paths.forEach((path) => {
    const d = path.getAttribute("d");
    if (!d) return;
    const parsed = parseBumpPath(d);
    if (!parsed) return;

    const rawId = path.getAttribute("id") || "";
    const strippedId = rawId.startsWith(idPrefix) ? rawId.slice(idPrefix.length) : rawId;
    let label = labelById.get(rawId) ?? labelById.get(strippedId);
    if (!label && parsed.cubics.length >= 2) {
      for (let i = 0; i < parsed.cubics.length - 1; i++) {
        const pt = parsed.cubics[i];
        const hit = allLabels.find(
          (b) => Math.abs(pt.x1 - b.lx) <= 4 && Math.abs(pt.y1 - b.ly) <= 4
        );
        if (hit) {
          label = hit;
          break;
        }
      }
    }
    if (!label) return;

    const { lx, ly, lw, lh } = label;
    const out: string[] = [`M${fmtNum(parsed.start.x)},${fmtNum(parsed.start.y)}`];
    let changed = false;

    for (const c of parsed.cubics) {
      const entersLabel = Math.abs(c.x1 - lx) <= 4 && Math.abs(c.y1 - ly) <= 4;
      const exitsLabel = Math.abs(c.x0 - lx) <= 4 && Math.abs(c.y0 - ly) <= 4;

      if (curve === "bumpX" && Math.abs(c.y1 - c.y0) > 1) {
        const dir = Math.sign(c.x1 - c.x0);
        const span = dir * (c.x1 - c.x0);
        const minCurve = 26;
        const runwayPad = 14;
        if (dir !== 0 && span > minCurve + 4) {
          if (entersLabel) {
            const idealEntry = c.x1 - dir * (lw / 2 + runwayPad);
            const limitEntry = c.x0 + dir * minCurve;
            const xEntry =
              dir > 0 ? Math.max(limitEntry, idealEntry) : Math.min(limitEntry, idealEntry);
            if (dir * (c.x1 - xEntry) > 1) {
              const mx = (c.x0 + xEntry) / 2;
              out.push(
                `C${fmtNum(mx)},${fmtNum(c.y0)},${fmtNum(mx)},${fmtNum(c.y1)},${fmtNum(xEntry)},${fmtNum(c.y1)}`,
                `L${fmtNum(c.x1)},${fmtNum(c.y1)}`
              );
              changed = true;
              continue;
            }
          } else if (exitsLabel) {
            const idealExit = c.x0 + dir * (lw / 2 + runwayPad);
            const limitExit = c.x1 - dir * minCurve;
            const xExit =
              dir > 0 ? Math.min(limitExit, idealExit) : Math.max(limitExit, idealExit);
            if (dir * (xExit - c.x0) > 1) {
              const mx = (xExit + c.x1) / 2;
              out.push(
                `L${fmtNum(xExit)},${fmtNum(c.y0)}`,
                `C${fmtNum(mx)},${fmtNum(c.y0)},${fmtNum(mx)},${fmtNum(c.y1)},${fmtNum(c.x1)},${fmtNum(c.y1)}`
              );
              changed = true;
              continue;
            }
          }
        }
      } else if (curve === "bumpY" && Math.abs(c.x1 - c.x0) > 1) {
        const dir = Math.sign(c.y1 - c.y0);
        const span = dir * (c.y1 - c.y0);
        const minCurve = 18;
        const runwayPad = 8;
        if (dir !== 0 && span > minCurve + 4) {
          if (entersLabel) {
            const idealEntry = c.y1 - dir * (lh / 2 + runwayPad);
            const limitEntry = c.y0 + dir * minCurve;
            const yEntry =
              dir > 0 ? Math.max(limitEntry, idealEntry) : Math.min(limitEntry, idealEntry);
            if (dir * (c.y1 - yEntry) > 1) {
              const my = (c.y0 + yEntry) / 2;
              out.push(
                `C${fmtNum(c.x0)},${fmtNum(my)},${fmtNum(c.x1)},${fmtNum(my)},${fmtNum(c.x1)},${fmtNum(yEntry)}`,
                `L${fmtNum(c.x1)},${fmtNum(c.y1)}`
              );
              changed = true;
              continue;
            }
          } else if (exitsLabel) {
            const idealExit = c.y0 + dir * (lh / 2 + runwayPad);
            const limitExit = c.y1 - dir * minCurve;
            const yExit =
              dir > 0 ? Math.min(limitExit, idealExit) : Math.max(limitExit, idealExit);
            if (dir * (yExit - c.y0) > 1) {
              const my = (yExit + c.y1) / 2;
              out.push(
                `L${fmtNum(c.x0)},${fmtNum(yExit)}`,
                `C${fmtNum(c.x0)},${fmtNum(my)},${fmtNum(c.x1)},${fmtNum(my)},${fmtNum(c.x1)},${fmtNum(c.y1)}`
              );
              changed = true;
              continue;
            }
          }
        }
      }

      out.push(
        `C${fmtNum(c.cx1)},${fmtNum(c.cy1)},${fmtNum(c.cx2)},${fmtNum(c.cy2)},${fmtNum(c.x1)},${fmtNum(c.y1)}`
      );
    }

    if (changed) {
      path.setAttribute("d", out.join(""));
    }
  });
}

/** mermaid 渲染结果缓存：同一段代码只渲染一次，SVG 内 id 前缀换掉避免冲突 */
function cachedMermaidSvg(code: string, theme: ThemeId): string | null {
  return mermaidCache.get(`${theme}\n${code}`) ?? null;
}

function storeMermaidSvg(code: string, theme: ThemeId, svg: string, idPrefix: string) {
  if (mermaidCache.size > 100) {
    const oldest = mermaidCache.keys().next().value;
    if (oldest !== undefined) mermaidCache.delete(oldest);
  }
  // 归一化：把随机 id 前缀（含 url(#) 引用）换成固定占位，避免多实例重复 id
  const normalized = svg.replaceAll(idPrefix, MERMAID_CACHE_PREFIX);
  mermaidCache.set(`${theme}\n${code}`, normalized);
}

/**
 * 从 tokens.css 读取解析后的具体色值。
 * mermaid 会把颜色烤进 SVG 属性，吃不了 var()，必须解析成 rgb()；
 * 临时把 data-theme 切到目标主题再读取（渲染可能早于主题切换落地，getComputedStyle 直接读会拿旧值），
 * 读完立即恢复——全程同步、不落帧，不会闪屏。
 */
function readTokenColors(theme: ThemeId, names: string[]): Record<string, string> {
  const root = document.documentElement;
  const prev = root.getAttribute("data-theme");
  const probe = document.createElement("span");
  root.setAttribute("data-theme", theme);
  root.appendChild(probe);
  const out: Record<string, string> = {};
  for (const name of names) {
    probe.style.color = `var(${name})`;
    out[name] = getComputedStyle(probe).color;
  }
  probe.remove();
  if (prev === null) root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", prev);
  return out;
}

/** mermaid / beautiful-mermaid 用到的全部颜色，一次批量读取，值随 tokens.css 改动自动跟随 */
function contentPalette(theme: ThemeId) {
  const t = readTokenColors(theme, [
    "--ui-bg",
    "--ui-bg-sub",
    "--ui-fg",
    "--ui-fg-muted",
    "--ui-border",
    "--chart-accent",
    "--chart-note-bg",
    "--chart-1",
    "--chart-2",
    "--chart-3",
    "--chart-4",
    "--chart-5",
    "--chart-6",
  ]);
  return {
    bg: t["--ui-bg"],
    bgSub: t["--ui-bg-sub"],
    fg: t["--ui-fg"],
    fgMuted: t["--ui-fg-muted"],
    border: t["--ui-border"],
    chartAccent: t["--chart-accent"],
    noteBkg: t["--chart-note-bg"],
    pie: [
      t["--chart-1"],
      t["--chart-2"],
      t["--chart-3"],
      t["--chart-4"],
      t["--chart-5"],
      t["--chart-6"],
    ],
  };
}

function initMermaid(
  mermaid: typeof import("mermaid"),
  theme: ThemeId,
  curve: MermaidFlowCurve
) {
  const key = `${theme}:${curve}`;
  if (mermaidConfigKey === key) return;
  const isDark = isDarkTheme(theme);
  const n = contentPalette(theme);
  const uiFont =
    (typeof document !== "undefined" && getComputedStyle(document.body).fontFamily) ||
    '"MiSans", sans-serif';
  mermaid.default.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: "base",
    fontFamily: uiFont,
    flowchart: {
      htmlLabels: true,
      curve,
      padding: 16,
      nodeSpacing: 44,
      rankSpacing: curve === "bumpX" ? 72 : 60,
    },
    themeVariables: {
      darkMode: isDark,
      fontFamily: uiFont,
      fontSize:
        (typeof document !== "undefined" &&
          getComputedStyle(document.documentElement).getPropertyValue("--content-font-size").trim()) ||
        "14px",
      background: n.bg,
      primaryColor: n.bgSub,
      primaryTextColor: n.fg,
      primaryBorderColor: n.border,
      secondaryColor: n.bgSub,
      secondaryTextColor: n.fg,
      secondaryBorderColor: n.border,
      tertiaryColor: n.bg,
      tertiaryTextColor: n.fg,
      tertiaryBorderColor: n.border,
      lineColor: n.fgMuted,
      textColor: n.fg,
      edgeLabelBackground: n.bg,
      pie1: n.pie[0],
      pie2: n.pie[1],
      pie3: n.pie[2],
      pie4: n.pie[3],
      pie5: n.pie[4],
      pie6: n.pie[5],
      pieStrokeColor: n.bg,
      pieOuterStrokeColor: n.border,
      clusterBkg: n.bgSub,
      clusterBorder: n.border,
      actorBkg: n.bgSub,
      actorBorder: n.border,
      actorTextColor: n.fg,
      actorLineColor: n.fgMuted,
      signalColor: n.fgMuted,
      signalTextColor: n.fg,
      labelBoxBkgColor: n.bg,
      labelBoxBorderColor: n.border,
      labelTextColor: n.fg,
      loopTextColor: n.fgMuted,
      noteBkgColor: n.noteBkg,
      noteBorderColor: n.chartAccent,
      noteTextColor: n.fg,
      activationBkgColor: n.border,
      activationBorderColor: n.fgMuted,
    },
  });
  mermaidConfigKey = key;
}

function readPrimaryUiFont(): string {
  if (typeof document === "undefined") return "MiSans";
  const raw = getComputedStyle(document.body).fontFamily || "";
  const first = raw.split(",")[0]?.trim().replace(/^["']|["']$/g, "");
  return first || "MiSans";
}

function beautifulMermaidOptions(theme: ThemeId): BeautifulMermaidOptions {
  const n = contentPalette(theme);
  return {
    bg: n.bg,
    fg: n.fg,
    surface: n.bgSub,
    border: n.border,
    line: n.fgMuted,
    accent: n.fgMuted,
    muted: n.fgMuted,
    font: readPrimaryUiFont(),
    padding: 24,
    transparent: true,
  };
}

/** 清理 beautiful-mermaid 输出：移除 Google Fonts 外链请求并隔离 defs id 防止多图冲突 */
function sanitizeBeautifulSvg(rawSvg: string): string {
  let svg = rawSvg.replace(/@import\s+url\([^)]*fonts\.googleapis\.com[^)]*\);\s*/gi, "");
  const defIds = new Set<string>();
  const defsMatch = /<defs>([\s\S]*?)<\/defs>/i.exec(svg);
  if (defsMatch) {
    for (const m of defsMatch[1].matchAll(/\bid="([^"]+)"/g)) {
      defIds.add(m[1]);
    }
  }
  for (const defId of defIds) {
    const scoped = `${MERMAID_CACHE_PREFIX}-${defId}`;
    svg = svg
      .replaceAll(`id="${defId}"`, `id="${scoped}"`)
      .replaceAll(`url(#${defId})`, `url(#${scoped})`)
      .replaceAll(`href="#${defId}"`, `href="#${scoped}"`);
  }
  return svg;
}

/** 优先使用 beautiful-mermaid 同步渲染（ELK 正交布局）；不支持的图类型或含显式 init 配置时返回 null 交由官方 mermaid 兜底 */
function tryRenderBeautifulMermaid(code: string, theme: ThemeId): string | null {
  if (/%%\{\s*init\s*:/.test(code) || /^\uFEFF?---\s*\r?\n[\s\S]*?\bconfig\s*:/.test(code)) {
    return null;
  }
  try {
    const svg = renderMermaidSVG(code, beautifulMermaidOptions(theme));
    return sanitizeBeautifulSvg(svg);
  } catch {
    return null;
  }
}

async function renderMermaid(root: HTMLElement, theme: ThemeId) {
  const blocks = Array.from(root.querySelectorAll<HTMLElement>(".mermaid-block"));
  if (blocks.length === 0) return;

  // 第一阶段（同步）：优先命中缓存，其次走 beautiful-mermaid 同步渲染，零闪烁且切换首帧即定高
  const fallbackBlocks: Array<{ block: HTMLElement; code: string }> = [];
  for (const block of blocks) {
    const code = decodeURIComponent(block.dataset.code || "");
    const cached = cachedMermaidSvg(code, theme);
    if (cached) {
      const uid = Math.random().toString(36).slice(2, 10);
      block.innerHTML = cached.replaceAll(MERMAID_CACHE_PREFIX, `mermaid-${uid}`);
      continue;
    }
    const normalized = tryRenderBeautifulMermaid(code, theme);
    if (normalized) {
      storeMermaidSvg(code, theme, normalized, MERMAID_CACHE_PREFIX);
      const uid = Math.random().toString(36).slice(2, 10);
      block.innerHTML = normalized.replaceAll(MERMAID_CACHE_PREFIX, `mermaid-${uid}`);
    } else {
      fallbackBlocks.push({ block, code });
    }
  }
  if (fallbackBlocks.length === 0) return;

  // 第二阶段（按需懒加载）：仅对 beautiful-mermaid 不支持的图类型（gantt/mindmap/pie 等）回退官方 mermaid
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid");
  }
  const mermaid = await mermaidPromise;
  for (const { block, code } of fallbackBlocks) {
    const curve = detectMermaidCurve(code);
    initMermaid(mermaid, theme, curve);
    const uid = Math.random().toString(36).slice(2, 10);
    const id = `mermaid-${uid}`;
    try {
      const { svg } = await mermaid.default.render(id, code);
      block.innerHTML = svg;
      const svgEl = block.querySelector<SVGSVGElement>("svg");
      if (svgEl) {
        refineMermaidEdgeCurves(svgEl, curve, id);
      }
      storeMermaidSvg(code, theme, block.innerHTML, id);
    } catch (e) {
      block.innerHTML = `<pre class="mermaid-error">图表渲染失败：${md.utils.escapeHtml(String(e))}</pre>`;
    }
  }
}
