import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { hideTip, subscribeTip, type TipPayload } from "../lib/tooltip";

/** 自绘提示层：全局唯一实例，定位全部使用绝对坐标 +
 *  落位后再按真实渲染矩形纠偏，确保任何情况下都不越过视口（左右各留 8px） */
export default function TooltipLayer() {
  const [tip, setTip] = useState<TipPayload | null>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const arrowRef = useRef<HTMLSpanElement>(null);

  useEffect(() => subscribeTip(setTip), []);

  useLayoutEffect(() => {
    const el = layerRef.current;
    const arrow = arrowRef.current;
    if (!tip || !el || !arrow) return;

    const a = tip.anchor;
    for (const v of [a.left, a.right, a.top, a.bottom, a.width, a.height]) {
      if (!Number.isFinite(v)) return; // 锚点异常时宁可不显示，也不留在上一处
    }

    // 用 documentElement 的客户区尺寸（不含滚动条），而不是 window.innerWidth
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const gap = tip.gap ?? 8;
    const inset = 8;
    const above = tip.side === "top";
    const rightSide = tip.side === "right";
    const centerX = a.left + a.width / 2;
    const centerY = a.top + a.height / 2;

    // 1) 可用宽度：右侧看锚点右边到视口，上下看活动范围与视口
    let maxW: number;
    let lo = inset;
    let hi = vw - inset;
    if (rightSide) {
      maxW = Math.min(320, vw - inset - (a.right + gap));
    } else {
      lo = Math.max(tip.bounds ? tip.bounds.left + gap : inset, inset);
      hi = Math.min(tip.bounds ? tip.bounds.right - gap : vw - inset, vw - inset);
      maxW = Math.min(320, hi - lo);
    }
    el.style.maxWidth = `${Math.max(120, maxW)}px`;

    // 2) 归零后测量真实尺寸（max-width 已含内边距，.tip-layer 为 border-box）
    el.style.left = "0px";
    el.style.top = "0px";
    const w = el.offsetWidth;
    const h = el.offsetHeight;

    // 3) 目标位置
    let left: number;
    let top: number;
    if (rightSide) {
      left = a.right + gap;
      top = centerY - h / 2;
    } else {
      left = tip.align === "start" ? a.left : centerX - w / 2;
      left = Math.min(Math.max(left, lo), Math.max(lo, hi - w));
      top = above ? a.top - gap - h : a.bottom + gap;
    }
    top = Math.min(Math.max(top, inset), Math.max(inset, vh - h - inset));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;

    // 4) 落位后按真实矩形纠偏：滚动条、取整、字体回流造成的几像素误差一并抹平
    const box = el.getBoundingClientRect();
    let dx = 0;
    let dy = 0;
    if (box.right > vw - inset) dx = vw - inset - box.right;
    else if (box.left < inset) dx = inset - box.left;
    if (box.bottom > vh - inset) dy = vh - inset - box.bottom;
    else if (box.top < inset) dy = inset - box.top;
    if (dx !== 0 || dy !== 0) {
      el.style.left = `${left + dx}px`;
      el.style.top = `${top + dy}px`;
    }

    // 5) 箭头对准锚点中心（start 对齐时指向锚点左端起 18px）
    const finalBox = el.getBoundingClientRect();
    if (rightSide) {
      const ay = Math.min(Math.max(centerY - finalBox.top, 11), Math.max(11, finalBox.height - 11));
      arrow.style.left = "";
      arrow.style.top = `${ay - 4}px`;
    } else {
      const ax = tip.align === "start" ? a.left + 18 : centerX;
      const px = Math.min(Math.max(ax - finalBox.left, 11), Math.max(11, finalBox.width - 11));
      arrow.style.top = "";
      arrow.style.left = `${px - 4}px`;
    }
  }, [tip]);

  // 点击、滚动、Esc、切窗口时立即收起
  useEffect(() => {
    const close = () => hideTip();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("mousedown", close, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", close, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", close);
    };
  }, []);

  if (!tip) return null;

  const side = tip.side ?? "right";
  const arrowClass = side === "right" ? "left" : side === "top" ? "down" : "up";
  return (
    <div className="tip-layer" ref={layerRef} role="tooltip">
      <span className={`tip-arrow ${arrowClass}`} ref={arrowRef} />
      {tip.title && <div className="tip-title">{tip.title}</div>}
      {tip.lines?.map((line) => (
        <div className="tip-line" key={line}>
          {line}
        </div>
      ))}
    </div>
  );
}
