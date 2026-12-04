//! 多图床上传与连通性测试模块。
//! 支持：Cloudflare R2 / 阿里云 OSS / 腾讯云 COS / 七牛云 Kodo / 缤纷云 Bitiful / MinIO / 自定义 S3 /
//! GitHub 仓库 / PicGo & PicList / 兰空图床 Lsky Pro / SM.MS / 自定义 HTTP 接口。

use base64::{engine::general_purpose, Engine as _};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, ACCEPT, AUTHORIZATION};
use reqwest::multipart::{Form, Part};
use s3::bucket::Bucket;
use s3::creds::Credentials;
use s3::region::Region;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const HTTP_TIMEOUT_SECS: u64 = 30;
const APP_USER_AGENT: &str = concat!("WrenMD/", env!("CARGO_PKG_VERSION"));

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct S3ProviderConfig {
    #[serde(default)]
    pub account_id: String,
    #[serde(default)]
    pub region: String,
    #[serde(default)]
    pub endpoint: String,
    #[serde(default)]
    pub access_key_id: String,
    #[serde(default)]
    pub secret_key: String,
    #[serde(default)]
    pub bucket: String,
    #[serde(default)]
    pub prefix: String,
    #[serde(default)]
    pub public_url_base: String,
    #[serde(default)]
    pub force_path_style: bool,
}

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitHubImageHostConfig {
    #[serde(default)]
    pub token: String,
    /// 格式：owner/repo
    #[serde(default)]
    pub repo: String,
    #[serde(default)]
    pub branch: String,
    #[serde(default)]
    pub path: String,
    /// 可选自定义域名或 CDN 前缀，例如 https://cdn.jsdelivr.net/gh/owner/repo@main
    #[serde(default)]
    pub custom_url: String,
}

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PicGoImageHostConfig {
    #[serde(default)]
    pub server_url: String,
    #[serde(default)]
    pub api_key: String,
}

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LskyImageHostConfig {
    #[serde(default)]
    pub endpoint: String,
    #[serde(default)]
    pub token: String,
    #[serde(default)]
    pub strategy_id: String,
    #[serde(default)]
    pub album_id: String,
}

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SmmsImageHostConfig {
    #[serde(default)]
    pub token: String,
    /// 可选备用域名，默认 https://sm.ms/api/v2
    #[serde(default)]
    pub endpoint: String,
}

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CustomImageHostConfig {
    #[serde(default)]
    pub upload_url: String,
    /// 默认 POST
    #[serde(default)]
    pub method: String,
    /// multipart 表单文件字段名，默认 file
    #[serde(default)]
    pub field_name: String,
    /// 额外请求头 JSON，例如 {"Authorization": "Bearer xxx"}
    #[serde(default)]
    pub headers_json: String,
    /// 响应 JSON 中图片 URL 路径，例如 data.url
    #[serde(default)]
    pub json_path: String,
}

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ImageHostProfile {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub s3: Option<S3ProviderConfig>,
    #[serde(default)]
    pub github: Option<GitHubImageHostConfig>,
    #[serde(default)]
    pub picgo: Option<PicGoImageHostConfig>,
    #[serde(default)]
    pub lsky: Option<LskyImageHostConfig>,
    #[serde(default)]
    pub smms: Option<SmmsImageHostConfig>,
    #[serde(default)]
    pub custom: Option<CustomImageHostConfig>,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ImageHostConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub active_profile_id: Option<String>,
    #[serde(default)]
    pub profiles: Vec<ImageHostProfile>,
    // 兼容旧版扁平 S3 字段（config.json 尚未有 s3Configs.s3 时作为回退）
    #[serde(default)]
    pub region: String,
    #[serde(default)]
    pub endpoint: String,
    #[serde(default)]
    pub access_key_id: String,
    #[serde(default)]
    pub secret_key: String,
    #[serde(default)]
    pub bucket: String,
    #[serde(default)]
    pub prefix: String,
    #[serde(default)]
    pub public_url_base: String,
    #[serde(default)]
    pub force_path_style: bool,
    // 按厂商隔离的独立配置
    #[serde(default)]
    pub s3_configs: HashMap<String, S3ProviderConfig>,
    #[serde(default)]
    pub github: GitHubImageHostConfig,
    #[serde(default)]
    pub picgo: PicGoImageHostConfig,
    #[serde(default)]
    pub lsky: LskyImageHostConfig,
    #[serde(default)]
    pub smms: SmmsImageHostConfig,
    #[serde(default)]
    pub custom: CustomImageHostConfig,
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(HTTP_TIMEOUT_SECS))
        .user_agent(APP_USER_AGENT)
        .build()
        .map_err(|e| format!("初始化网络客户端失败: {e}"))
}

