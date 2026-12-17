import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const validator = resolve(repositoryRoot, "scripts/validate-release-note.mjs");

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

test("the release workflow is driven by note files and creates the tag itself", async () => {
  const workflow = await readFile(resolve(repositoryRoot, ".github/workflows/publish-plugin.yml"), "utf8");
  expect(workflow).toContain('"releases/*.md"');
  expect(workflow).toContain('git tag -a "$RELEASE_TAG" "$GITHUB_SHA" --cleanup=verbatim -F "$RELEASE_NOTE"');
  expect(workflow).toContain("body_path: ${{ needs.prepare.outputs.note_path }}");
  expect(workflow).not.toContain('tags:\n      - "v*"');
});
