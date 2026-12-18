import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, test } from "vitest";
import { createServer } from "../../src/server/index.js";

test("credential and terminal controls are App-only; Agent tools expose no SSH credentials", async () => {
  await withClient(async (client) => {
    const { tools } = await client.listTools();
    for (const name of ["ssh.profile.list", "ssh.profile.save", "ssh.profile.delete", "ssh.session.connect", "ssh.session.send", "ssh.session.read", "ssh.session.close"]) {
      const tool = tools.find(({ name: toolName }) => toolName === name);
      expect(tool?._meta?.ui?.visibility).toEqual(["app"]);
    }
    const agentTools = tools.filter(({ name }) => name === "ssh.list_connections" || name === "ssh.run_command" || name === "ssh.run_commands");
    expect(agentTools).toHaveLength(3);
    expect(JSON.stringify(agentTools).toLowerCase()).not.toMatch(/password|private.?key|passphrase|ciphertext|vault/);
  });
});

async function withClient(run: (client: Client) => Promise<void>) {
  const server = createServer();
  const client = new Client({ name: "app-visibility-test", version: "1.0.0" });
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