fn normalize_url_base(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    }
}

fn normalize_prefix(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches('/');
    if trimmed.is_empty() {
        String::new()
    } else {
        format!("{trimmed}/")
    }
}

/// 按 RFC 3986 对 URL 路径各段进行百分号编码（保留 `/` 与非保留字符），防止中文文档名或空格导致请求/Markdown 链接失效
fn encode_url_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for byte in path.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' => {
                out.push(byte as char);
            }
            _ => {
                out.push_str(&format!("%{byte:02X}"));
            }
        }
    }
    out
}

/// 对查询参数值做百分号编码
fn encode_query_value(val: &str) -> String {
    let mut out = String::with_capacity(val.len());
    for byte in val.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                out.push(byte as char);
            }
            _ => {
                out.push_str(&format!("%{byte:02X}"));
            }
        }
    }
    out
}

/// 本地日期时间（UTC+8，与 logger.rs 保持一致，无额外 chrono 依赖）
fn local_datetime_parts() -> (i64, u32, u32, u32, u32, u32, u128) {
    let dur = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let secs = dur.as_secs();
    let millis = dur.as_millis();
    let local = secs + 8 * 3600;
    let days = (local / 86400) as i64;
    let rem = local % 86400;
    let hour = (rem / 3600) as u32;
    let minute = ((rem % 3600) / 60) as u32;
    let second = (rem % 60) as u32;
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let year = if month <= 2 { y + 1 } else { y };
    (year, month, day, hour, minute, second, millis)
}

/// 展开存储路径中的模板变量：{year} {month} {day} {hour} {minute} {second} {date} {timestamp} {rand} {doc} {ext}
fn expand_path_template(raw: &str, file_name: &str, source_path: Option<&str>) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let (year, month, day, hour, minute, second, millis) = local_datetime_parts();
    let doc_stem = source_path
        .and_then(|p| std::path::Path::new(p).file_stem())
        .and_then(|s| s.to_str())
        .map(|s| {
            s.chars()
                .map(|c| match c {
                    '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | ' ' => '_',
                    _ => c,
                })
                .collect::<String>()
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "untitled".to_string());
    let ext = std::path::Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    let rand_val = format!("{:06x}", (millis as u64 ^ ((std::process::id() as u64) << 16)) & 0xff_ffff);

    let expanded = trimmed
        .replace("{year}", &format!("{year:04}"))
        .replace("{month}", &format!("{month:02}"))
        .replace("{day}", &format!("{day:02}"))
        .replace("{hour}", &format!("{hour:02}"))
        .replace("{minute}", &format!("{minute:02}"))
        .replace("{second}", &format!("{second:02}"))
        .replace("{date}", &format!("{year:04}-{month:02}-{day:02}"))
        .replace("{timestamp}", &millis.to_string())
        .replace("{rand}", &rand_val)
        .replace("{doc}", &doc_stem)
        .replace("{ext}", &ext);

    // 折叠多余斜杠并保证非空时以单斜杠结尾
    let clean: Vec<&str> = expanded
        .split('/')
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "." && *s != "..")
        .collect();
    if clean.is_empty() {
        String::new()
    } else {
        format!("{}/", clean.join("/"))
    }
}

fn active_provider(cfg: &ImageHostConfig) -> &str {
    let p = cfg.provider.trim();
    if p.is_empty() {
        "s3"
    } else {
        p
    }
}

fn is_s3_provider(provider: &str) -> bool {
    matches!(
        provider,
        "r2" | "aliyun" | "tencent" | "qiniu" | "bitiful" | "minio" | "s3"
    )
}

/// 将各家 S3 厂商配置解析为统一的 S3 连接参数
struct ResolvedS3 {
    endpoint: String,
    region: String,
    bucket: String,
    access_key_id: String,
    secret_key: String,
    prefix: String,
    public_url_base: String,
    force_path_style: bool,
}

