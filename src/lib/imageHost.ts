import type {
  CustomImageHostConfig,
  GitHubImageHostConfig,
  ImageHostConfig,
  ImageHostProfile,
  ImageHostProvider,
  LskyImageHostConfig,
  PicGoImageHostConfig,
  S3ImageHostProvider,
  S3ProviderConfig,
  SmmsImageHostConfig,
} from "../types";

export interface ProviderOption {
  id: ImageHostProvider;
  label: string;
  group: "s3" | "repo_local" | "http";
  hint: string;
}

export const IMAGE_HOST_PROVIDERS: ProviderOption[] = [
  {
    id: "r2",
    label: "Cloudflare R2",
    group: "s3",
    hint: "S3 兼容接口，Region 自动设为 auto，需绑定公开访问域名",
  },
  {
    id: "aliyun",
    label: "阿里云 OSS",
    group: "s3",
    hint: "通过 S3 兼容接口上传，按区域自动拼接接口地址",
  },
  {
    id: "tencent",
    label: "腾讯云 COS",
    group: "s3",
    hint: "存储桶需含 APPID 后缀，使用 Virtual-Hosted 模式上传",
  },
  {
    id: "qiniu",
    label: "七牛云 Kodo",
    group: "s3",
    hint: "通过 S3 兼容接口上传，需填写已绑定的访问域名",
  },
  {
    id: "bitiful",
    label: "缤纷云 Bitiful",
    group: "s3",
    hint: "接口地址与区域留空时默认使用官方华东节点",
  },
  {
    id: "minio",
    label: "MinIO",
    group: "s3",
    hint: "自建对象存储，默认启用 Path Style 路径模式",
  },
  {
    id: "s3",
    label: "自定义 S3",
    group: "s3",
    hint: "适用于 AWS S3、Backblaze B2 等任意 S3 兼容存储",
  },
  {
    id: "github",
    label: "GitHub",
    group: "repo_local",
    hint: "通过 Contents API 上传至仓库，可选配 CDN 加速域名",
  },
  {
    id: "picgo",
    label: "PicGo / PicList",
    group: "repo_local",
    hint: "调用本机运行中的 PicGo 或 PicList HTTP 服务",
  },
  {
    id: "lsky",
    label: "兰空图床",
    group: "http",
    hint: "适配 Lsky Pro v2 接口，令牌留空时按游客模式上传",
  },
  {
    id: "smms",
    label: "SM.MS",
    group: "http",
    hint: "使用 API v2 接口，国内不通时可改填 smms.app",
  },
  {
    id: "custom",
    label: "自定义 HTTP",
    group: "http",
    hint: "以 multipart/form-data 上传，按路径提取返回链接",
  },
];

export const S3_PROVIDERS: ReadonlySet<ImageHostProvider> = new Set<S3ImageHostProvider>([
  "r2",
  "aliyun",
  "tencent",
  "qiniu",
  "bitiful",
  "minio",
  "s3",
]);

export function isS3Provider(p: ImageHostProvider): p is S3ImageHostProvider {
  return S3_PROVIDERS.has(p);
}

export function normalizeProvider(raw?: string): ImageHostProvider {
  const valid = IMAGE_HOST_PROVIDERS.some((p) => p.id === raw);
  return valid ? (raw as ImageHostProvider) : "r2";
}

export function getS3Config(cfg: ImageHostConfig, provider: S3ImageHostProvider): S3ProviderConfig {
  const saved = cfg.s3Configs?.[provider];
  if (saved) return saved;
  if (provider === "s3") {
    return {
      accountId: "",
      region: cfg.region ?? "",
      endpoint: cfg.endpoint ?? "",
      accessKeyId: cfg.accessKeyId ?? "",
      secretKey: cfg.secretKey ?? "",
      bucket: cfg.bucket ?? "",
      prefix: cfg.prefix ?? "",
      publicUrlBase: cfg.publicUrlBase ?? "",
      forcePathStyle: cfg.forcePathStyle ?? true,
    };
  }
  const defaultPathStyle = provider === "r2" || provider === "minio";
  return {
    accountId: "",
    region: "",
    endpoint: "",
    accessKeyId: "",
    secretKey: "",
    bucket: "",
    prefix: "",
    publicUrlBase: "",
    forcePathStyle: defaultPathStyle,
  };
}

export function getGitHubConfig(cfg: ImageHostConfig): GitHubImageHostConfig {
  return (
    cfg.github ?? {
      token: "",
      repo: "",
      branch: "",
      path: "",
      customUrl: "",
    }
  );
}

export function getPicGoConfig(cfg: ImageHostConfig): PicGoImageHostConfig {
  return (
    cfg.picgo ?? {
      serverUrl: "",
      apiKey: "",
    }
  );
}

export function getLskyConfig(cfg: ImageHostConfig): LskyImageHostConfig {
  return (
    cfg.lsky ?? {
      endpoint: "",
      token: "",
      strategyId: "",
      albumId: "",
    }
  );
}

