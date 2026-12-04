mod image_host;
mod logger;

use base64::{engine::general_purpose, Engine as _};
use image_host::ImageHostConfig;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) const SETTINGS_DIR: &str = ".wrenmd";
const SETTINGS_FILE: &str = "config.json";
/// 串行化设置落盘，防止并发写破坏 config.json
static SETTINGS_MUTEX: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 记录 Result 型 command（旁路，不影响业务）：自动计时 + 拆 Ok/Err，原值返回。
#[macro_export]
macro_rules! logged_result {
    ($op:expr, $project:expr, $input:expr, $body:expr) => {{
        let __start = std::time::Instant::now();
        let __op = $op;
        let __project = $project;
        let __input = $input;
        let __result = $body;
        $crate::logger::log_result(__op, __project, __input, &__result, __start.elapsed().as_millis());
        __result
    }};
}

/// 记录直接返回值型 command（Vec / 简单值）
#[macro_export]
macro_rules! logged_value {
    ($op:expr, $project:expr, $input:expr, $body:expr) => {{
        let __start = std::time::Instant::now();
        let __op = $op;
        let __project = $project;
        let __input = $input;
        let __result = $body;
        $crate::logger::log_value(__op, __project, __input, &__result, __start.elapsed().as_millis());
        __result
    }};
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    name: String,
    path: String,
    is_dir: bool,
    children: Option<Vec<FileEntry>>,
    word_count: Option<usize>,
    /// 文件字节数（目录为 None）；字数统计不了时前端用它在侧栏显示大小
    size: Option<u64>,
    /// 创建 / 修改时间（Unix 毫秒），取不到为 None
    created: Option<u64>,
    modified: Option<u64>,
}

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ContentWidths {
    compact: Option<u32>,
    normal: Option<u32>,
    wide: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SessionDraft {
    id: String,
    path: Option<String>,
    name: String,
    content: String,
    kind: String,
    mode: String,
    #[serde(default)]
    saved_content: Option<String>,
}

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default)]
    recent_files: Vec<String>,
    theme: Option<String>,
    #[serde(default)]
    color_theme: Option<String>,
    sidebar_visible: Option<bool>,
    #[serde(default)]
    open_docs: Vec<String>,
    active_path: Option<String>,
    #[serde(default)]
    active_doc_id: Option<String>,
    #[serde(default)]
    session_drafts: Vec<SessionDraft>,
    #[serde(default)]
    workspace_dir: Option<String>,
    #[serde(default)]
    pinned_folders: Vec<String>,
    #[serde(default)]
    default_open_mode: Option<String>,
    #[serde(default)]
    content_width: Option<String>,
    #[serde(default)]
    content_widths: Option<ContentWidths>,
    #[serde(default)]
    ui_font: Option<String>,
    #[serde(default)]
    body_font: Option<String>,
    #[serde(default)]
    code_font: Option<String>,
    #[serde(default)]
    editor_font: Option<String>,
    #[serde(default)]
    plain_text_font: Option<String>,
    #[serde(default)]
    font_size: Option<u32>,
    #[serde(default)]
    table_font_size: Option<u32>,
    #[serde(default)]
    zoom_scale: Option<u32>,
    #[serde(default)]
    new_file_type: Option<String>,
    #[serde(default)]
    show_recent_files: Option<bool>,
    #[serde(default)]
    ignored_files: Vec<String>,
    #[serde(default)]
    folder_count_mode: Option<String>,
    #[serde(default)]
    line_numbers: Option<bool>,
    #[serde(default)]
    fold_heading: Option<bool>,
    #[serde(default)]
    fold_indent: Option<bool>,
    #[serde(default)]
    indent_guides: Option<bool>,
    #[serde(default)]
    tab_size: Option<u32>,
    #[serde(default)]
    indent_with_tabs: Option<bool>,
    #[serde(default)]
    editor_wrap: Option<bool>,
    #[serde(default)]
    code_wrap: Option<bool>,
    #[serde(default)]
    auto_close_brackets: Option<bool>,
    #[serde(default)]
    auto_close_markdown: Option<bool>,
    #[serde(default)]
    smart_lists: Option<bool>,
    #[serde(default)]
    restore_session: Option<bool>,
    #[serde(default)]
    startup_folder: Option<String>,
    #[serde(default)]
    startup_folder_path: Option<String>,
    #[serde(default)]
    sidebar_width: Option<f64>,
    #[serde(default)]
    window_width: Option<f64>,
    #[serde(default)]
    window_height: Option<f64>,
    #[serde(default)]
    window_maximized: Option<bool>,
    #[serde(default)]
    attachment_location: Option<String>,
    #[serde(default)]
    attachment_folder: Option<String>,
    #[serde(default)]
    image_host: ImageHostConfig,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ImageRecord {
    id: String,
    file_name: String,
    url: String,
    uploaded_at: u64,
    source_path: Option<String>,
    size: u64,
}

/// 用户主目录：跨平台（macOS 读 HOME，Windows 读 USERPROFILE），dirs 统一处理。
pub(crate) fn home_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

fn settings_path() -> PathBuf {
    home_dir().join(SETTINGS_DIR).join(SETTINGS_FILE)
}

#[tauri::command]
fn get_settings() -> Settings {
    let path = settings_path();
    if let Ok(text) = fs::read_to_string(&path) {
        if let Ok(s) = serde_json::from_str(&text) {
            return s;
        }
    }
    Settings::default()
}

fn do_save_settings(settings: Settings) -> Result<(), String> {
    let _guard = SETTINGS_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let target = settings_path();
    let dir = target.parent().unwrap().to_path_buf();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    // 原子写入：先落临时文件再 rename，避免并发/异常断电写坏 JSON
    let tmp = target.with_extension("json.tmp");
    fs::write(&tmp, text).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &target).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

static SYSTEM_FONTS_CACHE: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();

fn collect_system_fonts() -> Vec<String> {
    use std::collections::BTreeMap;
    let mut fonts: BTreeMap<String, String> = BTreeMap::new();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        // 按从长到短排列并循环剥离，支持 "Bold Italic" / "ExtraBold Italic" / "Demibold" / "Heavy" 等组合后缀
        let suffixes = [
            " extra light",
            " ultra light",
            " extra bold",
            " ultra bold",
            " semi bold",
            " demi bold",
            " extralight",
            " ultralight",
            " extrabold",
            " ultrabold",
            " semibold",
            " demibold",
            " semicondensed",
            " condensed",
            " compressed",
            " extended",
            " expanded",
            " hairline",
            " regular",
            " oblique",
            " medium",
            " italic",
            " normal",
            " narrow",
            " light",
            " black",
            " heavy",
            " bold",
            " thin",
            " book",
        ];
        // 优先用 PowerShell 直接从注册表读取 Unicode 字体名并输出 UTF-8，避免 reg query 在中文 Windows 下输出 GBK 导致乱码
        let mut raw_font_names: Vec<String> = Vec::new();
        let ps_script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; foreach($k in 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts','HKCU:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'){ if(Test-Path $k){ (Get-Item $k).GetValueNames() } }";
        if let Ok(out) = std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", ps_script])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            if out.status.success() {
                let text = String::from_utf8_lossy(&out.stdout);
                for line in text.lines() {
                    let trimmed = line.trim();
                    if !trimmed.is_empty() {
                        raw_font_names.push(trimmed.to_string());
                    }
                }
            }
        }
        if raw_font_names.is_empty() {
            for key in [
                r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts",
                r"HKCU\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts",
            ] {
                if let Ok(out) = std::process::Command::new("reg")
                    .args(["query", key])
                    .creation_flags(CREATE_NO_WINDOW)
                    .output()
                {
                    let text = String::from_utf8_lossy(&out.stdout);
                    for line in text.lines() {
                        let trimmed = line.trim();
                        if let Some((raw_name, _)) = trimmed.split_once("REG_") {
                            raw_font_names.push(raw_name.trim().to_string());
                        }
                    }
                }
            }
        }
        for raw_name in raw_font_names {
            let mut clean = raw_name;
            for tag in [" (TrueType)", " (OpenType)", " (All res)", " (VGA res)", " (8514 res)"] {
                if let Some(stripped) = clean.strip_suffix(tag) {
                    clean = stripped.trim().to_string();
                }
            }
            for part in clean.split(" & ") {
                let mut family = part.trim().to_string();
                loop {
                    let lower = family.to_lowercase();
                    let mut stripped_any = false;
                    for sfx in suffixes {
                        if lower.ends_with(sfx) {
                            let cut = family.len().saturating_sub(sfx.len());
                            if family.is_char_boundary(cut) {
                                let candidate = family[..cut].trim();
                                if !candidate.is_empty() {
                                    family = candidate.to_string();
                                    stripped_any = true;
                                    break;
                                }
                            }
                        }
                    }
                    if !stripped_any {
                        break;
                    }
                }
                if !family.is_empty() && !family.starts_with('@') {
                    fonts.entry(family.to_lowercase()).or_insert(family);
                }
            }
        }
    }

    fonts.into_values().collect()
}

