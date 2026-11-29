import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { IconCopy, IconMinus, IconSquare, IconX } from "@tabler/icons-react";

/**
 * Windows 自绘窗口控制按钮（最小化 / 最大化-还原 / 关闭）。
 * 仅在 platform-windows 下由 App 标题栏渲染；Mac 走系统红绿灯。
 */
export default function WindowControls() {
  const [maximized, setMaximized] = useState(false);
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

  return (
    <div className="win-controls">
      <button
        className="win-btn"
        title="最小化"
        aria-label="最小化"
        onClick={() => void win.minimize()}
      >
        <IconMinus size={14} />
      </button>
      <button
        className="win-btn"
        title={maximized ? "向下还原" : "最大化"}
        aria-label={maximized ? "向下还原" : "最大化"}
        onClick={() => void win.toggleMaximize()}
      >
        {maximized ? <IconCopy size={14} /> : <IconSquare size={14} />}
      </button>
      <button className="win-btn close" title="关闭" aria-label="关闭" onClick={() => void win.close()}>
        <IconX size={14} />
      </button>
    </div>
  );
}
