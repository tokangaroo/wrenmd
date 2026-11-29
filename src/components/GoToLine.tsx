import { useEffect, useRef, useState } from "react";
import { IconFileText } from "@tabler/icons-react";

interface Props {
  totalLines: number;
  onJump: (line: number) => void;
  onClose: () => void;
}

/** 跳转到指定行：Cmd/Ctrl+L 打开，输入行号回车定位，Esc 或点击外部关闭。 */
export default function GoToLine({ totalLines, onJump, onClose }: Props) {
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  // 点击面板外部关闭（延迟绑定，避免打开当次的点击立刻触发）
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) onClose();
    };
    const timer = window.setTimeout(() => document.addEventListener("mousedown", onDown), 0);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mousedown", onDown);
    };
  }, [onClose]);

  const jump = () => {
    const n = Number.parseInt(value.trim(), 10);
    if (!Number.isFinite(n) || n < 1) return;
    onJump(Math.min(n, totalLines));
    onClose();
  };

  return (
    <div className="goto-line" ref={boxRef}>
      <div className="goto-line-box">
        <IconFileText size={14} />
        <input
          ref={inputRef}
          value={value}
          inputMode="numeric"
          placeholder="跳转到行"
          onChange={(e) => setValue(e.target.value.replace(/[^\d]/g, ""))}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              jump();
            }
          }}
        />
        <span className="goto-line-count">/ {totalLines}</span>
      </div>
    </div>
  );
}
