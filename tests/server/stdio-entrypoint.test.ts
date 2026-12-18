import { cp, link, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { delimiter, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, test } from "vitest";

const source = fileURLToPath(new URL("../../", import.meta.url));

test("Codex configuration resolves a compatible Codex-managed Node.js runtime", async () => {
  const configFile = JSON.parse(await readFile(new URL("../../.mcp.json", import.meta.url), "utf8"));
  const config = configFile.mcpServers["ssh-manager"];
  expect(config.command.toLowerCase()).toBe("powershell.exe");
  expect(config.args.at(-2)).toBe("-File");
  expect(config.args.at(-1)).toBe("launch-mcp.ps1");

  const fixture = await mkdtemp(resolve(tmpdir(), "codex-ssh runtime "));
  const managedNodePath = resolve(fixture, "OpenAI/Codex/runtimes/cua_node/test-version/bin/node.exe");
  try {
    await mkdir(dirname(managedNodePath), { recursive: true });
    await link(process.execPath, managedNodePath).catch(() => cp(process.execPath, managedNodePath));
    const probe = spawnSync(config.command, [...config.args, "-ResolveOnly"], {
      cwd: resolve(source, config.cwd ?? "."),
      env: { ...process.env, LOCALAPPDATA: fixture, USERPROFILE: fixture, NODE_REPL_NODE_PATH: "" },
      encoding: "utf8",
      timeout: 5000,
    });
    expect(probe.status, probe.stderr).toBe(0);
    const resolvedNodePath = await realpath(probe.stdout.trim());
    const expectedNodePath = await realpath(managedNodePath);
    expect(resolvedNodePath.toLowerCase()).toBe(expectedNodePath.toLowerCase());

    const version = spawnSync(probe.stdout.trim(), ["-p", "process.versions.node"], { encoding: "utf8" });
    expect(version.status, version.stderr).toBe(0);
    expect(version.stdout.trim()).toBe(process.versions.node);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("launcher falls back to a user-installed Node.js when Codex has no runtime", async () => {
  const configFile = JSON.parse(await readFile(new URL("../../.mcp.json", import.meta.url), "utf8"));
  const config = configFile.mcpServers["ssh-manager"];
  const emptyProfile = resolve(tmpdir(), `codex-ssh-no-runtime-${process.pid}`);
  const pathEntries = [dirname(process.execPath), process.env.PATH].filter(Boolean);
  const env = {
    ...process.env,
    LOCALAPPDATA: emptyProfile,
    USERPROFILE: emptyProfile,
    NODE_REPL_NODE_PATH: "",
    PATH: pathEntries.join(delimiter),
  };
  const probe = spawnSync(config.command, [...config.args, "-ResolveOnly"], {
    cwd: resolve(source, config.cwd ?? "."),
    encoding: "utf8",
    timeout: 5000,
    env,
  });

  expect(probe.status, probe.stderr).toBe(0);
  expect(resolve(probe.stdout.trim()).toLowerCase()).toBe(resolve(process.execPath).toLowerCase());
});

test("MCP Server 2 factory interoperates with the MCP SDK 1 stdio client", async () => {
  const client = new Client({ name: "stdio-compatibility", version: "1.0.0" });
  const serverCode = [
    'import { McpServer } from "@modelcontextprotocol/server";',
    'import { serveStdio } from "@modelcontextprotocol/server/stdio";',
    'serveStdio(() => new McpServer({ name: "minimal", version: "1.0.0" }));',
  ].join("\n");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--input-type=module", "-e", serverCode],
    cwd: source,
    stderr: "pipe",
  });

  try {
    await client.connect(transport, { timeout: 5000 });
    expect(client.getServerVersion()?.name).toBe("minimal");
  } finally {
    await client.close();
    await transport.close();
  }
}, 12000);

test("the built plugin starts over stdio using its Codex MCP configuration", async () => {
  const configFile = JSON.parse(await readFile(new URL("../../.mcp.json", import.meta.url), "utf8"));
  const config = configFile.mcpServers["ssh-manager"];
  expect(typeof config.command).toBe("string");
  expect(Array.isArray(config.args)).toBe(true);
  const resolvedCwd = resolve(source, config.cwd ?? ".");

  const client = new Client({ name: "stdio-plugin-smoke", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: config.command,
    args: config.args,
    env: config.env,
    cwd: resolvedCwd,
    stderr: "pipe",
  });

  try {
    await client.connect(transport, { timeout: 15000 });
    expect(client.getServerVersion()?.name).toBe("codex-ssh-manager");
    const { tools } = await client.listTools({}, { timeout: 15000 });
    expect(tools.map(({ name }) => name).sort()).toEqual([
      "ssh.host_key.accept",
      "ssh.list_connections",
      "ssh.open_manager",
      "ssh.profile.delete",
      "ssh.profile.list",
      "ssh.profile.save",
      "ssh.run_command",
      "ssh.run_commands",
      "ssh.run_commands_across_connections",
      "ssh.run_commands_parallel",
      "ssh.run_with_stdin",
      "ssh.secret.request",
      "ssh.secret.reveal",
      "ssh.session.cancel_connect",
      "ssh.session.close",
      "ssh.session.connect",
      "ssh.session.read",
      "ssh.session.resize",
      "ssh.session.send",
    ]);
    expect(
      await client.callTool(
        { name: "ssh.open_manager", arguments: {} },
        undefined,
        { timeout: 15000 },
      ),
    ).toEqual({ content: [] });
  } finally {
    await client.close();
    await transport.close();
  }
}, 45000);

test("the packaged runtime starts with an external working directory", async () => {
  const pluginRoot = process.env.CODEX_SSH_PLUGIN_ROOT
    ? resolve(process.env.CODEX_SSH_PLUGIN_ROOT)
    : fileURLToPath(new URL("../../", import.meta.url));
  const runtimeSource = resolve(pluginRoot, "runtime");
  const tempRoot = await mkdtemp(resolve(tmpdir(), "codex-ssh-installed-runtime-"));
  const configFile = JSON.parse(await readFile(resolve(pluginRoot, ".mcp.json"), "utf8"));
  const config = configFile.mcpServers["ssh-manager"] as {
    command: string;
    args: string[];
    env?: Record<string, string>;
    cwd?: string;
  };
  const args = config.args.map((argument) =>
    argument === "launch-mcp.ps1" ? resolve(runtimeSource, argument) : argument,
  );

  try {
    const client = new Client({ name: "stdio-installed-plugin-smoke", version: "1.0.0" });
    const transport = new StdioClientTransport({
      command: config.command,
      args,
      env: config.env,
      cwd: tempRoot,
      stderr: "pipe",
    });

    try {
      await client.connect(transport, { timeout: 15000 });
      expect(client.getServerVersion()?.name).toBe("codex-ssh-manager");
      const { tools } = await client.listTools({}, { timeout: 15000 });
      expect(tools.map(({ name }) => name).sort()).toEqual([
        "ssh.host_key.accept",
        "ssh.list_connections",
        "ssh.open_manager",
        "ssh.profile.delete",
        "ssh.profile.list",
        "ssh.profile.save",
        "ssh.run_command",
        "ssh.run_commands",
        "ssh.run_commands_across_connections",
        "ssh.run_commands_parallel",
        "ssh.run_with_stdin",
        "ssh.secret.request",
        "ssh.secret.reveal",
        "ssh.session.cancel_connect",
        "ssh.session.close",
        "ssh.session.connect",
        "ssh.session.read",
        "ssh.session.resize",
        "ssh.session.send",
      ]);
      const manager = tools.find(({ name }) => name === "ssh.open_manager");
      expect(manager?._meta?.["openai/ui"]).toMatchObject({
        entrypoints: [{ type: "global" }],
      });
      const resourceUri = manager?._meta?.ui?.resourceUri;
      expect(resourceUri).toBe("ui://ssh-manager/workspace/v2");
      const { contents: [resource] } = await client.readResource(
        { uri: resourceUri! },
        { timeout: 15000 },
      );
      expect(resource && "text" in resource ? resource.text : "").toMatch(/新增 SSH 连接/);
    } finally {
      await client.close();
      await transport.close();
    }
  } finally {
    await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 60000);
