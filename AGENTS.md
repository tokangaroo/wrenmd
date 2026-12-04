# AGENTS.md（WrenMD · Windows 桌面版）

> Windows 桌面端纯文本 & Markdown 阅读器与编辑器：本地优先、秒开、免费开源、无需账号。基于上游 `maoruibin/sparrow` 演进，GitHub 仓库 `tokangaroo/wrenmd`。

UI 设计规范见 [`design.md`](./design.md)（颜色令牌唯一来源为 `src/styles/tokens.css`，排版与界面样式见 `src/App.css`、`src/styles/markdown.css`）。

## 0. 项目快照

| 维度 | 值 |
|---|---|
| 技术栈 | Tauri 2（Rust 后端）+ React 19 + TypeScript + Vite 7 + pnpm；编辑器 CodeMirror 6，预览 markdown-it + beautiful-mermaid/mermaid + highlight.js，图标 `@tabler/icons-react` |
| 应用标识 | `com.tokangaroo.wrenmd`（产品名 `WrenMD`，二进制名 `WrenMD.exe`；与上游 Sparrow 完全隔离，不共享安装目录、注册表键或数据目录） |
| 版本 | 以 `src-tauri/tauri.conf.json` 为准（与 `package.json`、`src-tauri/Cargo.toml` 三处同步 bump） |
| 平台 | Windows x64（无边框自定义标题栏 + NSIS `currentUser` 免管理员安装） |
| 分支模型 | main 单分支直接开发；只本地 commit，不自动 push |
| 数据 | 本地优先：设置 / 日志 / 图床注册表独立存于 `~/.wrenmd/`（绝不读写 `~/.sparrow/` 或 `~/.mdlite/`），笔记文件本体留在原目录不动 |
| 上下文工具 | graft 代码知识图谱（`graft/`，本地可再生、不入库）——查代码先 `graft ask`，见文末托管块 |

## 1. 目录地图（核心模块 ★）

```
src/                            前端（React）
├── App.tsx                     ★ 主窗口全部逻辑（Tab/文档状态/菜单/对话框/搜索/会话恢复/模式同步）
├── main.tsx                    入口（内置字体注入 + 屏蔽 WebView 默认右键菜单）
├── types.ts                    前后端共享类型（Settings / OpenDoc / FileEntry / ImageRecord 等）
├── components/
│   ├── MarkdownEditor.tsx      ★ CodeMirror 6 编辑器封装（语法高亮/代码底色/缩进参考线/变更行标记/智能列表）
│   ├── Sidebar.tsx             目录树 / 大纲视图
│   ├── QuickSwitcher.tsx       Ctrl+P 万能打开（最近文件 / 工作区文件与内容 / 路径）
│   ├── SearchPanel.tsx         页内查找与替换
│   ├── SettingsView.tsx        设置弹窗（通用/外观/编辑器/文件/图床/日志/关于）
│   ├── CsvTable.tsx            CSV/TSV 表格查看与编辑
│   ├── ImageView.tsx           图片只读缩放与平移视图
│   ├── UnsupportedView.tsx     不支持格式的占位页
│   └── WindowControls / ContextMenu / GoToLine / ContentWidthPicker / Dialog / Segmented / Toggle / TooltipLayer
├── lib/
│   ├── tauri.ts                ★ invoke 封装：看这个文件就知道后端有哪些命令
│   ├── markdown.ts             markdown-it 渲染管线（脚注 / 标题与缩进折叠 / beautiful-mermaid + mermaid / highlight）
│   ├── modeSync.ts             预览 ↔ 编辑视口锚点双向同步
│   ├── fileTypes.ts            文件类型识别与 Tabler 图标映射
│   ├── textEncoding.ts         非 UTF-8 文本兜底解码（UTF-16 / GB18030）
│   └── csv.ts / editorLanguages.ts / gotoSymbol.ts / platform.ts / theme.ts / tooltip.ts
└── styles/
    ├── tokens.css              ★ 颜色令牌唯一来源（亮/暗主题 + 派生公式）
    └── markdown.css            Markdown 预览排版样式

src-tauri/                      Rust 后端
├── tauri.conf.json             ★ 应用配置（WrenMD / com.tokangaroo.wrenmd / 无边框窗口 / 文件关联 md+txt+csv / NSIS）
├── capabilities/default.json   窗口与插件最小权限声明
└── src/
    ├── lib.rs                  ★ 全部 30 个 tauri command（文件 IO / 系统字体 / 图床 S3 上传+images.json /
    │                               行为日志 / 多窗口与单实例转发 / 文件监听 / Ctrl+P 路径解析 /
    │                               工作区内容搜索 / Win11 最大化按钮贴靠布局输入汇）
    ├── logger.rs               行为日志（~/.wrenmd/logs/YYYY-MM-DD.jsonl，单文件 500 条裁 150，留 7 天，绝不 panic）
    └── main.rs                 进程入口

public/fonts/                   内置字体（MiSans + JetBrainsMapleMono）
design/logo/                    WrenMD 品牌 Logo 源文件
sample/demo.md                  本地渲染演示文档
graft/                          代码知识图谱（gitignore，本地 `graft build` 再生）
```

