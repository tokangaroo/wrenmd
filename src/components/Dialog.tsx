import { useEffect, useRef, useState } from "react";

/* 自定义模态，替代浏览器原生 prompt()/confirm()。
   复用 App.css 的 .modal-mask / .modal 样式，视觉与设置弹窗统一。
   Esc 在 capture 阶段监听并 stopImmediatePropagation，避免穿透关闭下层设置页或浮层。 */

function useEscapeClose(onClose: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
}

interface ConfirmProps {
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmDialog({
  message,
  confirmText = "确定",
  cancelText = "取消",
  danger,
  onConfirm,
  onClose,
}: ConfirmProps) {
  useEscapeClose(onClose);

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal dialog-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">{message}</div>
        <div className="modal-footer" style={{ gap: 8 }}>
          <button className="toolbar-btn" onClick={onClose}>
            {cancelText}
          </button>
          <button
            className={`toolbar-btn${danger ? " danger" : " active"}`}
            onClick={onConfirm}
            autoFocus
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}

export type SaveChoice = "save" | "discard" | "cancel";

interface SaveConfirmProps {
  message: string;
  saveText?: string;
  discardText?: string;
  cancelText?: string;
  onChoice: (choice: SaveChoice) => void;
}

/** 三态保存确认：保存 / 不保存 / 取消。Esc 与点击遮罩统一返回 cancel（绝不误丢修改）。 */
export function SaveConfirmDialog({
  message,
  saveText = "保存",
  discardText = "不保存",
  cancelText = "取消",
  onChoice,
}: SaveConfirmProps) {
  useEscapeClose(() => onChoice("cancel"));

  return (
    <div className="modal-mask" onClick={() => onChoice("cancel")}>
      <div className="modal dialog-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">{message}</div>
        <div className="modal-footer" style={{ gap: 8 }}>
          <button className="toolbar-btn" onClick={() => onChoice("cancel")}>
            {cancelText}
          </button>
          <button className="toolbar-btn danger" onClick={() => onChoice("discard")}>
            {discardText}
          </button>
          <button className="toolbar-btn active" onClick={() => onChoice("save")} autoFocus>
            {saveText}
          </button>
        </div>
      </div>
    </div>
  );
}

interface PromptProps {
  message: string;
  defaultValue?: string;
  placeholder?: string;
  /** 为 true 时聚焦后默认只选中扩展名前的文件名主体，便于重命名 */
  selectStem?: boolean;
  onConfirm: (value: string) => void;
  onClose: () => void;
}

export function PromptDialog({
  message,
  defaultValue = "",
  placeholder,
  selectStem = false,
  onConfirm,
  onClose,
}: PromptProps) {
  const [value, setValue] = useState(defaultValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEscapeClose(onClose);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    if (selectStem && defaultValue) {
      const dot = defaultValue.lastIndexOf(".");
      if (dot > 0) {
        input.setSelectionRange(0, dot);
        return;
      }
    }
    input.select();
  }, [defaultValue, selectStem]);

  const submit = () => onConfirm(value.trim());

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal dialog-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">{message}</div>
        <input
          ref={inputRef}
          className="prompt-input"
          value={value}
          placeholder={placeholder}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              submit();
            }
          }}
        />
        <div className="modal-footer" style={{ gap: 8 }}>
          <button className="toolbar-btn" onClick={onClose}>
            取消
          </button>
          <button className="toolbar-btn active" onClick={submit}>
            确定
          </button>
        </div>
      </div>
    </div>
  );
}
