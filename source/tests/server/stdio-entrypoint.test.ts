import { cp, link, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { delimiter, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, test } from "vitest";

const source = fileURLToPath(new URL("../../", import.meta.url));

function launchEnvironment(configEnvironment?: Record<string, string>): Record<string, string> {
  return {
    ...configEnvironment,
    // Keep the smoke tests on the Node runtime installed by setup-node. Hosted
    // runners can expose unrelated Node runtimes earlier in their environment.
    NODE_REPL_NODE_PATH: process.execPath,
  };
}

function captureServerStderr(transport: StdioClientTransport): () => string {
  let output = "";
  transport.stderr?.setEncoding("utf8");
  transport.stderr?.on("data", (chunk) => { output += chunk; });
  return () => output.trim();
}

async function connectWithDiagnostics(
  client: Client,
  transport: StdioClientTransport,
  stderr: () => string,
): Promise<void> {
  await requestWithDiagnostics("initialize", () => client.connect(transport, { timeout: 15000 }), stderr);
}

async function requestWithDiagnostics<T>(
  requestName: string,
  request: () => Promise<T>,
  stderr: () => string,
): Promise<T> {
  try {
    return await request();
  } catch (error) {
    const output = stderr();
    throw new Error([
      `${requestName} failed: ${String(error)}`,
      output && `MCP server stderr:\n${output}`,
    ].filter(Boolean).join("\n"));
  }
}

async function closeWindowsProcessTree(
  transport: StdioClientTransport,
  closeClient: () => Promise<void>,
): Promise<void> {
  const processId = transport.pid;
  await closeClient();
  await transport.close();

  // StdioClientTransport can stop the PowerShell launcher while its native
  // Node child is still exiting. Kill the complete tree before removing a
  // temporary packaged runtime, which Windows may otherwise keep locked.
  if (process.platform === "win32" && processId) {
    spawnSync("taskkill.exe", ["/PID", String(processId), "/T", "/F"], {
      stdio: "ignore",
      timeout: 10000,
      windowsHide: true,
    });
  }
}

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

test("the built plugin server starts over stdio from its runtime directory", async () => {
  const configFile = JSON.parse(await readFile(new URL("../../.mcp.json", import.meta.url), "utf8"));
  const config = configFile.mcpServers["ssh-manager"];
  expect(typeof config.command).toBe("string");
  expect(Array.isArray(config.args)).toBe(true);
  const resolvedCwd = resolve(source, config.cwd ?? ".");
  const client = new Client({ name: "stdio-plugin-smoke", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve(resolvedCwd, "dist/server/index.js")],
    env: launchEnvironment(),
    cwd: resolvedCwd,
    stderr: "pipe",
  });
  const serverStderr = captureServerStderr(transport);

  try {
    await connectWithDiagnostics(client, transport, serverStderr);
    expect(client.getServerVersion()?.name).toBe("codex-ssh-manager");
    const { tools } = await requestWithDiagnostics(
      "tools/list",
      () => client.listTools({}, { timeout: 15000 }),
      serverStderr,
    );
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
      await requestWithDiagnostics(
        "tools/call ssh.open_manager",
        () => client.callTool(
          { name: "ssh.open_manager", arguments: {} },
          undefined,
          { timeout: 15000 },
        ),
        serverStderr,
      ),
    ).toEqual({ content: [] });
  } finally {
    await closeWindowsProcessTree(transport, () => client.close());
  }
}, 90000);

test("the packaged runtime starts with an external working directory", async () => {
  const pluginRoot = process.env.CODEX_SSH_PLUGIN_ROOT
    ? resolve(process.env.CODEX_SSH_PLUGIN_ROOT)
    : fileURLToPath(new URL("../../", import.meta.url));
  const runtimeSource = resolve(pluginRoot, "runtime");
  const tempRoot = await mkdtemp(resolve(tmpdir(), "codex-ssh-installed-runtime-"));
  try {
    const client = new Client({ name: "stdio-installed-plugin-smoke", version: "1.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [resolve(runtimeSource, "dist/server/index.js")],
      env: launchEnvironment(),
      cwd: tempRoot,
      stderr: "pipe",
    });
    const serverStderr = captureServerStderr(transport);

    try {
      await connectWithDiagnostics(client, transport, serverStderr);
      expect(client.getServerVersion()?.name).toBe("codex-ssh-manager");
      const { tools } = await requestWithDiagnostics(
        "tools/list",
        () => client.listTools({}, { timeout: 15000 }),
        serverStderr,
      );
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
      const { contents: [resource] } = await requestWithDiagnostics(
        "resources/read",
        () => client.readResource(
          { uri: resourceUri! },
          { timeout: 15000 },
        ),
        serverStderr,
      );
      expect(resource && "text" in resource ? resource.text : "").toMatch(/新增 SSH 连接/);
    } finally {
      await closeWindowsProcessTree(transport, () => client.close());
    }
  } finally {
    await rm(tempRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
}, 90000);