## 2. 开发约定（项目特有）

- 后端加命令：`lib.rs` 写 `#[tauri::command]` + 注册进 `invoke_handler`，同步补 `src/lib/tauri.ts` 的 `api` 封装。
- 行为日志统一走 `logger.rs`（旁路、互斥写、按天 JSONL）；前端经 `log_event` 命令落同一条链。
- 与上游软件隔离：应用标识 `com.tokangaroo.wrenmd`、产品名 `WrenMD`、数据目录 `~/.wrenmd/`、临时目录 `%TEMP%/wrenmd/` 均与 `maoruibin/sparrow` 完全独立，禁止混用或自动迁移上游数据目录。
- 二进制判定 `is_likely_binary` 有 8KB 边界采样逻辑，改前先读注释；UTF-8 截断判断需兼容末尾不完整多字节前缀。
- 版本号三处同步：`package.json` / `src-tauri/tauri.conf.json` / `src-tauri/Cargo.toml`。
- 大改后跑 `graft build` 刷新图谱（确定性、$0）。

## 3. 常用命令

```bash
pnpm install                                          # 首次安装依赖
pnpm tauri dev                                        # 本地开发（vite:1430 + Tauri 窗口）
pnpm build                                            # 前端 tsc + vite 构建
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets  # 后端检查
pnpm tauri build                                      # 打 Windows x64 NSIS 安装包
```

## 4. 发版 / 分发

- **主渠道：GitHub Releases**（`github.com/tokangaroo/wrenmd`）。推 `v*` tag 触发 `.github/workflows/release.yml`，构建 Windows x64 NSIS 安装包并上传至 Release 草稿；`workflow_dispatch` 仅构建验证。

<!-- graft:start -->
## Graft — repo context graph

This repo is indexed in `graft/`: small linked markdown nodes that explain each
system and carry exact file:line spans, kept in sync with the code through git.

For ANY task here — understanding how something works, finding where code lives,
or scoping a change — get context from the graph before grepping or opening
source files. Re-ask freely (it's cheap) and reuse literal identifiers you
already have (symbol, error string, file name) as the query. New to this repo?
Run `graft map` first — a token-budgeted orientation (dir clusters, hubs,
hotspots), no LLM, no key.

- Run `graft ask "<your question>" --source` → ranked nodes with the relevant
  code spans inlined (each hit's ≤8-line crux by default; `--full` for whole
  definitions when the crux isn't enough). Match the tool to the task shape:
  for understanding or editing, the top node IS the answer — cite its
  `covers:` file:line spans and edit straight from `--source`. For
  exhaustive tasks ("every occurrence / every caller of this pattern"), ranked
  results are top-N, not complete — run `graft grep "<literal>"` instead
  (exhaustive over indexed files, grouped by enclosing symbol), falling back
  to raw `grep -rn` only for unindexed files.
- `graft skeleton <file>` → every definition's signature + span, ~10× cheaper
  than reading the file; use it to skim an API surface.
- `graft callers <symbol>` gives precomputed, exact edges — who calls this.
  Add `--direction out` for what it calls, or `--depth N` to walk
  transitively for the full blast radius. For structural questions, skip
  ranking and use this directly.
- Or browse: `graft/INDEX.md` lists every node; follow the links.
- Monorepos and folders of multiple repos rank fairly across sub-projects —
  hits carry `[scope/]` labels naming which one they're from. Narrow with
  `graft ask "<task>" --in <scope>/` once you know where you're working.

If a returned span is truncated ("+N more lines"), open the file at that exact
range before finalizing. Only open source files when a node genuinely lacks a
needed detail, and then at the exact file:line the node points to — never
re-read whole files.

After big code changes, refresh the graph with `graft build` (deterministic,
no API key, $0).
<!-- graft:end -->
