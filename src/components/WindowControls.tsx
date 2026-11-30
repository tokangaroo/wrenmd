import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { IconCopy, IconMinus, IconSquare, IconX } from "@tabler/icons-react";
import { tipProps } from "../lib/tooltip";
import { api } from "../lib/tauri";

/**
 * Windows 自绘窗口控制按钮（最小化 / 最大化-还原 / 关闭），由 App 标题栏渲染。
 * 最大化按钮的矩形会上报给后端，窗口过程标记为 HTMAXBUTTON，从而获得系统贴靠布局。
 */
export default function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  // 最大化按钮被原生汇子窗口盖住，悬停/按下状态由后端回传
  const [btnState, setBtnState] = useState({ hover: false, pressed: false });
  const maxRef = useRef<HTMLButtonElement>(null);
  const win = getCurrentWindow();

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    const sync = () => {
      win
        .isMaximized()
        .then(setMaximized)
        .catch(() => {});
    };
    sync();
    win
      .onResized(sync)
      .then((u) => {
        unlisten = u;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, [win]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<{ hover: boolean; pressed: boolean }>("win-max-button", (e) => setBtnState(e.payload))
      .then((u) => {
        unlisten = u;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, []);

  // 窗口尺寸变化后重新上报最大化按钮位置（缩放比、高 DPI 由后端按比例换算）
  useEffect(() => {
    const report = () => {
      const el = maxRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      void api
        .setMaxButtonRect({
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
        })
        .catch(() => {});
    };
    report();
    window.addEventListener("resize", report);
    // 视口缩放（设置里的缩放比例）不会触发 window resize，用 ResizeObserver 兜住
    const observer = new ResizeObserver(report);
    observer.observe(document.documentElement);
    return () => {
      window.removeEventListener("resize", report);
      observer.disconnect();
      void api.setMaxButtonRect(null).catch(() => {});
    };
  }, []);

  return (
    <div className="win-controls">
      <button
        className="win-btn"
        {...tipProps("最小化", { side: "bottom", alignBox: ".titlebar" })}
        aria-label="最小化"
        onClick={() => void win.minimize()}
      >
        <IconMinus size={14} />
      </button>
      <button
        ref={maxRef}
        className={`win-btn${btnState.hover ? " hovered" : ""}${btnState.pressed ? " pressed" : ""}`}
        {...tipProps(maximized ? "向下还原" : "最大化", { side: "bottom", alignBox: ".titlebar" })}
        aria-label={maximized ? "向下还原" : "最大化"}
        onClick={() => void win.toggleMaximize()}
      >
        {maximized ? <IconCopy size={14} /> : <IconSquare size={14} />}
      </button>
      <button
        className="win-btn close"
        {...tipProps("关闭", { side: "bottom", alignBox: ".titlebar" })}
        aria-label="关闭"
        onClick={() => void win.close()}
      >
        <IconX size={14} />
      </button>
    </div>
  );
}