#[tauri::command]
async fn list_system_fonts() -> Result<Vec<String>, String> {
    if let Some(cached) = SYSTEM_FONTS_CACHE.get() {
        return Ok(cached.clone());
    }
    let fonts = tauri::async_runtime::spawn_blocking(collect_system_fonts)
        .await
        .map_err(|e| e.to_string())?;
    let _ = SYSTEM_FONTS_CACHE.set(fonts.clone());
    Ok(fonts)
}

#[tauri::command]
fn save_settings(settings: Settings) -> Result<(), String> {
    // input 故意留空：settings 含图床 secretKey 等敏感字段，不落盘到日志
    logged_result!("settings.save", None, serde_json::json!({}), do_save_settings(settings))
}

fn should_ignore(name: &str, is_dir: bool) -> bool {
    if name.starts_with('.') {
        return true;
    }
    if !is_dir {
        return false;
    }
    matches!(name, "node_modules" | "target" | "dist" | "build" | ".git")
}

fn strip_fenced_code(content: &str) -> String {
    let mut out = String::with_capacity(content.len());
    let bytes = content.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i..].starts_with(b"```") {
            if let Some(end_rel) = content[i + 3..].find("```") {
                out.push(' ');
                i = i + 3 + end_rel + 3;
                continue;
            }
        }
        let ch = content[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn count_words_str(content: &str) -> usize {
    let stripped = strip_fenced_code(content);
    let mut cjk = 0usize;
    let mut words = 0usize;
    let mut in_word = false;
    for ch in stripped.chars() {
        if ('\u{4e00}'..='\u{9fff}').contains(&ch) {
            cjk += 1;
        }
        let mapped = if matches!(
            ch,
            '#' | '>' | '*' | '`' | '~' | '-' | '_' | '[' | ']' | '(' | ')' | '!' | '|'
        ) {
            ' '
        } else {
            ch
        };
        if mapped.is_whitespace() {
            if in_word {
                words += 1;
                in_word = false;
            }
        } else {
            in_word = true;
        }
    }
    if in_word {
        words += 1;
    }
    cjk + words
}

/// 词数统计跳过的文件：锁文件体积大且无阅读意义（其余一律按内容判断）
fn is_word_count_skip(path: &Path) -> bool {
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        file_name.as_str(),
        "package-lock.json" | "pnpm-lock.yaml" | "cargo.lock" | "yarn.lock"
    )
}

/// 按 UTF-8 → UTF-16（看 BOM）→ GB18030 依次解码；含 NUL 或解码失败返回 None
fn decode_text_lenient(bytes: &[u8]) -> Option<String> {
    if bytes.iter().take(8192).any(|&b| b == 0) {
        return None;
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return Some(String::from(text.trim_start_matches('\u{feff}')));
    }
    // Excel 导出的中文 CSV、老 txt 常见 GBK，用 GB18030 超集兜底
    let (encoding, skip) = if bytes.starts_with(&[0xff, 0xfe]) {
        (encoding_rs::UTF_16LE, 2)
    } else if bytes.starts_with(&[0xfe, 0xff]) {
        (encoding_rs::UTF_16BE, 2)
    } else {
        (encoding_rs::GB18030, 0)
    };
    let (text, _, had_errors) = encoding.decode(&bytes[skip..]);
    if had_errors {
        return None;
    }
    Some(text.into_owned())
}

fn file_word_count(path: &Path) -> Option<usize> {
    if is_word_count_skip(path) {
        return None;
    }
    let meta = fs::metadata(path).ok()?;
    if meta.len() > 1024 * 1024 {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    let text = decode_text_lenient(&bytes)?;
    Some(count_words_str(&text))
}

/// SystemTime → Unix 毫秒（早于 1970 或取不到时返回 None）
fn system_time_millis(t: std::time::SystemTime) -> Option<u64> {
    t.duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64)
}

fn scan_dir(dir: &Path) -> Vec<FileEntry> {
    let mut entries = vec![];
    if let Ok(read) = fs::read_dir(dir) {
        for item in read.flatten() {
            let name = item.file_name().to_string_lossy().to_string();
            let is_dir = item.file_type().map(|t| t.is_dir()).unwrap_or(false);
            if should_ignore(&name, is_dir) {
                continue;
            }
            let path = item.path();
            let meta = item.metadata().ok();
            let (children, word_count, size) = if is_dir {
                (Some(scan_dir(&path)), None, None)
            } else {
                let size = meta.as_ref().map(|m| m.len());
                (None, file_word_count(&path), size)
            };
            entries.push(FileEntry {
                name,
                path: path.to_string_lossy().to_string(),
                is_dir,
                children,
                word_count,
                size,
                created: meta
                    .as_ref()
                    .and_then(|m| m.created().ok())
                    .and_then(system_time_millis),
                modified: meta
                    .as_ref()
                    .and_then(|m| m.modified().ok())
                    .and_then(system_time_millis),
            });
        }
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    entries
}

fn do_open_directory(path: &str) -> Result<FileEntry, String> {
    let p = PathBuf::from(path);
    if !p.is_dir() {
        return Err(format!("不是目录: {path}"));
    }
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string());
    Ok(FileEntry {
        name,
        path: p.to_string_lossy().to_string(),
        is_dir: true,
        children: Some(scan_dir(&p)),
        word_count: None,
        size: None,
        created: None,
        modified: None,
    })
}

#[tauri::command]
async fn open_directory(path: String) -> Result<FileEntry, String> {
    let target = path.clone();
    let res = tauri::async_runtime::spawn_blocking(move || do_open_directory(&target))
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r);
    logged_result!("dir.open", Some(path.as_str()), serde_json::json!({}), res)
}

fn read_text_file_impl(path: &Path) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    let text = String::from_utf8(bytes)
        .map_err(|_| "文件不是 UTF-8 编码".to_string())?;
    Ok(text.trim_start_matches('\u{feff}').to_string())
}

/// 打开系统「属性」面板（Windows 上等价于资源管理器右键 → 属性）
#[tauri::command]
fn show_file_properties(path: String) -> Result<(), String> {
    logged_result!(
        "file.properties",
        Some(path.as_str()),
        serde_json::json!({}),
        open_file_properties(&path)
    )
}

