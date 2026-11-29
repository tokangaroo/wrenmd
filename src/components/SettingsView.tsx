import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { DEFAULT_CONTENT_WIDTHS, resolveContentWidths, type ImageHostConfig, type ImageRecord, type Settings } from "../types";
import { api } from "../lib/tauri";
import { isMac } from "../lib/platform";
import { THEMES, asThemeSetting, type ThemeSetting } from "../lib/theme";
import type { TablerIcon } from "@tabler/icons-react";
import { IconBook, IconDeviceDesktop, IconFile, IconFileText, IconPencil, IconPhoto, IconRefresh, IconSun, IconX } from "@tabler/icons-react";
import Toggle from "./Toggle";
import Segmented from "./Segmented";
import appIcon from "../../src-tauri/icons/icon.png";

type Section = "general" | "appearance" | "editor" | "files" | "image" | "logs" | "about";
type OpenMode = "read" | "edit";
type NewType = "md" | "txt";
type TabSize = "2" | "4";
type ContentWidth = "compact" | "normal" | "wide";

const NAV: { id: Section; label: string }[] = [
  { id: "general", label: "通用" },
  { id: "appearance", label: "外观" },
  { id: "editor", label: "编辑器" },
  { id: "files", label: "文件" },
  { id: "image", label: "图床" },
  { id: "logs", label: "日志" },
  { id: "about", label: "关于" },
];

const NAV_ICONS: Record<Section, TablerIcon> = {
  general: IconDeviceDesktop,
  appearance: IconSun,
  editor: IconPencil,
  files: IconFile,
  image: IconPhoto,
  logs: IconFileText,
  about: IconBook,
} as const;

interface Props {
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
  onClose: () => void;
  onOpenRecent: (path: string) => void;
  onClearRecent: () => void;
  askConfirm: (
    message: string,
    opts?: { danger?: boolean; confirmText?: string; cancelText?: string }
  ) => Promise<boolean>;
}

let cachedSystemFonts: string[] | null = null;

