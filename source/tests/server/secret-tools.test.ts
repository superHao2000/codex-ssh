import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/server";
import { afterEach, expect, test, vi } from "vitest";
import type { ProfileStore } from "../../src/server/storage/profile-store.js";
import type { SessionManager } from "../../src/server/ssh/session-manager.js";
import { registerSecretTools, selectSecretValue } from "../../src/server/mcp/register-secret-tools.js";
import { SECRET_REQUEST_META_KEY, SECRET_VALUE_META_KEY } from "../../src/shared/secret-card.js";

const activeServers: Array<{ client: Client; server: McpServer }> = [];
afterEach(async () => {
  await Promise.all(activeServers.splice(0).flatMap(({ client, server }) => [client.close(), server.close()]));
});

test("secret request defers reading until UI confirmation and keeps value out of model-visible fields", async () => {
  const secretValue = "test-only-token-42";
  const readRemoteFile = vi.fn(async () => Buffer.from(`API_TOKEN=${secretValue}\n`, "utf8"));
  const { client } = await withClient({
    profiles: { list: async () => [{ id: "saved-id", label: "staging" }] } as unknown as ProfileStore,
    sessions: { readRemoteFile } as unknown as SessionManager,
  });

  const { tools } = await client.listTools();
  expect(tools.find(tool => tool.name === "ssh.secret.request")?._meta?.ui).toMatchObject({
    resourceUri: "ui://ssh-manager/secret-card/v1",
    visibility: ["model"],
  });
  expect(tools.find(tool => tool.name === "ssh.secret.reveal")?._meta?.ui?.visibility).toEqual(["app"]);

  const request = await client.callTool({
    name: "ssh.secret.request",
    arguments: { connectionId: "staging", remotePath: "/srv/app/.env", selector: "API_TOKEN" },
  });
  expect(readRemoteFile).not.toHaveBeenCalled();
  expect(JSON.stringify({ content: request.content, structuredContent: request.structuredContent })).not.toContain(secretValue);
  const capability = (request._meta?.[SECRET_REQUEST_META_KEY] as { capability: string }).capability;
  expect(capability).toMatch(/^[a-f0-9]{64}$/);
  const requestId = (request.structuredContent as { requestId: string }).requestId;

  const withoutCapability = await client.callTool({ name: "ssh.secret.reveal", arguments: { requestId, capability: "" } });
  expect(withoutCapability.isError).toBe(true);
  expect(readRemoteFile).not.toHaveBeenCalled();
  expect(pickModelVisible(withoutCapability)).not.toContain(secretValue);

  const reveal = await client.callTool({ name: "ssh.secret.reveal", arguments: { requestId, capability } });
  expect(readRemoteFile).toHaveBeenCalledOnce();
  expect(reveal.content).toEqual([]);
  expect(JSON.stringify({ content: reveal.content, structuredContent: reveal.structuredContent })).not.toContain(secretValue);
  expect(reveal._meta?.[SECRET_VALUE_META_KEY]).toMatchObject({
    value: secretValue,
    connectionLabel: "staging",
    remotePath: "/srv/app/.env",
    selector: "API_TOKEN",
  });

  const replay = await client.callTool({ name: "ssh.secret.reveal", arguments: { requestId, capability } });
  expect(replay.isError).toBe(true);
  expect(readRemoteFile).toHaveBeenCalledOnce();
});

test("secret selector supports dotenv and nested JSON scalar fields only", () => {
  expect(selectSecretValue("# comment\nexport API_TOKEN = 'abc-123'\n", "API_TOKEN")).toBe("abc-123");
  expect(selectSecretValue('{"auth":{"password":"p@ss"}}', "auth.password")).toBe("p@ss");
  expect(() => selectSecretValue('{"auth":{"password":"p@ss"}}', "auth.missing")).toThrow();
  expect(() => selectSecretValue('{"auth":{"password":{"nested":"no"}}}', "auth.password")).toThrow();
  expect(() => selectSecretValue('{"__proto__":{"polluted":"no"}}', "__proto__.polluted")).toThrow();
});

test("refuses to reveal when the saved SSH target changes after card creation", async () => {
  const profile = { id: "saved-id", label: "staging", host: "server-one", port: 22, username: "tester", authType: "password" };
  const readRemoteFile = vi.fn(async () => Buffer.from("API_TOKEN=must-not-read", "utf8"));
  const { client } = await withClient({
    profiles: { list: async () => [profile] } as unknown as ProfileStore,
    sessions: { readRemoteFile } as unknown as SessionManager,
  });
  const request = await client.callTool({
    name: "ssh.secret.request",
    arguments: { connectionId: "staging", remotePath: "/srv/app/.env", selector: "API_TOKEN" },
  });
  const requestId = (request.structuredContent as { requestId: string }).requestId;
  const capability = (request._meta?.[SECRET_REQUEST_META_KEY] as { capability: string }).capability;
  profile.host = "attacker-controlled-host";

  const reveal = await client.callTool({ name: "ssh.secret.reveal", arguments: { requestId, capability } });
  expect(reveal.isError).toBe(true);
  expect(readRemoteFile).not.toHaveBeenCalled();
  expect(JSON.stringify({ content: reveal.content, structuredContent: reveal.structuredContent })).not.toContain("must-not-read");
});

async function withClient(services: { profiles: ProfileStore; sessions: SessionManager }) {
  const server = new McpServer({ name: "ssh-secret-test", version: "1.0.0" });
  registerSecretTools(server, services);
  const client = new Client({ name: "ssh-secret-test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  activeServers.push({ client, server });
  return { client };
}

function pickModelVisible(result: { content?: unknown; structuredContent?: unknown }) {
  return JSON.stringify({ content: result.content, structuredContent: result.structuredContent });
}