#[cfg(windows)]
fn open_file_properties(path: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_INVOKEIDLIST, SHELLEXECUTEINFOW};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, SW_SHOW};

    let file: Vec<u16> = std::ffi::OsStr::new(path)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let verb: Vec<u16> = "properties".encode_utf16().chain(std::iter::once(0)).collect();

    // SEE_MASK_INVOKEIDLIST + 前台窗口作为宿主：属性面板才会挂在本窗口前，而不是跑到后面
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_INVOKEIDLIST;
    info.hwnd = unsafe { GetForegroundWindow() };
    info.lpVerb = verb.as_ptr();
    info.lpFile = file.as_ptr();
    info.nShow = SW_SHOW;

    if unsafe { ShellExecuteExW(&mut info) } != 0 {
        Ok(())
    } else {
        Err(format!(
            "无法打开文件属性：{}",
            std::io::Error::last_os_error()
        ))
    }
}

#[cfg(not(windows))]
fn open_file_properties(_path: &str) -> Result<(), String> {
    Err("当前系统不支持查看文件属性".to_string())
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    logged_result!("file.read", Some(path.as_str()), serde_json::json!({}), read_text_file_impl(Path::new(&path)))
}

/// 原样返回文件字节（base64）：前端在 UTF-8 失败时兜底解码 GBK / UTF-16 文本
#[tauri::command]
fn read_file_base64(path: String) -> Result<String, String> {
    logged_result!(
        "file.read.raw",
        Some(path.as_str()),
        serde_json::json!({}),
        (|| -> Result<String, String> {
            let p = Path::new(&path);
            // 兜底只服务文本，大文件直接拒绝，避免整份读进内存
            if fs::metadata(p).map_err(|e| e.to_string())?.len() > 8 * 1024 * 1024 {
                return Err("文件过大，无法按文本解码".to_string());
            }
            fs::read(p)
                .map(|bytes| general_purpose::STANDARD.encode(bytes))
                .map_err(|e| e.to_string())
        })()
    )
}

#[tauri::command]
fn write_text_file(path: String, content: String) -> Result<(), String> {
    logged_result!(
        "file.write",
        Some(path.as_str()),
        serde_json::json!({ "bytes": content.len() }),
        fs::write(Path::new(&path), content).map_err(|e| e.to_string())
    )
}

