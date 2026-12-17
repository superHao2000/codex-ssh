import assert from "node:assert/strict";
import { test } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

test("registersFullscreenGlobalEntrypointThatAcceptsEmptyArguments", async () => {
  const { createServer } = await import("../../src/server/index.ts");
  const server = createServer();
  const client = new Client({ name: "global-entrypoint-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  try {
    const { tools } = await client.listTools();
    const openManager = tools.find((tool) => tool.name === "ssh.open_manager");

    assert.ok(openManager, "the tools/list response must include ssh.open_manager");
    assert.equal(openManager.title, "SSH");
    assert.equal(openManager.inputSchema.type, "object");
    assert.deepEqual(openManager.inputSchema.properties, {});
    assert.equal(openManager.inputSchema.required, undefined);

    const metadata = openManager._meta as
      | {
          ui?: { resourceUri?: string };
          "openai/ui"?: { entrypoints?: Array<{ type: string }> };
        }
      | undefined;
    assert.deepEqual(metadata?.["openai/ui"]?.entrypoints, [{ type: "global" }]);
    assert.deepEqual(
      (openManager._meta as { ui?: { visibility?: string[] } } | undefined)?.ui?.visibility,
      ["app"],
    );
    assert.match(openManager.icons?.[0]?.src ?? "", /^data:image\/svg\+xml;base64,/);

    const resourceUri = metadata?.ui?.resourceUri;
    assert.equal(typeof resourceUri, "string");

    const { contents } = await client.readResource({ uri: resourceUri! });
    const page = contents[0];
    assert.ok(page && "text" in page, "the app resource must contain HTML text");
    assert.equal(page._meta?.["openai/ui"]?.preferredDisplayMode, "fullscreen");
    assert.deepEqual(page._meta?.["openai/ui"]?.availableDisplayModes, ["fullscreen"]);
    assert.match(page.text, /SSH 管理器/);
    assert.match(page.text, /新增 SSH 连接/);

    const result = await client.callTool({ name: "ssh.open_manager", arguments: {} });
    assert.notEqual(result.isError, true, "opening the app with {} must succeed");
    assert.deepEqual(result.content, [], "opening the app must return no credential data");
  } finally {
    await client.close();
    await server.close();
  }
});
