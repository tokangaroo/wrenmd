<div align="center">

# WrenMD

### 轻巧的本地纯文本编辑器，完整支持 Markdown。

基于 [maoruibin/sparrow](https://github.com/maoruibin/sparrow) 开发的 Windows 桌面端纯文本与 Markdown 阅读器 & 编辑器。

本地优先 · 秒开 · 免账号 · 不联网 · 免管理员安装

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Windows](https://img.shields.io/badge/platform-Windows-blue.svg)](https://github.com/tokangaroo/wrenmd/releases/latest)

[⬇ 下载](#下载安装) · [✨ 功能](#功能) · [⌨️ 快捷键](#快捷键) · [🛠 本地开发](#本地开发)

[English](./README.en.md) · **简体中文**

</div>

---

## 功能

- **📖 阅读优先** — `markdown-it` 渲染 + GFM（表格 / 任务列表 / 删除线 / 脚注 / 标题与缩进折叠）
- **🎨 代码高亮** — `highlight.js` 常用语言高亮，预览与编辑共用一套亮暗主题色板
- **📊 图表渲染** — `beautiful-mermaid` 同步渲染 + 官方 `mermaid` 按需懒加载兜底
- **✏️ 源码编辑** — CodeMirror 6，`Ctrl+E` 阅读/编辑一键切换并保持视口位置同步；支持智能列表、括号/Markdown 语法自动补全、缩进参考线与变更行提示
- **🌲 文件树与大纲** — 拖入文件夹即成目录树，支持忽略规则、文件筛选、右键文件操作与 Markdown 标题大纲联动
- **📑 多标签与会话** — 多标签拖拽排序、预览标签、可选重启恢复会话与未保存草稿
- **📊 CSV / TSV 表格视图** — 支持单元格选区、筛选、可视化编辑与 TSV 剪贴板复制
- **🖼️ 图片与图床** — 支持图片缩放/平移只读查看、粘贴图片存本地 `assets/` 或上传至 S3 兼容图床
- **🗂️ 纯文本与编码兜底** — 支持常见代码与纯文本文件，自动兜底解码 GB18030 / UTF-16
- **🌙 主题与字体** — 亮色 / 暗色 / 跟随系统，内置 MiSans 与 JetBrainsMapleMono 字体，支持自定义系统字体、字号、内容宽度与整体缩放
- **🪟 Windows 原生体验** — 无边框自绘标题栏、Windows 11 最大化按钮贴靠布局、`.md`/`.txt`/`.csv` 文件关联、单实例转发与完全独立的数据目录（`~/.wrenmd`）

## 下载安装

最新版：**[github.com/tokangaroo/wrenmd/releases/latest](https://github.com/tokangaroo/wrenmd/releases/latest)**

下载 `*_x64-setup.exe`（NSIS 安装包，按当前用户安装，**无需管理员权限**）。

> WrenMD 使用独立应用标识（`com.tokangaroo.wrenmd`）、独立安装目录与独立数据目录（`~/.wrenmd`），可与上游软件 `maoruibin/sparrow` 共存且互不冲突。

## 快捷键

| 按键 | 功能 |
| :--- | :--- |
| `Ctrl+T` | 新建文件 |
| `Ctrl+N` | 新建窗口 |
| `Ctrl+O` | 打开文件 |
| `Ctrl+Shift+O` | 打开文件夹 |
| `Ctrl+P` | 快速打开（最近文件 / 工作区文件名与内容搜索 / 路径打开） |
| `Ctrl+S` | 保存 |
| `Ctrl+Shift+S` | 另存为 |
| `Ctrl+E` | 切换预览 / 编辑 |
| `Ctrl+F` | 页内查找（`Ctrl+Alt+F` 展开替换） |
| `Ctrl+L` | 跳转到行 |
| `Ctrl+Shift+B` | 切换侧边栏 |
| `Ctrl+W` | 关闭当前标签页 |
| `Ctrl+,` | 打开设置 |

## 本地开发

```bash
pnpm install
pnpm tauri dev
```

构建安装包（Windows x64 NSIS）：

```bash
pnpm tauri build
```

发版走 CI：推 `v*` tag → [`.github/workflows/release.yml`](./.github/workflows/release.yml) 自动构建 Windows x64 NSIS 安装包并上传至 GitHub Release 草稿。

## 技术栈

Tauri 2 · React 19 · TypeScript · Vite 7 · CodeMirror 6 · markdown-it · highlight.js · beautiful-mermaid / Mermaid · Rust

## 开源协议

[MIT](./LICENSE)