fn resolve_s3_config(cfg: &ImageHostConfig, provider: &str) -> Result<ResolvedS3, String> {
    let raw = cfg.s3_configs.get(provider).cloned().unwrap_or_else(|| {
        if provider == "s3" {
            S3ProviderConfig {
                account_id: String::new(),
                region: cfg.region.clone(),
                endpoint: cfg.endpoint.clone(),
                access_key_id: cfg.access_key_id.clone(),
                secret_key: cfg.secret_key.clone(),
                bucket: cfg.bucket.clone(),
                prefix: cfg.prefix.clone(),
                public_url_base: cfg.public_url_base.clone(),
                force_path_style: cfg.force_path_style,
            }
        } else {
            S3ProviderConfig::default()
        }
    });

    let bucket = raw.bucket.trim().to_string();
    let access_key_id = raw.access_key_id.trim().to_string();
    let secret_key = raw.secret_key.trim().to_string();
    let prefix = normalize_prefix(&raw.prefix);
    let public_url_base = normalize_url_base(&raw.public_url_base);

    let (endpoint, region, force_path_style) = match provider {
        "r2" => {
            let acc = raw.account_id.trim();
            let ep = if !raw.endpoint.trim().is_empty() {
                normalize_url_base(&raw.endpoint)
            } else if !acc.is_empty() {
                format!("https://{acc}.r2.cloudflarestorage.com")
            } else {
                return Err("请填写 Cloudflare Account ID".into());
            };
            if public_url_base.is_empty() {
                return Err("Cloudflare R2 需要填写公开访问域名（r2.dev 或自定义域名）".into());
            }
            (ep, "auto".to_string(), true)
        }
        "aliyun" => {
            let reg = raw.region.trim();
            // 阿里云 OSS 官方 S3 兼容接口规范：Endpoint 为 https://s3.oss-{region}.aliyuncs.com，
            // Signing Region 为不带 oss- 前缀的区域码（如 cn-hangzhou），强制 Virtual-Hosted Style
            let short_reg = reg.strip_prefix("oss-").unwrap_or(reg);
            let ep = if !raw.endpoint.trim().is_empty() {
                normalize_url_base(&raw.endpoint)
            } else if !short_reg.is_empty() {
                format!("https://s3.oss-{short_reg}.aliyuncs.com")
            } else {
                return Err("请填写阿里云 OSS 存储区域（例如 cn-hangzhou）".into());
            };
            let region_val = if short_reg.is_empty() {
                "cn-hangzhou".to_string()
            } else {
                short_reg.to_string()
            };
            (ep, region_val, false)
        }
        "tencent" => {
            let reg = raw.region.trim();
            let ep = if !raw.endpoint.trim().is_empty() {
                normalize_url_base(&raw.endpoint)
            } else if !reg.is_empty() {
                format!("https://cos.{reg}.myqcloud.com")
            } else {
                return Err("请填写腾讯云 COS 地域（例如 ap-guangzhou）".into());
            };
            let region_val = if reg.is_empty() {
                "ap-guangzhou".to_string()
            } else {
                reg.to_string()
            };
            (ep, region_val, false)
        }
        "qiniu" => {
            let reg = raw.region.trim();
            let ep = if !raw.endpoint.trim().is_empty() {
                normalize_url_base(&raw.endpoint)
            } else if !reg.is_empty() {
                format!("https://s3.{reg}.qiniucs.com")
            } else {
                return Err("请填写七牛云存储区域（例如 cn-east-1）".into());
            };
            if public_url_base.is_empty() {
                return Err("七牛云 Kodo 需要填写已绑定的访问域名".into());
            }
            let region_val = if reg.is_empty() {
                "cn-east-1".to_string()
            } else {
                reg.to_string()
            };
            (ep, region_val, false)
        }
        "bitiful" => {
            let ep = if raw.endpoint.trim().is_empty() {
                "https://s3.bitiful.net".to_string()
            } else {
                normalize_url_base(&raw.endpoint)
            };
            let reg = if raw.region.trim().is_empty() {
                "cn-east-1".to_string()
            } else {
                raw.region.trim().to_string()
            };
            (ep, reg, false)
        }
        "minio" => {
            let ep = normalize_url_base(&raw.endpoint);
            if ep.is_empty() {
                return Err("请填写 MinIO 服务地址（例如 http://127.0.0.1:9000）".into());
            }
            let reg = if raw.region.trim().is_empty() {
                "us-east-1".to_string()
            } else {
                raw.region.trim().to_string()
            };
            (ep, reg, true)
        }
        _ => {
            let ep = normalize_url_base(&raw.endpoint);
            if ep.is_empty() {
                return Err("请填写 S3 Endpoint 地址".into());
            }
            let reg = if raw.region.trim().is_empty() {
                "us-east-1".to_string()
            } else {
                raw.region.trim().to_string()
            };
            (ep, reg, raw.force_path_style)
        }
    };

    if bucket.is_empty() {
        return Err("请填写存储桶名称（Bucket）".into());
    }
    if access_key_id.is_empty() || secret_key.is_empty() {
        return Err("请填写 Access Key 与 Secret Key".into());
    }

    Ok(ResolvedS3 {
        endpoint,
        region,
        bucket,
        access_key_id,
        secret_key,
        prefix,
        public_url_base,
        force_path_style,
    })
}

