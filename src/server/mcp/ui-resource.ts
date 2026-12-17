import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
} from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { App } from "../../app/App.js";
import { SecretRevealCard } from "../../app/components/SecretRevealCard.js";

export const SSH_APP_RESOURCE_URI = "ui://ssh-manager/workspace/v2";
export const SECRET_CARD_RESOURCE_URI = "ui://ssh-manager/secret-card/v1";

const APP_BUNDLE_PATH = new URL("../../../dist/ui/app.js", import.meta.url);
const APP_STYLESHEET_PATH = new URL("../../../dist/ui/app.css", import.meta.url);

const APP_STYLES = `
  html, body, #root { min-height: 100%; margin: 0; }
  body { color: inherit; background: transparent; }
`;

const APP_MARKUP = renderToString(createElement(App));
const SECRET_CARD_MARKUP = renderToString(createElement(SecretRevealCard));

async function readAppHtml(view: "workspace" | "secret-card"): Promise<string> {
  const [scriptBundle, stylesheet] = await Promise.all([
    readFile(APP_BUNDLE_PATH, "utf8"),
    readFile(APP_STYLESHEET_PATH, "utf8").catch(() => ""),
  ]);
  const script = scriptBundle.replace(/<\/script/gi, "<\\/script");
  const styles = `${APP_STYLES}\n${stylesheet}`.replace(/<\/style/gi, "<\\/style");

  const markup = view === "secret-card" ? SECRET_CARD_MARKUP : APP_MARKUP;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>SSH 管理器</title>
    <style>${styles}</style>
  </head>
  <body>
    <div id="root" data-view="${view}">${markup}</div>
    <script>${script}</script>
  </body>
</html>`;
}

export function registerUiResource(server: McpServer): void {
  // MCP Apps 1.x helpers accept the MCP Server 1.x type; the wire contract
  // is exercised against the SDK 2.x server in the integration test.
  const mcpAppsServer = server as unknown as Parameters<typeof registerAppResource>[0];

  registerAppResource(
    mcpAppsServer,
    "SSH 管理器",
    SSH_APP_RESOURCE_URI,
    { description: "Codex 侧栏中的本机 SSH 管理工作区。" },
    async () => {
      return { contents: [resource(SSH_APP_RESOURCE_URI, await readAppHtml("workspace"), "fullscreen")] };
    },
  );

  registerAppResource(
    mcpAppsServer,
    "SSH 安全显示卡片",
    SECRET_CARD_RESOURCE_URI,
    { description: "在聊天中显示经用户确认后读取的 SSH 敏感字段。" },
    async () => ({ contents: [resource(SECRET_CARD_RESOURCE_URI, await readAppHtml("secret-card"), "inline")] }),
  );
}

function resource(uri: string, text: string, displayMode: "fullscreen" | "inline") {
  return {
    uri,
    mimeType: RESOURCE_MIME_TYPE,
    text,
    _meta: {
      "openai/ui": {
        preferredDisplayMode: displayMode,
        availableDisplayModes: [displayMode],
      },
    },
  };
}
