import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const defaultRepositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const inputPath = process.argv[2];
const repositoryRoot = resolve(process.argv[3] ?? defaultRepositoryRoot);

if (!inputPath) {
  throw new Error("Pass a release note path such as releases/v1.0.0.md.");
}

const notePath = resolve(repositoryRoot, inputPath);
const relativePath = relative(repositoryRoot, notePath).split(sep).join("/");
if (isAbsolute(relativePath) || relativePath.startsWith("../")) {
  throw new Error("Release note must be inside the repository.");
}

const match = /^releases\/(v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)\.md$/.exec(relativePath);
if (!match) {
  throw new Error("Release note must use the path releases/vMAJOR.MINOR.PATCH[-PRERELEASE].md.");
}

const note = await readFile(notePath, "utf8");
if (!note.trim()) {
  throw new Error(`Release note is empty: ${relativePath}`);
}

const tag = match[1];
const version = tag.slice(1);
const title = note.split(/\r?\n/).find((line) => line.trim())?.trim();
if (!title?.startsWith("# ") || title.split(/\s+/).at(-1) !== tag) {
  throw new Error(`Release note title must end with ${tag}.`);
}

process.stdout.write(JSON.stringify({
  notePath: relativePath,
  tag,
  version,
  prerelease: tag.includes("-") ? "true" : "false",
}));