export function getSmmsConfig(cfg: ImageHostConfig): SmmsImageHostConfig {
  return (
    cfg.smms ?? {
      token: "",
      endpoint: "",
    }
  );
}

export function getCustomConfig(cfg: ImageHostConfig): CustomImageHostConfig {
  return (
    cfg.custom ?? {
      uploadUrl: "",
      method: "POST",
      fieldName: "",
      headersJson: "",
      jsonPath: "",
    }
  );
}

/** 校验当前厂商必填项，返回错误信息（全部通过返回 null） */
export function validateImageHostConfig(
  cfg: ImageHostConfig,
  provider: ImageHostProvider
): string | null {
  const missing: string[] = [];

  if (isS3Provider(provider)) {
    const s3 = getS3Config(cfg, provider);
    if (provider === "r2" && !s3.accountId?.trim()) missing.push("账户标识");
    if ((provider === "minio" || provider === "s3") && !s3.endpoint.trim()) {
      missing.push("接口地址");
    }
    if ((provider === "aliyun" || provider === "tencent" || provider === "qiniu" || provider === "s3") && !s3.region.trim()) {
      missing.push(provider === "tencent" ? "存储地域" : "存储区域");
    }
    if (!s3.bucket.trim()) missing.push(provider === "qiniu" ? "空间名称" : "存储桶");
    if (!s3.accessKeyId.trim()) missing.push("密钥标识");
    if (!s3.secretKey.trim()) missing.push("访问密钥");
    if ((provider === "r2" || provider === "qiniu") && !s3.publicUrlBase.trim()) {
      missing.push("访问域名");
    }
    if (missing.length > 0) return `请填写必填项：${missing.join("、")}`;
    return null;
  }

  if (provider === "github") {
    const gh = getGitHubConfig(cfg);
    if (!gh.token.trim()) missing.push("访问令牌");
    if (!gh.repo.trim()) missing.push("仓库地址");
    if (missing.length > 0) return `请填写必填项：${missing.join("、")}`;
    const parts = gh.repo.trim().replace(/^\/+|\/+$/g, "").split("/");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      return "仓库地址格式应为 用户名/仓库名";
    }
    return null;
  }

  if (provider === "picgo") {
    const pg = getPicGoConfig(cfg);
    if (!pg.serverUrl.trim()) return "请填写必填项：服务地址";
    return null;
  }

  if (provider === "lsky") {
    const lsky = getLskyConfig(cfg);
    if (!lsky.endpoint.trim()) return "请填写必填项：站点地址";
    return null;
  }

  if (provider === "smms") {
    const smms = getSmmsConfig(cfg);
    if (!smms.token.trim()) return "请填写必填项：访问令牌";
    return null;
  }

  if (provider === "custom") {
    const custom = getCustomConfig(cfg);
    if (!custom.uploadUrl.trim()) return "请填写必填项：上传地址";
    if (custom.headersJson.trim()) {
      try {
        const parsed = JSON.parse(custom.headersJson.trim());
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return "请求头须为 JSON 对象格式";
        }
      } catch {
        return "请求头 JSON 格式错误";
      }
    }
    return null;
  }

  return null;
}

export function providerLabel(id: ImageHostProvider): string {
  return IMAGE_HOST_PROVIDERS.find((p) => p.id === id)?.label ?? id;
}

/** 按当前厂商与已填关键字段生成默认配置名 */
export function suggestProfileName(cfg: ImageHostConfig, provider: ImageHostProvider): string {
  const label = providerLabel(provider);
  if (isS3Provider(provider)) {
    const bucket = getS3Config(cfg, provider).bucket.trim();
    return bucket ? `${label} | ${bucket}` : label;
  }
  if (provider === "github") {
    const repo = getGitHubConfig(cfg).repo.trim();
    return repo ? `GitHub | ${repo}` : label;
  }
  if (provider === "lsky") {
    const host = getLskyConfig(cfg).endpoint.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    return host ? `兰空 | ${host}` : label;
  }
  if (provider === "custom") {
    const host = getCustomConfig(cfg).uploadUrl.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    return host ? `自定义 | ${host}` : label;
  }
  return label;
}

