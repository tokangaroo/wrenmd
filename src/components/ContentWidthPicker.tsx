import type { TablerIcon } from "@tabler/icons-react";
import { IconArrowsHorizontal, IconArrowsMaximize, IconArrowsMinimize } from "@tabler/icons-react";
import { tipProps } from "../lib/tooltip";

type ContentWidth = "compact" | "normal" | "wide";

interface Props {
  value: ContentWidth;
  onChange: (value: ContentWidth) => void;
}

const OPTIONS: Array<{ value: ContentWidth; label: string; Icon: TablerIcon }> = [
  { value: "compact", label: "紧凑", Icon: IconArrowsMinimize },
  { value: "normal", label: "正常", Icon: IconArrowsHorizontal },
  { value: "wide", label: "宽屏", Icon: IconArrowsMaximize },
];

export default function ContentWidthPicker({ value, onChange }: Props) {
  return (
    <div className="content-width-picker" role="radiogroup" aria-label="内容宽度">
      {OPTIONS.map((option) => (
        <button
          key={option.value}
          className={`content-width-option${value === option.value ? " active" : ""}`}
          role="radio"
          aria-checked={value === option.value}
          {...tipProps(option.label)}
          onClick={() => onChange(option.value)}
        >
          <option.Icon size={16} />
          <span>{option.label}</span>
        </button>
      ))}
    </div>
  );
}
