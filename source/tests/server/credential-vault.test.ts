import { expect, test } from "vitest";
import { CredentialVault } from "../../src/server/storage/credential-vault.js";

test("protects and restores a credential without writing its plaintext", async () => {
  const calls: Uint8Array[] = [];
  const vault = new CredentialVault({
    supported: true,
    protectData(data) {
      calls.push(data);
      return Buffer.from(data).reverse();
    },
    unprotectData(data) {
      return Buffer.from(data).reverse();
    },
  });
  const secret = { kind: "password" as const, password: "synthetic-password" };

  const ciphertext = await vault.protect(secret);

  expect(ciphertext).not.toContain("synthetic-password");
  expect(calls).toHaveLength(1);
  await expect(vault.unprotect(ciphertext)).resolves.toEqual(secret);
});

test("rejects invalid ciphertext without exposing secret contents", async () => {
  const vault = new CredentialVault({
    supported: true,
    protectData: () => new Uint8Array(),
    unprotectData: () => { throw new Error("native failure"); },
  });

  await expect(vault.unprotect("not-valid")).rejects.toThrow("Unable to decrypt saved SSH credential");
});

test("fails clearly when Windows credential protection is unavailable", async () => {
  const vault = new CredentialVault({
    supported: false,
    protectData: () => new Uint8Array(),
    unprotectData: () => new Uint8Array(),
  });

  await expect(vault.protect({ kind: "password", password: "synthetic-password" }))
    .rejects.toThrow("Windows credential protection is unavailable");
});
