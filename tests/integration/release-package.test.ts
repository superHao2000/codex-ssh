import { spawnSync } from "node:child_process";
import { access, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, test } from "vitest";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const packageScript = resolve(repositoryRoot, "scripts/package-release.mjs");

test("release packaging refuses to write into the source repository", () => {
  const result = spawnSync(process.execPath, [
    packageScript,
    resolve(repositoryRoot, "release-marketplace"),
    resolve(repositoryRoot, "release-plugin"),
  ], {
    encoding: "utf8",
  });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("outside the source repository");
});

test("release packaging refuses a version different from the prepared release version", async () => {
  const fixture = await mkdtemp(resolve(tmpdir(), "codex-ssh-release-version-mismatch-"));
  try {
    const result = spawnSync(process.execPath, [
      packageScript,
      resolve(fixture, "marketplace"),
      resolve(fixture, "plugin"),
    ], {
      encoding: "utf8",
      env: { ...process.env, RELEASE_VERSION: "99.99.99" },
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("expected 99.99.99");
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
}, 15000);

test("user release ships a marketplace and a single-root upload ZIP package with source and runtime", async () => {
  const fixture = await mkdtemp(resolve(tmpdir(), "codex-ssh-user-release-"));
  const output = resolve(fixture, "marketplace");
  const upload = resolve(fixture, "plugin-upload");
  try {
    const result = spawnSync(process.execPath, [packageScript, output, upload], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_REPOSITORY: "example/codex-ssh" },
      timeout: 90000,
    });
    expect(result.status, result.stderr).toBe(0);
    const guide = await readFile(resolve(output, "README.md"), "utf8");
    expect(guide).toContain("example/codex-ssh --ref plugin-dist");
    expect(guide).not.toContain("OWNER/REPO");
    const marketplace = JSON.parse(await readFile(resolve(output, ".agents/plugins/marketplace.json"), "utf8"));
    const plugin = resolve(output, marketplace.plugins[0].source.path);
    expect(plugin).toBe(resolve(output, "plugins/ssh-manager"));
    const sourcePackage = JSON.parse(await readFile(resolve(output, "source/package.json"), "utf8"));
    const packageManifest = JSON.parse(await readFile(resolve(plugin, "package.json"), "utf8"));
    const portableManifest = JSON.parse(await readFile(resolve(plugin, "plugin.json"), "utf8"));
    const codexManifest = JSON.parse(await readFile(resolve(plugin, ".codex-plugin/plugin.json"), "utf8"));
    const runtimePackage = JSON.parse(await readFile(resolve(plugin, "runtime/package.json"), "utf8"));
    expect(packageManifest.version).toBe(sourcePackage.version);
    expect(portableManifest.version).toBe(sourcePackage.version);
    expect(codexManifest.version).toBe(sourcePackage.version);
    expect(runtimePackage.version).toBe(sourcePackage.version);
    expect(await readFile(resolve(plugin, "runtime/dist/server/index.js"), "utf8"))
      .toContain(sourcePackage.version);
    expect(await readFile(resolve(plugin, "runtime/dist/ui/app.js"), "utf8"))
      .toContain(sourcePackage.version);
    expect(await readFile(resolve(output, "SOURCE.md"), "utf8"))
      .toContain("Codex SSH " + sourcePackage.version);
    for (const path of [
      ".codex-plugin/plugin.json", ".mcp.json", "mcp.json", "skills/ssh-manager/SKILL.md",
      "runtime/node_modules/ssh2/package.json", "runtime/dist/ui/app.js",
    ]) await access(resolve(plugin, path));
    expect(await readFile(resolve(output, "LICENSE"), "utf8"))
      .toBe(await readFile(resolve(repositoryRoot, "LICENSE"), "utf8"));
    const releaseNotePaths = (await readdir(resolve(repositoryRoot, "releases")))
      .map((name) => `releases/${name}`);
    for (const path of [
      "pnpm-lock.yaml", "scripts/package-release.mjs", "docs/releasing.md",
      ...releaseNotePaths,
      "src/server/index.ts", "tests/integration/release-package.test.ts",
      "scripts/build-runtime.mjs",
    ]) {
      expect(await readFile(resolve(output, "source", path), "utf8"))
        .toBe(await readFile(resolve(repositoryRoot, path), "utf8"));
    }
    expect(await readFile(resolve(output, "SOURCE.md"), "utf8")).toContain("source/");
    expect(await readdir(resolve(output, "source")))
      .not.toEqual(expect.arrayContaining(["node_modules"]));
    for (const path of ["node_modules", ".env", ".git", "runtime", "dist"]) {
      await expect(access(resolve(output, "source", path))).rejects.toMatchObject({ code: "ENOENT" });
    }

    expect(await readdir(upload)).toEqual(["ssh-manager"]);
    const uploadPlugin = resolve(upload, "ssh-manager");
    const uploadManifest = JSON.parse(await readFile(resolve(uploadPlugin, ".codex-plugin/plugin.json"), "utf8"));
    const uploadRuntimeManifest = JSON.parse(await readFile(resolve(uploadPlugin, "runtime/package.json"), "utf8"));
    expect(uploadManifest.version).toBe(sourcePackage.version);
    expect(uploadRuntimeManifest.version).toBe(sourcePackage.version);
    const uploadEntries = await readdir(upload, { recursive: true, withFileTypes: true });
    expect(uploadEntries.filter((entry) => entry.isFile()).length).toBeLessThanOrEqual(5000);
    const dependencyEntries = await readdir(resolve(uploadPlugin, "runtime/node_modules"), { recursive: true });
    expect(dependencyEntries.some((entry) => entry.endsWith(".map") || /\.d\.[cm]?ts$/.test(entry))).toBe(false);
    for (const path of [
      ".codex-plugin/plugin.json", ".mcp.json", "mcp.json", "skills/ssh-manager/SKILL.md",
      "runtime/node_modules/ssh2/package.json", "runtime/dist/ui/app.js", "LICENSE", "SOURCE.md",
      "source/pnpm-lock.yaml", "source/src/server/index.ts",
    ]) await access(resolve(uploadPlugin, path));
    expect(await readFile(resolve(uploadPlugin, "LICENSE"), "utf8"))
      .toBe(await readFile(resolve(repositoryRoot, "LICENSE"), "utf8"));
    expect(await readdir(resolve(uploadPlugin, "source")))
      .not.toEqual(expect.arrayContaining(["node_modules", ".git"]));
    await expect(access(resolve(uploadPlugin, ".agents/plugins/marketplace.json")))
      .rejects.toMatchObject({ code: "ENOENT" });

    for (const installRoot of [plugin, uploadPlugin]) {
      const config = JSON.parse(await readFile(resolve(installRoot, ".mcp.json"), "utf8")).mcpServers["ssh-manager"];
      const client = new Client({ name: "user-release-check", version: "1.0.0" });
      const transport = new StdioClientTransport({
        ...config,
        cwd: resolve(installRoot, config.cwd),
        env: { ...process.env, ...config.env, NODE_REPL_NODE_PATH: process.execPath, LOCALAPPDATA: fixture },
        stderr: "pipe",
      });
      try {
        await client.connect(transport, { timeout: 8000 });
        expect(client.getServerVersion()?.name).toBe("codex-ssh-manager");
        const { tools } = await client.listTools();
        expect(tools.map(({ name }) => name)).toContain("ssh.run_commands");
        const { contents } = await client.readResource({ uri: "ui://ssh-manager/workspace/v2" });
        expect(contents[0] && "text" in contents[0] ? contents[0].text : "").toContain("新增 SSH 连接");
      } finally {
        await client.close();
        await transport.close();
      }
    }
  } finally {
    await rm(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 120000);
