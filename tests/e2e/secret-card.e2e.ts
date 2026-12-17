import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/server";
import { expect, test } from "@playwright/test";
import { registerSecretTools } from "../../src/server/mcp/register-secret-tools.js";
import { registerUiResource } from "../../src/server/mcp/ui-resource.js";
import type { ProfileStore } from "../../src/server/storage/profile-store.js";
import type { SessionManager } from "../../src/server/ssh/session-manager.js";
import { SECRET_REQUEST_META_KEY, SECRET_VALUE_META_KEY } from "../../src/shared/secret-card.js";

const hostUrl = "https://ssh-secret-card.test/";
const appUrl = new URL("app", hostUrl).href;
const secretValue = "card-test-secret-do-not-send-to-model";
const hostHtml = `<!doctype html>
<title>SSH secure card host</title>
<script>
  addEventListener("message", async ({ source, data }) => {
    if (source !== document.querySelector("iframe").contentWindow || data?.jsonrpc !== "2.0") return;
    if (data.method === "ui/initialize") {
      source.postMessage({ jsonrpc: "2.0", id: data.id, result: {
        protocolVersion: "2026-01-26",
        hostInfo: { name: "SSH test host", version: "1" },
        hostCapabilities: { serverTools: {} },
        hostContext: { displayMode: "inline", availableDisplayModes: ["inline"], theme: "light", locale: "zh-CN" }
      } }, "*");
    } else if (data.method === "tools/call") {
      const result = await window.callMcpTool(data.params);
      source.postMessage({ jsonrpc: "2.0", id: data.id, result }, "*");
      source.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: result }, "*");
    }
  });
</script>
<iframe title="SSH 安全卡片" src="/app" sandbox="allow-scripts" style="width:100%;height:420px;border:0"></iframe>`;

test("chat card requires confirmation and renders secret only from private UI metadata", async ({ page }) => {
  const server = new McpServer({ name: "ssh-secret-card-e2e", version: "1.0.0" });
  const readRemoteFile = async () => Buffer.from(`API_TOKEN=${secretValue}\n`, "utf8");
  registerUiResource(server);
  registerSecretTools(server, {
    profiles: { list: async () => [{ id: "saved-id", label: "staging" }] } as unknown as ProfileStore,
    sessions: { readRemoteFile } as unknown as SessionManager,
  });
  const client = new Client({ name: "ssh-secret-card-e2e-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let uiRevealResult: unknown;

  try {
    page.setDefaultTimeout(5000);
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const { contents: [resource] } = await client.readResource({ uri: "ui://ssh-manager/secret-card/v1" });
    if (!resource || !("text" in resource)) throw new Error("Missing SSH secret-card resource");
    await page.exposeFunction("callMcpTool", async (params: Parameters<Client["callTool"]>[0]) => {
      const result = await client.callTool(params);
      if (params.name === "ssh.secret.reveal") uiRevealResult = result;
      return result;
    });
    await page.route("**/*", async route => {
      if (route.request().url() === hostUrl) {
        await route.fulfill({ contentType: "text/html; charset=utf-8", body: hostHtml });
      } else if (route.request().url() === appUrl) {
        await route.fulfill({
          contentType: "text/html; charset=utf-8",
          headers: { "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'" },
          body: resource.text,
        });
      } else await route.abort();
    });
    await page.goto(hostUrl);
    const card = page.frameLocator('iframe[title="SSH 安全卡片"]');
    await expect(card.getByRole("heading", { name: "敏感值安全显示" })).toBeVisible();

    const request = await client.callTool({
      name: "ssh.secret.request",
      arguments: { connectionId: "staging", remotePath: "/srv/app/.env", selector: "API_TOKEN" },
    });
    expect(request.isError).not.toBe(true);
    expect(JSON.stringify({ content: request.content, structuredContent: request.structuredContent })).not.toContain(secretValue);
    const capability = (request._meta?.[SECRET_REQUEST_META_KEY] as { capability: string }).capability;
    expect(capability).toMatch(/^[a-f0-9]{64}$/);
    await page.evaluate(result => {
      document.querySelector("iframe")!.contentWindow!.postMessage({
        jsonrpc: "2.0",
        method: "ui/notifications/tool-result",
        params: result,
      }, "*");
    }, request);

    await expect(card.getByText("/srv/app/.env")).toBeVisible();
    await expect(card.getByText("API_TOKEN", { exact: true })).toBeVisible();
    await expect(card.getByText(secretValue, { exact: true })).toHaveCount(0);
    await card.getByRole("button", { name: "确认并显示实际值" }).click();
    await expect(card.getByText(secretValue, { exact: true })).toBeVisible();

    const reveal = uiRevealResult as Awaited<ReturnType<Client["callTool"]>> | undefined;
    if (!reveal) throw new Error("The card did not call the secret-reveal tool");
    expect(reveal.isError).not.toBe(true);
    expect(JSON.stringify({ content: reveal.content, structuredContent: reveal.structuredContent })).not.toContain(secretValue);
    expect(reveal._meta?.[SECRET_VALUE_META_KEY]).toMatchObject({ value: secretValue });

    await card.getByRole("button", { name: "隐藏" }).click();
    await expect(card.getByText(secretValue, { exact: true })).toHaveCount(0);
  } finally {
    await client.close();
    await server.close();
  }
});
