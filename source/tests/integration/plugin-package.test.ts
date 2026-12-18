import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const pluginRoot = fileURLToPath(new URL("../..", import.meta.url));

test("project and packaged runtime carry GPL-3.0-only metadata and license text", async () => {
  const repositoryRoot = pluginRoot;
  for (const root of [repositoryRoot, pluginRoot, resolve(pluginRoot, "runtime")]) {
    const manifest = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
    expect(manifest.license).toBe("GPL-3.0-only");
  }
  const license = await readFile(resolve(repositoryRoot, "LICENSE"), "utf8");
  expect(license).toContain("GNU GENERAL PUBLIC LICENSE");
  expect(license).toContain("Version 3, 29 June 2007");
  expect(await readFile(resolve(pluginRoot, "runtime/LICENSE"), "utf8")).toBe(license);
  expect(await readFile(resolve(pluginRoot, "runtime/README.md"), "utf8"))
    .toBe(await readFile(resolve(repositoryRoot, "README.md"), "utf8"));
});

test("repository-root marketplace resolves the SSH manager source", async () => {
  const repositoryRoot = pluginRoot;
  const marketplace = JSON.parse(
    await readFile(resolve(repositoryRoot, ".agents/plugins/marketplace.json"), "utf8"),
  );
  const [entry] = marketplace.plugins;
  expect(marketplace.name).toBe("codex-ssh-local");
  expect(entry.name).toBe("ssh-manager");
  expect(resolve(repositoryRoot, entry.source.path)).toBe(resolve(pluginRoot));
});

test("plugin manifests identify the SSH manager", async () => {
  const marketplace = JSON.parse(
    await readFile(resolve(pluginRoot, ".agents/plugins/marketplace.json"), "utf8"),
  );
  const [entry] = marketplace.plugins;
  const pluginManifest = JSON.parse(await readFile(resolve(pluginRoot, "plugin.json"), "utf8"));
  const codexManifest = JSON.parse(
    await readFile(resolve(pluginRoot, ".codex-plugin/plugin.json"), "utf8"),
  );

  expect(marketplace.name).toBe("codex-ssh-local");
  expect(marketplace.interface.displayName).toBe("SSH 管理器");
  expect(marketplace.plugins).toHaveLength(1);
  expect(entry.name).toBe("ssh-manager");
  expect(entry.source).toEqual({ source: "local", path: "." });
  expect(resolve(pluginRoot, entry.source.path)).toBe(resolve(pluginRoot));
  expect(entry.policy).toEqual({ installation: "AVAILABLE", authentication: "ON_INSTALL" });
  expect(entry.category).toBe("Developer Tools");
  expect(pluginManifest.name).toBe("ssh-manager");
  expect(codexManifest.name).toBe("ssh-manager");
  expect(entry.name).toBe(pluginManifest.name);
  expect(entry.name).toBe(codexManifest.name);
});

test("ships ssh2 and a discoverable skill without the legacy terminal engine", async () => {
  const manifest = JSON.parse(await readFile(resolve(pluginRoot, ".codex-plugin/plugin.json"), "utf8"));
  await access(resolve(pluginRoot, "runtime/node_modules/ssh2/package.json"));
  await expect(access(resolve(pluginRoot, "runtime/node_modules/node-pty"))).rejects.toMatchObject({code:"ENOENT"});
  await expect(access(resolve(pluginRoot, "runtime/dist/server/ssh/open-ssh.js"))).rejects.toMatchObject({code:"ENOENT"});
  await access(resolve(pluginRoot,manifest.skills,"ssh-manager/SKILL.md"));
});
