import Icon from "./Icon";

interface Props {
  path: string;
  icon?: "file" | "image";
  message?: string;
  onReveal: (path: string) => void;
}

/** 不支持预览的文件（二进制文件 / 无法解码的图片等）占位页：图标 + 文件名 + 说明 + 「在文件夹中显示」 */
export default function UnsupportedView({
  path,
  icon = "file",
  message = "暂不支持预览压缩包、PDF、Office 文档等二进制格式文件",
  onReveal,
}: Props) {
  const name = path.match(/[^/\\]+$/)?.[0] ?? path;
  return (
    <div className="unsupported-view">
      <Icon name={icon} size={40} />
      <div className="uv-name">{name}</div>
      <div className="uv-text">{message}</div>
      <button className="uv-btn" onClick={() => onReveal(path)}>
        在文件夹中显示
      </button>
    </div>
  );
}
