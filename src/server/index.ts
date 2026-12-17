import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { OpenAIExtensions } from "@openai/mcp-extensions/server";
import type { CredentialVault } from "./storage/credential-vault.js";
import { createWindowsCredentialVault } from "./storage/credential-vault.js";
import { HostKeyStore, defaultHostKeyStorePath } from "./storage/host-key-store.js";
import { ProfileStore, defaultProfileStorePath } from "./storage/profile-store.js";
import { SessionManager } from "./ssh/session-manager.js";
import { registerGlobalEntrypoint } from "./mcp/register-app-tools.js";
import { registerAgentTools } from "./mcp/register-agent-tools.js";
import { registerSecretTools } from "./mcp/register-secret-tools.js";
import { registerSshAppTools } from "./mcp/register-ssh-app-tools.js";
import { registerUiResource } from "./mcp/ui-resource.js";

export type CreateServerOptions = {
  profilePath?: string;
  hostKeyPath?: string;
  vault?: Pick<CredentialVault, "protect" | "unprotect">;
};

export function createServer(options: CreateServerOptions = {}): McpServer {
  const server = new McpServer({
    name: "codex-ssh-manager",
    version: "0.2.2",
  });
  const profiles = new ProfileStore(options.profilePath ?? defaultProfileStorePath(), options.vault ?? createWindowsCredentialVault());
  const hostKeys = new HostKeyStore(options.hostKeyPath ?? defaultHostKeyStorePath());
  const sessions = new SessionManager(profiles, hostKeys);
  const closeServer = server.close.bind(server);
  server.close = async () => {
    await sessions.shutdown();
    await closeServer();
  };
  const services = { profiles, hostKeys, sessions };
  new OpenAIExtensions(server);
  registerUiResource(server);
  registerGlobalEntrypoint(server);
  registerSshAppTools(server, services);
  registerAgentTools(server, services);
  registerSecretTools(server, services);

  return server;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  serveStdio(() => createServer());
}
