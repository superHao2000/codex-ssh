import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, expect, test } from "vitest";
import { startLocalSshServer } from "../fixtures/local-ssh-server.js";
import { createServer } from "../../src/server/index.js";

const directories: string[] = [];
const sshServers: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(sshServers.splice(0).map((server) => server.close()));
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })));
});

test("registers management tools only for the App and exposes safe agent tools", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-ssh-tools-"));
  directories.push(directory);
  await withClient(directory, async (client) => {
    const { tools } = await client.listTools();
    const appSave = tools.find(({ name }) => name === "ssh.profile.save");
    expect(appSave?._meta?.ui?.visibility).toEqual(["app"]);
    expect(tools.find(({ name }) => name === "ssh.session.connect")?._meta?.ui?.visibility).toEqual(["app"]);
    expect(tools.map(({ name }) => name)).toContain("ssh.list_connections");
    expect(tools.map(({ name }) => name)).toContain("ssh.run_command");
    expect(tools.map(({ name }) => name)).toContain("ssh.run_commands");
    for (const name of ["ssh.run_commands_parallel", "ssh.run_with_stdin", "ssh.run_commands_across_connections"]) {
      expect(tools.map(({ name }) => name)).toContain(name);
    }
    expect(tools.find(({ name }) => name === "ssh.list_connections")?.annotations).toMatchObject({
      readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false,
    });
    expect(tools.find(({ name }) => name === "ssh.run_command")?.annotations).toMatchObject({
      readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true,
    });
    for (const name of ["ssh.run_commands", "ssh.run_commands_parallel", "ssh.run_with_stdin", "ssh.run_commands_across_connections"]) {
      expect(tools.find(({ name: toolName }) => toolName === name)?.annotations).toMatchObject({
        readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true,
      });
    }

    const oversizedBatch = await client.callTool({
      name: "ssh.run_commands",
      arguments: {
        connectionId: "00000000-0000-4000-8000-000000000001",
        commands: ["printf bounded"],
        maxOutputBytes: 256 * 1024 + 1,
      },
    });
    expect(oversizedBatch.isError).toBe(true);
    expect(JSON.stringify(oversizedBatch)).not.toContain("未找到该连接");

    const agentTools = tools.filter(({ name }) => [
      "ssh.list_connections", "ssh.run_command", "ssh.run_commands", "ssh.run_commands_parallel",
      "ssh.run_with_stdin", "ssh.run_commands_across_connections",
    ].includes(name));
    expect(JSON.stringify(agentTools).toLowerCase()).not.toMatch(/password|private.?key|passphrase|vault|ciphertext/);
  });
});

test("saves a connection for the App without returning the submitted password", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-ssh-tools-"));
  directories.push(directory);
  await withClient(directory, async (client) => {
    const result = await client.callTool({
      name: "ssh.profile.save",
      arguments: {
        profile: { label: "Local test", host: "127.0.0.1", port: 22, username: "tester", authType: "password" },
        secret: { kind: "password", password: "synthetic-password" },
      },
    });
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result)).not.toContain("synthetic-password");

    const list = await client.callTool({ name: "ssh.list_connections", arguments: {} });
    expect(JSON.stringify(list)).toContain("Local test");
    expect(JSON.stringify(list)).not.toContain("synthetic-password");
  });
});

