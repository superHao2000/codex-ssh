import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";

async function readJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(new URL(path, import.meta.url), "utf8")) as Record<
    string,
    unknown
  >;
}

const [portablePlugin, codexPlugin, portableMcp, codexMcp, packageManifest] =
  await Promise.all([
    readJson("../plugin.json"),
    readJson("../.codex-plugin/plugin.json"),
    readJson("../mcp.json"),
    readJson("../.mcp.json"),
    readJson("../package.json"),
  ]);

assert.equal(portablePlugin.name, "ssh-manager");
assert.equal(codexPlugin.name, portablePlugin.name);
assert.equal(codexPlugin.version, portablePlugin.version);
assert.equal(packageManifest.name, "@codex-ssh/ssh-manager");
assert.equal(packageManifest.version, portablePlugin.version);
assert.equal(packageManifest.license, "GPL-3.0-only");
const workspaceManifest = await readJson("../package.json");
const runtimeManifest = await readJson("../runtime/package.json");
assert.equal(workspaceManifest.license, packageManifest.license);
assert.equal(runtimeManifest.license, packageManifest.license);
const license = await readFile(new URL("../LICENSE", import.meta.url), "utf8");
assert.match(license, /GNU GENERAL PUBLIC LICENSE/);
assert.match(license, /Version 3, 29 June 2007/);
assert.equal(await readFile(new URL("../runtime/LICENSE", import.meta.url), "utf8"), license);
assert.equal(
  await readFile(new URL("../runtime/README.md", import.meta.url), "utf8"),
  await readFile(new URL("../README.md", import.meta.url), "utf8"),
);
assert.equal(codexPlugin.mcpServers, "./.mcp.json");

const portableServers = portableMcp.mcpServers as Record<string, Record<string, unknown>>;
const codexServers = codexMcp.mcpServers as Record<string, Record<string, unknown>>;
assert.deepEqual(Object.keys(portableServers), Object.keys(codexServers));
assert.deepEqual(Object.keys(portableServers), ["ssh-manager"]);

for (const name of Object.keys(portableServers)) {
  assert.equal(portableServers[name]?.type, "stdio");
  assert.equal(codexServers[name]?.type, "stdio");
  assert.equal(portableServers[name]?.command, "powershell.exe");
  assert.equal(codexServers[name]?.command, "powershell.exe");
  assert.deepEqual(portableServers[name]?.args, [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
    "${PLUGIN_ROOT}/runtime/launch-mcp.ps1",
  ]);
  assert.equal(portableServers[name]?.cwd, "${PLUGIN_ROOT}");
  assert.deepEqual(codexServers[name]?.args, [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
    "launch-mcp.ps1",
  ]);
  assert.equal(codexServers[name]?.cwd, "runtime");
}

await access(new URL("../launch-mcp.ps1", import.meta.url));
await access(new URL("../runtime/dist/server/index.js", import.meta.url));
await access(new URL("../runtime/launch-mcp.ps1", import.meta.url));
await access(new URL("../runtime/dist/ui/app.js", import.meta.url));
await access(new URL("../runtime/assets/ssh-icon.svg", import.meta.url));
await access(new URL("../runtime/node_modules/@modelcontextprotocol/server/package.json", import.meta.url));
await access(new URL("../runtime/node_modules/@openai/mcp-extensions/package.json", import.meta.url));
await access(new URL("../runtime/node_modules/ssh2/package.json", import.meta.url));
await access(new URL("../runtime/node_modules/@primno/dpapi/package.json", import.meta.url));
assert.equal(codexPlugin.skills, "./skills/");
await access(new URL("../skills/ssh-manager/SKILL.md", import.meta.url));
for (const obsolete of ["node_modules/node-pty", "dist/server/ssh/open-ssh.js", "dist/server/ssh/terminal-output.js"]) {
  await assert.rejects(access(new URL("../runtime/" + obsolete, import.meta.url)), {code: "ENOENT"});
}
console.log("SSH 插件、GPL-3.0 许可证、技能、ssh2 运行时及界面校验通过。");