export default function SettingsView({
  settings,
  onChange,
  onClose,
  onOpenRecent,
  onClearRecent,
  askConfirm,
}: Props) {
  const [section, setSection] = useState<Section>("general");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [images, setImages] = useState<ImageRecord[]>([]);
  const [copiedImage, setCopiedImage] = useState<string | null>(null);
  const [logInfo, setLogInfo] = useState<{
    dir: string | null;
    today_file: string;
    keep_days: number;
    max_entries: number;
  } | null>(null);
  const [systemFonts, setSystemFonts] = useState<string[]>(() => cachedSystemFonts ?? []);
  const allFonts = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of ["MiSans", "JetBrainsMapleMono", ...systemFonts]) {
      const k = f.toLowerCase();
      if (!map.has(k)) map.set(k, f);
    }
    return Array.from(map.values()).sort((a, b) =>
      a.localeCompare(b, "en", { sensitivity: "base" })
    );
  }, [systemFonts]);

  useEffect(() => {
    if (section !== "appearance" || cachedSystemFonts !== null) return;
    let cancelled = false;
    api
      .listSystemFonts()
      .then((list) => {
        cachedSystemFonts = list;
        if (!cancelled) setSystemFonts(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [section]);
  const [logNotice, setLogNotice] = useState<{ text: string; tone: "success" | "error" } | null>(
    null
  );
  const [logBusy, setLogBusy] = useState(false);
  const [version, setVersion] = useState("");

  useEffect(() => {
    getVersion().then(setVersion).catch(() => {});
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (section !== "image") return;
    let cancelled = false;
    api
      .listImages()
      .then((list) => {
        if (!cancelled) setImages(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [section]);

  useEffect(() => {
    if (section !== "logs") return;
    api
      .getLogInfo()
      .then(setLogInfo)
      .catch(() => {});
  }, [section]);

  const defaultOpenMode: OpenMode = settings.defaultOpenMode ?? "read";
  const theme: ThemeSetting = asThemeSetting(settings.theme);
  const uiFont = settings.uiFont ?? "";
  // 兼容旧配置 markdownFont="sans"：无自定义 bodyFont 时回显为 MiSans，方便用户切回「默认字体」
  const bodyFont = settings.bodyFont || (settings.markdownFont === "sans" ? "MiSans" : "");
  const monoFont = settings.monoFont ?? "";
  const fontSize =
    typeof settings.fontSize === "number" && Number.isFinite(settings.fontSize)
      ? Math.round(Math.min(Math.max(settings.fontSize, 12), 24))
      : 14;
  const [fontSizeDraft, setFontSizeDraft] = useState(String(fontSize));
  useEffect(() => {
    setFontSizeDraft(String(fontSize));
  }, [fontSize]);
  const lineNumbers = settings.lineNumbers ?? true;
  const foldHeading = settings.foldHeading ?? settings.foldable ?? true;
  const foldIndent = settings.foldIndent ?? settings.foldable ?? true;
  const indentGuides = settings.indentGuides ?? true;
  const tabSize: number = settings.tabSize ?? 4;
  const tabSizeValue: TabSize = tabSize === 2 ? "2" : "4";
  const indentWithTabs = settings.indentWithTabs ?? false;
  const editorWrap = settings.editorWrap ?? true;
  const codeWrap = settings.codeWrap ?? settings.plainTextWrap ?? false;
  const autoCloseBrackets = settings.autoCloseBrackets ?? true;
  const autoCloseMarkdown = settings.autoCloseMarkdown ?? true;
  const smartLists = settings.smartLists ?? true;
  const contentWidth: ContentWidth = settings.contentWidth ?? "normal";
  const resolvedWidths = resolveContentWidths(settings.contentWidths);
  const [widthDrafts, setWidthDrafts] = useState<{ compact: string; normal: string; wide: string }>(() => ({
    compact: String(resolvedWidths.compact),
    normal: String(resolvedWidths.normal),
    wide: resolvedWidths.wide ? String(resolvedWidths.wide) : "",
  }));

  useEffect(() => {
    setWidthDrafts({
      compact: String(resolvedWidths.compact),
      normal: String(resolvedWidths.normal),
      wide: resolvedWidths.wide ? String(resolvedWidths.wide) : "",
    });
  }, [resolvedWidths.compact, resolvedWidths.normal, resolvedWidths.wide]);

  const handleWidthInput = (key: ContentWidth, raw: string) => {
    setWidthDrafts((prev) => ({ ...prev, [key]: raw }));
    const trimmed = raw.trim();
    if (key === "wide") {
      if (trimmed === "" || trimmed === "0") {
        onChange({ contentWidths: { ...resolvedWidths, wide: null } });
        return;
      }
      const num = Number(trimmed);
      if (Number.isFinite(num) && num >= 320 && num <= 4000) {
        onChange({ contentWidths: { ...resolvedWidths, wide: Math.round(num) } });
      }
      return;
    }
    const num = Number(trimmed);
    if (trimmed !== "" && Number.isFinite(num) && num >= 320 && num <= 3000) {
      onChange({ contentWidths: { ...resolvedWidths, [key]: Math.round(num) } });
    }
  };

  const handleWidthBlur = (key: ContentWidth) => {
    const trimmed = widthDrafts[key].trim();
    if (key === "wide") {
      const num = Number(trimmed);
      if (trimmed === "" || !Number.isFinite(num) || num <= 0) {
        onChange({ contentWidths: { ...resolvedWidths, wide: null } });
        setWidthDrafts((prev) => ({ ...prev, wide: "" }));
        return;
      }
      const clamped = Math.round(Math.min(Math.max(num, 320), 4000));
      onChange({ contentWidths: { ...resolvedWidths, wide: clamped } });
      setWidthDrafts((prev) => ({ ...prev, wide: String(clamped) }));
      return;
    }
    const num = Number(trimmed);
    const fallback = resolvedWidths[key];
    const next =
      trimmed !== "" && Number.isFinite(num) ? Math.round(Math.min(Math.max(num, 320), 3000)) : fallback;
    onChange({ contentWidths: { ...resolvedWidths, [key]: next } });
    setWidthDrafts((prev) => ({ ...prev, [key]: String(next) }));
  };

  const isDefaultWidths =
    resolvedWidths.compact === DEFAULT_CONTENT_WIDTHS.compact &&
    resolvedWidths.normal === DEFAULT_CONTENT_WIDTHS.normal &&
    resolvedWidths.wide === DEFAULT_CONTENT_WIDTHS.wide;

  const resetWidths = () => {
    onChange({ contentWidths: { ...DEFAULT_CONTENT_WIDTHS } });
    setWidthDrafts({
      compact: String(DEFAULT_CONTENT_WIDTHS.compact),
      normal: String(DEFAULT_CONTENT_WIDTHS.normal),
      wide: "",
    });
  };
  const showRecent = settings.showRecentFiles ?? true;
  const restoreSession = settings.restoreSession ?? false;
  const zoomScale =
    typeof settings.zoomScale === "number" && Number.isFinite(settings.zoomScale)
      ? Math.min(150, Math.max(50, Math.round(settings.zoomScale)))
      : 100;
  // 拖动滑块期间只更新本地草稿数值，松手后再提交 setZoom，避免缩放导致滑块位置变化引发反馈抖动
  const [zoomDraft, setZoomDraft] = useState(zoomScale);
  const zoomDraftRef = useRef(zoomScale);
  const zoomDraggingRef = useRef(false);
  useEffect(() => {
    if (!zoomDraggingRef.current) {
      setZoomDraft(zoomScale);
      zoomDraftRef.current = zoomScale;
    }
  }, [zoomScale]);
  const commitZoom = useCallback(() => {
    if (!zoomDraggingRef.current) return;
    zoomDraggingRef.current = false;
    const next = zoomDraftRef.current;
    if (next !== zoomScale) {
      onChange({ zoomScale: next });
    }
  }, [zoomScale, onChange]);
  useEffect(() => {
    window.addEventListener("pointerup", commitZoom);
    window.addEventListener("pointercancel", commitZoom);
    return () => {
      window.removeEventListener("pointerup", commitZoom);
      window.removeEventListener("pointercancel", commitZoom);
    };
  }, [commitZoom]);
  const startupFolder = settings.startupFolder ?? "none";
  const startupFolderPath = settings.startupFolderPath ?? "";
  const detectAllFiles = settings.detectAllFiles ?? true;
  const folderCountMode = settings.folderCountMode ?? "md";
  const [ignoredDraft, setIgnoredDraft] = useState(() => (settings.ignoredFiles ?? []).join("\n"));
  const ignoredTimerRef = useRef<number | null>(null);
  const parseIgnoredList = (raw: string) =>
    raw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  const commitIgnored = (raw: string) => {
    if (ignoredTimerRef.current !== null) {
      window.clearTimeout(ignoredTimerRef.current);
      ignoredTimerRef.current = null;
    }
    onChange({ ignoredFiles: parseIgnoredList(raw) });
  };
  useEffect(() => {
    const joined = (settings.ignoredFiles ?? []).join("\n");
    setIgnoredDraft((prev) => {
      const prevNorm = prev.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).join("\n");
      return prevNorm === joined ? prev : joined;
    });
  }, [settings.ignoredFiles]);
  useEffect(
    () => () => {
      if (ignoredTimerRef.current !== null) window.clearTimeout(ignoredTimerRef.current);
    },
    []
  );
  const newFileType: NewType = settings.newFileType ?? "md";
  const menuOn = settings.newFileMenuEnabled ?? false;
  const types: NewType[] = (settings.newFileTypes ?? ["md", "txt"]) as NewType[];

  const toggleType = (t: NewType) => {
    const next = types.includes(t) ? types.filter((x) => x !== t) : [...types, t];
    onChange({ newFileTypes: next });
  };

  const pickStartupFolder = async () => {
    const picked = await openDialog({ directory: true, title: "选择启动文件夹" });
    if (!picked || Array.isArray(picked)) return;
    onChange({ startupFolderPath: picked, startupFolder: "fixed" });
  };

  const imageHost: ImageHostConfig = settings.imageHost ?? {
    enabled: false,
    provider: "s3",
    region: "",
    endpoint: "",
    accessKeyId: "",
    secretKey: "",
    bucket: "",
    prefix: "img/",
    publicUrlBase: "",
    forcePathStyle: true,
  };

  const updateImageHost = (patch: Partial<ImageHostConfig>) => {
    onChange({ imageHost: { ...imageHost, ...patch } });
  };

  const runImageHostTest = async () => {
    setTesting(true);
    setTestResult(null);
    setCopied(false);
    try {
      const message = await api.testImageHost();
      setTestResult({ ok: true, message });
    } catch (e) {
      setTestResult({ ok: false, message: String(e) });
    } finally {
      setTesting(false);
    }
  };

  const copyTestResult = async () => {
    if (!testResult) return;
    try {
      await navigator.clipboard.writeText(testResult.message);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* ignore */
    }
  };

  const refreshImages = async () => {
    try {
      setImages(await api.listImages());
    } catch {
      /* ignore */
    }
  };

  const copyImageUrl = async (img: ImageRecord) => {
    try {
      await navigator.clipboard.writeText(img.url);
      setCopiedImage(img.id);
      window.setTimeout(() => setCopiedImage((v) => (v === img.id ? null : v)), 1500);
    } catch {
      /* ignore */
    }
  };

  const deleteImageRecord = async (id: string) => {
    try {
      await api.deleteImage(id);
      setImages((list) => list.filter((r) => r.id !== id));
    } catch {
      /* ignore */
    }
  };

  const flashLog = (text: string, tone: "success" | "error") => {
    setLogNotice({ text, tone });
    window.setTimeout(() => setLogNotice(null), 1800);
  };

  const openLogsDir = async () => {
    try {
      await api.openLogDir();
    } catch (e) {
      flashLog(String(e), "error");
    }
  };

  const copyLogsPath = async () => {
    try {
      const info = logInfo ?? await api.getLogInfo();
      setLogInfo(info);
      if (!info.dir) {
        flashLog("无法定位日志目录", "error");
        return;
      }
      await navigator.clipboard.writeText(info.dir);
      flashLog("日志路径已复制", "success");
    } catch (e) {
      flashLog(String(e), "error");
    }
  };

  const copyRecentLogs = async () => {
    try {
      const text = await api.readRecentLog(80);
      if (!text) {
        flashLog("还没有日志记录", "error");
        return;
      }
      await navigator.clipboard.writeText(text);
      flashLog("最近日志已复制，可直接粘贴发给作者", "success");
    } catch (e) {
      flashLog(String(e), "error");
    }
  };

  const clearAllLogs = async () => {
    const ok = await askConfirm("确定清除全部行为日志？删除后不可恢复。", {
      danger: true,
      confirmText: "清除",
    });
    if (!ok) return;
    setLogBusy(true);
    try {
      await api.clearLogs();
      flashLog("行为日志已清除", "success");
    } catch (e) {
      flashLog(String(e), "error");
    } finally {
      setLogBusy(false);
    }
  };

  return (
    <div
      className="settings-view"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="settings-body" role="dialog" aria-modal="true" aria-label="设置">
        <button
          type="button"
          className="settings-close-btn"
          onClick={onClose}
          title="关闭 (Esc)"
          aria-label="关闭设置"
        >
          <IconX size={14} />
        </button>
        <aside className="settings-side">
          <nav className="settings-nav">
            {NAV.map((n) => {
              const NavIcon = NAV_ICONS[n.id];
              return (
                <button
                  key={n.id}
                  className={`settings-nav-item${section === n.id ? " active" : ""}`}
                  onClick={() => setSection(n.id)}
                >
                  <NavIcon size={15} />
                  <span>{n.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        <main className="settings-main">
        {section === "general" && (
          <Section title="通用">
            <Row
              title="启动时"
              desc="重启后恢复上次打开的标签，或每次从空白页开始"
            >
              <Segmented<"restore" | "fresh">
                value={restoreSession ? "restore" : "fresh"}
                onChange={(v) => onChange({ restoreSession: v === "restore" })}
                options={[
                  { value: "restore", label: "继续上一个会话" },
                  { value: "fresh", label: "启动新会话" },
                ]}
              />
            </Row>
            <Row title="显示最近打开" desc="在欢迎页与快捷切换中展示最近打开的文件，关闭后隐藏且不再新增记录">
              <Toggle checked={showRecent} onChange={(v) => onChange({ showRecentFiles: v })} />
            </Row>
            <Row title="最近打开记录" desc="清空所有最近打开历史，清除后不可恢复">
              <button
                className="toolbar-btn active"
                onClick={onClearRecent}
                disabled={!settings.recentFiles?.length}
              >
                清除记录
              </button>
            </Row>
            <Row title="缩放比例" desc="控制应用程序的整体缩放比例（拖动松手后生效）">
              <div className="settings-zoom">
                <button
                  type="button"
                  className="settings-zoom-reset"
                  title="重置为 100%"
                  aria-label="重置缩放比例"
                  disabled={zoomDraft === 100 && zoomScale === 100}
                  onClick={() => {
                    zoomDraggingRef.current = false;
                    setZoomDraft(100);
                    zoomDraftRef.current = 100;
                    onChange({ zoomScale: 100 });
                  }}
                >
                  <IconRefresh size={14} />
                </button>
                <span className="settings-zoom-value">{zoomDraft}%</span>
                <input
                  type="range"
                  className="settings-zoom-slider"
                  min={50}
                  max={150}
                  step={5}
                  value={zoomDraft}
                  onPointerDown={() => {
                    zoomDraggingRef.current = true;
                  }}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setZoomDraft(next);
                    zoomDraftRef.current = next;
                    if (!zoomDraggingRef.current) {
                      onChange({ zoomScale: next });
                    }
                  }}
                  onBlur={commitZoom}
                />
              </div>
            </Row>
          </Section>
        )}

        {section === "appearance" && (
          <Section title="外观">
            <Row title="主题" desc="跟随系统外观或手动指定主题；新主题在 lib/theme.ts 注册">
              <Segmented<ThemeSetting>
                value={theme}
                onChange={(v) => onChange({ theme: v })}
                options={[
                  { value: "system", label: "跟随系统" },
                  ...THEMES.map((t) => ({ value: t.id, label: t.label })),
                ]}
              />
            </Row>
            <Row title="界面字体" desc="菜单、侧边栏、标签页与设置界面使用的字体">
              <select
                className="settings-select"
                value={uiFont}
                onChange={(e) => onChange({ uiFont: e.target.value })}
              >
                <option value="">默认字体</option>
                {uiFont && !allFonts.includes(uiFont) && (
                  <option value={uiFont}>{uiFont}</option>
                )}
                {allFonts.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </Row>
            <Row title="正文字体" desc="Markdown 预览正文使用的字体">
              <select
                className="settings-select"
                value={bodyFont}
                onChange={(e) => onChange({ bodyFont: e.target.value, markdownFont: undefined })}
              >
                <option value="">默认字体</option>
                {bodyFont && !allFonts.includes(bodyFont) && (
                  <option value={bodyFont}>{bodyFont}</option>
                )}
                {allFonts.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </Row>
            <Row title="等宽字体" desc="源码编辑器、代码块与纯文本视图使用的字体">
              <select
                className="settings-select"
                value={monoFont}
                onChange={(e) => onChange({ monoFont: e.target.value })}
              >
                <option value="">默认字体</option>
                {monoFont && !allFonts.includes(monoFont) && (
                  <option value={monoFont}>{monoFont}</option>
                )}
                {allFonts.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </Row>
            <Row title="字体大小" desc="预览正文与编辑区的基准字号">
              <div className="settings-font-size">
                <button
                  type="button"
                  className="settings-step-btn"
                  disabled={fontSize <= 12}
                  onClick={() => onChange({ fontSize: Math.max(12, fontSize - 1) })}
                  aria-label="减小字号"
                >
                  -
                </button>
                <input
                  type="text"
                  inputMode="numeric"
                  className="settings-input settings-width-input"
                  value={fontSizeDraft}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setFontSizeDraft(raw);
                    const n = Number(raw.trim());
                    if (raw.trim() !== "" && Number.isFinite(n) && n >= 12 && n <= 24) {
                      onChange({ fontSize: Math.round(n) });
                    }
                  }}
                  onBlur={() => {
                    const n = Number(fontSizeDraft.trim());
                    const next =
                      fontSizeDraft.trim() !== "" && Number.isFinite(n)
                        ? Math.round(Math.min(Math.max(n, 12), 24))
                        : fontSize;
                    onChange({ fontSize: next });
                    setFontSizeDraft(String(next));
                  }}
                />
                <button
                  type="button"
                  className="settings-step-btn"
                  disabled={fontSize >= 24}
                  onClick={() => onChange({ fontSize: Math.min(24, fontSize + 1) })}
                  aria-label="增大字号"
                >
                  +
                </button>
                <button
                  type="button"
                  className="settings-width-reset"
                  disabled={fontSize === 14}
                  onClick={() => onChange({ fontSize: 14 })}
                >
                  重置
                </button>
              </div>
            </Row>
          </Section>
        )}

        {section === "editor" && (
          <Section title="编辑器">
            <Group title="默认行为">
              <Row title="默认打开模式" desc="打开已有文档时的默认视图，新建文档始终进入编辑">
                <Segmented<OpenMode>
                  value={defaultOpenMode}
                  onChange={(v) => onChange({ defaultOpenMode: v })}
                  options={[
                    { value: "read", label: "预览" },
                    { value: "edit", label: "编辑" },
                  ]}
                />
              </Row>
            </Group>
            <Group title="版面与显示">
              <Row title="内容宽度" desc="切换正文与编辑区的排版宽度，宽屏适合长代码与大表格">
                <Segmented<ContentWidth>
                  value={contentWidth}
                  onChange={(v) => onChange({ contentWidth: v })}
                  options={[
                    { value: "compact", label: "紧凑" },
                    { value: "normal", label: "正常" },
                    { value: "wide", label: "宽屏" },
                  ]}
                />
              </Row>
              <Row title="内容宽度数值" desc="各模式的最大宽度">
                <div className="settings-width-inputs">
                  <label className="settings-width-field">
                    <span>紧凑</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      className="settings-input settings-width-input"
                      value={widthDrafts.compact}
                      onChange={(e) => handleWidthInput("compact", e.target.value)}
                      onBlur={() => handleWidthBlur("compact")}
                    />
                  </label>
                  <label className="settings-width-field">
                    <span>正常</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      className="settings-input settings-width-input"
                      value={widthDrafts.normal}
                      onChange={(e) => handleWidthInput("normal", e.target.value)}
                      onBlur={() => handleWidthBlur("normal")}
                    />
                  </label>
                  <label className="settings-width-field">
                    <span>宽屏</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder="不限"
                      className="settings-input settings-width-input"
                      value={widthDrafts.wide}
                      onChange={(e) => handleWidthInput("wide", e.target.value)}
                      onBlur={() => handleWidthBlur("wide")}
                    />
                  </label>
                  <button
                    type="button"
                    className="settings-width-reset"
                    disabled={isDefaultWidths}
                    onClick={resetWidths}
                    title="恢复默认（680 / 900 / 不限）"
                  >
                    重置
                  </button>
                </div>
              </Row>
              <Row title="显示行号" desc="编辑源码时在左侧显示行号">
                <Toggle checked={lineNumbers} onChange={(v) => onChange({ lineNumbers: v })} />
              </Row>
              <Row title="正文自动换行" desc="编辑 Markdown 时超出宽度自动折行，关闭则横向滚动">
                <Toggle checked={editorWrap} onChange={(v) => onChange({ editorWrap: v })} />
              </Row>
              <Row title="代码自动换行" desc="代码与纯文本文件超出宽度时自动折行，关闭则横向滚动">
                <Toggle checked={codeWrap} onChange={(v) => onChange({ codeWrap: v })} />
              </Row>
            </Group>
            <Group title="折叠">
              <Row title="折叠标题" desc="阅读 Markdown 时支持折叠标题下的内容">
                <Toggle checked={foldHeading} onChange={(v) => onChange({ foldHeading: v })} />
              </Row>
              <Row title="折叠缩进" desc="阅读 Markdown 时支持折叠嵌套列表与缩进块">
                <Toggle checked={foldIndent} onChange={(v) => onChange({ foldIndent: v })} />
              </Row>
            </Group>
            <Group title="缩进与制表符">
              <Row title="缩进参考线" desc="在缩进的行之间显示参考线">
                <Toggle checked={indentGuides} onChange={(v) => onChange({ indentGuides: v })} />
              </Row>
              <Row title="缩进宽度" desc="按下 Tab 键时缩进的空格数">
                <Segmented<TabSize>
                  value={tabSizeValue}
                  onChange={(v) => onChange({ tabSize: Number(v) })}
                  options={[
                    { value: "2", label: "2" },
                    { value: "4", label: "4" },
                  ]}
                />
              </Row>
              <Row
                title="使用制表符"
                desc="开启后，Tab 键将使用制表符来完成缩进。关闭后 Tab 键将使用空格完成缩进。"
              >
                <Toggle checked={indentWithTabs} onChange={(v) => onChange({ indentWithTabs: v })} />
              </Row>
            </Group>
            <Group title="智能编辑">
              <Row title="自动补全英文标点符号" desc="自动补全英文括号和引号。">
                <Toggle checked={autoCloseBrackets} onChange={(v) => onChange({ autoCloseBrackets: v })} />
              </Row>
              <Row title="自动补全 Markdown 语法" desc="自动补全表示粗体和斜体的标记。">
                <Toggle checked={autoCloseMarkdown} onChange={(v) => onChange({ autoCloseMarkdown: v })} />
              </Row>
              <Row title="智能列表" desc="开启后将根据换行和缩进情况自动调整列表符号。">
                <Toggle checked={smartLists} onChange={(v) => onChange({ smartLists: v })} />
              </Row>
            </Group>
          </Section>
        )}

        {section === "files" && (
          <Section title="文件">
            <Row title="新建文件默认类型" desc="新建空白文档时的默认格式">
              <Segmented<NewType>
                value={newFileType}
                onChange={(v) => onChange({ newFileType: v })}
                options={[
                  { value: "md", label: "Markdown" },
                  { value: "txt", label: "纯文本" },
                ]}
              />
            </Row>
            <Row title="启动文件夹" desc="启动时左侧文件树自动打开的目录">
              <Segmented<"last" | "fixed" | "none">
                value={startupFolder}
                onChange={(v) => onChange({ startupFolder: v })}
                options={[
                  { value: "last", label: "上次" },
                  { value: "fixed", label: "固定" },
                  { value: "none", label: "关闭" },
                ]}
              />
            </Row>
            {startupFolder === "fixed" && (
              <Row
                title="固定文件夹"
                desc={startupFolderPath || "尚未选择文件夹"}
              >
                <button className="toolbar-btn" onClick={() => void pickStartupFolder()}>
                  选择文件夹
                </button>
              </Row>
            )}
            <Row
              title="检测所有类型文件"
              desc="在文件列表和快速切换中显示所有类型的文件，包括暂不支持预览的类型；关闭时仅显示 Markdown 文件。"
            >
              <Toggle checked={detectAllFiles} onChange={(v) => onChange({ detectAllFiles: v })} />
            </Row>
            <Row
              title="忽略文件"
              desc="每行输入一个路径（如 drafts/、*.tmp）或正则表达式（如 ^_、/\\.bak$/），匹配的项将在侧边栏中隐藏。"
            >
              <textarea
                className="settings-input settings-textarea"
                rows={3}
                placeholder={"drafts/\n*.tmp\n^_"}
                value={ignoredDraft}
                onChange={(e) => {
                  const val = e.target.value;
                  setIgnoredDraft(val);
                  if (ignoredTimerRef.current !== null) {
                    window.clearTimeout(ignoredTimerRef.current);
                  }
                  ignoredTimerRef.current = window.setTimeout(() => {
                    ignoredTimerRef.current = null;
                    onChange({ ignoredFiles: parseIgnoredList(val) });
                  }, 400);
                }}
                onBlur={(e) => commitIgnored(e.target.value)}
              />
            </Row>
            <Row title="文件夹统计数量" desc="侧边栏文件夹右侧显示的文件计数方式">
              <Segmented<"md" | "all">
                value={folderCountMode}
                onChange={(v) => onChange({ folderCountMode: v })}
                options={[
                  { value: "md", label: "仅 Markdown" },
                  { value: "all", label: "所有文件" },
                ]}
              />
            </Row>
            {isMac && (
              <>
                <Row
                  title="Finder 右键「新建文件」"
                  desc="在访达右键菜单的快速操作中加入新建文档入口"
                >
                  <Toggle
                    checked={menuOn}
                    onChange={(v) => onChange({ newFileMenuEnabled: v })}
                  />
                </Row>
                <Row
                  title="右键新建类型"
                  desc={menuOn ? "选择右键菜单中出现哪些新建项" : "开启上方开关后可选择"}
                >
                  <div className="settings-checks">
                    <label className="settings-check">
                      <input
                        type="checkbox"
                        checked={types.includes("md")}
                        disabled={!menuOn}
                        onChange={() => toggleType("md")}
                      />
                      <span>Markdown (.md)</span>
                    </label>
                    <label className="settings-check">
                      <input
                        type="checkbox"
                        checked={types.includes("txt")}
                        disabled={!menuOn}
                        onChange={() => toggleType("txt")}
                      />
                      <span>纯文本 (.txt)</span>
                    </label>
                  </div>
                </Row>
                <div className="settings-hint">
                  macOS 需通过访达右键的快速操作触发，首次使用请在系统设置的隐私与安全扩展中勾选访达
                </div>
              </>
            )}
          </Section>
        )}

        {section === "image" && (
          <Section title="图床">
            <Row
              title="启用图床"
              desc="粘贴图片时自动上传至图床，未启用则保存在文档旁的 assets 目录"
            >
              <Toggle
                checked={imageHost.enabled}
                onChange={(v) => updateImageHost({ enabled: v })}
              />
            </Row>

            {imageHost.enabled && (
              <>
                <Row title="Endpoint" desc="S3 兼容存储的 API 地址">
                  <input
                    className="settings-input"
                    value={imageHost.endpoint}
                    placeholder="https://s3.bitiful.net"
                    onChange={(e) => updateImageHost({ endpoint: e.target.value })}
                  />
                </Row>
                <Row title="Region">
                  <input
                    className="settings-input"
                    value={imageHost.region}
                    placeholder="cn-north-1"
                    onChange={(e) => updateImageHost({ region: e.target.value })}
                  />
                </Row>
                <Row title="Bucket">
                  <input
                    className="settings-input"
                    value={imageHost.bucket}
                    placeholder="gudong"
                    onChange={(e) => updateImageHost({ bucket: e.target.value })}
                  />
                </Row>
                <Row title="Access Key ID">
                  <input
                    className="settings-input"
                    value={imageHost.accessKeyId}
                    onChange={(e) => updateImageHost({ accessKeyId: e.target.value })}
                  />
                </Row>
                <Row title="secret Key">
                  <input
                    className="settings-input"
                    type="secret"
                    value={imageHost.secretKey}
                    onChange={(e) => updateImageHost({ secretKey: e.target.value })}
                  />
                </Row>
                <Row title="前缀" desc="上传后的路径前缀，例如 img/">
                  <input
                    className="settings-input"
                    value={imageHost.prefix}
                    onChange={(e) => updateImageHost({ prefix: e.target.value })}
                  />
                </Row>
                <Row
                  title="访问域名"
                  desc="图片访问链接前缀，例如 https://gudong.s3.bitiful.net/img/"
                >
                  <input
                    className="settings-input"
                    value={imageHost.publicUrlBase}
                    onChange={(e) => updateImageHost({ publicUrlBase: e.target.value })}
                  />
                </Row>
                <Row title="Path Style" desc="部分 S3 兼容服务需要路径式访问">
                  <Toggle
                    checked={imageHost.forcePathStyle}
                    onChange={(v) => updateImageHost({ forcePathStyle: v })}
                  />
                </Row>
                <div className="settings-row">
                  <div className="settings-row-text">
                    <div className="settings-row-title">连接测试</div>
                    <div className="settings-row-desc">检测当前配置与存储桶是否可正常连接</div>
                  </div>
                  <div className="settings-row-control">
                    <button
                      className="toolbar-btn"
                      onClick={runImageHostTest}
                      disabled={testing}
                    >
                      {testing ? "测试中…" : "测试连接"}
                    </button>
                  </div>
                </div>
                {testResult && (
                  <div className="settings-test-result">
                    <div className={`settings-test-status${testResult.ok ? " ok" : " error"}`}>
                      {testResult.ok ? "成功" : "失败"}
                    </div>
                    <div className="settings-test-message">{testResult.message}</div>
                    <button className="settings-link" onClick={copyTestResult}>
                      {copied ? "已复制" : "复制"}
                    </button>
                  </div>
                )}
              </>
            )}

            <Row title="图床记录" desc="已上传到图床的图片历史">
              <button className="toolbar-btn" onClick={refreshImages}>
                刷新
              </button>
            </Row>
            <div className="settings-image-list">
              {images.length === 0 && <div className="settings-empty">暂无上传记录</div>}
              {images.map((img) => (
                <div className="settings-image-item" key={img.id}>
                  <img
                    className="settings-image-thumb"
                    src={img.url}
                    alt={img.fileName}
                    loading="lazy"
                  />
                  <div className="settings-image-meta">
                    <div className="settings-image-name">{img.fileName}</div>
                    <div className="settings-image-source" title={img.sourcePath ?? ""}>
                      {img.sourcePath ?? "未关联文章"}
                    </div>
                  </div>
                  <div className="settings-image-actions">
                    <button className="settings-link" onClick={() => copyImageUrl(img)}>
                      {copiedImage === img.id ? "已复制" : "复制链接"}
                    </button>
                    {img.sourcePath && (
                      <button className="settings-link" onClick={() => onOpenRecent(img.sourcePath!)}>
                        打开
                      </button>
                    )}
                    <button className="settings-link danger" onClick={() => deleteImageRecord(img.id)}>
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="settings-hint">
              支持 Bitiful、Cloudflare R2、七牛、阿里 OSS 等 S3 兼容存储，配置以明文保存在本地 ~/.wrenmd/config.json
            </div>
          </Section>
        )}

        {section === "logs" && (
          <Section title="日志">
            <div className="settings-row">
              <div className="settings-row-text">
                <div className="settings-row-title">日志目录</div>
                <div className="settings-row-desc">
                  按天归档为 JSONL 文件，单文件最多 {logInfo?.max_entries ?? 500} 条，保留近{" "}
                  {logInfo?.keep_days ?? 7} 天
                  {logInfo?.dir && (
                    <>
                      <br />
                      {logInfo.dir}
                    </>
                  )}
                </div>
              </div>
              <div className="settings-row-control">
                <button className="toolbar-btn" onClick={openLogsDir}>
                  打开目录
                </button>
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row-text">
                <div className="settings-row-title">日志操作</div>
                <div className="settings-row-desc">复制最近日志发给作者，便于快速定位问题</div>
              </div>
              <div className="settings-row-control" style={{ display: "flex", gap: 8 }}>
                <button className="toolbar-btn" onClick={copyLogsPath}>
                  复制路径
                </button>
                <button className="toolbar-btn" onClick={copyRecentLogs}>
                  复制最近日志
                </button>
                <button className="toolbar-btn active" onClick={clearAllLogs} disabled={logBusy}>
                  {logBusy ? "清除中…" : "清除日志"}
                </button>
              </div>
            </div>
            {logNotice && (
              <div className="settings-test-result">
                <div
                  className={`settings-test-status ${
                    logNotice.tone === "success" ? "ok" : "error"
                  }`}
                />
                <div className="settings-test-message">{logNotice.text}</div>
              </div>
            )}
            <div className="settings-hint">
              出现问题时，把「复制最近日志」的内容发给作者，可快速定位。日志保存在
              ~/.wrenmd/logs/。
            </div>
          </Section>
        )}

        {section === "about" && (
          <Section title="关于">
            <div className="about-block">
              <img className="about-icon" src={appIcon} alt="WrenMD" width={72} height={72} />
              <div className="about-logo">WrenMD</div>
              <div className="about-version">版本 {version || "…"}</div>
              <div className="about-desc">
                基于 Sparrow 开发的轻巧本地纯文本编辑器，完整支持 Markdown。
              </div>
              <div className="about-author">基于 maoruibin/sparrow</div>
            </div>
          </Section>
        )}
        </main>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="settings-section">
      <h2 className="settings-section-title">{title}</h2>
      <div className="settings-rows">{children}</div>
    </div>
  );
}

function Group({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="settings-group" role="group" aria-label={title}>
      <div className="settings-rows">{children}</div>
    </div>
  );
}

function Row({ title, desc, children }: { title: string; desc?: string; children?: ReactNode }) {
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <div className="settings-row-title">{title}</div>
        {desc && <div className="settings-row-desc">{desc}</div>}
      </div>
      <div className="settings-row-control">{children}</div>
    </div>
  );
}
