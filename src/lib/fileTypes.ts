/** 按扩展名识别的图片类型与文件类型图标（文件树 / 快捷切换共用，避免两处漂移） */
import {
  IconCode,
  IconFile,
  IconFileCode,
  IconFileTypeBmp,
  IconFileTypeCsv,
  IconFileTypeDoc,
  IconFileTypeDocx,
  IconFileTypeJpg,
  IconFileTypePdf,
  IconFileTypePng,
  IconFileTypeSvg,
  IconFileTypeTxt,
  IconFileTypeXls,
  IconFileTypeZip,
  IconMarkdown,
  IconPhoto,
  type TablerIcon,
} from "@tabler/icons-react";

export const IMAGE_EXTS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "tiff", "avif", "heic", "ico",
]);

export function isImagePath(path: string): boolean {
  const m = path.match(/\.([^.]+)$/);
  return !!m && IMAGE_EXTS.has(m[1].toLowerCase());
}

/** 扩展名 → Tabler 专属文件图标（一一对应，能精确就精确） */
const EXACT_ICONS: Record<string, TablerIcon> = {
  md: IconMarkdown,
  markdown: IconMarkdown,
  mdx: IconMarkdown,

  txt: IconFileTypeTxt,
  csv: IconFileTypeCsv,
  tsv: IconFileTypeCsv,
  xls: IconFileTypeXls,
  xlsx: IconFileTypeXls,
  doc: IconFileTypeDoc,
  docx: IconFileTypeDocx,
  pdf: IconFileTypePdf,

  png: IconFileTypePng,
  jpg: IconFileTypeJpg,
  jpeg: IconFileTypeJpg,
  svg: IconFileTypeSvg,
  bmp: IconFileTypeBmp,

  zip: IconFileTypeZip,
  "7z": IconFileTypeZip,
  rar: IconFileTypeZip,
  tar: IconFileTypeZip,
  gz: IconFileTypeZip,
  tgz: IconFileTypeZip,
  bz2: IconFileTypeZip,
  xz: IconFileTypeZip,
  jar: IconFileTypeZip,
};

/** 无专属形的格式按家族归类：网页/数据配置 → 文件代码，编程语言 → 代码括号，图片 → 照片 */
const FAMILY_ICONS: Array<[Set<string>, TablerIcon]> = [
  [new Set(["html", "htm", "xml", "json", "yaml", "yml", "toml", "ini", "cfg", "conf", "env"]), IconFileCode],
  [new Set(["css", "scss", "less", "js", "mjs", "cjs", "jsx", "ts", "tsx", "py", "rb", "go", "rs", "java", "kt", "c", "h", "cpp", "hpp", "cs", "php", "sh", "bash", "zsh", "bat", "ps1", "sql", "pem", "key", "pub", "crt", "cer"]), IconCode],
  [IMAGE_EXTS, IconPhoto],
];

function extOf(name: string): string {
  const m = name.match(/\.([^.]+)$/);
  return m ? m[1].toLowerCase() : "";
}

export function fileIcon(name: string): TablerIcon {
  const e = extOf(name);
  const exact = EXACT_ICONS[e];
  if (exact) return exact;
  for (const [exts, icon] of FAMILY_ICONS) {
    if (exts.has(e)) return icon;
  }
  return IconFile;
}
