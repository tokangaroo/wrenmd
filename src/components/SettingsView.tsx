import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  DEFAULT_CONTENT_WIDTHS,
  resolveContentWidths,
  resolveFileFilter,
  type ColorTheme,
  type CustomImageHostConfig,
  type FileFilter,
  type GitHubImageHostConfig,
  type ImageHostConfig,
  type ImageHostProfile,
  type ImageHostProvider,
  type ImageRecord,
  type LskyImageHostConfig,
  type PicGoImageHostConfig,
  type S3ImageHostProvider,
  type S3ProviderConfig,
  type Settings,
  type SmmsImageHostConfig,
} from "../types";
import {
  IMAGE_HOST_PROVIDERS,
  PATH_TEMPLATE_VARS,
  applyProfileToConfig,
  buildProfileSnapshot,
  getCustomConfig,
  getGitHubConfig,
  getLskyConfig,
  getPicGoConfig,
  getS3Config,
  getSmmsConfig,
  isProfileDirty,
  isS3Provider,
  normalizeProvider,
  previewPathTemplate,
  providerLabel,
  suggestProfileName,
  summarizeProfile,
  validateImageHostConfig,
} from "../lib/imageHost";
import { api } from "../lib/tauri";
import { THEMES, asThemeSetting, type ThemeSetting } from "../lib/theme";
import type { TablerIcon } from "@tabler/icons-react";
import { IconArrowsMaximize, IconArrowsMinimize, IconBook, IconDeviceDesktop, IconFile, IconFileText, IconFolder, IconPencil, IconPhoto, IconRefresh, IconSun, IconX } from "@tabler/icons-react";
import Toggle from "./Toggle";
import Segmented from "./Segmented";
import logoTransparent from "../../design/logo/wrenmd-transparent.png";
import { tipProps } from "../lib/tooltip";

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
  colorThemes: ColorTheme[];
  onReloadThemes: () => void;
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

const SETTINGS_SIZE_KEY = "wrenmd.settingsWindowSize";
const DEFAULT_SETTINGS_WIDTH = 880;
const DEFAULT_SETTINGS_HEIGHT = 640;
const MIN_SETTINGS_WIDTH = 620;
const MIN_SETTINGS_HEIGHT = 420;

interface ModalSize {
  width: number;
  height: number;
}

function loadSettingsWindowSize(): ModalSize {
  try {
    const raw = window.localStorage.getItem(SETTINGS_SIZE_KEY);
    if (!raw) return { width: DEFAULT_SETTINGS_WIDTH, height: DEFAULT_SETTINGS_HEIGHT };
    const parsed = JSON.parse(raw) as Partial<ModalSize>;
    const width =
      typeof parsed.width === "number" && Number.isFinite(parsed.width)
        ? Math.max(MIN_SETTINGS_WIDTH, Math.round(parsed.width))
        : DEFAULT_SETTINGS_WIDTH;
    const height =
      typeof parsed.height === "number" && Number.isFinite(parsed.height)
        ? Math.max(MIN_SETTINGS_HEIGHT, Math.round(parsed.height))
        : DEFAULT_SETTINGS_HEIGHT;
    return { width, height };
  } catch {
    return { width: DEFAULT_SETTINGS_WIDTH, height: DEFAULT_SETTINGS_HEIGHT };
  }
}

function saveSettingsWindowSize(size: ModalSize) {
  try {
    window.localStorage.setItem(SETTINGS_SIZE_KEY, JSON.stringify(size));
  } catch {
    // 忽略隐私模式或存储配额错误
  }
}

