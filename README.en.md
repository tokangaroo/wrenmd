<div align="center">

# WrenMD

### A lightweight local-first plain text & Markdown editor.

A Windows desktop plain text and Markdown reader & editor based on [maoruibin/sparrow](https://github.com/maoruibin/sparrow).

Local-first · Instant startup · No account · No telemetry · Per-user installer

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Windows](https://img.shields.io/badge/platform-Windows-blue.svg)](https://github.com/tokangaroo/wrenmd/releases/latest)

[⬇ Download](#download--install) · [✨ Features](#features) · [⌨️ Shortcuts](#keyboard-shortcuts) · [🛠 Development](#development)

**English** · [简体中文](./README.md)

</div>

---

## Features

- **📖 Reading first** — `markdown-it` rendering + GFM (tables, task lists, strikethrough, footnotes, heading & indent folding)
- **🎨 Syntax highlighting** — `highlight.js` for common languages, unified light/dark palette across preview and editor
- **📊 Diagrams** — synchronous `beautiful-mermaid` rendering with lazy-loaded `mermaid` fallback
- **✏️ Source editing** — CodeMirror 6 with `Ctrl+E` read/edit toggle and synced viewport position, smart lists, bracket/Markdown auto-close, indent guides, and modified-line markers
- **🌲 File tree & outline** — drag a folder in for a directory tree with ignore rules, file filtering, context-menu file operations, and live Markdown heading outline
- **📑 Multi-tab & sessions** — draggable tab reordering, preview tabs, optional session & unsaved-draft restore
- **📊 CSV / TSV table view** — cell/row/column selection, filtering, visual editing, and TSV clipboard copy
- **🖼️ Images & S3 hosting** — pan/zoom image viewer, paste images into local `assets/` or upload to S3-compatible storage
- **🗂️ Plain text & encoding fallback** — open code and plain text files with automatic GB18030 / UTF-16 fallback decoding
- **🌙 Themes & typography** — light / dark / follow system, bundled MiSans and JetBrainsMapleMono fonts, customizable fonts, font size, content width, and zoom scale
- **🪟 Native Windows integration** — frameless custom title bar, Windows 11 Snap Layouts on maximize button, `.md`/`.txt`/`.csv` file associations, single-instance forwarding, and an isolated data directory (`~/.wrenmd`)

## Download & Install

Latest release: **[github.com/tokangaroo/wrenmd/releases/latest](https://github.com/tokangaroo/wrenmd/releases/latest)**

Download `*_x64-setup.exe` (NSIS installer, per-user install — **no admin privileges required**).

> WrenMD uses its own application identifier (`com.tokangaroo.wrenmd`), install path, and data directory (`~/.wrenmd`), so it installs and runs cleanly alongside upstream `maoruibin/sparrow` with zero conflicts.

## Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `Ctrl+T` | New file |
| `Ctrl+N` | New window |
| `Ctrl+O` | Open file |
| `Ctrl+Shift+O` | Open folder |
| `Ctrl+P` | Quick switcher (recent files, workspace file & content search, path open) |
| `Ctrl+S` | Save |
| `Ctrl+Shift+S` | Save as |
| `Ctrl+E` | Toggle preview / edit |
| `Ctrl+F` | Find in file (`Ctrl+Alt+F` for replace) |
| `Ctrl+L` | Go to line |
| `Ctrl+Shift+B` | Toggle sidebar |
| `Ctrl+W` | Close tab |
| `Ctrl+,` | Settings |

## Development

```bash
pnpm install
pnpm tauri dev
```

Build the Windows x64 NSIS installer:

```bash
pnpm tauri build
```

Releases are built by CI: push a `v*` tag → [`.github/workflows/release.yml`](./.github/workflows/release.yml) builds the Windows x64 NSIS installer and attaches it to a draft GitHub Release.

## Tech Stack

Tauri 2 · React 19 · TypeScript · Vite 7 · CodeMirror 6 · markdown-it · highlight.js · beautiful-mermaid / Mermaid · Rust

## License

[MIT](./LICENSE)
