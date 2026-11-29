import type { TablerIcon } from "@tabler/icons-react";
import { fileIcon } from "../lib/fileTypes";

interface Props {
  path: string;
  /** 覆盖图标（如图片解码失败时传照片图标）；默认按扩展名显示对应的类型徽标 */
  icon?: TablerIcon;
  message?: string;
  onReveal: (path: string) => void;
}

/** 不支持预览的文件（二进制文件 / 无法解码的图片等）占位页：图标 + 文件名 + 说明 + 「在文件夹中显示」 */
export default function UnsupportedView({
  path,
  icon: Icon,
  message = "暂不支持预览压缩包、PDF、Office 文档等二进制格式文件",
  onReveal,
}: Props) {
  const name = path.match(/[^/\\]+$/)?.[0] ?? path;
  const TypeIcon = Icon ?? fileIcon(name);
  return (
    <div className="unsupported-view">
      <TypeIcon size={40} />
      <div className="uv-name">{name}</div>
      <div className="uv-text">{message}</div>
      <button className="uv-btn" onClick={() => onReveal(path)}>
        在文件夹中显示
      </button>
    </div>
  );
}
