import { createRequire } from "node:module";
export class CredentialVault {
    dpapi;
    constructor(dpapi) {
        this.dpapi = dpapi;
    }
    async protect(secret) {
        this.assertSupported();
        try {
            const bytes = Buffer.from(JSON.stringify(secret), "utf8");
            return Buffer.from(this.dpapi.protectData(bytes)).toString("base64");
        }
        catch {
            throw new Error("Unable to protect SSH credential");
        }
    }
    async unprotect(ciphertext) {
        this.assertSupported();
        try {
            if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(ciphertext)) {
                throw new Error("invalid base64");
            }
            const bytes = this.dpapi.unprotectData(Buffer.from(ciphertext, "base64"));
            const parsed = JSON.parse(Buffer.from(bytes).toString("utf8"));
            if (parsed?.kind === "password" && typeof parsed.password === "string" ||
                parsed?.kind === "privateKey" && typeof parsed.privateKey === "string" &&
                    (parsed.passphrase === undefined || typeof parsed.passphrase === "string"))
                return parsed;
            throw new Error("invalid credential data");
        }
        catch {
            throw new Error("Unable to decrypt saved SSH credential");
        }
    }
    assertSupported() {
        if (!this.dpapi.supported)
            throw new Error("Windows credential protection is unavailable");
    }
}
export function createWindowsCredentialVault() {
    if (process.platform !== "win32") {
        return new CredentialVault({ supported: false, protectData: () => new Uint8Array(), unprotectData: () => new Uint8Array() });
    }
    const require = createRequire(import.meta.url);
    const load = () => require("@primno/dpapi");
    return new CredentialVault({
        get supported() { return load().isPlatformSupported; },
        protectData: (data) => load().Dpapi.protectData(Buffer.from(data), null, "CurrentUser"),
        unprotectData: (data) => load().Dpapi.unprotectData(Buffer.from(data), null, "CurrentUser"),
    });
}