test("agent can run a command on a saved connection after host-key confirmation", async () => {
  const ssh = await startLocalSshServer();
  sshServers.push(ssh);
  const directory = await mkdtemp(join(tmpdir(), "codex-ssh-tools-"));
  directories.push(directory);
  await withClient(directory, async (client) => {
    const saved = await client.callTool({
      name: "ssh.profile.save",
      arguments: {
        profile: { label: "Loopback", host: ssh.host, port: ssh.port, username: "tester", authType: "password" },
        secret: { kind: "password", password: "fake-password" },
      },
    });
    const connectionId = (saved.structuredContent as { connectionId: string }).connectionId;
    const blocked = await client.callTool({
      name: "ssh.run_command",
      arguments: { connectionId, command: "printf hello" },
    });
    expect(blocked.structuredContent).toMatchObject({
      code: "HOST_KEY_CONFIRMATION_REQUIRED",
      fingerprint: ssh.fingerprint,
    });
    await client.callTool({
      name: "ssh.host_key.accept",
      arguments: { connectionId, fingerprint: ssh.fingerprint },
    });
    const result = await client.callTool({
      name: "ssh.run_command",
      arguments: { connectionId, command: "printf hello" },
    });
    expect(result.structuredContent).toMatchObject({ stdout: "ran:printf hello", stderr: "synthetic-stderr", exitCode: 7 });
    expect(result.content?.[0]?.text).toContain("ran:printf hello");
    expect(JSON.stringify(result.content)).not.toContain("\"stdout\"");
    expect(JSON.stringify(result)).not.toContain("fake-password");
    for (const name of ["ssh.profile.list","ssh.list_connections"]) {
      const list = await client.callTool({name,arguments:{}});
      expect(list.structuredContent).toMatchObject({connections:[{terminalState:"disconnected",agentState:"connected"}]});
    }
    const named = await client.callTool({ name:"ssh.run_command", arguments:{connectionId:"Loopback",command:"named"} });
    expect(named.structuredContent).toMatchObject({stdout:"ran:named"});
    const authenticationCount = ssh.authenticationAttempts;
    const second = await client.callTool({
      name: "ssh.run_command",
      arguments: { connectionId, command: "printf second" },
    });
    expect(second.structuredContent).toMatchObject({ stdout: "ran:printf second", stderr: "synthetic-stderr", exitCode: 7 });
    expect(ssh.authenticationAttempts).toBe(authenticationCount);
    expect((second.structuredContent as { timings: Record<string, number> }).timings).toEqual(expect.objectContaining({
      queueWaitMs: expect.any(Number),
      profileReadMs: expect.any(Number),
      connectMs: expect.any(Number),
      commandMs: expect.any(Number),
      totalMs: expect.any(Number),
    }));

    const batch = await client.callTool({
      name: "ssh.run_commands",
      arguments: { connectionId, commands: ["printf first", "printf second"] },
    });
    expect(batch.structuredContent).toMatchObject({ results: [
      { stdout: "ran:printf first", exitCode: 7 },
      { stdout: "ran:printf second", exitCode: 7 },
    ] });
    const parallel = await client.callTool({
      name: "ssh.run_commands_parallel",
      arguments: { connectionId, commands: ["printf parallel-one", "printf parallel-two"] },
    });
    expect(parallel.structuredContent).toMatchObject({ results: [
      { stdout: "ran:printf parallel-one", exitCode: 7 },
      { stdout: "ran:printf parallel-two", exitCode: 7 },
    ] });
    const withStdin = await client.callTool({
      name: "ssh.run_with_stdin",
      arguments: { connectionId, command: "read-stdin", stdin: "printf hello" },
    });
    expect(withStdin.structuredContent).toMatchObject({ stdout: "stdin:printf hello", exitCode: 0 });
    expect(ssh.authenticationAttempts).toBe(authenticationCount);
    await client.callTool({name:"ssh.profile.save",arguments:{
      profile:{label:"Loopback",host:ssh.host,port:ssh.port,username:"tester",authType:"password"},
      secret:{kind:"password",password:"other"}
    }});
    const ambiguous = await client.callTool({name:"ssh.run_commands",arguments:{connectionId:"Loopback",commands:["ambiguous"]}});
    expect(ambiguous.isError).toBe(true);
    expect(JSON.stringify(ambiguous.content)).toContain("重名");
    expect(ssh.commands).not.toContain("ambiguous");
  });
});