export default function SettingsView({
  settings,
  colorThemes,
  onReloadThemes,
  onChange,
  onClose,
  onOpenRecent,
  onClearRecent,
  askConfirm,
}: Props) {
  const [section, setSection] = useState<Section>("general");
  const [modalSize, setModalSize] = useState<ModalSize>(loadSettingsWindowSize);
  const [isMaximized, setIsMaximized] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
    };
  }, []);

  const startResize = useCallback(
    (dirX: -1 | 0 | 1, dirY: -1 | 0 | 1, cursor: string) =>
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();

        const bodyEl = bodyRef.current;
        const overlayEl = overlayRef.current;
        if (!bodyEl || !overlayEl) return;

        const bodyRect = bodyEl.getBoundingClientRect();
        const overlayStyle = window.getComputedStyle(overlayEl);
        const padX =
          (parseFloat(overlayStyle.paddingLeft) || 0) +
          (parseFloat(overlayStyle.paddingRight) || 0);
        const padY =
          (parseFloat(overlayStyle.paddingTop) || 0) +
          (parseFloat(overlayStyle.paddingBottom) || 0);
        const maxW = Math.max(MIN_SETTINGS_WIDTH, Math.floor(overlayEl.clientWidth - padX));
        const maxH = Math.max(MIN_SETTINGS_HEIGHT, Math.floor(overlayEl.clientHeight - padY));

        const startX = e.clientX;
        const startY = e.clientY;
        const startW = Math.round(bodyRect.width);
        const startH = Math.round(bodyRect.height);
        let latestSize: ModalSize = { width: startW, height: startH };

        if (isMaximized) {
          setIsMaximized(false);
          setModalSize(latestSize);
        }

        setIsResizing(true);
        const prevUserSelect = document.body.style.userSelect;
        const prevCursor = document.body.style.cursor;
        document.body.style.userSelect = "none";
        document.body.style.cursor = cursor;

        const onMove = (ev: PointerEvent) => {
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          // 弹窗在遮罩中居中，拖拽任一边缘/角时按 2 倍位移伸缩，使边角与光标 1:1 贴合
          const nextW =
            dirX !== 0
              ? Math.min(maxW, Math.max(MIN_SETTINGS_WIDTH, Math.round(startW + dirX * dx * 2)))
              : latestSize.width;
          const nextH =
            dirY !== 0
              ? Math.min(maxH, Math.max(MIN_SETTINGS_HEIGHT, Math.round(startH + dirY * dy * 2)))
              : latestSize.height;
          latestSize = { width: nextW, height: nextH };
          setModalSize(latestSize);
        };

        const cleanup = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onEnd);
          window.removeEventListener("pointercancel", onEnd);
          document.body.style.userSelect = prevUserSelect;
          document.body.style.cursor = prevCursor;
          setIsResizing(false);
          resizeCleanupRef.current = null;
        };

        const onEnd = () => {
          cleanup();
          saveSettingsWindowSize(latestSize);
        };

        resizeCleanupRef.current?.();
        resizeCleanupRef.current = cleanup;
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onEnd);
        window.addEventListener("pointercancel", onEnd);
      },
    [isMaximized]
  );

  const resetWindowSize = useCallback(() => {
    const next = { width: DEFAULT_SETTINGS_WIDTH, height: DEFAULT_SETTINGS_HEIGHT };
    setIsMaximized(false);
    setModalSize(next);
    saveSettingsWindowSize(next);
  }, []);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [profileNameDraft, setProfileNameDraft] = useState("");
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [formHost, setFormHost] = useState<ImageHostConfig>({
    enabled: true,
    provider: "r2",
  });
  const [profileNotice, setProfileNotice] = useState<{ text: string; tone: "ok" | "error" } | null>(null);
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
    for (const f of ["MiSans", "JetBrains Maple Mono", ...systemFonts]) {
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

  const [showIgnoredModal, setShowIgnoredModal] = useState(false);
  const [newIgnoreRule, setNewIgnoreRule] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (showIgnoredModal) {
          setShowIgnoredModal(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, showIgnoredModal]);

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
  const bodyFont = settings.bodyFont ?? "";
  const codeFont = settings.codeFont ?? "";
  const editorFont = settings.editorFont ?? "";
  const plainTextFont = settings.plainTextFont ?? "";
  const fontSize =
    typeof settings.fontSize === "number" && Number.isFinite(settings.fontSize)
      ? Math.round(Math.min(Math.max(settings.fontSize, 12), 24))
      : 14;
  const [fontSizeDraft, setFontSizeDraft] = useState(String(fontSize));
  useEffect(() => {
    setFontSizeDraft(String(fontSize));
  }, [fontSize]);
  const tableFontSize =
    typeof settings.tableFontSize === "number" && Number.isFinite(settings.tableFontSize)
      ? Math.round(Math.min(Math.max(settings.tableFontSize, 12), 24))
      : 13;
  const [tableFontSizeDraft, setTableFontSizeDraft] = useState(String(tableFontSize));
  useEffect(() => {
    setTableFontSizeDraft(String(tableFontSize));
  }, [tableFontSize]);
  const lineNumbers = settings.lineNumbers ?? true;
  const foldHeading = settings.foldHeading ?? true;
  const foldIndent = settings.foldIndent ?? true;
  const indentGuides = settings.indentGuides ?? true;
  const tabSize: number = settings.tabSize ?? 4;
  const tabSizeValue: TabSize = tabSize === 2 ? "2" : "4";
  const indentWithTabs = settings.indentWithTabs ?? false;
  const editorWrap = settings.editorWrap ?? true;
  const codeWrap = settings.codeWrap ?? false;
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
  const fileFilter = resolveFileFilter(settings);
  const folderCountMode = settings.folderCountMode ?? "md";
  const ignoredList = settings.ignoredFiles ?? [];
  const handleAddIgnoreRule = () => {
    const rule = newIgnoreRule.trim();
    if (!rule) return;
    if (!ignoredList.includes(rule)) {
      onChange({ ignoredFiles: [...ignoredList, rule] });
    }
    setNewIgnoreRule("");
  };
  const handleRemoveIgnoreRule = (rule: string) => {
    onChange({ ignoredFiles: ignoredList.filter((item) => item !== rule) });
  };
  const newFileType: NewType = settings.newFileType ?? "md";

  const pickStartupFolder = async () => {
    const picked = await openDialog({ directory: true, title: "选择启动文件夹" });
    if (!picked || Array.isArray(picked)) return;
    onChange({ startupFolderPath: picked, startupFolder: "fixed" });
  };

  const makeEmptyFormHost = (provider: ImageHostProvider = "r2"): ImageHostConfig => ({
    enabled: true,
    provider,
  });

  const imageHost: ImageHostConfig = settings.imageHost ?? {
    enabled: false,
    provider: "r2",
  };
  const imageProvider: ImageHostProvider = normalizeProvider(formHost.provider);
  const activeProviderMeta =
    IMAGE_HOST_PROVIDERS.find((p) => p.id === imageProvider) ?? IMAGE_HOST_PROVIDERS[0];
  const savedProfiles = imageHost.profiles ?? [];
  const editingProfile = editingProfileId
    ? savedProfiles.find((p) => p.id === editingProfileId)
    : undefined;
  const editingActiveProfile = Boolean(editingProfile);
  const profileDirty = isProfileDirty(formHost, imageProvider, editingProfile, profileNameDraft);

  const resetFormHost = (provider: ImageHostProvider = imageProvider) => {
    setEditingProfileId(null);
    setProfileNameDraft("");
    setFormHost(makeEmptyFormHost(provider));
  };

  const flashProfileNotice = (text: string, tone: "ok" | "error" = "ok") => {
    setProfileNotice({ text, tone });
    window.setTimeout(() => {
      setProfileNotice((cur) => (cur?.text === text ? null : cur));
    }, tone === "error" ? 3500 : 2000);
  };

  const updateImageHost = (patch: Partial<ImageHostConfig>) => {
    onChange({ imageHost: { ...imageHost, ...patch } });
  };

  const handleSaveProfile = (saveAsNew = false) => {
    const err = validateImageHostConfig(formHost, imageProvider);
    if (err) {
      flashProfileNotice(err, "error");
      return;
    }
    const targetId = !saveAsNew && editingProfile ? editingProfile.id : undefined;
    const snapshot = buildProfileSnapshot(formHost, imageProvider, profileNameDraft, targetId);
    const nextProfiles = targetId
      ? savedProfiles.map((p) => (p.id === targetId ? snapshot : p))
      : [snapshot, ...savedProfiles];
    const shouldActivate =
      !imageHost.activeProfileId || (targetId !== undefined && targetId === imageHost.activeProfileId);
    if (shouldActivate) {
      const nextConfig = applyProfileToConfig(
        { ...imageHost, profiles: nextProfiles },
        snapshot
      );
      onChange({ imageHost: nextConfig });
    } else {
      updateImageHost({ profiles: nextProfiles });
    }
    resetFormHost(imageProvider);
    setTestResult(null);
    flashProfileNotice(targetId ? `已更新「${snapshot.name}」` : `已保存「${snapshot.name}」`);
  };

  const handleEditProfile = (profile: ImageHostProfile) => {
    setTestResult(null);
    setProfileNotice(null);
    if (editingProfileId === profile.id) {
      resetFormHost(normalizeProvider(profile.provider));
      return;
    }
    setEditingProfileId(profile.id);
    setFormHost(
      applyProfileToConfig(makeEmptyFormHost(normalizeProvider(profile.provider)), profile)
    );
    setProfileNameDraft(profile.name);
  };

  const handleActivateProfile = (profile: ImageHostProfile) => {
    setTestResult(null);
    onChange({ imageHost: applyProfileToConfig(imageHost, profile) });
    flashProfileNotice(`已切换至「${profile.name}」`);
  };

  const handleDuplicateProfile = (profile: ImageHostProfile) => {
    const copy: ImageHostProfile = {
      ...profile,
      id: `ih-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: `${profile.name}（副本）`,
      updatedAt: Date.now(),
    };
    updateImageHost({ profiles: [copy, ...savedProfiles] });
    flashProfileNotice(`已复制配置「${copy.name}」`);
  };

  const handleDeleteProfile = async (profile: ImageHostProfile) => {
    const ok = await askConfirm(`确定删除已保存的图床配置「${profile.name}」？`, {
      danger: true,
      confirmText: "删除",
    });
    if (!ok) return;
    const nextProfiles = savedProfiles.filter((p) => p.id !== profile.id);
    const nextActiveId =
      imageHost.activeProfileId === profile.id ? null : imageHost.activeProfileId;
    updateImageHost({
      profiles: nextProfiles,
      activeProfileId: nextActiveId,
    });
    if (editingProfileId === profile.id) {
      resetFormHost(imageProvider);
    }
    flashProfileNotice(`已删除配置「${profile.name}」`);
  };

  const updateS3Config = (provider: S3ImageHostProvider, patch: Partial<S3ProviderConfig>) => {
    setFormHost((curHost) => {
      const cur = getS3Config(curHost, provider);
      const next = { ...cur, ...patch };
      return {
        ...curHost,
        provider,
        s3Configs: { ...(curHost.s3Configs ?? {}), [provider]: next },
      };
    });
  };

  const updateGitHubConfig = (patch: Partial<GitHubImageHostConfig>) => {
    setFormHost((curHost) => ({
      ...curHost,
      github: { ...getGitHubConfig(curHost), ...patch },
    }));
  };

  const updatePicGoConfig = (patch: Partial<PicGoImageHostConfig>) => {
    setFormHost((curHost) => ({
      ...curHost,
      picgo: { ...getPicGoConfig(curHost), ...patch },
    }));
  };

  const updateLskyConfig = (patch: Partial<LskyImageHostConfig>) => {
    setFormHost((curHost) => ({
      ...curHost,
      lsky: { ...getLskyConfig(curHost), ...patch },
    }));
  };

  const updateSmmsConfig = (patch: Partial<SmmsImageHostConfig>) => {
    setFormHost((curHost) => ({
      ...curHost,
      smms: { ...getSmmsConfig(curHost), ...patch },
    }));
  };

  const updateCustomConfig = (patch: Partial<CustomImageHostConfig>) => {
    setFormHost((curHost) => ({
      ...curHost,
      custom: { ...getCustomConfig(curHost), ...patch },
    }));
  };

  const runImageHostTest = async () => {
    const err = validateImageHostConfig(formHost, imageProvider);
    if (err) {
      setTestResult({ ok: false, message: err });
      flashProfileNotice(err, "error");
      return;
    }
    setTesting(true);
    setTestResult(null);
    setCopied(false);
    try {
      await api.saveSettings({
        ...settings,
        imageHost: {
          ...imageHost,
          ...formHost,
          enabled: imageHost.enabled,
          profiles: savedProfiles,
          activeProfileId: imageHost.activeProfileId,
        },
      });
      const message = await api.testImageHost();
      setTestResult({ ok: true, message });
    } catch (e) {
      setTestResult({ ok: false, message: String(e) });
    } finally {
      await api.saveSettings(settings).catch(() => {});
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
      ref={overlayRef}
      className="settings-view"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={bodyRef}
        className={`settings-body${isResizing ? " resizing" : ""}${isMaximized ? " maximized" : ""}`}
        style={
          isMaximized
            ? { width: "100%", height: "100%" }
            : { width: modalSize.width, height: modalSize.height }
        }
        role="dialog"
        aria-modal="true"
        aria-label="设置"
      >
        {/* 8 向边缘与四角拖拽缩放手柄 */}
        <div className="settings-resize-handle settings-resize-n" onPointerDown={startResize(0, -1, "ns-resize")} />
        <div className="settings-resize-handle settings-resize-s" onPointerDown={startResize(0, 1, "ns-resize")} />
        <div className="settings-resize-handle settings-resize-e" onPointerDown={startResize(1, 0, "ew-resize")} />
        <div className="settings-resize-handle settings-resize-w" onPointerDown={startResize(-1, 0, "ew-resize")} />
        <div className="settings-resize-handle settings-resize-nw" onPointerDown={startResize(-1, -1, "nwse-resize")} />
        <div className="settings-resize-handle settings-resize-ne" onPointerDown={startResize(1, -1, "nesw-resize")} />
        <div className="settings-resize-handle settings-resize-sw" onPointerDown={startResize(-1, 1, "nesw-resize")} />
        <div
          className="settings-resize-handle settings-resize-se"
          onPointerDown={startResize(1, 1, "nwse-resize")}
          onDoubleClick={resetWindowSize}
          {...tipProps("拖拽调整大小，双击恢复默认尺寸")}
        />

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
          <header className="settings-header">
            <h2 className="settings-section-title">
              {NAV.find((n) => n.id === section)?.label}
            </h2>
            <div className="settings-window-actions">
              <button
                type="button"
                className="settings-win-btn"
                onClick={() => setIsMaximized((prev) => !prev)}
                {...tipProps(isMaximized ? "还原窗口大小" : "铺满当前窗口")}
                aria-label={isMaximized ? "还原窗口大小" : "铺满当前窗口"}
              >
                {isMaximized ? <IconArrowsMinimize size={14} /> : <IconArrowsMaximize size={14} />}
              </button>
              <button
                type="button"
                className="settings-win-btn"
                onClick={onClose}
                {...tipProps("关闭 (Esc)")}
                aria-label="关闭设置"
              >
                <IconX size={14} />
              </button>
            </div>
          </header>
          <div className="settings-scroll">
        {section === "general" && (
          <Section title="通用">
            <Group>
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
            </Group>
          </Section>
        )}

        {section === "appearance" && (
          <Section title="外观">
            <Group>
              <Row title="主题" desc="跟随系统外观或手动指定主题">
              <Segmented<ThemeSetting>
                value={theme}
                onChange={(v) => onChange({ theme: v })}
                options={[
                  { value: "system", label: "跟随系统" },
                  ...THEMES.map((t) => ({ value: t.id, label: t.label })),
                ]}
              />
            </Row>
            <Row
              title="配色主题"
              desc="文档与编辑器的配色主题，支持自定义 JSON 主题"
            >
              <div className="settings-font-size">
                <button
                  type="button"
                  className="settings-zoom-reset"
                  {...tipProps("打开自定义主题目录（~/.wrenmd/themes）", { side: "bottom" })}
                  aria-label="打开自定义主题目录"
                  onClick={() => {
                    void api.openThemesDir().then(() => onReloadThemes()).catch(() => {});
                  }}
                >
                  <IconFolder size={14} />
                </button>
                <button
                  type="button"
                  className="settings-zoom-reset"
                  {...tipProps("刷新主题列表", { side: "bottom" })}
                  aria-label="刷新主题列表"
                  onClick={onReloadThemes}
                >
                  <IconRefresh size={14} />
                </button>
                <select
                  className="settings-select"
                  value={
                    colorThemes.some((t) => t.id === (settings.colorTheme ?? "default"))
                      ? (settings.colorTheme ?? "default")
                      : "default"
                  }
                  onChange={(e) => onChange({ colorTheme: e.target.value })}
                >
                  {colorThemes.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
            </Row>
            </Group>
            <Group title="字体">
            <Row title="界面字体" desc="菜单栏、侧边栏、标签页与设置界面使用的字体">
              <div className="settings-font-size">
                <button
                  type="button"
                  className="settings-zoom-reset"
                  {...tipProps("重置为 MiSans", { side: "bottom" })}
                  aria-label="重置界面字体"
                  disabled={!uiFont}
                  onClick={() => onChange({ uiFont: "" })}
                >
                  <IconRefresh size={14} />
                </button>
                <select
                  className="settings-select"
                  value={uiFont}
                  onChange={(e) => onChange({ uiFont: e.target.value })}
                >
                  <option value="">MiSans</option>
                  {uiFont && !allFonts.includes(uiFont) && (
                    <option value={uiFont}>{uiFont}</option>
                  )}
                  {allFonts
                    .filter((f) => f !== "MiSans")
                    .map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                </select>
              </div>
            </Row>
            <Row title="正文字体" desc="预览与编辑正文使用的字体">
              <div className="settings-font-size">
                <button
                  type="button"
                  className="settings-zoom-reset"
                  {...tipProps("重置为 JetBrains Maple Mono", { side: "bottom" })}
                  aria-label="重置正文字体"
                  disabled={!bodyFont}
                  onClick={() => onChange({ bodyFont: "" })}
                >
                  <IconRefresh size={14} />
                </button>
                <select
                  className="settings-select"
                  value={bodyFont}
                  onChange={(e) => onChange({ bodyFont: e.target.value })}
                >
                  <option value="">JetBrains Maple Mono</option>
                  {bodyFont && !allFonts.includes(bodyFont) && (
                    <option value={bodyFont}>{bodyFont}</option>
                  )}
                  {allFonts
                    .filter((f) => f !== "JetBrains Maple Mono")
                    .map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                </select>
              </div>
            </Row>
            <Row title="代码字体" desc="正文行内代码与代码块使用的字体">
              <div className="settings-font-size">
                <button
                  type="button"
                  className="settings-zoom-reset"
                  {...tipProps("重置为 JetBrains Maple Mono", { side: "bottom" })}
                  aria-label="重置代码字体"
                  disabled={!codeFont}
                  onClick={() => onChange({ codeFont: "" })}
                >
                  <IconRefresh size={14} />
                </button>
                <select
                  className="settings-select"
                  value={codeFont}
                  onChange={(e) => onChange({ codeFont: e.target.value })}
                >
                  <option value="">JetBrains Maple Mono</option>
                  {codeFont && !allFonts.includes(codeFont) && (
                    <option value={codeFont}>{codeFont}</option>
                  )}
                  {allFonts
                    .filter((f) => f !== "JetBrains Maple Mono")
                    .map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                </select>
              </div>
            </Row>
            <Row title="源码字体" desc="Markdown 源码编辑器使用的字体">
              <div className="settings-font-size">
                <button
                  type="button"
                  className="settings-zoom-reset"
                  {...tipProps("重置为 JetBrains Maple Mono", { side: "bottom" })}
                  aria-label="重置源码字体"
                  disabled={!editorFont}
                  onClick={() => onChange({ editorFont: "" })}
                >
                  <IconRefresh size={14} />
                </button>
                <select
                  className="settings-select"
                  value={editorFont}
                  onChange={(e) => onChange({ editorFont: e.target.value })}
                >
                  <option value="">JetBrains Maple Mono</option>
                  {editorFont && !allFonts.includes(editorFont) && (
                    <option value={editorFont}>{editorFont}</option>
                  )}
                  {allFonts
                    .filter((f) => f !== "JetBrains Maple Mono")
                    .map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                </select>
              </div>
            </Row>
            <Row title="文本文档字体" desc="纯文本文档视图使用的字体">
              <div className="settings-font-size">
                <button
                  type="button"
                  className="settings-zoom-reset"
                  {...tipProps("重置为 JetBrains Maple Mono", { side: "bottom" })}
                  aria-label="重置文本文档字体"
                  disabled={!plainTextFont}
                  onClick={() => onChange({ plainTextFont: "" })}
                >
                  <IconRefresh size={14} />
                </button>
                <select
                  className="settings-select"
                  value={plainTextFont}
                  onChange={(e) => onChange({ plainTextFont: e.target.value })}
                >
                  <option value="">JetBrains Maple Mono</option>
                  {plainTextFont && !allFonts.includes(plainTextFont) && (
                    <option value={plainTextFont}>{plainTextFont}</option>
                  )}
                  {allFonts
                    .filter((f) => f !== "JetBrains Maple Mono")
                    .map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                </select>
              </div>
            </Row>
            </Group>
            <Group title="大小">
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
            <Row title="表格字体大小" desc="CSV / TSV 表格视图的字号">
              <div className="settings-font-size">
                <button
                  type="button"
                  className="settings-step-btn"
                  disabled={tableFontSize <= 12}
                  onClick={() => onChange({ tableFontSize: Math.max(12, tableFontSize - 1) })}
                  aria-label="减小表格字号"
                >
                  -
                </button>
                <input
                  type="text"
                  inputMode="numeric"
                  className="settings-input settings-width-input"
                  value={tableFontSizeDraft}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setTableFontSizeDraft(raw);
                    const n = Number(raw.trim());
                    if (raw.trim() !== "" && Number.isFinite(n) && n >= 12 && n <= 24) {
                      onChange({ tableFontSize: Math.round(n) });
                    }
                  }}
                  onBlur={() => {
                    const n = Number(tableFontSizeDraft.trim());
                    const next =
                      tableFontSizeDraft.trim() !== "" && Number.isFinite(n)
                        ? Math.round(Math.min(Math.max(n, 12), 24))
                        : tableFontSize;
                    onChange({ tableFontSize: next });
                    setTableFontSizeDraft(String(next));
                  }}
                />
                <button
                  type="button"
                  className="settings-step-btn"
                  disabled={tableFontSize >= 24}
                  onClick={() => onChange({ tableFontSize: Math.min(24, tableFontSize + 1) })}
                  aria-label="增大表格字号"
                >
                  +
                </button>
                <button
                  type="button"
                  className="settings-width-reset"
                  disabled={tableFontSize === 13}
                  onClick={() => onChange({ tableFontSize: 13 })}
                >
                  重置
                </button>
              </div>
            </Row>
            <Row title="缩放比例" desc="控制应用程序的整体缩放比例">
              <div className="settings-zoom">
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
                <button
                  type="button"
                  className="settings-width-reset"
                  aria-label="重置缩放比例"
                  disabled={zoomDraft === 100 && zoomScale === 100}
                  onClick={() => {
                    zoomDraggingRef.current = false;
                    setZoomDraft(100);
                    zoomDraftRef.current = 100;
                    onChange({ zoomScale: 100 });
                  }}
                >
                  重置
                </button>
              </div>
            </Row>
            </Group>
          </Section>
        )}

        {section === "editor" && (
          <Section title="编辑器">
            <Group>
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
              <Row title="内容宽度" desc="切换正文与编辑区的排版宽度">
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
                  >
                    重置
                  </button>
                </div>
              </Row>
            </Group>
            <Group title="显示">
              <Row title="显示行号" desc="编辑源码时在左侧显示行号">
                <Toggle checked={lineNumbers} onChange={(v) => onChange({ lineNumbers: v })} />
              </Row>
              <Row title="显示缩进参考线" desc="在缩进的行之间显示参考线">
                <Toggle checked={indentGuides} onChange={(v) => onChange({ indentGuides: v })} />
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
            <Group title="缩进">
              <Row
                title="使用制表符"
                desc="开启后 Tab 键将使用制表符来完成缩进，关闭后 Tab 键将使用空格完成缩进"
              >
                <Toggle checked={indentWithTabs} onChange={(v) => onChange({ indentWithTabs: v })} />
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
            </Group>
            <Group title="智能">
              <Row title="智能列表" desc="开启后将根据换行和缩进情况自动调整列表符号">
                <Toggle checked={smartLists} onChange={(v) => onChange({ smartLists: v })} />
              </Row>
              <Row title="自动补全英文标点符号" desc="自动补全英文括号和引号">
                <Toggle checked={autoCloseBrackets} onChange={(v) => onChange({ autoCloseBrackets: v })} />
              </Row>
              <Row title="自动补全 Markdown 语法" desc="自动补全表示粗体和斜体的标记">
                <Toggle checked={autoCloseMarkdown} onChange={(v) => onChange({ autoCloseMarkdown: v })} />
              </Row>
            </Group>
          </Section>
        )}

        {section === "files" && (
          <Section title="文件">
            <Group>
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
            </Group>
            <Group title="图片">
              <Row
                title="图片存放路径"
                desc="未启用图床时生效"
              >
                <Segmented<"current" | "subfolder" | "custom">
                  value={
                    settings.attachmentLocation === "current" || settings.attachmentLocation === "custom"
                      ? settings.attachmentLocation
                      : "subfolder"
                  }
                  onChange={(v) => onChange({ attachmentLocation: v })}
                  options={[
                    { value: "current", label: "同级目录" },
                    { value: "subfolder", label: "子文件夹" },
                    { value: "custom", label: "指定目录" },
                  ]}
                />
              </Row>
              {(settings.attachmentLocation ?? "subfolder") !== "current" &&
                settings.attachmentLocation !== "custom" && (
                <Row title="同级目录子文件夹名称" desc="留空默认 assets 文件夹">
                  <input
                    className="settings-input ih-input"
                    value={settings.attachmentFolder ?? ""}
                    placeholder="assets"
                    onChange={(e) => onChange({ attachmentFolder: e.target.value })}
                  />
                </Row>
              )}
              {settings.attachmentLocation === "custom" && (
                <Row
                  title="指定文件夹路径"
                  desc="所有本地图片集中保存到此目录"
                >
                  <div className="ih-action-group">
                    <input
                      className="settings-input ih-input"
                      value={settings.attachmentFolder ?? ""}
                      placeholder="例如 D:\Images"
                      onChange={(e) => onChange({ attachmentFolder: e.target.value })}
                    />
                    <button
                      type="button"
                      className="toolbar-btn"
                      onClick={async () => {
                        const selected = await openDialog({ directory: true, multiple: false });
                        if (typeof selected === "string" && selected) {
                          onChange({ attachmentFolder: selected });
                        }
                      }}
                    >
                      选择文件夹
                    </button>
                  </div>
                </Row>
              )}
            </Group>
            <Group title="文件树">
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
                title="文件列表显示范围"
                desc="在文件列表和快速切换中显示哪些文件"
              >
                <Segmented<FileFilter>
                  value={fileFilter}
                  onChange={(v) => onChange({ fileFilter: v })}
                  options={[
                    { value: "md", label: "Markdown" },
                    { value: "supported", label: "支持文件" },
                    { value: "all", label: "所有文件" },
                  ]}
                />
              </Row>
              <Row
                title="文件列表忽略文件"
                desc={
                  ignoredList.length > 0
                    ? `已配置 ${ignoredList.length} 条规则，匹配项将在侧边栏隐藏`
                    : "隐藏侧边栏中匹配的路径或正则规则"
                }
              >
                <button
                  type="button"
                  className="toolbar-btn"
                  onClick={() => setShowIgnoredModal(true)}
                >
                  管理
                </button>
              </Row>
              <Row title="文件夹计数范围" desc="侧边栏文件夹右侧显示的文件计数方式">
                <Segmented<"md" | "all">
                  value={folderCountMode}
                  onChange={(v) => onChange({ folderCountMode: v })}
                  options={[
                    { value: "md", label: "Markdown" },
                    { value: "all", label: "所有文件" },
                  ]}
                />
              </Row>
            </Group>
          </Section>
        )}

        {section === "image" && (
          <Section title="图床">
            <Group>
              <Row
                title="启用图床"
                desc="粘贴图片自动上传，未启用则存文档旁 assets 目录；配置存于 ~/.wrenmd/config.json"
              >
                <Toggle
                  checked={imageHost.enabled}
                  onChange={(v) => updateImageHost({ enabled: v })}
                />
              </Row>
            </Group>

            {imageHost.enabled && (
              <>
                <div className="settings-group">
                  <h3 className="settings-group-title">服务</h3>
                  <div className="ih-form-card">
                    <div className="ih-provider-picker" role="radiogroup" aria-label="图床服务">
                      <div className="ih-provider-chips">
                        {IMAGE_HOST_PROVIDERS.map((p) => {
                          const selected = imageProvider === p.id;
                          return (
                            <button
                              key={p.id}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              className={`ih-provider-chip${selected ? " active" : ""}`}
                              onClick={() => {
                                if (selected) return;
                                setTestResult(null);
                                setProfileNotice(null);
                                resetFormHost(p.id);
                              }}
                            >
                              <span>{p.label}</span>
                            </button>
                          );
                        })}
                      </div>
                      <div className="ih-form-hint">{activeProviderMeta.hint}</div>
                    </div>

                  <Row title="配置名称" desc="留空自动命名">
                    <input
                      className="settings-input ih-input"
                      value={profileNameDraft}
                      placeholder={suggestProfileName(formHost, imageProvider)}
                      onChange={(e) => setProfileNameDraft(e.target.value)}
                    />
                  </Row>

                  {isS3Provider(imageProvider) && (() => {
                    const s3 = getS3Config(formHost, imageProvider);
                    const setS3 = (patch: Partial<S3ProviderConfig>) => updateS3Config(imageProvider, patch);
                    const appendPathVar = (token: string) => {
                      const cur = s3.prefix;
                      const sep = !cur || cur.endsWith("/") ? "" : "/";
                      setS3({ prefix: `${cur}${sep}${token}/` });
                    };
                    return (
                      <>
                        {imageProvider === "r2" && (
                          <Row title="账户标识 *" desc="Account ID">
                            <input
                              className="settings-input ih-input"
                              value={s3.accountId ?? ""}
                              placeholder="a1b2c3d4e5f6..."
                              onChange={(e) => setS3({ accountId: e.target.value })}
                            />
                          </Row>
                        )}
                        {(imageProvider === "bitiful" || imageProvider === "minio" || imageProvider === "s3") && (
                          <Row
                            title={imageProvider === "bitiful" ? "接口地址" : "接口地址 *"}
                            desc={imageProvider === "bitiful" ? "Endpoint | 留空默认官方节点" : "Endpoint"}
                          >
                            <input
                              className="settings-input ih-input"
                              value={s3.endpoint}
                              placeholder={
                                imageProvider === "bitiful"
                                  ? "https://s3.bitiful.net"
                                  : imageProvider === "minio"
                                    ? "http://127.0.0.1:9000"
                                    : "https://s3.amazonaws.com"
                              }
                              onChange={(e) => setS3({ endpoint: e.target.value })}
                            />
                          </Row>
                        )}
                        {imageProvider !== "r2" && (
                          <Row
                            title={
                              imageProvider === "tencent"
                                ? "存储地域 *"
                                : imageProvider === "bitiful" || imageProvider === "minio"
                                  ? "存储区域"
                                  : "存储区域 *"
                            }
                            desc={
                              imageProvider === "bitiful"
                                ? "Region | 留空默认 cn-east-1"
                                : imageProvider === "minio"
                                  ? "Region | 留空默认 us-east-1"
                                  : "Region"
                            }
                          >
                            <input
                              className="settings-input ih-input"
                              value={s3.region}
                              placeholder={
                                imageProvider === "aliyun"
                                  ? "cn-hangzhou"
                                  : imageProvider === "tencent"
                                    ? "ap-guangzhou"
                                    : imageProvider === "qiniu"
                                      ? "cn-east-1"
                                      : imageProvider === "bitiful"
                                        ? "cn-east-1"
                                        : "us-east-1"
                              }
                              onChange={(e) => setS3({ region: e.target.value })}
                            />
                          </Row>
                        )}
                        <Row
                          title={imageProvider === "qiniu" ? "空间名称 *" : "存储桶 *"}
                          desc={imageProvider === "tencent" ? "Bucket | 需包含末尾 APPID" : "Bucket"}
                        >
                          <input
                            className="settings-input ih-input"
                            value={s3.bucket}
                            placeholder={imageProvider === "tencent" ? "notes-1250000000" : "my-images"}
                            onChange={(e) => setS3({ bucket: e.target.value })}
                          />
                        </Row>
                        <Row
                          title="密钥标识 *"
                          desc={imageProvider === "tencent" ? "SecretId" : "Access Key ID"}
                        >
                          <input
                            className="settings-input ih-input"
                            value={s3.accessKeyId}
                            placeholder={imageProvider === "tencent" ? "SecretId" : "Access Key ID"}
                            onChange={(e) => setS3({ accessKeyId: e.target.value })}
                          />
                        </Row>
                        <Row
                          title="访问密钥 *"
                          desc={imageProvider === "tencent" ? "SecretKey" : "Secret Access Key"}
                        >
                          <input
                            className="settings-input ih-input"
                            type="password"
                            value={s3.secretKey}
                            placeholder={imageProvider === "tencent" ? "SecretKey" : "Secret Access Key"}
                            onChange={(e) => setS3({ secretKey: e.target.value })}
                          />
                        </Row>
                        <PathTemplateRow
                          value={s3.prefix}
                          onChange={(v) => setS3({ prefix: v })}
                          onInsertVar={appendPathVar}
                        />
                        <Row
                          title={imageProvider === "r2" || imageProvider === "qiniu" ? "访问域名 *" : "访问域名"}
                          desc={
                            imageProvider === "r2" || imageProvider === "qiniu"
                              ? "Public URL | 不含存储路径"
                              : "Public URL | 留空使用默认域名"
                          }
                        >
                          <input
                            className="settings-input ih-input"
                            value={s3.publicUrlBase}
                            placeholder={
                              imageProvider === "r2" ? "https://pub-xxx.r2.dev" : "https://img.example.com"
                            }
                            onChange={(e) => setS3({ publicUrlBase: e.target.value })}
                          />
                        </Row>
                        {imageProvider === "s3" && (
                          <Row title="路径模式" desc="Force Path Style">
                            <Toggle
                              checked={s3.forcePathStyle}
                              onChange={(v) => setS3({ forcePathStyle: v })}
                            />
                          </Row>
                        )}
                      </>
                    );
                  })()}

                  {imageProvider === "github" && (() => {
                    const gh = getGitHubConfig(formHost);
                    const appendPathVar = (token: string) => {
                      const cur = gh.path;
                      const sep = !cur || cur.endsWith("/") ? "" : "/";
                      updateGitHubConfig({ path: `${cur}${sep}${token}/` });
                    };
                    return (
                      <>
                        <Row title="访问令牌 *" desc="Token | 需仓库 Contents 读写权限">
                          <input
                            className="settings-input ih-input"
                            type="password"
                            value={gh.token}
                            placeholder="ghp_... / github_pat_..."
                            onChange={(e) => updateGitHubConfig({ token: e.target.value })}
                          />
                        </Row>
                        <Row title="仓库地址 *" desc="Repository | 用户名/仓库名">
                          <input
                            className="settings-input ih-input"
                            value={gh.repo}
                            placeholder="username/images"
                            onChange={(e) => updateGitHubConfig({ repo: e.target.value })}
                          />
                        </Row>
                        <Row title="目标分支" desc="Branch | 留空默认 main">
                          <input
                            className="settings-input ih-input"
                            value={gh.branch}
                            placeholder="main"
                            onChange={(e) => updateGitHubConfig({ branch: e.target.value })}
                          />
                        </Row>
                        <PathTemplateRow
                          value={gh.path}
                          onChange={(v) => updateGitHubConfig({ path: v })}
                          onInsertVar={appendPathVar}
                        />
                        <Row title="加速域名" desc="Custom URL | 留空使用官方 raw 链接">
                          <input
                            className="settings-input ih-input"
                            value={gh.customUrl}
                            placeholder="https://cdn.jsdelivr.net/gh/user/repo@main"
                            onChange={(e) => updateGitHubConfig({ customUrl: e.target.value })}
                          />
                        </Row>
                      </>
                    );
                  })()}

                  {imageProvider === "picgo" && (() => {
                    const pg = getPicGoConfig(formHost);
                    return (
                      <>
                        <Row title="服务地址 *" desc="Server URL">
                          <input
                            className="settings-input ih-input"
                            value={pg.serverUrl}
                            placeholder="http://127.0.0.1:36677/upload"
                            onChange={(e) => updatePicGoConfig({ serverUrl: e.target.value })}
                          />
                        </Row>
                        <Row title="接口密钥" desc="Server Key | 未开启可留空">
                          <input
                            className="settings-input ih-input"
                            type="password"
                            value={pg.apiKey}
                            placeholder="可选"
                            onChange={(e) => updatePicGoConfig({ apiKey: e.target.value })}
                          />
                        </Row>
                      </>
                    );
                  })()}

                  {imageProvider === "lsky" && (() => {
                    const lsky = getLskyConfig(formHost);
                    return (
                      <>
                        <Row title="站点地址 *" desc="Endpoint">
                          <input
                            className="settings-input ih-input"
                            value={lsky.endpoint}
                            placeholder="https://img.example.com"
                            onChange={(e) => updateLskyConfig({ endpoint: e.target.value })}
                          />
                        </Row>
                        <Row title="访问令牌" desc="API Token | 留空按游客上传">
                          <input
                            className="settings-input ih-input"
                            type="password"
                            value={lsky.token}
                            placeholder="API Token（可选）"
                            onChange={(e) => updateLskyConfig({ token: e.target.value })}
                          />
                        </Row>
                        <Row title="存储策略" desc="strategy_id | 留空使用默认策略">
                          <input
                            className="settings-input ih-input"
                            value={lsky.strategyId}
                            placeholder="策略 ID（可选）"
                            onChange={(e) => updateLskyConfig({ strategyId: e.target.value })}
                          />
                        </Row>
                        <Row title="目标相册" desc="album_id | 留空不指定相册">
                          <input
                            className="settings-input ih-input"
                            value={lsky.albumId}
                            placeholder="相册 ID（可选）"
                            onChange={(e) => updateLskyConfig({ albumId: e.target.value })}
                          />
                        </Row>
                      </>
                    );
                  })()}

                  {imageProvider === "smms" && (() => {
                    const smms = getSmmsConfig(formHost);
                    return (
                      <>
                        <Row title="访问令牌 *" desc="API Token">
                          <input
                            className="settings-input ih-input"
                            type="password"
                            value={smms.token}
                            placeholder="SM.MS API Token"
                            onChange={(e) => updateSmmsConfig({ token: e.target.value })}
                          />
                        </Row>
                        <Row title="接口地址" desc="Endpoint | 留空默认官方地址">
                          <input
                            className="settings-input ih-input"
                            value={smms.endpoint}
                            placeholder="https://sm.ms/api/v2"
                            onChange={(e) => updateSmmsConfig({ endpoint: e.target.value })}
                          />
                        </Row>
                      </>
                    );
                  })()}

                  {imageProvider === "custom" && (() => {
                    const custom = getCustomConfig(formHost);
                    return (
                      <>
                        <Row title="上传地址 *" desc="Upload URL">
                          <input
                            className="settings-input ih-input"
                            value={custom.uploadUrl}
                            placeholder="https://api.example.com/upload"
                            onChange={(e) => updateCustomConfig({ uploadUrl: e.target.value })}
                          />
                        </Row>
                        <Row title="请求方法" desc="HTTP Method">
                          <Segmented<"POST" | "PUT">
                            value={custom.method === "PUT" ? "PUT" : "POST"}
                            onChange={(v) => updateCustomConfig({ method: v })}
                            options={[
                              { value: "POST", label: "POST" },
                              { value: "PUT", label: "PUT" },
                            ]}
                          />
                        </Row>
                        <Row title="文件字段" desc="Field Name | 留空默认 file">
                          <input
                            className="settings-input ih-input"
                            value={custom.fieldName}
                            placeholder="file"
                            onChange={(e) => updateCustomConfig({ fieldName: e.target.value })}
                          />
                        </Row>
                        <Row title="请求头" desc="Headers | JSON 格式，可选">
                          <textarea
                            className="settings-input settings-textarea ih-input"
                            rows={2}
                            value={custom.headersJson}
                            placeholder={'{"Authorization": "Bearer xxx"}'}
                            onChange={(e) => updateCustomConfig({ headersJson: e.target.value })}
                          />
                        </Row>
                        <Row title="链接路径" desc="JSON Path | 留空默认 data.url">
                          <input
                            className="settings-input ih-input"
                            value={custom.jsonPath}
                            placeholder="data.url"
                            onChange={(e) => updateCustomConfig({ jsonPath: e.target.value })}
                          />
                        </Row>
                      </>
                    );
                  })()}

                  <div className="ih-form-footer">
                    <div className="ih-form-status">
                      {profileNotice ? (
                        <span
                          className={
                            profileNotice.tone === "error" ? "ih-save-error" : "ih-save-notice"
                          }
                        >
                          {profileNotice.text}
                        </span>
                      ) : editingActiveProfile ? (
                        profileDirty
                          ? "有未保存的改动"
                          : `正在编辑「${editingProfile!.name}」`
                      ) : (
                        "带 * 为必填项"
                      )}
                    </div>
                    <div className="ih-action-group">
                      <button
                        type="button"
                        className="toolbar-btn"
                        onClick={runImageHostTest}
                        disabled={testing}
                      >
                        {testing ? "测试中…" : "测试连接"}
                      </button>
                      {editingActiveProfile && (
                        <>
                          <button
                            type="button"
                            className="toolbar-btn"
                            onClick={() => resetFormHost(imageProvider)}
                          >
                            取消编辑
                          </button>
                          <button
                            type="button"
                            className="toolbar-btn"
                            onClick={() => handleSaveProfile(true)}
                          >
                            另存为新配置
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="toolbar-btn active"
                        onClick={() => handleSaveProfile(false)}
                      >
                        {editingActiveProfile ? "保存更新" : "保存配置"}
                      </button>
                    </div>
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
                </div>

                <div className="settings-group">
                  <h3 className="settings-group-title">配置</h3>
                  {savedProfiles.length === 0 ? (
                    <div className="ih-empty">
                      暂无已保存配置，填写上方参数后点击「保存配置」添加
                    </div>
                  ) : (
                    <div className="ih-profile-list">
                      {savedProfiles.map((profile) => {
                        const isActive = profile.id === imageHost.activeProfileId;
                        const isEditing = profile.id === editingProfileId;
                        return (
                          <div
                            key={profile.id}
                            className={`ih-profile-card${isActive ? " active" : ""}${isEditing ? " editing" : ""}`}
                          >
                            <div className="ih-profile-info">
                              <div className="ih-profile-top">
                                <span className="ih-profile-name">{profile.name}</span>
                                <span className="ih-provider-badge">
                                  {providerLabel(normalizeProvider(profile.provider))}
                                </span>
                                {isActive && <span className="ih-active-badge">当前使用</span>}
                              </div>
                              <div className="ih-profile-summary">{summarizeProfile(profile)}</div>
                            </div>
                            <div className="ih-profile-actions">
                              {!isActive && (
                                <button
                                  type="button"
                                  className="settings-link ih-link-accent"
                                  onClick={() => handleActivateProfile(profile)}
                                >
                                  使用
                                </button>
                              )}
                              <button
                                type="button"
                                className={`settings-link${isEditing ? " ih-link-accent" : ""}`}
                                onClick={() => handleEditProfile(profile)}
                              >
                                {isEditing ? "取消" : "编辑"}
                              </button>
                              <button
                                type="button"
                                className="settings-link"
                                onClick={() => handleDuplicateProfile(profile)}
                              >
                                复制
                              </button>
                              <button
                                type="button"
                                className="settings-link danger"
                                onClick={() => void handleDeleteProfile(profile)}
                              >
                                删除
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )}

            <div className="settings-group">
              <div className="settings-group-header">
                <h3 className="settings-group-title">记录</h3>
                <button type="button" className="settings-link" onClick={refreshImages}>
                  刷新
                </button>
              </div>
              {images.length === 0 ? (
                <div className="ih-empty">暂无上传记录</div>
              ) : (
                <div className="settings-image-list">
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
                        <div className="settings-image-source" {...tipProps(img.sourcePath ?? "")}>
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
              )}
            </div>
          </Section>
        )}

        {section === "logs" && (
          <Section title="日志">
            <Group>
              <div className="settings-row">
                <div className="settings-row-text">
                  <div className="settings-row-title">日志目录</div>
                  <div className="settings-row-desc">
                    按天归档为 JSONL 文件，单文件最多 {logInfo?.max_entries ?? 500} 条，保留近{" "}
                    {logInfo?.keep_days ?? 7} 天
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
            </Group>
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
          </Section>
        )}

        {section === "about" && (
          <Section title="关于">
            <div className="about-block">
              <div className="welcome-brand">
                <img className="welcome-brand-icon" src={logoTransparent} alt="" draggable={false} />
                <div className="welcome-brand-text">
                  <div className="welcome-brand-title">
                    Wren<span>MD</span>
                  </div>
                  <div className="welcome-brand-sub">轻巧的Markdown编辑器</div>
                </div>
              </div>
              <div className="about-version">版本 {version || "…"}</div>
              <div className="about-desc">
                基于 maoruibin/sparrow 开发的本地纯文本编辑器，完整支持 Markdown，轻巧无负担
              </div>
            </div>
          </Section>
        )}
          </div>
        </main>
      </div>

      {showIgnoredModal && (
        <div
          className="settings-submodal-mask"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowIgnoredModal(false);
          }}
        >
          <div className="settings-submodal-card" role="dialog" aria-modal="true" aria-label="文件列表忽略文件">
            <div className="settings-submodal-header">
              <span className="settings-submodal-title">文件列表忽略文件</span>
              <button
                type="button"
                className="settings-win-btn"
                onClick={() => setShowIgnoredModal(false)}
                aria-label="关闭"
              >
                <IconX size={14} />
              </button>
            </div>
            <div className="settings-submodal-body">
              <div className="settings-submodal-desc">
                支持路径片段、通配符或正则表达式，匹配的文件与文件夹将在侧边栏隐藏
              </div>
              <div className="settings-submodal-input-row">
                <input
                  className="settings-input settings-submodal-input"
                  value={newIgnoreRule}
                  placeholder="例如 drafts/、*.tmp、^_"
                  autoFocus
                  onChange={(e) => setNewIgnoreRule(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddIgnoreRule();
                    }
                  }}
                />
                <button
                  type="button"
                  className="toolbar-btn active"
                  disabled={!newIgnoreRule.trim()}
                  onClick={handleAddIgnoreRule}
                >
                  添加
                </button>
              </div>
              <div className="settings-submodal-list">
                {ignoredList.length === 0 ? (
                  <div className="ih-empty">暂无忽略规则</div>
                ) : (
                  ignoredList.map((rule) => (
                    <div className="settings-submodal-item" key={rule}>
                      <code>{rule}</code>
                      <button
                        type="button"
                        className="settings-link danger"
                        onClick={() => handleRemoveIgnoreRule(rule)}
                      >
                        删除
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
            <div className="settings-submodal-footer">
              <span className="settings-submodal-count">共 {ignoredList.length} 条规则</span>
              <button
                type="button"
                className="toolbar-btn"
                onClick={() => setShowIgnoredModal(false)}
              >
                完成
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Section({ children }: { title?: string; children: ReactNode }) {
  return (
    <div className="settings-section">
      <div className="settings-rows">{children}</div>
    </div>
  );
}

function Group({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="settings-group" role="group" aria-label={title}>
      {title && <h3 className="settings-group-title">{title}</h3>}
      <div className="settings-card">{children}</div>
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

function PathTemplateRow({
  value,
  onChange,
  onInsertVar,
}: {
  value: string;
  onChange: (next: string) => void;
  onInsertVar: (token: string) => void;
}) {
  return (
    <div className="ih-path-row">
      <div className="ih-path-top">
        <div className="settings-row-text">
          <div className="settings-row-title">存储路径</div>
          <div className="settings-row-desc">支持下方动态变量，留空则存根目录</div>
        </div>
        <div className="settings-row-control">
          <input
            className="settings-input ih-input"
            value={value}
            placeholder="img/{year}/{month}/"
            onChange={(e) => onChange(e.target.value)}
          />
        </div>
      </div>
      <div className="ih-var-bar">
        <div className="ih-var-chips">
          {PATH_TEMPLATE_VARS.map((v) => (
            <button
              key={v.token}
              type="button"
              className="ih-var-chip"
              {...tipProps(`点击插入 ${v.token}`)}
              onClick={() => onInsertVar(v.token)}
            >
              <span>{v.label}</span>
              <code>{v.token}</code>
            </button>
          ))}
        </div>
        <div className="ih-path-preview">
          <span>示例路径：</span>
          <code>{previewPathTemplate(value)}</code>
        </div>
      </div>
    </div>
  );
}