fn build_s3_bucket(s3: &ResolvedS3) -> Result<Box<Bucket>, String> {
    let region = Region::Custom {
        region: s3.region.clone(),
        endpoint: s3.endpoint.clone(),
    };
    let credentials = Credentials::new(
        Some(s3.access_key_id.as_str()),
        Some(s3.secret_key.as_str()),
        None,
        None,
        None,
    )
    .map_err(|e| e.to_string())?;
    let mut bucket = Bucket::new(&s3.bucket, region, credentials).map_err(|e| e.to_string())?;
    if s3.force_path_style {
        bucket = bucket.with_path_style();
    }
    Ok(bucket)
}

async fn upload_s3(
    cfg: &ImageHostConfig,
    provider: &str,
    bytes: &[u8],
    mime: &str,
    file_name: &str,
    source_path: Option<&str>,
) -> Result<String, String> {
    let s3 = resolve_s3_config(cfg, provider)?;
    let bucket = build_s3_bucket(&s3)?;
    let prefix = expand_path_template(&s3.prefix, file_name, source_path);
    let key = format!("{prefix}{file_name}");
    bucket
        .put_object_with_content_type(&key, bytes, mime)
        .await
        .map_err(|e| e.to_string())?;

    let encoded_key = encode_url_path(&key);
    let url = if !s3.public_url_base.is_empty() {
        format!("{}/{encoded_key}", s3.public_url_base)
    } else if s3.force_path_style {
        format!("{}/{}/{encoded_key}", s3.endpoint, s3.bucket)
    } else {
        let (scheme, raw_host) = if let Some(rest) = s3.endpoint.strip_prefix("https://") {
            ("https", rest)
        } else if let Some(rest) = s3.endpoint.strip_prefix("http://") {
            ("http", rest)
        } else {
            ("https", s3.endpoint.as_str())
        };
        // 阿里云 OSS 公开访问域名为 {bucket}.oss-{region}.aliyuncs.com（去掉 S3 兼容前缀 s3.）
        let host = if provider == "aliyun" {
            raw_host.strip_prefix("s3.").unwrap_or(raw_host)
        } else {
            raw_host
        };
        format!("{scheme}://{}.{host}/{encoded_key}", s3.bucket)
    };
    Ok(url)
}

async fn test_s3(cfg: &ImageHostConfig, provider: &str) -> Result<String, String> {
    let s3 = resolve_s3_config(cfg, provider)?;
    let bucket = build_s3_bucket(&s3)?;
    bucket
        .list(String::new(), Some("/".into()))
        .await
        .map_err(|e| e.to_string())?;
    Ok("连接成功，存储桶配置有效".into())
}

// ===== GitHub 仓库图床 =====

fn validate_github(gh: &GitHubImageHostConfig) -> Result<(String, String, String), String> {
    let token = gh.token.trim().to_string();
    let repo = gh.repo.trim().trim_matches('/').to_string();
    let branch = if gh.branch.trim().is_empty() {
        "main".to_string()
    } else {
        gh.branch.trim().to_string()
    };
    if token.is_empty() {
        return Err("请填写 GitHub Personal Access Token".into());
    }
    let mut parts = repo.split('/');
    let owner = parts.next().unwrap_or("");
    let name = parts.next().unwrap_or("");
    if owner.is_empty() || name.is_empty() || parts.next().is_some() {
        return Err("仓库格式应为 用户名/仓库名（例如 octocat/images）".into());
    }
    Ok((token, repo, branch))
}

