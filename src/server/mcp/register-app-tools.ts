import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import type { OpenAIUiToolMetadata } from "@openai/mcp-extensions/server";
import { SSH_APP_RESOURCE_URI } from "./ui-resource.js";

const SSH_ICON_PATH = new URL("../../../assets/ssh-icon.svg", import.meta.url);

export function registerGlobalEntrypoint(server: McpServer): void {
  const iconSvg = readFileSync(fileURLToPath(SSH_ICON_PATH), "utf8");
  const openaiMetadata = {
    entrypoints: [{ type: "global" }],
  } satisfies OpenAIUiToolMetadata;

  // MCP Apps 1.x types against the MCP Server 1.x SDK; the runtime protocol
  // is compatible with the SDK 2.x server used by the OpenAI extensions.
  const mcpAppsServer = server as unknown as Parameters<typeof registerAppTool>[0];

  const toolIcons = {
    icons: [
      {
        src: `data:image/svg+xml;base64,${Buffer.from(iconSvg, "utf8").toString("base64")}`,
        mimeType: "image/svg+xml",
        sizes: ["any"],
      },
    ],
  };

  registerAppTool(
    mcpAppsServer,
    "ssh.open_manager",
    {
      title: "SSH",
      inputSchema: {},
      _meta: {
        ui: {
          resourceUri: SSH_APP_RESOURCE_URI,
          visibility: ["app"],
        },
        "openai/ui": openaiMetadata,
      },
      ...toolIcons,
    },
    async () => ({ content: [] }),
  );
}
