/** 自绘提示层的数据总线：全局单例，模块级订阅 + 延迟出现 */
import type { MouseEvent as ReactMouseEvent } from "react";

export interface TipAnchor {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

/** 相对锚点的方位：右侧、上方（箭头朝下）、下方（箭头朝上） */
export type TipSide = "right" | "top" | "bottom";

export interface TipPayload {
  /** 首行：主文本（名称等），可省略 */
  title?: string;
  /** 次行：附加信息，如「3 个文件 · 2 个文件夹」 */
  lines?: string[];
  /** 锚点矩形（视口坐标），决定偏移与箭头位置 */
  anchor: TipAnchor;
  /** 水平活动范围（如侧边栏内外沿）：气泡在范围内左右各留 gap，不越界 */
  bounds?: { left: number; right: number };
  /** 水平对齐方式：默认居中，start 表示与锚点左边缘对齐 */
  align?: "center" | "start";
  /** 相对锚点的方位：右侧、上方或下方 */
  side?: TipSide;
  /** 与锚点的间距，默认 8 */
  gap?: number;
}

type Listener = (tip: TipPayload | null) => void;

const listeners = new Set<Listener>();
let timer: number | null = null;
/** 当前是否有气泡处于显示状态 */
let visible = false;
/** 上次气泡真正消失的时刻，用于「组内预热」 */
let lastHiddenAt = 0;

/** 首次出现延迟：贴近 Windows / macOS 原生提示的节奏（约 1 秒），防误触 */
const OPEN_DELAY = 1000;
/** 组内预热：上一个气泡刚消失就移到相邻元素，几乎立即出现 */
const WARM_DELAY = 60;
/** 预热窗口：对齐 Radix 的 skipDelayDuration 默认值，超过视为全新悬停 */
const WARM_WINDOW = 300;

function emit(tip: TipPayload | null) {
  visible = tip !== null;
  for (const listener of listeners) listener(tip);
}

export function subscribeTip(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 延迟显示：鼠标扫过一排条目时不会一路弹提示；同组内连续查看则近乎即时 */
export function showTip(tip: TipPayload, delay?: number) {
  if (timer !== null) window.clearTimeout(timer);
  const warm = performance.now() - lastHiddenAt < WARM_WINDOW;
  const wait = delay ?? (warm ? WARM_DELAY : OPEN_DELAY);
  timer = window.setTimeout(() => {
    timer = null;
    emit(tip);
  }, wait);
}

export function hideTip() {
  if (timer !== null) {
    window.clearTimeout(timer);
    timer = null;
  }
  // 只有真正显示过才计入预热窗口，避免鼠标快速划过时误判
  if (visible) lastHiddenAt = performance.now();
  emit(null);
}

export interface TipOptions {
  /** 方位：right 需显式指定，其余默认按锚点上下可用空间自动选择 */
  side?: TipSide | "auto";
  /** 垂直对齐到该选择器的外框（如 .sidebar-header 的上边框），用于整条底栏对齐 */
  alignBox?: string;
  /** 水平活动范围容器（如 .sidebar）：气泡在范围内左右各留 gap，不越界 */
  rail?: string;
  gap?: number;
}

/** 生成挂到任意元素上的自绘提示事件（替代原生 title 属性） */
export function tipProps(text: string | null | undefined, options: TipOptions = {}) {
  const { side = "auto", alignBox, rail, gap } = options;
  return {
    onMouseEnter: (e: ReactMouseEvent<HTMLElement>) => {
      if (!text) return;
      const el = e.currentTarget;
      const rect = el.getBoundingClientRect();
      // 自动方位：下方空间更大就向下弹，否则向上弹
      const viewportH = document.documentElement.clientHeight;
      const resolved: TipSide =
        side === "auto"
          ? viewportH - rect.bottom >= rect.top
            ? "bottom"
            : "top"
          : side;
      const box = alignBox ? el.closest(alignBox)?.getBoundingClientRect() : undefined;
      const railRect = rail ? el.closest(rail)?.getBoundingClientRect() : undefined;
      showTip({
        title: text,
        side: resolved,
        gap,
        bounds: railRect ? { left: railRect.left, right: railRect.right } : undefined,
        anchor: {
          left: rect.left,
          top: box ? box.top : rect.top,
          bottom: box ? box.bottom : rect.bottom,
          width: rect.width,
          height: box ? box.height : rect.height,
          right: rect.right,
        },
      });
    },
    onMouseLeave: hideTip,
  };
}