async fn upload_github(
    gh: &GitHubImageHostConfig,
    bytes: &[u8],
    file_name: &str,
    source_path: Option<&str>,
) -> Result<String, String> {
    let (token, repo, branch) = validate_github(gh)?;
    let prefix = expand_path_template(&gh.path, file_name, source_path);
    let rel_path = format!("{prefix}{file_name}");
    let encoded_path = encode_url_path(&rel_path);
    let api_url = format!("https://api.github.com/repos/{repo}/contents/{encoded_path}");
    let content_b64 = general_purpose::STANDARD.encode(bytes);

    let client = http_client()?;
    let resp = client
        .put(&api_url)
        .header(AUTHORIZATION, format!("Bearer {token}"))
        .header(ACCEPT, "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .json(&serde_json::json!({
            "message": format!("upload {file_name} via WrenMD"),
            "content": content_b64,
            "branch": branch,
        }))
        .send()
        .await
        .map_err(|e| format!("GitHub 请求失败: {e}"))?;

    let status = resp.status();
    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析 GitHub 响应失败: {e}"))?;
    if !status.is_success() {
        let msg = body
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("未知错误");
        return Err(format!("GitHub 上传失败 ({status}): {msg}"));
    }

    let custom = normalize_url_base(&gh.custom_url);
    if !custom.is_empty() {
        return Ok(format!("{custom}/{encoded_path}"));
    }
    if let Some(dl) = body
        .pointer("/content/download_url")
        .and_then(Value::as_str)
    {
        return Ok(dl.to_string());
    }
    Ok(format!(
        "https://raw.githubusercontent.com/{repo}/{branch}/{encoded_path}"
    ))
}

async fn test_github(gh: &GitHubImageHostConfig) -> Result<String, String> {
    let (token, repo, branch) = validate_github(gh)?;
    let client = http_client()?;
    let url = format!("https://api.github.com/repos/{repo}/branches/{branch}");
    let resp = client
        .get(&url)
        .header(AUTHORIZATION, format!("Bearer {token}"))
        .header(ACCEPT, "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|e| format!("GitHub 连接失败: {e}"))?;
    let status = resp.status();
    if status.is_success() {
        return Ok(format!("连接成功，仓库 {repo}（分支 {branch}）可访问"));
    }
    let body: Value = resp.json().await.unwrap_or(Value::Null);
    let msg = body
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("请检查 Token 权限或仓库/分支名称");
    Err(format!("GitHub 校验失败 ({status}): {msg}"))
}

// ===== PicGo / PicList 本地服务 =====

fn picgo_url(pg: &PicGoImageHostConfig) -> Result<String, String> {
    let raw = pg.server_url.trim();
    if raw.is_empty() {
        return Err("请填写 PicGo / PicList 服务地址（例如 http://127.0.0.1:36677/upload）".into());
    }
    if raw.starts_with("http://") || raw.starts_with("https://") {
        Ok(raw.to_string())
    } else {
        Ok(format!("http://{raw}"))
    }
}

async fn upload_picgo(
    pg: &PicGoImageHostConfig,
    bytes: &[u8],
    file_name: &str,
) -> Result<String, String> {
    let mut url = picgo_url(pg)?;
    let api_key = pg.api_key.trim();
    if !api_key.is_empty() && !url.contains("key=") {
        let sep = if url.contains('?') { '&' } else { '?' };
        url = format!("{url}{sep}key={}", encode_query_value(api_key));
    }

    // PicGo Server 接收本地文件路径列表，写临时文件后立即清理
    let tmp_dir = std::env::temp_dir().join("wrenmd").join("picgo-upload");
    fs::create_dir_all(&tmp_dir).map_err(|e| format!("创建临时目录失败: {e}"))?;
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let tmp_path = tmp_dir.join(format!("{ts}-{file_name}"));
    fs::write(&tmp_path, bytes).map_err(|e| format!("写入临时图片失败: {e}"))?;

    let client = http_client()?;
    let send_res = client
        .post(&url)
        .json(&serde_json::json!({ "list": [tmp_path.to_string_lossy().to_string()] }))
        .send()
        .await;
    let _ = fs::remove_file(&tmp_path);

    let resp = send_res.map_err(|e| format!("无法连接 PicGo/PicList 服务: {e}"))?;
    let status = resp.status();
    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析 PicGo 响应失败: {e}"))?;
    if !status.is_success() {
        return Err(format!("PicGo 服务返回错误 ({status}): {body}"));
    }
    let ok = body
        .get("success")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if !ok {
        let msg = body
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("上传失败");
        return Err(format!("PicGo 上传失败: {msg}"));
    }
    body.get("result")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "PicGo 响应中未找到图片链接".to_string())
}

