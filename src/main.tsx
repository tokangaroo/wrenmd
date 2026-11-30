import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles/tokens.css";
import "./styles/markdown.css";

// 字体全内置，各只声明 400 / 700 两档，不依赖系统安装的同名字体
for (const href of [
  "/fonts/MiSans/index.css",
  "/fonts/JetBrainsMapleMono/index.css",
]) {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  document.head.appendChild(link);
}

// 屏蔽 WebView 默认右键菜单（返回 / 刷新 / 打印 / 检查），输入框保留原生剪贴板菜单
document.addEventListener("contextmenu", (e) => {
  const el = e.target as HTMLElement | null;
  if (el?.closest("input, textarea, [contenteditable='true']")) return;
  e.preventDefault();
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
