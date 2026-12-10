import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
// 字体随项目打包、本地加载：标题和大数字用宋体（衬线），表格数字用等宽。中文字体按需只加载用到的字
import "@fontsource/noto-serif-sc/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./styles.css";

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