async fn test_picgo(pg: &PicGoImageHostConfig) -> Result<String, String> {
    let url = picgo_url(pg)?;
    let base = url
        .split("/upload")
        .next()
        .unwrap_or(&url)
        .trim_end_matches('/');
    let client = http_client()?;
    // PicGo / PicList 官方 HTTP 服务无专用 /heartbeat 端点，直接用轻量 GET 探测监听端口是否存活
    match client.get(base).send().await {
        Ok(_) => Ok(format!("已连通 PicGo / PicList 服务（{base}）")),
        Err(e) => Err(format!(
            "无法连接 PicGo / PicList 服务（{base}），请确认已启动并开启 Server：{e}"
        )),
    }
}

// ===== 兰空图床 Lsky Pro =====

fn lsky_base(lsky: &LskyImageHostConfig) -> Result<String, String> {
    let raw = normalize_url_base(&lsky.endpoint);
    if raw.is_empty() {
        return Err("请填写兰空图床站点地址（例如 https://img.example.com）".into());
    }
    // 兼容用户误填 /api/v1 或 /api/v1/upload 后缀，避免重复拼接
    let base = raw
        .strip_suffix("/api/v1/upload")
        .or_else(|| raw.strip_suffix("/api/v1"))
        .unwrap_or(&raw)
        .trim_end_matches('/')
        .to_string();
    Ok(base)
}

async fn upload_lsky(
    lsky: &LskyImageHostConfig,
    bytes: &[u8],
    mime: &str,
    file_name: &str,
) -> Result<String, String> {
    let base = lsky_base(lsky)?;
    let url = format!("{base}/api/v1/upload");
    let part = Part::bytes(bytes.to_vec())
        .file_name(file_name.to_string())
        .mime_str(mime)
        .map_err(|e| e.to_string())?;
    let mut form = Form::new().part("file", part);
    if !lsky.strategy_id.trim().is_empty() {
        form = form.text("strategy_id", lsky.strategy_id.trim().to_string());
    }
    if !lsky.album_id.trim().is_empty() {
        form = form.text("album_id", lsky.album_id.trim().to_string());
    }

    let client = http_client()?;
    let mut req = client
        .post(&url)
        .header(ACCEPT, "application/json")
        .multipart(form);
    if !lsky.token.trim().is_empty() {
        req = req.header(AUTHORIZATION, format!("Bearer {}", lsky.token.trim()));
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("兰空图床请求失败: {e}"))?;
    let status = resp.status();
    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析兰空图床响应失败: {e}"))?;
    let ok = body.get("status").and_then(Value::as_bool).unwrap_or(false);
    if !status.is_success() || !ok {
        let msg = body
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("上传失败");
        return Err(format!("兰空图床上传失败: {msg}"));
    }
    body.pointer("/data/links/url")
        .and_then(Value::as_str)
        .or_else(|| body.pointer("/data/url").and_then(Value::as_str))
        .map(str::to_string)
        .ok_or_else(|| "兰空图床响应中未找到图片链接".to_string())
}

