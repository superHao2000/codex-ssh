import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const inputPath = process.argv[2];

if (!inputPath) {
  throw new Error("Pass a release note path such as releases/v0.2.2.md.");
}

const notePath = resolve(repositoryRoot, inputPath);
const relativePath = relative(repositoryRoot, notePath).split(sep).join("/");
if (isAbsolute(relativePath) || relativePath.startsWith("../")) {
  throw new Error("Release note must be inside the repository.");
}

const match = /^releases\/(v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.md$/.exec(relativePath);
if (!match) {
  throw new Error("Release note must use the path releases/vMAJOR.MINOR.PATCH[-PRERELEASE].md.");
}

const note = await readFile(notePath, "utf8");
if (!note.trim()) {
  throw new Error(`Release note is empty: ${relativePath}`);
}

const tag = match[1];
const version = tag.slice(1);
const manifestPaths = [
  "package.json",
  "plugin.json",
  ".codex-plugin/plugin.json",
];
for (const manifestPath of manifestPaths) {
  const manifest = JSON.parse(await readFile(resolve(repositoryRoot, manifestPath), "utf8"));
  if (manifest.version !== version) {
    throw new Error(`${manifestPath} has version ${manifest.version}, expected ${version}.`);
  }
}

process.stdout.write(JSON.stringify({
  notePath: relativePath,
  tag,
  version,
  prerelease: tag.includes("-") ? "true" : "false",
}));
