import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { HostKeyStore } from "../../src/server/storage/host-key-store.js";

const directories: string[] = [];
afterEach(async () => Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))));

test("requires explicit trust for a new host and detects a changed key", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-ssh-hostkey-"));
  directories.push(directory);
  const store = new HostKeyStore(join(directory, "host-keys.json"));

  await expect(store.inspect("example.test", 22, "SHA256:first")).resolves.toBe("unknown");
  await store.accept("example.test", 22, "SHA256:first");
  await expect(store.inspect("example.test", 22, "SHA256:first")).resolves.toBe("trusted");
  await expect(store.inspect("example.test", 22, "SHA256:changed")).resolves.toBe("changed");
});

test("accepts only an exact fingerprint and replaces it only after explicit confirmation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-ssh-hostkey-"));
  directories.push(directory);
  const store = new HostKeyStore(join(directory, "host-keys.json"));
  await store.accept("example.test", 22, "SHA256:first");

  await expect(store.accept("example.test", 22, "")).rejects.toThrow(/fingerprint/i);
  await store.accept("example.test", 22, "SHA256:replacement");
  await expect(store.inspect("example.test", 22, "SHA256:replacement")).resolves.toBe("trusted");
});
