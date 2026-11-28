import { useEffect, useRef, useState, type ReactNode } from "react";

/* 自定义模态，替代浏览器原生 prompt()/confirm()。
   采用 Obsidian 风格一体化卡片：顶部加粗标题 + 右上角关闭按钮、中间正文/输入框、右下角操作按钮。 */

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

function splitMessage(message: string): { main: string; sub?: string } {
  const idx = message.indexOf("\n");
  if (idx < 0) return { main: message };
  return {
    main: message.slice(0, idx),
    sub: message.slice(idx + 1).trim() || undefined,
  };
}

function inferConfirmTitle(confirmText: string, danger?: boolean): string {
  if (confirmText === "删除") return "删除确认";
  if (confirmText === "清除") return "清除确认";
  if (confirmText === "重新加载") return "文件已修改";
  if (confirmText === "关闭") return "关闭确认";
  return danger ? "危险操作确认" : "确认操作";
}

function DialogShell({
  onClose,
  title,
  children,
  footer,
}: {
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal dialog-modal" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <div className="dialog-heading">{title}</div>
          <button
            type="button"
            className="dialog-close"
            aria-label="关闭"
            onClick={onClose}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
        <div className="dialog-body">{children}</div>
        <div className="dialog-footer">{footer}</div>
      </div>
    </div>
  );
}

interface ConfirmProps {
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmDialog({
  title,
  message,
  confirmText = "确定",
  cancelText = "取消",
  danger,
  onConfirm,
  onClose,
}: ConfirmProps) {
  useEscapeClose(onClose);
  const { main, sub } = splitMessage(message);

  return (
    <DialogShell
      onClose={onClose}
      title={title ?? inferConfirmTitle(confirmText, danger)}
      footer={
        <>
          <button className="toolbar-btn dialog-btn-secondary" onClick={onClose}>
            {cancelText}
          </button>
          <button
            className={`toolbar-btn${danger ? " danger" : " active"}`}
            onClick={onConfirm}
            autoFocus
          >
            {confirmText}
          </button>
        </>
      }
    >
      <div className="dialog-text">{main}</div>
      {sub && <div className="dialog-desc">{sub}</div>}
    </DialogShell>
  );
}

export type SaveChoice = "save" | "discard" | "cancel";

interface SaveConfirmProps {
  title?: string;
  message: string;
  saveText?: string;
  discardText?: string;
  cancelText?: string;
  onChoice: (choice: SaveChoice) => void;
}

/** 三态保存确认：是（保存）/ 否（不保存）/ 取消。Esc、右上角 × 与点击遮罩统一返回 cancel（绝不误丢修改）。 */
export function SaveConfirmDialog({
  title = "保存更改",
  message,
  saveText = "是",
  discardText = "否",
  cancelText = "取消",
  onChoice,
}: SaveConfirmProps) {
  useEscapeClose(() => onChoice("cancel"));
  const { main, sub } = splitMessage(message);

  return (
    <DialogShell
      onClose={() => onChoice("cancel")}
      title={title}
      footer={
        <>
          <button className="toolbar-btn active" onClick={() => onChoice("save")} autoFocus>
            {saveText}
          </button>
          <button className="toolbar-btn dialog-btn-secondary" onClick={() => onChoice("discard")}>
            {discardText}
          </button>
          <button className="toolbar-btn dialog-btn-secondary" onClick={() => onChoice("cancel")}>
            {cancelText}
          </button>
        </>
      }
    >
      <div className="dialog-text">{main}</div>
      <div className="dialog-desc">{sub ?? "如果不保存，最近的修改将会丢失。"}</div>
    </DialogShell>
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
    <DialogShell
      onClose={onClose}
      title={message.replace(/[：:]\s*$/, "")}
      footer={
        <>
          <button className="toolbar-btn dialog-btn-secondary" onClick={onClose}>
            取消
          </button>
          <button className="toolbar-btn active" onClick={submit}>
            确定
          </button>
        </>
      }
    >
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
    </DialogShell>
  );
}