async fn test_lsky(lsky: &LskyImageHostConfig) -> Result<String, String> {
    let base = lsky_base(lsky)?;
    let client = http_client()?;
    if lsky.token.trim().is_empty() {
        // 游客模式：检查策略接口或站点可达性
        let resp = client
            .get(&base)
            .send()
            .await
            .map_err(|e| format!("无法访问站点: {e}"))?;
        if resp.status().is_success() || resp.status().is_redirection() {
            return Ok("站点可访问（未填 Token，将使用游客上传）".into());
        }
        return Err(format!("站点返回异常状态码: {}", resp.status()));
    }
    let url = format!("{base}/api/v1/profile");
    let resp = client
        .get(&url)
        .header(ACCEPT, "application/json")
        .header(AUTHORIZATION, format!("Bearer {}", lsky.token.trim()))
        .send()
        .await
        .map_err(|e| format!("兰空图床连接失败: {e}"))?;
    let status = resp.status();
    let body: Value = resp.json().await.unwrap_or(Value::Null);
    if status.is_success() && body.get("status").and_then(Value::as_bool).unwrap_or(false) {
        let name = body
            .pointer("/data/name")
            .and_then(Value::as_str)
            .unwrap_or("已认证用户");
        return Ok(format!("连接成功，当前账号：{name}"));
    }
    let msg = body
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("Token 无效或接口不可用");
    Err(format!("兰空图床校验失败 ({status}): {msg}"))
}

// ===== SM.MS =====

fn smms_base(smms: &SmmsImageHostConfig) -> String {
    let raw = normalize_url_base(&smms.endpoint);
    if raw.is_empty() {
        return "https://sm.ms/api/v2".to_string();
    }
    let stripped = raw.strip_suffix("/upload").unwrap_or(&raw).trim_end_matches('/');
    if stripped.contains("/api/") {
        stripped.to_string()
    } else {
        format!("{stripped}/api/v2")
    }
}

async fn upload_smms(
    smms: &SmmsImageHostConfig,
    bytes: &[u8],
    mime: &str,
    file_name: &str,
) -> Result<String, String> {
    let token = smms.token.trim();
    if token.is_empty() {
        return Err("请填写 SM.MS API Token".into());
    }
    let url = format!("{}/upload", smms_base(smms));
    let part = Part::bytes(bytes.to_vec())
        .file_name(file_name.to_string())
        .mime_str(mime)
        .map_err(|e| e.to_string())?;
    let form = Form::new().part("smfile", part);

    let client = http_client()?;
    let resp = client
        .post(&url)
        .header(AUTHORIZATION, token)
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("SM.MS 请求失败: {e}"))?;
    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析 SM.MS 响应失败: {e}"))?;
    if body
        .get("success")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        if let Some(u) = body.pointer("/data/url").and_then(Value::as_str) {
            return Ok(u.to_string());
        }
    }
    // 相同图片重复上传时 SM.MS 会返回 code="image_repeated" 并在 images 字段给出原链接
    if body.get("code").and_then(Value::as_str) == Some("image_repeated") {
        if let Some(u) = body.get("images").and_then(Value::as_str) {
            return Ok(u.to_string());
        }
    }
    let msg = body
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("上传失败");
    Err(format!("SM.MS 上传失败: {msg}"))
}

async fn test_smms(smms: &SmmsImageHostConfig) -> Result<String, String> {
    let token = smms.token.trim();
    if token.is_empty() {
        return Err("请填写 SM.MS API Token".into());
    }
    let url = format!("{}/profile", smms_base(smms));
    let client = http_client()?;
    let resp = client
        .post(&url)
        .header(AUTHORIZATION, token)
        .send()
        .await
        .map_err(|e| format!("SM.MS 连接失败: {e}"))?;
    let body: Value = resp.json().await.unwrap_or(Value::Null);
    if body
        .get("success")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        let user = body
            .pointer("/data/username")
            .and_then(Value::as_str)
            .unwrap_or("已认证");
        return Ok(format!("连接成功，SM.MS 账号：{user}"));
    }
    let msg = body
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("Token 无效");
    Err(format!("SM.MS 校验失败: {msg}"))
}

// ===== 自定义 HTTP 接口 =====

fn parse_custom_headers(raw: &str) -> Result<HeaderMap, String> {
    let mut map = HeaderMap::new();
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(map);
    }
    let parsed: HashMap<String, String> =
        serde_json::from_str(trimmed).map_err(|e| format!("自定义请求头 JSON 格式错误: {e}"))?;
    for (k, v) in parsed {
        let name = HeaderName::from_bytes(k.trim().as_bytes())
            .map_err(|e| format!("无效请求头名称 {k}: {e}"))?;
        let val = HeaderValue::from_str(v.trim())
            .map_err(|e| format!("无效请求头值 {k}: {e}"))?;
        map.insert(name, val);
    }
    Ok(map)
}

