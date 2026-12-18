import { jsx as _jsx } from "react/jsx-runtime";
import { App as McpApp } from "@modelcontextprotocol/ext-apps";
import { OpenAIExtensions } from "@openai/mcp-extensions/app";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { SecretRevealCard } from "./components/SecretRevealCard.js";
import "./styles.css";
const root = document.getElementById("root");
if (!root) {
    throw new Error("找不到 SSH 管理器页面根节点");
}
const bridge = new McpApp({ name: "codex-ssh-manager", version: "1.0.0" });
new OpenAIExtensions(bridge);
createRoot(root).render(root.dataset.view === "secret-card"
    ? _jsx(SecretRevealCard, { bridge: bridge })
    : _jsx(App, { bridge: bridge }));
