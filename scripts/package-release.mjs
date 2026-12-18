import { access, copyFile, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputArgument = process.argv[2];
const uploadArgument = process.argv[3];

if (!outputArgument || !uploadArgument) {
  throw new Error("Pass new marketplace and plugin-upload output directories outside the source repository.");
}

const outputRoot = resolve(outputArgument);
const uploadRoot = resolve(uploadArgument);

function isWithin(parent, candidate) {
  const relativePath = relative(parent, candidate);
  return relativePath === "" || (
    relativePath !== ".." && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath)
  );
}

for (const outputPath of [outputRoot, uploadRoot]) {
  if (isWithin(repositoryRoot, outputPath)) {
    throw new Error("Release packages must be created outside the source repository.");
  }
}
if (isWithin(outputRoot, uploadRoot) || isWithin(uploadRoot, outputRoot)) {
  throw new Error("Marketplace and plugin-upload packages must use separate output directories.");
}

const pluginSource = repositoryRoot;
const pluginOutput = resolve(outputRoot, "plugins/ssh-manager");
const uploadPluginOutput = resolve(uploadRoot, "ssh-manager");
const marketplaceSource = resolve(repositoryRoot, ".agents/plugins/marketplace.json");
const sourcePackage = JSON.parse(await readFile(resolve(pluginSource, "package.json"), "utf8"));
const portableManifest = JSON.parse(await readFile(resolve(pluginSource, "plugin.json"), "utf8"));
const codexManifest = JSON.parse(
  await readFile(resolve(pluginSource, ".codex-plugin/plugin.json"), "utf8"),
);
const requestedVersion = process.env.RELEASE_VERSION;

if (sourcePackage.license !== "GPL-3.0-only") {
  throw new Error(`Expected GPL-3.0-only package metadata, received ${sourcePackage.license}.`);
}
if (sourcePackage.version !== portableManifest.version || sourcePackage.version !== codexManifest.version) {
  throw new Error("Plugin manifest versions do not match the package version.");
}
if (requestedVersion && sourcePackage.version !== requestedVersion) {
  throw new Error(`Build workspace has version ${sourcePackage.version}, expected ${requestedVersion}.`);
}

for (const generatedPath of ["dist/server/index.js", "dist/ui/app.js", "runtime/dist/server/index.js", "runtime/LICENSE"]) {
  await access(resolve(pluginSource, generatedPath));
}

await mkdir(outputRoot);
await mkdir(uploadRoot);
await mkdir(resolve(outputRoot, ".agents/plugins"), { recursive: true });
await mkdir(pluginOutput, { recursive: true });
await mkdir(resolve(outputRoot, "docs"), { recursive: true });

const guide = await readFile(resolve(repositoryRoot, "docs/user-guide.md"), "utf8");
const repository = process.env.GITHUB_REPOSITORY;
if (repository && !/^[\w.-]+\/[\w.-]+$/.test(repository)) {
  throw new Error("GITHUB_REPOSITORY must be an owner/repository identifier.");
}
const userGuide = repository ? guide.replaceAll("OWNER/REPO", repository) : guide;
await writeFile(resolve(outputRoot, "README.md"), userGuide, "utf8");
await writeFile(resolve(pluginOutput, "README.md"), userGuide, "utf8");
await copyFile(resolve(repositoryRoot, "LICENSE"), resolve(outputRoot, "LICENSE"));
await copyFile(resolve(repositoryRoot, "LICENSE"), resolve(pluginOutput, "LICENSE"));

const marketplace = JSON.parse(await readFile(marketplaceSource, "utf8"));
for (const entry of marketplace.plugins ?? []) {
  if (entry.source?.source === "local") entry.source.path = "./plugins/ssh-manager";
}
await writeFile(
  resolve(outputRoot, ".agents/plugins/marketplace.json"),
  `${JSON.stringify(marketplace, null, 2)}\n`,
  "utf8",
);
await writeFile(resolve(outputRoot, "docs/user-guide.md"), userGuide, "utf8");

for (const file of ["plugin.json", ".mcp.json", "mcp.json", "package.json", "launch-mcp.ps1"]) {
  await copyFile(resolve(pluginSource, file), resolve(pluginOutput, file));
}

for (const directory of [".codex-plugin", "assets", "skills", "dist", "runtime"]) {
  await cp(resolve(pluginSource, directory), resolve(pluginOutput, directory), {
    recursive: true,
    // Runtime execution needs neither TypeScript declarations nor source maps.
    // Keep executable files and license notices, and stay below ZIP upload limits.
    filter: directory === "runtime"
      ? (entry) => !entry.endsWith(".map") && !/\.d\.[cm]?ts$/.test(entry)
      : undefined,
  });
}
await cp(pluginOutput, uploadPluginOutput, { recursive: true });

// Ship the matching project source and build instructions with every distribution.
// Use an explicit list so local credentials and generated dependency trees stay out.
const sourceOutput = resolve(outputRoot, "source");
await mkdir(sourceOutput, { recursive: true });
for (const file of [
  "LICENSE", "README.md", "CONTRIBUTING.md", "SECURITY.md", ".editorconfig", ".gitattributes", ".gitignore",
  "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.base.json", "playwright.config.ts",
  "plugin.json", ".mcp.json", "mcp.json", "launch-mcp.ps1", "vite.config.ts",
]) {
  await copyFile(resolve(repositoryRoot, file), resolve(sourceOutput, file));
}
for (const directory of [".agents", ".codex-plugin", ".github", "assets", "docs", "releases", "scripts", "skills", "src", "tests"]) {
  await cp(resolve(repositoryRoot, directory), resolve(sourceOutput, directory), { recursive: true });
}
await cp(sourceOutput, resolve(uploadPluginOutput, "source"), { recursive: true });
const sourceNotice = [
  "# 对应源码", "",
  `本包为 Codex SSH ${sourcePackage.version}，按 GPL-3.0-only 发布。`, "",
  "对应项目源码、测试、锁文件及构建脚本在 [source/](source/) 中，构建说明见 [source/docs/development.md](source/docs/development.md)。",
  "插件运行依赖及其许可文件随包提供。", "",
].join("\n");
await writeFile(resolve(outputRoot, "SOURCE.md"), sourceNotice, "utf8");
await writeFile(resolve(uploadPluginOutput, "SOURCE.md"), sourceNotice, "utf8");

console.log(`Prepared GPL-3.0-only marketplace ${sourcePackage.version} at ${outputRoot}`);
console.log(`Prepared single-root Codex plugin ZIP contents at ${uploadPluginOutput}`);
