import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, test } from "vitest";
import { createServer } from "../../src/server/index.js";

test("serves the Codex UI as a self-contained resource without external scripts", async () => {
  await withClient(createServer(), async (client) => {
    const appUri = "ui://ssh-manager/workspace/v2";
    const { tools } = await client.listTools();
    expect(tools.find((tool) => tool.name === "ssh.open_manager")?._meta).toMatchObject({
      ui: { resourceUri: appUri },
    });
    const { contents: [resource] } = await client.readResource({
      uri: appUri,
    });

    expect(resource.text).toMatch(/<script>[\s\S]+<\/script>/);
    expect(resource.text).not.toMatch(/<script\s+[^>]*src=/i);
    expect(resource._meta?.ui).toBeUndefined();
  });
});

test("registers a separate inline SSH secret card resource", async () => {
  await withClient(createServer(), async (client) => {
    const cardUri = "ui://ssh-manager/secret-card/v1";
    const { contents: [resource] } = await client.readResource({ uri: cardUri });
    expect(resource.mimeType).toBe("text/html;profile=mcp-app");
    expect(resource.text).toContain('data-view="secret-card"');
    expect(resource.text).toContain("secret-card");
    expect(resource.text).not.toMatch(/<script\s+[^>]*src=/i);
    expect(resource._meta?.["openai/ui"]).toMatchObject({
      preferredDisplayMode: "inline",
      availableDisplayModes: ["inline"],
    });
  });
});

async function withClient(
  server: ReturnType<typeof createServer>,
  run: (client: Client) => Promise<void>,
) {
  const client = new Client({ name: "ui-resource-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    await run(client);
  } finally {
    await client.close();
    await server.close();
  }
}

\n