fn do_create_text_file(parent: &str, name: &str, ext: Option<String>) -> Result<String, String> {
    let mut path = PathBuf::from(parent).join(name);
    // 指定扩展名时强制使用；未指定且无扩展名时默认 .md
    if let Some(e) = ext {
        path.set_extension(e);
    } else if path.extension().is_none() {
        path.set_extension("md");
    }
    if path.exists() {
        return Err(format!("文件已存在: {}", path.display()));
    }
    fs::write(&path, "").map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn create_text_file(parent: String, name: String, ext: Option<String>) -> Result<String, String> {
    logged_result!(
        "file.create",
        Some(parent.as_str()),
        serde_json::json!({ "name": name }),
        do_create_text_file(&parent, &name, ext)
    )
}

#[tauri::command]
fn create_directory(parent: String, name: String) -> Result<String, String> {
    let path = PathBuf::from(&parent).join(&name);
    fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

fn do_rename_path(path: &str, new_name: &str) -> Result<String, String> {
    let trimmed = new_name.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
    {
        return Err("文件名不能包含路径分隔符或非法名称".to_string());
    }
    let old = PathBuf::from(path);
    let parent = old.parent().ok_or("无法获取父目录")?;
    let new_path = parent.join(trimmed);
    if old == new_path {
        return Ok(new_path.to_string_lossy().to_string());
    }
    // 防止 POSIX 下 fs::rename 静默覆盖已有文件；允许 Windows 仅改大小写
    let case_only_rename = cfg!(target_os = "windows")
        && old.to_string_lossy().to_lowercase() == new_path.to_string_lossy().to_lowercase();
    if new_path.exists() && !case_only_rename {
        return Err(format!("目标已存在: {trimmed}"));
    }
    fs::rename(&old, &new_path).map_err(|e| e.to_string())?;
    Ok(new_path.to_string_lossy().to_string())
}

#[tauri::command]
fn rename_path(path: String, new_name: String) -> Result<String, String> {
    logged_result!(
        "file.rename",
        Some(path.as_str()),
        serde_json::json!({ "new_name": new_name }),
        do_rename_path(&path, &new_name)
    )
}

fn do_move_path(src: &str, target_dir: &str) -> Result<String, String> {
    let src_path = PathBuf::from(src);
    let dir_path = PathBuf::from(target_dir);
    if !src_path.exists() {
        return Err("源文件或文件夹不存在".into());
    }
    if !dir_path.is_dir() {
        return Err("目标路径不是文件夹".into());
    }
    let file_name = src_path
        .file_name()
        .ok_or_else(|| "无法解析源文件名".to_string())?;
    let dst_path = dir_path.join(file_name);

    // 规范化比较，防止把文件夹拖进自身或其子目录
    let norm_src = src_path.canonicalize().unwrap_or_else(|_| src_path.clone());
    let norm_dir = dir_path.canonicalize().unwrap_or_else(|_| dir_path.clone());
    if norm_src.parent().is_some_and(|p| p == norm_dir) {
        return Ok(src.to_string());
    }
    if src_path.is_dir() && (norm_dir == norm_src || norm_dir.starts_with(&norm_src)) {
        return Err("不能将文件夹移动到自身或其子目录中".into());
    }
    if dst_path.exists() {
        return Err("目标目录已存在同名文件或文件夹".into());
    }
    fs::rename(&src_path, &dst_path).map_err(|e| format!("移动失败: {e}"))?;
    Ok(dst_path.to_string_lossy().to_string())
}

#[tauri::command]
fn move_path(src: String, target_dir: String) -> Result<String, String> {
    logged_result!(
        "file.move",
        Some(src.as_str()),
        serde_json::json!({ "target_dir": target_dir }),
        do_move_path(&src, &target_dir)
    )
}

fn do_delete_path(path: &str) -> Result<(), String> {
    let p = PathBuf::from(path);
    if p.is_dir() {
        fs::remove_dir_all(&p).map_err(|e| e.to_string())
    } else {
        fs::remove_file(&p).map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn delete_path(path: String) -> Result<(), String> {
    logged_result!("file.delete", Some(path.as_str()), serde_json::json!({}), do_delete_path(&path))
}

/// 判断截断的字节串是否是一个合法 UTF-8 字符的前缀。
/// is_likely_binary 只读前 8KB，可能正好把最后一个多字节字符截断，不能据此判为二进制。
fn is_utf8_sequence_prefix(bytes: &[u8]) -> bool {
    let Some(&first) = bytes.first() else {
        return true;
    };
    let expected = match first {
        0x00..=0x7f => 1,
        0xc2..=0xdf => 2,
        0xe0..=0xef => 3,
        0xf0..=0xf4 => 4,
        _ => return false,
    };
    bytes.len() < expected
        && bytes[1..]
            .iter()
            .all(|byte| (0x80..=0xbf).contains(byte))
}

/// 轻量判断文件是否为二进制（含 NUL 字节，或前 8KB 无法 UTF-8 解码）。
/// 读取出错时返回 false，交给后续 read_text_file 报错。
#[tauri::command]
fn is_likely_binary(path: String) -> bool {
    let mut buf = [0u8; 8192];
    let n = match fs::File::open(Path::new(&path)).and_then(|mut f| f.read(&mut buf)) {
        Ok(n) => n,
        Err(_) => return false,
    };
    let data = &buf[..n];
    if data.contains(&0u8) {
        return true;
    }
    match std::str::from_utf8(data) {
        Ok(_) => false,
        Err(err) => {
            let suffix = &data[err.valid_up_to()..];
            !is_utf8_sequence_prefix(suffix)
        }
    }
}

fn wrenmd_temp_dir() -> PathBuf {
    std::env::temp_dir().join("wrenmd")
}

#[tauri::command]
fn get_temp_dir() -> String {
    wrenmd_temp_dir().to_string_lossy().to_string()
}

/// 写入二进制文件（图片等），数据以标准 base64 传输，自动创建父目录。
#[tauri::command]
fn write_binary_file(path: String, data_base64: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let bytes = general_purpose::STANDARD
        .decode(data_base64)
        .map_err(|e| e.to_string())?;
    fs::write(&p, bytes).map_err(|e| e.to_string())
}

/// 复制文件到目标位置（另存为时迁移临时图片用），自动创建目标父目录。
#[tauri::command]
fn copy_file(src: String, dst: String) -> Result<(), String> {
    let from = PathBuf::from(&src);
    let to = PathBuf::from(&dst);
    if !from.exists() {
        return Err(format!("源文件不存在: {src}"));
    }
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::copy(&from, &to).map_err(|e| e.to_string())?;
    Ok(())
}

// ===== 图床：S3 兼容上传 + 图片注册表 =====

fn image_store_path() -> PathBuf {
    home_dir().join(SETTINGS_DIR).join("images.json")
}

fn read_images() -> Vec<ImageRecord> {
    let path = image_store_path();
    if let Ok(text) = fs::read_to_string(&path) {
        if let Ok(images) = serde_json::from_str(&text) {
            return images;
        }
    }
    Vec::new()
}

fn save_images(images: &[ImageRecord]) -> Result<(), String> {
    let path = image_store_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(images).map_err(|e| e.to_string())?;
    fs::write(&path, text).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_images() -> Vec<ImageRecord> {
    let mut images = read_images();
    images.sort_by_key(|a| std::cmp::Reverse(a.uploaded_at));
    images
}

#[tauri::command]
fn delete_image(id: String) -> Result<(), String> {
    let images = read_images();
    let next: Vec<ImageRecord> = images.into_iter().filter(|r| r.id != id).collect();
    save_images(&next)
}

async fn do_upload_image(
    data_base64: String,
    mime: String,
    file_name: String,
    source_path: Option<String>,
) -> Result<ImageRecord, String> {
    let cfg = get_settings().image_host;
    let bytes = general_purpose::STANDARD
        .decode(data_base64)
        .map_err(|e| e.to_string())?;
    let url = image_host::upload(&cfg, &bytes, &mime, &file_name, source_path.as_deref()).await?;

    let uploaded_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let id = format!("{uploaded_at}-{file_name}");
    let record = ImageRecord {
        id,
        file_name,
        url,
        uploaded_at,
        source_path,
        size: bytes.len() as u64,
    };

    let mut images = read_images();
    images.push(record.clone());
    save_images(&images)?;

    Ok(record)
}

#[tauri::command]
async fn upload_image(
    data_base64: String,
    mime: String,
    file_name: String,
    source_path: Option<String>,
) -> Result<ImageRecord, String> {
    let log_project = source_path.clone();
    logged_result!(
        "image.upload",
        log_project.as_deref(),
        serde_json::json!({ "file": file_name, "mime": mime }),
        do_upload_image(data_base64, mime, file_name, source_path).await
    )
}

#[tauri::command]
async fn test_image_host() -> Result<String, String> {
    let cfg = get_settings().image_host;
    image_host::test_connection(&cfg).await
}

// ===== 行为日志：读取/清除/打开目录（设置页用）=====

/// 行为日志信息：目录、今天文件、保留策略（设置页展示用）
#[tauri::command]
fn get_log_info() -> serde_json::Value {
    let dir = logger::logs_dir();
    let today = logger::today_file_name();
    let out = serde_json::json!({
        "dir": dir.map(|d| d.to_string_lossy().to_string()),
        "today_file": today,
        "keep_days": logger::keep_days(),
        "max_entries": logger::max_entries(),
    });
    logged_value!("logs.info", None, serde_json::json!({}), out)
}

/// 自定义主题目录：~/.wrenmd/themes/
fn themes_dir() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".wrenmd").join("themes"))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CustomThemeFile {
    id: String,
    name: String,
    #[serde(default)]
    light: std::collections::BTreeMap<String, String>,
    #[serde(default)]
    dark: std::collections::BTreeMap<String, String>,
}

fn sanitize_theme_tokens(
    raw: std::collections::BTreeMap<String, String>,
) -> std::collections::BTreeMap<String, String> {
    raw.into_iter()
        .filter(|(k, v)| k.starts_with("--") && !v.trim().is_empty())
        .collect()
}

/// 确保 ~/.wrenmd/themes/ 目录存在；仅在目录首次创建时释放默认内置主题文件，用户删除后不会自动恢复
fn ensure_themes_dir() -> Result<PathBuf, String> {
    let Some(dir) = themes_dir() else {
        return Err("无法定位主题目录".to_string());
    };
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| format!("创建主题目录失败: {e}"))?;
        let seeds: &[(&str, serde_json::Value)] = &[
            (
                "prism.json",
                serde_json::json!({
                    "id": "prism",
                    "name": "多彩标题",
                    "light": {
                        "--md-h1": "#b45309",
                        "--md-h2": "#1d4ed8",
                        "--md-h3": "#047857",
                        "--md-h4": "#6d28d9",
                        "--md-h5": "#be185d",
                        "--md-h6": "#0f766e",
                        "--md-h1-border": "rgba(180, 83, 9, 0.25)",
                        "--md-h2-border": "rgba(29, 78, 216, 0.2)",
                        "--md-bold": "#111827",
                        "--md-italic": "#4b5563",
                        "--md-quote-border": "#d97706",
                        "--md-quote-bg": "#fffbeb",
                        "--md-inline-code-fg": "#be123c",
                        "--md-inline-code-bg": "rgba(190, 18, 60, 0.06)",
                        "--md-list-marker": "#d97706"
                    },
                    "dark": {
                        "--md-h1": "#fbbf24",
                        "--md-h2": "#60a5fa",
                        "--md-h3": "#34d399",
                        "--md-h4": "#a78bfa",
                        "--md-h5": "#f472b6",
                        "--md-h6": "#2dd4bf",
                        "--md-h1-border": "rgba(251, 191, 36, 0.28)",
                        "--md-h2-border": "rgba(96, 165, 250, 0.22)",
                        "--md-bold": "#ffffff",
                        "--md-italic": "#d4d4d8",
                        "--md-quote-border": "#f59e0b",
                        "--md-quote-bg": "rgba(245, 158, 11, 0.08)",
                        "--md-inline-code-fg": "#fda4af",
                        "--md-inline-code-bg": "rgba(253, 164, 175, 0.1)",
                        "--md-list-marker": "#f59e0b"
                    }
                }),
            ),
            (
                "paper.json",
                serde_json::json!({
                    "id": "paper",
                    "name": "宣纸墨韵",
                    "light": {
                        "--md-bg": "#faf7f0",
                        "--md-fg": "#292524",
                        "--md-fg-muted": "#57534e",
                        "--md-h1": "#7c2d12",
                        "--md-h2": "#1e3a5f",
                        "--md-h3": "#365314",
                        "--md-h4": "#4c1d95",
                        "--md-h5": "#78716c",
                        "--md-h6": "#78716c",
                        "--md-h1-border": "#e7dfd0",
                        "--md-h2-border": "#e7dfd0",
                        "--md-link": "#9a3412",
                        "--md-link-hover": "#7c2d12",
                        "--md-quote-bg": "#f3ede0",
                        "--md-quote-fg": "#57534e",
                        "--md-quote-border": "#b45309",
                        "--md-code-bg": "#f2ece0",
                        "--md-code-header-bg": "#ebe3d3",
                        "--md-code-border": "#e3dac8",
                        "--md-inline-code-fg": "#9a3412",
                        "--md-inline-code-bg": "#efe8d9",
                        "--md-table-border": "#e3dac8",
                        "--md-table-header-bg": "#f2ece0",
                        "--md-table-row-alt-bg": "#f5f0e5",
                        "--md-hr": "#e3dac8",
                        "--ed-active-line-bg": "rgba(120, 90, 40, 0.06)"
                    },
                    "dark": {
                        "--md-bg": "#191714",
                        "--md-fg": "#e7e2d8",
                        "--md-fg-muted": "#a8a29e",
                        "--md-h1": "#f59e0b",
                        "--md-h2": "#93c5fd",
                        "--md-h3": "#a3e635",
                        "--md-h4": "#c4b5fd",
                        "--md-h5": "#a8a29e",
                        "--md-h6": "#a8a29e",
                        "--md-h1-border": "#2e2a24",
                        "--md-h2-border": "#2e2a24",
                        "--md-link": "#fbbf24",
                        "--md-link-hover": "#fde68a",
                        "--md-quote-bg": "#211e1a",
                        "--md-quote-fg": "#b8b2a7",
                        "--md-quote-border": "#d97706",
                        "--md-code-bg": "#211e1a",
                        "--md-code-header-bg": "#28241f",
                        "--md-code-border": "#302b24",
                        "--md-inline-code-fg": "#fdba74",
                        "--md-inline-code-bg": "rgba(253, 186, 116, 0.1)",
                        "--md-table-border": "#302b24",
                        "--md-table-header-bg": "#24201b",
                        "--md-table-row-alt-bg": "#1f1c18",
                        "--md-hr": "#302b24"
                    }
                }),
            ),
            (
                "forest.json",
                serde_json::json!({
                    "id": "forest",
                    "name": "森林苔绿",
                    "light": {
                        "--md-bg": "#f8fbf9",
                        "--md-fg": "#1c2b22",
                        "--md-fg-muted": "#4b6355",
                        "--md-h1": "#14532d",
                        "--md-h2": "#115e59",
                        "--md-h3": "#1e40af",
                        "--md-h4": "#3f6212",
                        "--md-h5": "#4b6355",
                        "--md-h6": "#64748b",
                        "--md-h1-border": "#d7e7dd",
                        "--md-h2-border": "#d7e7dd",
                        "--md-link": "#0f766e",
                        "--md-link-hover": "#115e59",
                        "--md-quote-bg": "#eef6f1",
                        "--md-quote-fg": "#3f5749",
                        "--md-quote-border": "#10b981",
                        "--md-list-marker": "#10b981",
                        "--md-task-checked-bg": "#059669",
                        "--md-code-bg": "#eff5f1",
                        "--md-code-header-bg": "#e4efe8",
                        "--md-code-border": "#d7e7dd",
                        "--md-inline-code-fg": "#0f766e",
                        "--md-inline-code-bg": "rgba(15, 118, 110, 0.08)",
                        "--md-table-border": "#d7e7dd",
                        "--md-table-header-bg": "#edf5f0",
                        "--md-table-row-alt-bg": "#f3f9f5",
                        "--md-hr": "#d7e7dd"
                    },
                    "dark": {
                        "--md-bg": "#111915",
                        "--md-fg": "#e2eee7",
                        "--md-fg-muted": "#94afa0",
                        "--md-h1": "#4ade80",
                        "--md-h2": "#2dd4bf",
                        "--md-h3": "#60a5fa",
                        "--md-h4": "#a3e635",
                        "--md-h5": "#94afa0",
                        "--md-h6": "#94a3b8",
                        "--md-h1-border": "#213329",
                        "--md-h2-border": "#213329",
                        "--md-link": "#34d399",
                        "--md-link-hover": "#6ee7b7",
                        "--md-quote-bg": "#17231d",
                        "--md-quote-fg": "#a2bdb0",
                        "--md-quote-border": "#10b981",
                        "--md-list-marker": "#34d399",
                        "--md-task-checked-bg": "#10b981",
                        "--md-code-bg": "#16211b",
                        "--md-code-header-bg": "#1c2a23",
                        "--md-code-border": "#24382d",
                        "--md-inline-code-fg": "#5eead4",
                        "--md-inline-code-bg": "rgba(94, 234, 212, 0.1)",
                        "--md-table-border": "#24382d",
                        "--md-table-header-bg": "#18251e",
                        "--md-table-row-alt-bg": "#141f19",
                        "--md-hr": "#24382d"
                    }
                }),
            ),
        ];
        for (file_name, val) in seeds {
            if let Ok(text) = serde_json::to_string_pretty(val) {
                let _ = fs::write(dir.join(file_name), text);
            }
        }
    }
    Ok(dir)
}

/// 读取 ~/.wrenmd/themes/*.json 中的全部主题文件（支持 light / dark 双模式配色）
#[tauri::command]
fn list_custom_themes() -> Result<Vec<CustomThemeFile>, String> {
    let dir = ensure_themes_dir()?;
    let mut themes = Vec::new();
    let entries = fs::read_dir(&dir).map_err(|e| format!("读取主题目录失败: {e}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()).map(|s| s.eq_ignore_ascii_case("json")) != Some(true) {
            continue;
        }
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("theme")
            .to_string();
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
            continue;
        };
        let id = val
            .get("id")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty() && s.trim() != "default")
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|| stem.clone());
        let name = val
            .get("name")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&stem)
            .to_string();
        let light = val
            .get("light")
            .and_then(|v| serde_json::from_value::<std::collections::BTreeMap<String, String>>(v.clone()).ok())
            .map(sanitize_theme_tokens)
            .unwrap_or_default();
        let dark = val
            .get("dark")
            .and_then(|v| serde_json::from_value::<std::collections::BTreeMap<String, String>>(v.clone()).ok())
            .map(sanitize_theme_tokens)
            .unwrap_or_default();
        themes.push(CustomThemeFile {
            id,
            name,
            light,
            dark,
        });
    }
    themes.sort_by_key(|a| a.name.to_lowercase());
    Ok(themes)
}

