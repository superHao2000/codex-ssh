import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const defaultRepositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const version = process.argv[2];
const repositoryRoot = resolve(process.argv[3] ?? defaultRepositoryRoot);

if (!version || !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(version)) {
  throw new Error("Pass a version such as 1.0.0 or 1.1.0-beta.1.");
}

for (const path of ["package.json", "plugin.json", ".codex-plugin/plugin.json"]) {
  const fullPath = resolve(repositoryRoot, path);
  const content = await readFile(fullPath, "utf8");
  const manifest = JSON.parse(content);
  if (typeof manifest.version !== "string") {
    throw new Error("Expected a string version field in " + path + ".");
  }
  const matches = [...content.matchAll(/("version"\s*:\s*")[^"]+(")/g)];
  if (matches.length !== 1) {
    throw new Error("Expected exactly one version field in " + path + ", found " + matches.length + ".");
  }
  const updated = content.replace(/("version"\s*:\s*")[^"]+(")/, (_match, before, after) => before + version + after);
  await writeFile(fullPath, updated, "utf8");
}

for (const path of ["src/server/index.ts", "src/app/main.tsx"]) {
  const fullPath = resolve(repositoryRoot, path);
  const source = await readFile(fullPath, "utf8");
  const matches = [...source.matchAll(/\bversion:\s*"[^"]+"/g)];
  if (matches.length !== 1) {
    throw new Error("Expected exactly one version field in " + path + ", found " + matches.length + ".");
  }
  const updated = source.replace(/(\bversion:\s*")[^"]+(")/, (_match, before, after) => before + version + after);
  await writeFile(fullPath, updated, "utf8");
}

console.log(`Applied release version ${version} to ${repositoryRoot}.`);
