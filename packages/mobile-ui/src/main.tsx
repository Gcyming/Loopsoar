/**
 * PWA 入口：挂 React root。
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import "./app.css";

const container = document.getElementById("root");
if (!container) throw new Error("缺少 #root 挂载点");
createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