/** 从当前表单配置构造一份可保存的 Profile 快照 */
export function buildProfileSnapshot(
  cfg: ImageHostConfig,
  provider: ImageHostProvider,
  name: string,
  existingId?: string
): ImageHostProfile {
  const id = existingId ?? `ih-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const finalName = name.trim() || suggestProfileName(cfg, provider);
  const base: ImageHostProfile = {
    id,
    name: finalName,
    provider,
    updatedAt: Date.now(),
  };
  if (isS3Provider(provider)) {
    base.s3 = { ...getS3Config(cfg, provider) };
  } else if (provider === "github") {
    base.github = { ...getGitHubConfig(cfg) };
  } else if (provider === "picgo") {
    base.picgo = { ...getPicGoConfig(cfg) };
  } else if (provider === "lsky") {
    base.lsky = { ...getLskyConfig(cfg) };
  } else if (provider === "smms") {
    base.smms = { ...getSmmsConfig(cfg) };
  } else if (provider === "custom") {
    base.custom = { ...getCustomConfig(cfg) };
  }
  return base;
}

/** 将某份已保存的 Profile 应用为当前生效配置 */
export function applyProfileToConfig(
  cfg: ImageHostConfig,
  profile: ImageHostProfile
): ImageHostConfig {
  const provider = normalizeProvider(profile.provider);
  const next: ImageHostConfig = {
    ...cfg,
    provider,
    activeProfileId: profile.id,
  };
  if (isS3Provider(provider) && profile.s3) {
    next.s3Configs = { ...(cfg.s3Configs ?? {}), [provider]: { ...profile.s3 } };
  } else if (provider === "github" && profile.github) {
    next.github = { ...profile.github };
  } else if (provider === "picgo" && profile.picgo) {
    next.picgo = { ...profile.picgo };
  } else if (provider === "lsky" && profile.lsky) {
    next.lsky = { ...profile.lsky };
  } else if (provider === "smms" && profile.smms) {
    next.smms = { ...profile.smms };
  } else if (provider === "custom" && profile.custom) {
    next.custom = { ...profile.custom };
  }
  return next;
}

/** 生成已保存配置卡片的副标题摘要（脱敏，绝不展示密钥） */
export function summarizeProfile(profile: ImageHostProfile): string {
  const provider = normalizeProvider(profile.provider);
  if (isS3Provider(provider)) {
    const s3 = profile.s3;
    const parts = [
      s3?.bucket?.trim() ? `Bucket: ${s3.bucket.trim()}` : "",
      s3?.publicUrlBase?.trim() || s3?.endpoint?.trim() || s3?.region?.trim() || "",
    ].filter(Boolean);
    return parts.join(" | ") || "未填写存储桶";
  }
  if (provider === "github") {
    const gh = profile.github;
    if (!gh?.repo?.trim()) return "未填写仓库";
    return `${gh.repo.trim()} (${gh.branch?.trim() || "main"})`;
  }
  if (provider === "picgo") {
    return profile.picgo?.serverUrl?.trim() || "http://127.0.0.1:36677/upload";
  }
  if (provider === "lsky") {
    return profile.lsky?.endpoint?.trim() || "未填写站点地址";
  }
  if (provider === "smms") {
    return profile.smms?.endpoint?.trim() || "https://sm.ms/api/v2";
  }
  if (provider === "custom") {
    return profile.custom?.uploadUrl?.trim() || "未填写上传地址";
  }
  return "";
}

/** 存储路径支持的模板变量 */
export const PATH_TEMPLATE_VARS: ReadonlyArray<{ token: string; label: string }> = [
  { token: "{year}", label: "年" },
  { token: "{month}", label: "月" },
  { token: "{day}", label: "日" },
  { token: "{hour}", label: "时" },
  { token: "{minute}", label: "分" },
  { token: "{second}", label: "秒" },
  { token: "{date}", label: "日期" },
  { token: "{doc}", label: "文档名" },
  { token: "{rand}", label: "随机" },
  { token: "{timestamp}", label: "时间戳" },
  { token: "{ext}", label: "扩展名" },
];

/** 实时预览路径模板展开结果 */
export function previewPathTemplate(raw: string): string {
  const trimmed = raw.trim();
  const sampleFile = "demo.png";
  if (!trimmed) return sampleFile;
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const y = String(now.getFullYear());
  const mo = pad(now.getMonth() + 1);
  const d = pad(now.getDate());
  const h = pad(now.getHours());
  const mi = pad(now.getMinutes());
  const s = pad(now.getSeconds());
  const expanded = trimmed
    .replaceAll("{year}", y)
    .replaceAll("{month}", mo)
    .replaceAll("{day}", d)
    .replaceAll("{hour}", h)
    .replaceAll("{minute}", mi)
    .replaceAll("{second}", s)
    .replaceAll("{date}", `${y}-${mo}-${d}`)
    .replaceAll("{timestamp}", String(now.getTime()))
    .replaceAll("{rand}", "a1b2c3")
    .replaceAll("{doc}", "笔记名")
    .replaceAll("{ext}", "png");
  const clean = expanded
    .split("/")
    .map((seg) => seg.trim())
    .filter((seg) => seg && seg !== "." && seg !== "..");
  return clean.length > 0 ? `${clean.join("/")}/${sampleFile}` : sampleFile;
}

/** 对比当前表单与指定已保存配置是否有未保存的改动 */
export function isProfileDirty(
  cfg: ImageHostConfig,
  provider: ImageHostProvider,
  profile: ImageHostProfile | undefined,
  draftName: string
): boolean {
  if (!profile) return false;
  if (profile.provider !== provider) return true;
  if (draftName.trim() !== profile.name) return true;
  const current = buildProfileSnapshot(cfg, provider, profile.name, profile.id);
  const strip = (p: ImageHostProfile) => ({ ...p, updatedAt: 0 });
  return JSON.stringify(strip(current)) !== JSON.stringify(strip(profile));
}
