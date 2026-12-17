import { createRequire } from "node:module";
import type { ConnectionSecret } from "../../shared/schemas.js";

export type DpapiAdapter = {
  supported: boolean;
  protectData(data: Uint8Array): Uint8Array;
  unprotectData(data: Uint8Array): Uint8Array;
};

export class CredentialVault {
  constructor(private readonly dpapi: DpapiAdapter) {}

  async protect(secret: ConnectionSecret): Promise<string> {
    this.assertSupported();
    try {
      const bytes = Buffer.from(JSON.stringify(secret), "utf8");
      return Buffer.from(this.dpapi.protectData(bytes)).toString("base64");
    } catch {
      throw new Error("Unable to protect SSH credential");
    }
  }

  async unprotect(ciphertext: string): Promise<ConnectionSecret> {
    this.assertSupported();
    try {
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(ciphertext)) {
        throw new Error("invalid base64");
      }
      const bytes = this.dpapi.unprotectData(Buffer.from(ciphertext, "base64"));
      const parsed = JSON.parse(Buffer.from(bytes).toString("utf8")) as ConnectionSecret;
      if (
        parsed?.kind === "password" && typeof parsed.password === "string" ||
        parsed?.kind === "privateKey" && typeof parsed.privateKey === "string" &&
          (parsed.passphrase === undefined || typeof parsed.passphrase === "string")
      ) return parsed;
      throw new Error("invalid credential data");
    } catch {
      throw new Error("Unable to decrypt saved SSH credential");
    }
  }

  private assertSupported(): void {
    if (!this.dpapi.supported) throw new Error("Windows credential protection is unavailable");
  }
}

export function createWindowsCredentialVault(): CredentialVault {
  if (process.platform !== "win32") {
    return new CredentialVault({ supported: false, protectData: () => new Uint8Array(), unprotectData: () => new Uint8Array() });
  }
  const require = createRequire(import.meta.url);
  type DpapiModule = {
    isPlatformSupported: boolean;
    Dpapi: {
      protectData(data: Buffer, entropy: null, scope: "CurrentUser"): Buffer;
      unprotectData(data: Buffer, entropy: null, scope: "CurrentUser"): Buffer;
    };
  };
  const load = () => require("@primno/dpapi") as DpapiModule;
  return new CredentialVault({
    get supported() { return load().isPlatformSupported; },
    protectData: (data) => load().Dpapi.protectData(Buffer.from(data), null, "CurrentUser"),
    unprotectData: (data) => load().Dpapi.unprotectData(Buffer.from(data), null, "CurrentUser"),
  });
}
