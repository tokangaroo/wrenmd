import MarkdownIt from "markdown-it";
import footnote from "markdown-it-footnote";
import hljs from "highlight.js/lib/common";

import { convertFileSrc } from "@tauri-apps/api/core";

export interface MarkdownEnv {
  fileDir?: string;
}

export interface TaskLine {
  /** 0-based 行号，对应源文件内容 */
  line: number;
  checked: boolean;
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

// 块级元素带源码行号（data-line）：预览模式右键「复制所在行地址」
// 由点击位置向上反查源码行用。map 为 [起始行, 结束行)（0-based）。
md.core.ruler.push("source_line", (state) => {
  for (const t of state.tokens) {
    if (t.map && t.nesting === 1) {
      t.attrSet("data-line", String(t.map[0] + 1));
    }
  }
});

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
  // fence 走自定义 renderer，token 自身 attrs 不会被默认实现输出，这里手动补 data-line
  const line = token.map ? ` data-line="${token.map[0] + 1}"` : "";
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
}

// 渲染后处理：任务列表 checkbox + 折叠标题/缩进 + mermaid + 图片兜底
export async function enhanceRendered(root: HTMLElement, theme: "light" | "dark", opts?: EnhanceOptions) {
  enhanceTaskLists(root, opts);
  if (opts?.foldable ?? true) {
    enhanceHeadingFold(root);
    enhanceIndentFold(root);
  } else {
    cleanupFold(root);
  }
  enhanceImages(root);
  enhanceCodeBlocks(root, opts);
  await renderMermaid(root, theme);
}

const FOLD_CHEVRON_SVG =
  '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5 6 7.5 9 4.5"/></svg>';

function createFoldButton(label: string, extraClass?: string): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = extraClass ? `md-fold-btn ${extraClass}` : "md-fold-btn";
  btn.setAttribute("aria-label", label);
  btn.innerHTML = FOLD_CHEVRON_SVG;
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

/** 缩进折叠：含子列表或嵌套块（ul/ol/blockquote/pre）的列表项可折叠 */
function enhanceIndentFold(root: HTMLElement) {
  root.querySelectorAll("li").forEach((li) => {
    const el = li as HTMLElement;
    if (el.dataset.foldInit) return;
    const hasNested = Array.from(el.children).some((c) =>
      c.tagName === "UL" || c.tagName === "OL" || c.tagName === "BLOCKQUOTE" || c.tagName === "PRE"
    );
    if (!hasNested) return;
    el.dataset.foldInit = "1";
    el.classList.add("md-foldable-li");
    const btn = createFoldButton("折叠缩进", "md-fold-indent-btn");
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.classList.toggle("md-folded");
    });
    el.insertBefore(btn, el.firstChild);
  });
}

/** 关闭折叠时清理已注入的折叠按钮与状态 */
function cleanupFold(root: HTMLElement) {
  root.querySelectorAll(".md-fold-btn").forEach((btn) => btn.remove());
  root.querySelectorAll<HTMLElement>("[data-fold-init]").forEach((el) => {
    delete el.dataset.foldInit;
    el.classList.remove("md-foldable-heading", "md-foldable-li", "md-folded");
  });
  root.querySelectorAll(".md-fold-hidden").forEach((el) => {
    el.classList.remove("md-fold-hidden");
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
  '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2"/></svg>';
const CHECK_SVG =
  '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 8.4 6.5 11.7 12.8 4.8"/></svg>';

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
let mermaidTheme: "light" | "dark" | null = null;

/** 缓存占位前缀：存缓存时把随机 id 前缀归一，插入 DOM 时再换回唯一前缀，避免重复 id */
const MERMAID_CACHE_PREFIX = "mermaid-cache";

/** mermaid 渲染结果缓存：同一段代码只渲染一次，SVG 内 id 前缀换掉避免冲突 */
function cachedMermaidSvg(code: string, theme: "light" | "dark"): string | null {
  return mermaidCache.get(`${theme}\n${code}`) ?? null;
}

function storeMermaidSvg(code: string, theme: "light" | "dark", svg: string, idPrefix: string) {
  if (mermaidCache.size > 100) {
    const oldest = mermaidCache.keys().next().value;
    if (oldest !== undefined) mermaidCache.delete(oldest);
  }
  // 归一化：把随机 id 前缀（含 url(#) 引用）换成固定占位，避免多实例重复 id
  const normalized = svg.replaceAll(idPrefix, MERMAID_CACHE_PREFIX);
  mermaidCache.set(`${theme}\n${code}`, normalized);
}

async function renderMermaid(root: HTMLElement, theme: "light" | "dark") {
  const blocks = Array.from(root.querySelectorAll<HTMLElement>(".mermaid-block"));
  if (blocks.length === 0) return;
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid");
  }
  const mermaid = await mermaidPromise;
  if (mermaidTheme !== theme) {
    mermaid.default.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: theme === "dark" ? "dark" : "default",
      fontFamily: "inherit",
    });
    mermaidTheme = theme;
  }
  for (const block of blocks) {
    const code = decodeURIComponent(block.dataset.code || "");
    const cached = cachedMermaidSvg(code, theme);
    if (cached) {
      const uid = Math.random().toString(36).slice(2, 10);
      block.innerHTML = cached.replace(new RegExp(MERMAID_CACHE_PREFIX, "g"), `mermaid-${uid}`);
      continue;
    }
    const uid = Math.random().toString(36).slice(2, 10);
    const id = `mermaid-${uid}`;
    try {
      const { svg } = await mermaid.default.render(id, code);
      storeMermaidSvg(code, theme, svg, id);
      block.innerHTML = svg;
    } catch (e) {
      block.innerHTML = `<pre class="mermaid-error">图表渲染失败：${md.utils.escapeHtml(String(e))}</pre>`;
    }
  }
}

// 提取纯文本（用于复制）
export function extractText(html: string): string {
  const div = document.createElement("div");
  div.innerHTML = html;
  return div.innerText;
}