fn extract_json_path<'a>(root: &'a Value, path: &str) -> Option<&'a str> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return root.as_str();
    }
    let mut cur = root;
    for seg in trimmed.split('.') {
        if let Ok(idx) = seg.parse::<usize>() {
            cur = cur.get(idx)?;
        } else {
            cur = cur.get(seg)?;
        }
    }
    cur.as_str()
}

async fn upload_custom(
    custom: &CustomImageHostConfig,
    bytes: &[u8],
    mime: &str,
    file_name: &str,
) -> Result<String, String> {
    let url = custom.upload_url.trim();
    if url.is_empty() {
        return Err("请填写上传接口 URL".into());
    }
    let field = if custom.field_name.trim().is_empty() {
        "file"
    } else {
        custom.field_name.trim()
    };
    let headers = parse_custom_headers(&custom.headers_json)?;
    let part = Part::bytes(bytes.to_vec())
        .file_name(file_name.to_string())
        .mime_str(mime)
        .map_err(|e| e.to_string())?;
    let form = Form::new().part(field.to_string(), part);

    let client = http_client()?;
    let method = match custom.method.trim().to_ascii_uppercase().as_str() {
        "PUT" => reqwest::Method::PUT,
        _ => reqwest::Method::POST,
    };
    let resp = client
        .request(method, url)
        .headers(headers)
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("自定义接口请求失败: {e}"))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取响应失败: {e}"))?;
    if !status.is_success() {
        return Err(format!("自定义接口返回错误 ({status}): {text}"));
    }

    let json_path = custom.json_path.trim();
    if json_path.is_empty() && (text.trim().starts_with("http://") || text.trim().starts_with("https://")) {
        return Ok(text.trim().to_string());
    }
    let body: Value =
        serde_json::from_str(&text).map_err(|e| format!("响应不是有效 JSON: {e}"))?;
    let path = if json_path.is_empty() { "data.url" } else { json_path };
    extract_json_path(&body, path)
        .map(str::to_string)
        .ok_or_else(|| format!("未能在响应 JSON 的 `{path}` 路径下找到图片链接"))
}

async fn test_custom(custom: &CustomImageHostConfig) -> Result<String, String> {
    let url = custom.upload_url.trim();
    if url.is_empty() {
        return Err("请填写上传接口 URL".into());
    }
    let headers = parse_custom_headers(&custom.headers_json)?;
    let client = http_client()?;
    match client.head(url).headers(headers).send().await {
        Ok(resp) => Ok(format!(
            "接口地址可达（HTTP {}），配置格式有效",
            resp.status().as_u16()
        )),
        Err(e) => Err(format!("无法连接接口地址: {e}")),
    }
}

// ===== 统一入口 =====

pub async fn upload(
    cfg: &ImageHostConfig,
    bytes: &[u8],
    mime: &str,
    file_name: &str,
    source_path: Option<&str>,
) -> Result<String, String> {
    if !cfg.enabled {
        return Err("图床未启用".into());
    }
    let provider = active_provider(cfg);
    if is_s3_provider(provider) {
        upload_s3(cfg, provider, bytes, mime, file_name, source_path).await
    } else {
        match provider {
            "github" => upload_github(&cfg.github, bytes, file_name, source_path).await,
            "picgo" => upload_picgo(&cfg.picgo, bytes, file_name).await,
            "lsky" => upload_lsky(&cfg.lsky, bytes, mime, file_name).await,
            "smms" => upload_smms(&cfg.smms, bytes, mime, file_name).await,
            "custom" => upload_custom(&cfg.custom, bytes, mime, file_name).await,
            other => Err(format!("不支持的图床类型: {other}")),
        }
    }
}

pub async fn test_connection(cfg: &ImageHostConfig) -> Result<String, String> {
    if !cfg.enabled {
        return Err("图床未启用".into());
    }
    let provider = active_provider(cfg);
    if is_s3_provider(provider) {
        test_s3(cfg, provider).await
    } else {
        match provider {
            "github" => test_github(&cfg.github).await,
            "picgo" => test_picgo(&cfg.picgo).await,
            "lsky" => test_lsky(&cfg.lsky).await,
            "smms" => test_smms(&cfg.smms).await,
            "custom" => test_custom(&cfg.custom).await,
            other => Err(format!("不支持的图床类型: {other}")),
        }
    }
}