/// 打开 ~/.wrenmd/themes/ 目录
#[tauri::command]
fn open_themes_dir() -> Result<String, String> {
    let dir = ensure_themes_dir()?;
    tauri_plugin_opener::open_path(&dir, None::<&str>).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().to_string())
}

/// 在文件管理器中打开日志目录并选中今天文件（reveal）
#[tauri::command]
fn open_log_dir() -> Result<(), String> {
    logged_result!(
        "logs.open_dir",
        None,
        serde_json::json!({}),
        (|| -> Result<(), String> {
            let Some(path) = logger::log_path() else {
                return Err("无法定位日志目录".to_string());
            };
            tauri_plugin_opener::reveal_item_in_dir(&path).map_err(|e| e.to_string())
        })()
    )
}

/// 读取今天日志文件末尾 N 条（默认 50），供设置页预览/复制发给作者
#[tauri::command]
fn read_recent_log(limit: Option<usize>) -> Result<String, String> {
    let limit = limit.unwrap_or(50);
    let start = std::time::Instant::now();
    let result = logger::read_recent(limit);
    let lines = result.as_ref().map(|s| s.lines().count()).unwrap_or(0);
    logger::record(
        "logs.read_recent",
        None,
        serde_json::json!({ "limit": limit }),
        serde_json::json!({ "lines": lines }),
        result.as_ref().err().map(|e| e.as_str()),
        start.elapsed().as_millis(),
    );
    result
}

