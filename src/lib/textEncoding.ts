/** 非 UTF-8 文本兜底解码：Excel 导出的 GBK CSV、记事本另存的 UTF-16 文本等 */
import { api } from "./tauri";

/** 兜底读盘上限（字节）：超过就按不支持处理，避免整份二进制读进内存 */
const MAX_FALLBACK_BYTES = 8 * 1024 * 1024;

export interface DecodedText {
  text: string;
  /** 实际命中编码，用于提示用户「保存会转成 UTF-8」 */
  encoding: string;
}

/** 依次尝试 UTF-8 → 带 BOM 的 UTF-16 → GB18030；含 NUL 或全都失败时返回 null（视为二进制） */
export function decodeTextBytes(bytes: Uint8Array): DecodedText | null {
  const head = bytes.subarray(0, 8192);
  if (head.includes(0)) return null;
  const tryDecode = (label: string) => {
    try {
      return new TextDecoder(label, { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
  };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    const text = tryDecode("utf-16le");
    if (text !== null) return { text, encoding: "UTF-16" };
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    const text = tryDecode("utf-16be");
    if (text !== null) return { text, encoding: "UTF-16" };
  }
  const utf8 = tryDecode("utf-8");
  if (utf8 !== null) return { text: utf8.replace(/^\uFEFF/, ""), encoding: "UTF-8" };
  const gbk = tryDecode("gb18030");
  return gbk === null ? null : { text: gbk, encoding: "GB18030" };
}

/** 读取任意编码的文本文件：UTF-8 直读，失败时取原始字节重新解码；返回 null 表示不支持 */
export async function loadTextFile(path: string): Promise<DecodedText | null> {
  if (!(await api.isLikelyBinary(path))) {
    try {
      return { text: await api.readTextFile(path), encoding: "UTF-8" };
    } catch {
      // 头部是合法 UTF-8、正文不是：继续走字节兜底
    }
  }
  const base64 = await api.readFileBase64(path).catch(() => null);
  if (!base64 || base64.length > (MAX_FALLBACK_BYTES * 4) / 3 + 16) return null;
  return decodeTextBytes(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
}
