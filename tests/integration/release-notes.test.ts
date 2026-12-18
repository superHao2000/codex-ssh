import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { copyFile, mkdtemp, mkdir, readFile as readText, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const validator = resolve(repositoryRoot, "scripts/validate-release-note.mjs");
const applyVersion = resolve(repositoryRoot, "scripts/apply-release-version.mjs");

test("release note metadata supplies the version used by the publishing workflow", () => {
  const result = spawnSync(process.execPath, [validator, "releases/v0.2.2.md"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    notePath: "releases/v0.2.2.md",
    tag: "v0.2.2",
    version: "0.2.2",
    prerelease: "false",
  });
});

test.each([
  "README.md",
  "releases/notes.md",
  "releases/v0.2.md",
  "releases/v0.2.1.txt",
])("release note validator rejects %s", (path) => {
  const result = spawnSync(process.execPath, [validator, path], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  expect(result.status).not.toBe(0);
});

test("a release note selects a new version even when the checked-in manifests still show the old one", async () => {
  const fixture = await mkdtemp(resolve(tmpdir(), "codex-ssh-release-note-"));
  try {
    await mkdir(resolve(fixture, "releases"));
    await writeFile(resolve(fixture, "releases/v1.0.0.md"), "# Codex SSH v1.0.0\n\nRelease summary.\n", "utf8");
    await writeFile(resolve(fixture, "package.json"), '{"version":"0.2.2"}\n', "utf8");
    const result = spawnSync(process.execPath, [validator, "releases/v1.0.0.md", fixture], {
      cwd: repositoryRoot,
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      notePath: "releases/v1.0.0.md",
      tag: "v1.0.0",
      version: "1.0.0",
      prerelease: "false",
    });
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("release version injection updates manifests and both compiled MCP identity sources", async () => {
  const fixture = await mkdtemp(resolve(tmpdir(), "codex-ssh-release-version-"));
  try {
    await mkdir(resolve(fixture, ".codex-plugin"), { recursive: true });
    await mkdir(resolve(fixture, "src/server"), { recursive: true });
    await mkdir(resolve(fixture, "src/app"), { recursive: true });
    for (const path of ["package.json", "plugin.json", ".codex-plugin/plugin.json", "src/server/index.ts", "src/app/main.tsx"]) {
      await copyFile(resolve(repositoryRoot, path), resolve(fixture, path));
    }
    const originalContents = new Map();
    for (const path of ["package.json", "plugin.json", ".codex-plugin/plugin.json", "src/server/index.ts", "src/app/main.tsx"]) {
      originalContents.set(path, await readText(resolve(fixture, path), "utf8"));
    }
    const result = spawnSync(process.execPath, [applyVersion, "1.0.0", fixture], {
      cwd: repositoryRoot,
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    for (const path of ["package.json", "plugin.json", ".codex-plugin/plugin.json", "src/server/index.ts", "src/app/main.tsx"]) {
      const content = await readText(resolve(fixture, path), "utf8");
      expect(content).toBe(originalContents.get(path).replace("0.2.2", "1.0.0"));
    }
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("the release workflow is driven by note files and creates the tag itself", async () => {
  const workflow = await readFile(resolve(repositoryRoot, ".github/workflows/publish-plugin.yml"), "utf8");
  expect(workflow).toContain('"releases/*.md"');
  expect(workflow).toContain('git tag -a "$RELEASE_TAG" HEAD --cleanup=verbatim -F "$RELEASE_NOTE"');
  expect(workflow).toContain('git commit -m "chore: set release version $RELEASE_TAG"');
  expect(workflow).toContain('node scripts/apply-release-version.mjs "$RELEASE_VERSION"');
  expect(workflow).toContain("release_version:");
  expect(workflow).toContain("inputs.release_version");
  expect(workflow).toContain("github.event_name == 'push'");
  expect(workflow).toContain("node-version: 24");
  expect(workflow).toContain("body_path: ${{ needs.prepare.outputs.note_path }}");
  expect(workflow).not.toContain('tags:\n      - "v*"');
});