/// 清除全部行为日志（保留目录，清完落一条留痕记录）
#[tauri::command]
fn clear_logs() -> Result<(), String> {
    logged_result!("logs.clear", None, serde_json::json!({}), logger::clear_logs())
}

/// 前端行为日志入口：把 UI 侧关键事件（图片粘贴链路等）写进同一个 JSONL 日志，
/// op 自动加 "ui." 前缀与后端 command 日志区分。fire-and-forget，不阻塞 UI。
#[tauri::command]
fn log_event(op: String, project: Option<String>, data: serde_json::Value) {
    logger::record(
        &format!("ui.{op}"),
        project.as_deref(),
        data,
        serde_json::Value::Null,
        None,
        0,
    );
}

// ===== 单实例转发 =====

/// 创建一个新的独立窗口（多窗口各管各的文档；仅 main 窗口持久化设置）。
/// label 取现有 win-<n> 最大编号 + 1，窗口配置对齐 tauri.conf.json 里的 main。
fn spawn_window(app: &tauri::AppHandle) -> Result<String, String> {
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

    let mut max = 0;
    for label in app.webview_windows().keys() {
        if let Some(n) = label.strip_prefix("win-").and_then(|s| s.parse::<u32>().ok()) {
            max = max.max(n);
        }
    }
    let label = format!("win-{}", max + 1);

    let builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title("WrenMD")
        .inner_size(1100.0, 760.0)
        .min_inner_size(720.0, 500.0)
        .decorations(false);

    builder.build().map_err(|e| e.to_string())?;
    Ok(label)
}

#[tauri::command]
fn new_window(app: tauri::AppHandle) -> Result<String, String> {
    logged_result!("window.new", None, serde_json::json!({}), spawn_window(&app))
}

/// 事件路由目标：焦点窗口 → main（若存在）→ 任意存活窗口。
/// 后台被唤起（Finder 双击文件）时没有任何窗口有焦点，兜底链保证事件不丢。
fn route_target(app: &tauri::AppHandle) -> String {
    use tauri::Manager;
    let windows = app.webview_windows();
    if let Some((label, _)) = windows.iter().find(|(_, w)| w.is_focused().unwrap_or(false)) {
        return label.clone();
    }
    if windows.contains_key("main") {
        return "main".to_string();
    }
    windows
        .keys()
        .next()
        .cloned()
        .unwrap_or_else(|| "main".to_string())
}

