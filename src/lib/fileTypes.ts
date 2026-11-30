/** 文件类型识别与图标映射（文件树 / 快捷切换 / 欢迎页共用，避免多处漂移） */
import {
  IconFile,
  IconFileCode,
  IconFileDescription,
  IconFileSpreadsheet,
  IconMarkdown,
  IconPhoto,
  type TablerIcon,
} from "@tabler/icons-react";
import { languageNameForPath } from "./editorLanguages";

/** Markdown 家族：走阅读视图渲染 */
export const MARKDOWN_EXTS = ["md", "markdown", "mdown", "mkd"];

/** 图标层面额外把 .mdx 视作 Markdown（正文仍按纯文本打开） */
const MARKDOWN_ICON_SET = new Set([...MARKDOWN_EXTS, "mdx"]);

/** 图片：只读展示（svg 本身是文本，这里按图片语义处理） */
export const IMAGE_EXTS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "tiff", "avif", "heic", "ico",
]);

/** 表格：CSV/TSV 走表格视图 */
const TABLE_EXTS = new Set(["csv", "tsv"]);
/** 纯文本家族：代码 / 配置 / 证书 / 日志等，编辑为纯文本（有对应语言的走语法高亮）。
 *  也是「打开 / 另存」对话框的过滤项；未列出的扩展名只要能 UTF-8 解码依然允许打开。 */
export const TEXT_EXTS = [
  // 纯文本 / 日志 / 字幕 / 轻量标记
  "txt", "text", "log", "srt", "vtt", "ass", "ssa", "rst", "adoc", "asciidoc", "org", "wiki", "rtf",
  // 表格（图标按表格处理，正文是纯文本）
  "csv", "tsv",
  // 数据 / 配置 / 项目元数据
  "json", "json5", "jsonc", "jsonl", "ndjson", "geojson", "yml", "yaml", "toml", "ini", "conf", "cfg",
  "cnf", "env", "envrc", "properties", "lock", "sum", "mod", "mk", "list", "plist", "desktop", "service",
  "editorconfig", "babelrc", "eslintrc", "prettierrc", "npmrc", "yarnrc", "nvmrc", "gitignore",
  "dockerignore", "npmignore", "htaccess",
  // 标记语言 / 前端
  "html", "htm", "xhtml", "xml", "xaml", "resx", "csproj", "vcxproj", "sln", "props", "targets",
  "vue", "svelte", "astro", "css", "scss", "sass", "less", "styl", "stylus",
  "js", "mjs", "cjs", "jsx", "ts", "tsx", "mts", "cts",
  // 编程语言 / 脚本
  "py", "pyw", "pyi", "go", "rs", "swift", "c", "h", "cpp", "cc", "cxx", "hpp", "hxx", "cs",
  "java", "kt", "kts", "scala", "dart", "m", "mm", "rb", "gemspec", "rake", "pl", "pm", "php",
  "pas", "pp",
  "groovy", "gradle", "hs", "lua", "sh", "bash", "zsh", "fish", "bat", "cmd", "ps1", "psd1", "psm1",
  "sql", "graphql", "gql", "diff", "patch", "dockerfile", "nginx", "cmake", "proto", "r", "jl",
  "erl", "hrl", "clj", "cljs", "cljc", "edn", "tex", "latex", "sty", "bib", "pug", "jade", "j2",
  "jinja", "jinja2", "vb", "vbs", "nsi", "nsh", "http", "nix", "hcl", "tf", "tfvars", "bzl", "bazel",
  "asm", "s", "zig", "nim", "ex", "exs", "elm", "fs", "fsx", "ml", "mli", "sol", "vim", "el",
  // 证书 / 密钥（PEM 等纯文本编码）
  "pem", "key", "pub", "crt", "cer", "csr", "asc", "sig", "gpg", "ovpn",
  // 其他文本类
  "ipynb", "gltf",
];

/** 二进制 / 专属格式：不支持预览与编辑，统一 IconFile */
const BINARY_EXTS = new Set([
  // 办公文档 / 电子书
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "epub", "mobi", "azw",
  "azw3", "djvu",
  // 压缩包 / 镜像 / 安装包
  "zip", "7z", "rar", "tar", "gz", "tgz", "bz2", "xz", "zst", "lz4", "jar", "war", "ear", "apk",
  "ipa", "deb", "rpm", "msi", "dmg", "iso", "img", "vhd", "vhdx", "vmdk", "cab",
  // 可执行 / 库 / 编译产物
  "exe", "dll", "so", "dylib", "bin", "com", "sys", "o", "obj", "a", "lib", "class", "pyc", "pyo",
  "pyd", "wasm", "ko", "node",
  // 音视频
  "mp3", "wav", "flac", "aac", "ogg", "oga", "m4a", "wma", "opus", "mid", "midi", "mp4", "mov",
  "avi", "mkv", "webm", "wmv", "flv", "m4v", "mpg", "mpeg", "3gp",
  // 字体
  "woff", "woff2", "ttf", "otf", "eot",
  // 设计稿 / 3D
  "psd", "ai", "sketch", "fig", "xd", "afdesign", "afphoto", "blend", "fbx", "stl", "glb",
  // 数据库 / 模型 / 科学计算
  "sqlite", "sqlite3", "db", "mdb", "accdb", "parquet", "avro", "orc", "feather", "npy", "npz",
  "pkl", "pickle", "mat", "h5", "hdf5", "onnx", "ckpt", "safetensors", "gguf",
  // 证书容器（二进制编码）
  "p12", "pfx", "der", "jks", "keystore", "p7b",
  // 系统 / 临时
  "lnk", "ds_store", "swp", "tmp",
]);

const TEXT_SET = new Set(TEXT_EXTS);

/** 取小写扩展名；无扩展名或点文件返回空串 */
function extOf(name: string): string {
  const m = name.match(/\.([^.]+)$/);
  return m ? m[1].toLowerCase() : "";
}

function baseName(name: string): string {
  const i = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  return i >= 0 ? name.slice(i + 1) : name;
}

export function isImagePath(path: string): boolean {
  return IMAGE_EXTS.has(extOf(path));
}

/** 该名字是否属于「会被当作文本打开」的一类：已知文本扩展名、Markdown、无扩展名、点文件 */
export function isTextLike(name: string): boolean {
  const base = baseName(name);
  const e = extOf(base);
  if (BINARY_EXTS.has(e)) return false;
  return TEXT_SET.has(e) || MARKDOWN_ICON_SET.has(e) || !e || base.startsWith(".");
}

/** 软件可预览/可编辑的文件：Markdown、图片、表格、纯文本与代码 */
export function isSupportedFile(name: string): boolean {
  const base = baseName(name);
  const e = extOf(base);
  if (MARKDOWN_ICON_SET.has(e) || IMAGE_EXTS.has(e) || TABLE_EXTS.has(e)) return true;
  return isTextLike(base);
}

/** 文件名 → Tabler 图标：Markdown / 图片 / 表格各自专属；
 *  文本按有无语法高亮分「文件代码」「文件说明」，不支持的二进制与未知类型统一通用文件。 */
export function fileIcon(name: string): TablerIcon {
  const base = baseName(name);
  const e = extOf(base);
  if (MARKDOWN_ICON_SET.has(e)) return IconMarkdown;
  if (IMAGE_EXTS.has(e)) return IconPhoto;
  if (TABLE_EXTS.has(e)) return IconFileSpreadsheet;
  if (BINARY_EXTS.has(e) || !isTextLike(base)) return IconFile;
  return languageNameForPath(base) ? IconFileCode : IconFileDescription;
}
