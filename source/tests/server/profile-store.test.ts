import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { ProfileStore } from "../../src/server/storage/profile-store.js";
import type { ConnectionSecret } from "../../src/shared/schemas.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

test("stores only protected credentials while listing safe connection metadata", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-ssh-profile-"));
  temporaryDirectories.push(directory);
  const filePath = join(directory, "profiles.json");
  const store = new ProfileStore(filePath, testVault);

  const saved = await store.save(profile, { kind: "password", password: "synthetic-password" });

  expect(saved).toMatchObject({ label: "Test server", host: "127.0.0.1", authType: "password" });
  expect(JSON.stringify(await store.list())).not.toContain("synthetic-password");
  expect(await readFile(filePath, "utf8")).not.toContain("synthetic-password");
  await expect(store.getForSsh(saved.id)).resolves.toMatchObject({
    profile: { id: saved.id },
    secret: { kind: "password", password: "synthetic-password" },
  });
});

test("updates profile metadata without replacing its saved credential", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-ssh-profile-"));
  temporaryDirectories.push(directory);
  const store = new ProfileStore(join(directory, "profiles.json"), testVault);
  const saved = await store.save(profile, { kind: "password", password: "synthetic-password" });

  await store.save({ ...profile, id: saved.id, label: "Renamed server" });

  await expect(store.getForSsh(saved.id)).resolves.toMatchObject({
    profile: { label: "Renamed server" },
    secret: { kind: "password", password: "synthetic-password" },
  });
});

test("rejects wrong runtime field types as invalid connection data", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-ssh-profile-"));
  temporaryDirectories.push(directory);
  const store = new ProfileStore(join(directory, "profiles.json"), testVault);

  await expect(store.save({ ...profile, label: 42 as unknown as string }, {
    kind: "password",
    password: "synthetic-password",
  })).rejects.toThrow("Invalid SSH connection profile");
});

test("requires a new credential when authentication type changes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-ssh-profile-"));
  temporaryDirectories.push(directory);
  const store = new ProfileStore(join(directory, "profiles.json"), testVault);
  const saved = await store.save(profile, { kind: "password", password: "synthetic-password" });

  await expect(store.save({ ...profile, id: saved.id, authType: "privateKey" }))
    .rejects.toThrow(/credential/i);
});

test("serializes concurrent writes and supports deletion", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-ssh-profile-"));
  temporaryDirectories.push(directory);
  const filePath = join(directory, "profiles.json");
  const store = new ProfileStore(filePath, testVault);
  const [first, second] = await Promise.all([
    store.save(profile, { kind: "password", password: "first-secret" }),
    store.save({ ...profile, label: "Second server", host: "example.test" }, { kind: "password", password: "second-secret" }),
  ]);

  expect(await store.list()).toHaveLength(2);
  await store.delete(first.id);
  expect((await store.list()).map(({ id }) => id)).toEqual([second.id]);
});

test("updates last-connected timestamp and isolates corrupt credentials", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-ssh-profile-"));
  temporaryDirectories.push(directory);
  const store = new ProfileStore(join(directory, "profiles.json"), testVault);
  const saved = await store.save(profile, { kind: "password", password: "synthetic-password" });
  await store.markConnected(saved.id, "2026-12-08T00:00:00.000Z");

  expect((await store.list())[0]?.lastConnectedAt).toBe("2026-12-08T00:00:00.000Z");
  await expect(store.getForSsh("missing-id")).resolves.toBeNull();
});

test("keeps a connection list usable when one saved credential is corrupt", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-ssh-profile-"));
  temporaryDirectories.push(directory);
  const filePath = join(directory, "profiles.json");
  const store = new ProfileStore(filePath, testVault);
  const first = await store.save(profile, { kind: "password", password: "bad-secret" });
  const second = await store.save(
    { ...profile, label: "Healthy server", host: "healthy.example" },
    { kind: "password", password: "healthy-secret" },
  );
  const records = JSON.parse(await readFile(filePath, "utf8")) as Array<{ protectedSecret: string }>;
  records[0]!.protectedSecret = "%%%corrupt%%%";
  await writeFile(filePath, JSON.stringify(records), "utf8");

  expect(await store.list()).toHaveLength(2);
  await expect(store.getForSsh(first.id)).rejects.toThrow("Unable to decrypt");
  await expect(store.getForSsh(second.id)).resolves.toMatchObject({
    secret: { password: "healthy-secret" },
  });
});

test("returns only the documented safe fields even if a stored record has unknown fields", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-ssh-profile-"));
  temporaryDirectories.push(directory);
  const filePath = join(directory, "profiles.json");
  const store = new ProfileStore(filePath, testVault);
  await store.save(profile, { kind: "password", password: "synthetic-password" });
  const records = JSON.parse(await readFile(filePath, "utf8")) as Array<{ profile: Record<string, unknown> }>;
  records[0]!.profile.password = "unexpected-secret-field";
  await writeFile(filePath, JSON.stringify(records), "utf8");

  expect(JSON.stringify(await store.list())).not.toContain("unexpected-secret-field");
});

test("recovers valid profiles from a partially malformed store and preserves a backup", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-ssh-profile-"));
  temporaryDirectories.push(directory);
  const filePath = join(directory, "profiles.json");
  const store = new ProfileStore(filePath, testVault);
  const saved = await store.save(profile, { kind: "password", password: "synthetic-password" });
  const records = JSON.parse(await readFile(filePath, "utf8")) as unknown[];
  await writeFile(filePath, JSON.stringify([...records, { profile: { id: "broken" } }]), "utf8");

  await expect(store.list()).resolves.toHaveLength(1);
  expect(await readFile(`${filePath}.recovery.bak`, "utf8")).toContain(saved.id);
});

const profile = {
  label: "Test server",
  host: "127.0.0.1",
  port: 22,
  username: "tester",
  authType: "password" as const,
};

const testVault = {
  async protect(secret: ConnectionSecret) {
    return Buffer.from(JSON.stringify(secret), "utf8").toString("base64");
  },
  async unprotect(ciphertext: string) {
    return JSON.parse(Buffer.from(ciphertext, "base64").toString("utf8")) as ConnectionSecret;
  },
};