/// 单实例回调：解析外部唤起传入的 argv（双击关联文件），定向转发给目标窗口。
#[cfg(desktop)]
fn handle_single_instance(app: &tauri::AppHandle, argv: Vec<String>) {
    use tauri::{Emitter, Manager};
    let target = route_target(app);
    for arg in argv.into_iter().skip(1) {
        if !arg.starts_with('-') {
            // 裸文件路径 → 直接打开
            let _ = app.emit_to(&target, "open-file-request", arg);
        }
    }
    if let Some(w) = app.get_webview_window(&target) {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

// ===== 文件监听：已打开文件被外部修改时通知前端 =====
// 每次调用 watch_files 整体替换监听列表（前端在 Tab 集合变化时全量上报）。
// 监听事件只做通知，不做去重/防抖——前端重读后与现有内容比对，相同则忽略，
// 因此本应用自己的保存触发的通知是无害的空转。

/// 各窗口上报的监听表：窗口 label → (canonical 路径 → 前端打开时传入的原始路径)。
/// emit 时还原原始路径，便于前端按 path 匹配文档。watcher 全量并集重建。
struct WatchState {
    per_window: std::sync::Mutex<std::collections::HashMap<String, std::collections::HashMap<PathBuf, String>>>,
    watcher: std::sync::Mutex<Option<Box<dyn notify::Watcher + Send>>>,
}

impl Default for WatchState {
    fn default() -> Self {
        Self {
            per_window: std::sync::Mutex::new(std::collections::HashMap::new()),
            watcher: std::sync::Mutex::new(None),
        }
    }
}

#[tauri::command]
fn watch_files(
    app: tauri::AppHandle,
    window: tauri::Window,
    paths: Vec<String>,
) -> Result<(), String> {
    use notify::Watcher;
    use std::sync::mpsc;
    use tauri::Manager;

    let label = window.label().to_string();

    {
        let state = app.state::<WatchState>();
        let mut per = state.per_window.lock().map_err(|_| "watch map 已损坏")?;
        let entry = per.entry(label).or_default();
        entry.clear();
        for p in &paths {
            let pb = PathBuf::from(p);
            // canonicalize 统一 macOS 的 /var ↔ /private/var 等软链差异；文件已被删时退回原路径
            let key = fs::canonicalize(&pb).unwrap_or(pb);
            entry.insert(key, p.clone());
        }
    }

    let (tx, rx) = mpsc::channel();
    let mut watcher = notify::recommended_watcher(tx).map_err(|e| e.to_string())?;
    {
        let state = app.state::<WatchState>();
        let per = state.per_window.lock().map_err(|_| "watch map 已损坏")?;
        for entry in per.values() {
            for key in entry.keys() {
                // 直接监听单个文件路径；文件被删后该监听失效，下次 watch_files 全量重建
                if let Err(e) = watcher.watch(key.as_path(), notify::RecursiveMode::NonRecursive) {
                    // 打开瞬间文件可能尚不可监听（如刚新建），不致命
                    eprintln!("watch 失败 {key:?}: {e}");
                }
            }
        }
    }

    // 换上新 watcher（旧的随之 drop、自动反注册）；接收线程随 channel 关闭退出
    let old = {
        let state = app.state::<WatchState>();
        let mut guard = state.watcher.lock().map_err(|_| "watcher 已损坏")?;
        guard.replace(Box::new(watcher))
    };
    drop(old);

    std::thread::spawn(move || {
        while let Ok(res) = rx.recv() {
            let Ok(event) = res else { continue };
            let state = app.state::<WatchState>();
            let Ok(per) = state.per_window.lock() else { return };
            for path in event.paths {
                for entry in per.values() {
                    if let Some(orig) = entry.get(&path) {
                        let _ = tauri::Emitter::emit(&app, "file-changed", orig.clone());
                    }
                }
            }
        }
    });
    Ok(())
}

// ===== Cmd+P 万能打开：路径解析 + 文件搜索 =====

/// resolve_path 的返回：展开 ~ 后的绝对路径 + 存在性与类型（前端按此分发打开方式）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathResolution {
    path: String,
    exists: bool,
    is_dir: bool,
    ext: Option<String>,
}

fn resolve_path_impl(input: &str, base: Option<&str>) -> PathResolution {
    let expanded = if input == "~" {
        home_dir()
    } else if let Some(rest) = input.strip_prefix("~/") {
        home_dir().join(rest)
    } else if input.starts_with('/') {
        PathBuf::from(input)
    } else if let Some(b) = base {
        // 相对路径：以当前工作区为基准
        PathBuf::from(b).join(input)
    } else {
        PathBuf::from(input)
    };
    // 存在时规范化（消掉 ../、符号链接等），不存在则原样返回
    let p = expanded.canonicalize().unwrap_or(expanded);
    let meta = fs::metadata(&p);
    PathResolution {
        path: p.to_string_lossy().to_string(),
        exists: meta.is_ok(),
        is_dir: meta.map(|m| m.is_dir()).unwrap_or(false),
        ext: p.extension().map(|e| e.to_string_lossy().to_lowercase()),
    }
}

/// 解析用户输入（支持 ~ 与相对路径），前端按 is_dir/ext 分发：目录→工作区、
/// 图片→系统看图、文本→Tab、其余→Finder 定位。
#[tauri::command]
fn resolve_path(input: String, base: Option<String>) -> PathResolution {
    logged_value!("path.resolve", Some(input.as_str()), serde_json::json!({ "base": base }), resolve_path_impl(&input, base.as_deref()))
}

// ===== 工作区内容搜索（grep 式，不依赖 Spotlight 索引） =====

/// 内容命中：路径 + 行号 + 该行片段（已截断）
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ContentHit {
    path: String,
    line_no: u32,
    snippet: String,
}

/// 遍历工作区文本文件做大小写不敏感子串匹配，每个文件取首个命中行。
/// Spotlight 对开发者目录常建不出内容索引（mdls kMDItemTextContent = null），
/// 这里直接读文件：新保存/未索引的文件同样可搜。上限防大目录卡顿。
fn do_search_workspace_content(root: &str, query: &str, max_hits: usize) -> Vec<ContentHit> {
    let q = query.to_lowercase();
    let mut hits: Vec<ContentHit> = Vec::new();
    if q.is_empty() || !Path::new(root).is_dir() {
        return hits;
    }
    let mut stack = vec![PathBuf::from(root)];
    let mut scanned: usize = 0;
    while let Some(dir) = stack.pop() {
        let Ok(read) = fs::read_dir(&dir) else {
            continue;
        };
        for item in read.flatten() {
            if hits.len() >= max_hits {
                return hits;
            }
            let name = item.file_name().to_string_lossy().to_string();
            let is_dir = item.file_type().map(|t| t.is_dir()).unwrap_or(false);
            if should_ignore(&name, is_dir) {
                continue;
            }
            let path = item.path();
            if is_dir {
                stack.push(path);
                continue;
            }
            // 过大文件跳过（2MB）；元数据读不出来也跳过
            let too_big = item
                .metadata()
                .map(|m| m.len() > 2 * 1024 * 1024)
                .unwrap_or(true);
            if too_big {
                continue;
            }
            scanned += 1;
            if scanned > 2000 {
                return hits;
            }
            // 非 UTF-8（二进制）读取失败，自然跳过
            let Ok(text) = fs::read_to_string(&path) else {
                continue;
            };
            for (i, line) in text.lines().enumerate() {
                if line.to_lowercase().contains(&q) {
                    hits.push(ContentHit {
                        path: path.to_string_lossy().to_string(),
                        line_no: i as u32 + 1,
                        snippet: line.trim().chars().take(120).collect(),
                    });
                    break;
                }
            }
        }
    }
    hits
}

#[tauri::command]
fn search_workspace_content(root: String, query: String) -> Vec<ContentHit> {
    logged_value!("search.workspace_content", Some(root.as_str()), serde_json::json!({ "query": query }), do_search_workspace_content(&root, &query, 8))
}

/// Windows 11 贴靠布局：WebView2 的内容窗口会吞掉命中测试（且属于浏览器进程，无法子类化），
/// 所以在最大化按钮上盖一个几乎全透明的原生子窗口作为「输入汇」，由它回答 HTMAXBUTTON。
/// 这样悬停时系统会弹出原生贴靠布局浮层，点击也由它转成最大化/还原（与 Windows Terminal 同做法）。
#[cfg(windows)]
mod snap {
    use std::sync::atomic::{AtomicIsize, Ordering};
    use std::sync::{Mutex, OnceLock};
    use tauri::{AppHandle, Emitter};
    use windows_sys::Win32::Foundation::{GetLastError, HWND, LPARAM, LRESULT, POINT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{ScreenToClient, ValidateRect};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        TrackMouseEvent, TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallWindowProcW, CreateWindowExW, DefWindowProcW, IsZoomed, RegisterClassW,
        SetWindowLongPtrW, SetWindowPos, ShowWindow, CS_HREDRAW, CS_VREDRAW, GWLP_WNDPROC,
        HTMAXBUTTON, HWND_TOP, SW_MAXIMIZE, SW_RESTORE, SWP_NOACTIVATE, SWP_SHOWWINDOW,
        WM_ERASEBKGND, WM_NCLBUTTONDBLCLK, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP, WM_NCHITTEST,
        WM_NCMOUSELEAVE, WM_NCMOUSEMOVE, WM_PAINT, WNDCLASSW, WNDPROC, WS_CHILD, WS_VISIBLE,
    };

    static SINK: AtomicIsize = AtomicIsize::new(0);
    static PARENT: AtomicIsize = AtomicIsize::new(0);
    static ORIG_PARENT_PROC: AtomicIsize = AtomicIsize::new(0);
    static APP: OnceLock<AppHandle> = OnceLock::new();
    /// (悬停, 按下)：页面在汇子窗口下方收不到鼠标，状态通过事件回传用于绘制反馈
    static STATE: Mutex<(bool, bool)> = Mutex::new((false, false));
    /// 最大化按钮矩形（客户区物理像素 [left, top, right, bottom]）
    static BUTTON_RECT: Mutex<Option<[i32; 4]>> = Mutex::new(None);

    #[derive(Clone, serde::Serialize)]
    struct ButtonState {
        hover: bool,
        pressed: bool,
    }

    fn emit_state(hover: bool, pressed: bool) {
        let Some(app) = APP.get() else { return };
        if let Ok(mut guard) = STATE.lock() {
            if *guard == (hover, pressed) {
                return;
            }
            *guard = (hover, pressed);
        }
        let _ = app.emit("win-max-button", ButtonState { hover, pressed });
    }

    /// 输入汇子窗口：盖在 WebView2 上方，返回 HTMAXBUTTON 挡住 WebView2 并处理悬停/点击
    unsafe extern "system" fn sink_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        match msg {
            WM_ERASEBKGND => 1,
            WM_PAINT => {
                ValidateRect(hwnd, std::ptr::null());
                0
            }
            WM_NCHITTEST => HTMAXBUTTON as LRESULT,
            WM_NCMOUSEMOVE => {
                let mut track = TRACKMOUSEEVENT {
                    cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                    dwFlags: TME_LEAVE | TME_NONCLIENT,
                    hwndTrack: hwnd,
                    dwHoverTime: 0,
                };
                TrackMouseEvent(&mut track);
                let pressed = STATE.try_lock().map(|g| g.1).unwrap_or(false);
                emit_state(true, pressed);
                0
            }
            WM_NCMOUSELEAVE => {
                emit_state(false, false);
                0
            }
            WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => {
                emit_state(true, true);
                0
            }
            WM_NCLBUTTONUP => {
                let parent = PARENT.load(Ordering::Relaxed) as HWND;
                if !parent.is_null() {
                    let cmd = if IsZoomed(parent) != 0 { SW_RESTORE } else { SW_MAXIMIZE };
                    ShowWindow(parent, cmd);
                }
                emit_state(true, false);
                0
            }
            _ => DefWindowProcW(hwnd, msg, wp, lp),
        }
    }

    /// 顶层主窗口子类化过程：由顶层窗口亲自返回 HTMAXBUTTON，才能触发 Win11 原生贴靠布局
    unsafe extern "system" fn parent_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        let orig: WNDPROC = std::mem::transmute(ORIG_PARENT_PROC.load(Ordering::Relaxed));
        match msg {
            WM_NCHITTEST => {
                if let Ok(guard) = BUTTON_RECT.try_lock() {
                    if let Some([left, top, right, bottom]) = *guard {
                        let mut pt = POINT {
                            x: (lp & 0xFFFF) as i16 as i32,
                            y: ((lp >> 16) & 0xFFFF) as i16 as i32,
                        };
                        if ScreenToClient(hwnd, &mut pt) != 0
                            && pt.x >= left
                            && pt.x < right
                            && pt.y >= top
                            && pt.y < bottom
                        {
                            return HTMAXBUTTON as LRESULT;
                        }
                    }
                }
                CallWindowProcW(orig, hwnd, msg, wp, lp)
            }
            WM_NCMOUSEMOVE => {
                if wp == HTMAXBUTTON as WPARAM {
                    let mut track = TRACKMOUSEEVENT {
                        cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: TME_LEAVE | TME_NONCLIENT,
                        hwndTrack: hwnd,
                        dwHoverTime: 0,
                    };
                    TrackMouseEvent(&mut track);
                    let pressed = STATE.try_lock().map(|g| g.1).unwrap_or(false);
                    emit_state(true, pressed);
                    return 0;
                }
                emit_state(false, false);
                CallWindowProcW(orig, hwnd, msg, wp, lp)
            }
            WM_NCMOUSELEAVE => {
                emit_state(false, false);
                CallWindowProcW(orig, hwnd, msg, wp, lp)
            }
            WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => {
                if wp == HTMAXBUTTON as WPARAM {
                    emit_state(true, true);
                    return 0;
                }
                CallWindowProcW(orig, hwnd, msg, wp, lp)
            }
            WM_NCLBUTTONUP => {
                if wp == HTMAXBUTTON as WPARAM {
                    let cmd = if IsZoomed(hwnd) != 0 { SW_RESTORE } else { SW_MAXIMIZE };
                    ShowWindow(hwnd, cmd);
                    emit_state(true, false);
                    return 0;
                }
                CallWindowProcW(orig, hwnd, msg, wp, lp)
            }
            _ => CallWindowProcW(orig, hwnd, msg, wp, lp),
        }
    }

    pub fn install(app: &AppHandle, raw_hwnd: isize) {
        if raw_hwnd == 0 || SINK.load(Ordering::Relaxed) != 0 {
            return;
        }
        let _ = APP.set(app.clone());
        unsafe {
            let hinst = GetModuleHandleW(std::ptr::null());
            let class: Vec<u16> = "WrenMDMaxButtonSink\0".encode_utf16().collect();
            let wc = WNDCLASSW {
                style: CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(sink_proc),
                hInstance: hinst,
                lpszClassName: class.as_ptr(),
                ..std::mem::zeroed()
            };
            RegisterClassW(&wc);
            let sink = CreateWindowExW(
                0,
                class.as_ptr(),
                std::ptr::null(),
                WS_CHILD | WS_VISIBLE,
                0,
                0,
                1,
                1,
                raw_hwnd as HWND,
                std::ptr::null_mut(),
                hinst,
                std::ptr::null(),
            );
            if sink.is_null() {
                let err = GetLastError();
                crate::logger::log_value(
                    "snap.install",
                    None,
                    serde_json::json!({}),
                    &format!("create_failed err={err}"),
                    0,
                );
                return;
            }
            // WebView2 会把自己提到最上层，创建后立即置顶保证盖在页面之上
            SetWindowPos(sink, HWND_TOP, 0, 0, 1, 1, SWP_NOACTIVATE | SWP_SHOWWINDOW);
            let orig = SetWindowLongPtrW(raw_hwnd as HWND, GWLP_WNDPROC, parent_proc as *const () as isize);
            ORIG_PARENT_PROC.store(orig, Ordering::Relaxed);
            SINK.store(sink as isize, Ordering::Relaxed);
            PARENT.store(raw_hwnd, Ordering::Relaxed);
            crate::logger::log_value(
                "snap.install",
                None,
                serde_json::json!({}),
                &format!("ok sink={sink:?}"),
                0,
            );
        }
    }

    pub fn parent() -> isize {
        PARENT.load(Ordering::Relaxed)
    }

    /// 更新汇子窗口位置（客户区物理像素）；None 表示移出可视区域
    pub fn set_rect(rect: Option<[f64; 4]>) {
        if let Ok(mut guard) = BUTTON_RECT.lock() {
            *guard = rect.map(|r| [r[0] as i32, r[1] as i32, r[2] as i32, r[3] as i32]);
        }
        let sink = SINK.load(Ordering::Relaxed) as HWND;
        if sink.is_null() {
            return;
        }
        unsafe {
            match rect {
                Some(r) => SetWindowPos(
                    sink,
                    HWND_TOP,
                    r[0] as i32,
                    r[1] as i32,
                    (r[2] - r[0]).max(1.0) as i32,
                    (r[3] - r[1]).max(1.0) as i32,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                ),
                None => SetWindowPos(sink, HWND_TOP, -200, -200, 1, 1, SWP_NOACTIVATE),
            };
        }
    }
}