test("runs bounded cross-server batches and keeps an individual server failure isolated", async () => {
  let active = 0;
  let maxActive = 0;
  const servers = await Promise.all(Array.from({ length: 5 }, (_, index) => startLocalSshServer({
    execDelayMs: 80,
    rejectExec: index === 2,
    onExecStart() { active++; maxActive = Math.max(maxActive, active); },
    onExecEnd() { active--; },
  })));
  sshServers.push(...servers);
  const directory = await mkdtemp(join(tmpdir(), "codex-ssh-multi-tools-"));
  directories.push(directory);
  await withClient(directory, async client => {
    const targets: Array<{ connectionId: string; commands: string[] }> = [];
    for (let index = 0; index < servers.length; index++) {
      const ssh = servers[index]!;
      const saved = await client.callTool({
        name: "ssh.profile.save",
        arguments: {
          profile: { label: `Host ${index}`, host: ssh.host, port: ssh.port, username: "tester", authType: "password" },
          secret: { kind: "password", password: "fake-password" },
        },
      });
      const connectionId = (saved.structuredContent as { connectionId: string }).connectionId;
      const blocked = await client.callTool({ name: "ssh.run_command", arguments: { connectionId, command: "fingerprint-check" } });
      expect(blocked.structuredContent).toMatchObject({ fingerprint: ssh.fingerprint });
      await client.callTool({ name: "ssh.host_key.accept", arguments: { connectionId, fingerprint: ssh.fingerprint } });
      targets.push({ connectionId, commands: [`printf host-${index}`] });
    }

    const result = await client.callTool({ name: "ssh.run_commands_across_connections", arguments: { targets } });
    const structured = result.structuredContent as { targets: Array<{ error?: string; results?: Array<{ stdout: string }> }> };
    expect(structured.targets).toHaveLength(5);
    expect(structured.targets[0]?.results?.[0]?.stdout).toBe("ran:printf host-0");
    expect(structured.targets[2]?.error).toContain("远端命令启动失败");
    expect(structured.targets[4]?.results?.[0]?.stdout).toBe("ran:printf host-4");
    expect(maxActive).toBeGreaterThan(1);
    expect(maxActive).toBeLessThanOrEqual(4);

    const pendingServer = await startLocalSshServer();
    sshServers.push(pendingServer);
    const pendingSaved = await client.callTool({
      name: "ssh.profile.save",
      arguments: {
        profile: { label: "Pending host key", host: pendingServer.host, port: pendingServer.port, username: "tester", authType: "password" },
        secret: { kind: "password", password: "fake-password" },
      },
    });
    const pendingId = (pendingSaved.structuredContent as { connectionId: string }).connectionId;
    const hostKeyResult = await client.callTool({
      name: "ssh.run_commands_across_connections",
      arguments: {
        targets: [
          { connectionId: targets[0]!.connectionId, commands: ["printf trusted"] },
          { connectionId: pendingId, commands: ["printf must-not-run"] },
        ],
      },
    });
    const hostKeyTargets = (hostKeyResult.structuredContent as { targets: Array<Record<string, unknown>> }).targets;
    expect(hostKeyTargets[1]).toMatchObject({
      code: "HOST_KEY_CONFIRMATION_REQUIRED",
      fingerprint: pendingServer.fingerprint,
      state: "unknown",
    });
    expect(pendingServer.commands).toEqual([]);
  });
});

async function withClient(directory: string, run: (client: Client) => Promise<void>) {
  const server = createServer({
    profilePath: join(directory, "profiles.json"),
    hostKeyPath: join(directory, "host-keys.json"),
    vault: testVault,
  } as never);
  const client = new Client({ name: "ssh-tools-test", version: "1.0.0" });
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

const testVault = {
  async protect(value: unknown) { return Buffer.from(JSON.stringify(value)).toString("base64"); },
  async unprotect(value: string) { return JSON.parse(Buffer.from(value, "base64").toString("utf8")); },
};
