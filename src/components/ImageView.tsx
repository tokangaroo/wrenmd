import { useEffect, useRef, useState } from "react";
import { IconPhoto } from "@tabler/icons-react";
import { convertFileSrc } from "@tauri-apps/api/core";
import UnsupportedView from "./UnsupportedView";

interface Props {
  path: string;
  onReveal: (path: string) => void;
}

const MIN_SCALE = 0.2;
const MAX_SCALE = 8;

/** 图片只读展示：滚轮缩放、左键按住拖动平移、左键双击恢复默认视图 */
export default function ImageView({ path, onReveal }: Props) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [failed, setFailed] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef({ scale: 1, offset: { x: 0, y: 0 } });
  stateRef.current = { scale, offset };

  const dragRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  // 切换图片时恢复默认视图并清理未完成的拖拽状态
  useEffect(() => {
    dragRef.current = null;
    setDragging(false);
    stateRef.current = { scale: 1, offset: { x: 0, y: 0 } };
    setScale(1);
    setOffset({ x: 0, y: 0 });
    setSize(null);
    setFailed(false);
  }, [path]);

  // 鼠标滚轮以指针位置为中心平滑缩放
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      if (failed) return;
      e.preventDefault();
      const { scale: prevScale, offset: prevOffset } = stateRef.current;
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, prevScale * factor));
      if (nextScale === prevScale) return;

      const rect = stage.getBoundingClientRect();
      const cx = e.clientX - (rect.left + rect.width / 2);
      const cy = e.clientY - (rect.top + rect.height / 2);
      const ratio = nextScale / prevScale;
      const nextOffset = {
        x: cx - (cx - prevOffset.x) * ratio,
        y: cy - (cy - prevOffset.y) * ratio,
      };

      // 立即同步写回 ref，避免高频率触控板/滚轮事件在下次渲染前丢步
      stateRef.current = { scale: nextScale, offset: nextOffset };
      setScale(nextScale);
      setOffset(nextOffset);
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [failed]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || failed) return;
    const stage = stageRef.current;
    if (!stage) return;
    stage.setPointerCapture(e.pointerId);
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      originX: offset.x,
      originY: offset.y,
    };
    setDragging(true);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    setOffset({
      x: drag.originX + (e.clientX - drag.startX),
      y: drag.originY + (e.clientY - drag.startY),
    });
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const stage = stageRef.current;
    if (stage?.hasPointerCapture(e.pointerId)) {
      stage.releasePointerCapture(e.pointerId);
    }
    dragRef.current = null;
    setDragging(false);
  };

  const resetView = () => {
    stateRef.current = { scale: 1, offset: { x: 0, y: 0 } };
    setScale(1);
    setOffset({ x: 0, y: 0 });
  };

  const isDefault = Math.abs(scale - 1) < 0.001 && offset.x === 0 && offset.y === 0;

  if (failed) {
    return (
      <UnsupportedView
        path={path}
        icon={IconPhoto}
        message="图片无法打开，文件可能已损坏或格式不受支持"
        onReveal={onReveal}
      />
    );
  }

  return (
    <div className={`image-view${dragging ? " dragging" : ""}`}>
      <div
        className="image-stage"
        ref={stageRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={resetView}
      >
        <img
          src={convertFileSrc(path)}
          alt={path}
          draggable={false}
          style={{
            transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
          }}
          onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          onError={() => setFailed(true)}
          title="滚轮缩放 · 左键拖拽移动 · 双击恢复默认"
        />
      </div>
      <div className="floating-stats">
        {size ? `${size.w} × ${size.h} px · ` : ""}
        {isDefault ? "适应窗口" : `${Math.round(scale * 100)}%`}
      </div>
    </div>
  );
}