/// 前端上报最大化按钮的矩形（CSS 像素 + 视口尺寸），换算成客户区物理像素交给窗口过程
#[cfg(windows)]
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct MaxButtonRect {
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    viewport_width: f64,
    viewport_height: f64,
}

#[tauri::command]
fn set_max_button_rect(rect: Option<MaxButtonRect>) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{HWND, RECT};
        use windows_sys::Win32::UI::WindowsAndMessaging::GetClientRect;

        let hwnd = snap::parent();

        let Some(rect) = rect else {
            snap::set_rect(None);
            return Ok(());
        };
        if rect.viewport_width <= 0.0 || rect.viewport_height <= 0.0 {
            return Ok(());
        }
        let mut client: RECT = unsafe { std::mem::zeroed() };
        if unsafe { GetClientRect(hwnd as HWND, &mut client) } == 0 {
            return Ok(());
        }
        let cw = (client.right - client.left) as f64;
        let ch = (client.bottom - client.top) as f64;
        if cw <= 0.0 || ch <= 0.0 {
            return Ok(());
        }
        // 视口与客户区按比例换算，自动兼容缩放比例与高 DPI
        let sx = cw / rect.viewport_width;
        let sy = ch / rect.viewport_height;
        snap::set_rect(Some([
            rect.left * sx,
            rect.top * sy,
            rect.right * sx,
            rect.bottom * sy,
        ]));
    }
    #[cfg(not(windows))]
    {
        let _ = rect;
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            logger::log_app_start(cfg!(debug_assertions), 0);
            // 自绘标题栏：挂上窗口过程，让最大化按钮拥有系统贴靠布局
            #[cfg(windows)]
            {
                use tauri::Manager;
                if let Some(win) = app.get_webview_window("main") {
                    if let Ok(hwnd) = win.hwnd() {
                        snap::install(app.handle(), hwnd.0 as isize);
                    }
                }
            }
            Ok(())
        });

    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            handle_single_instance(app, argv);
        }));
    }

    builder
        .manage(WatchState::default())
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            list_system_fonts,
            list_custom_themes,
            open_themes_dir,
            new_window,
            open_directory,
            read_text_file,
            read_file_base64,
            show_file_properties,
            set_max_button_rect,
            write_text_file,
            create_text_file,
            create_directory,
            rename_path,
            move_path,
            delete_path,
            is_likely_binary,
            get_temp_dir,
            write_binary_file,
            copy_file,
            list_images,
            delete_image,
            upload_image,
            test_image_host,
            resolve_path,
            search_workspace_content,
            watch_files,
            get_log_info,
            open_log_dir,
            read_recent_log,
            clear_logs,
            log_event
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app_handle, _event| {});
}
