import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
export function defaultHostKeyStorePath() {
    return join(process.env.LOCALAPPDATA ?? homedir(), "CodexSshManager", "known-hosts.json");
}
export class HostKeyStore {
    filePath;
    writeQueue = Promise.resolve();
    constructor(filePath) {
        this.filePath = filePath;
    }
    async inspect(host, port, fingerprint) {
        const known = (await this.read()).find((entry) => entry.host === normalizeHost(host) && entry.port === port);
        if (!known)
            return "unknown";
        return known.fingerprint === fingerprint ? "trusted" : "changed";
    }
    async getAcceptedFingerprint(host, port) {
        return (await this.read()).find((entry) => entry.host === normalizeHost(host) && entry.port === port)?.fingerprint ?? null;
    }
    async accept(host, port, fingerprint) {
        if (!host.trim() || !Number.isInteger(port) || port < 1 || port > 65535 || !fingerprint.trim()) {
            throw new Error("A valid host and fingerprint are required");
        }
        await this.enqueue(async () => {
            const entries = await this.read();
            const entry = { host: normalizeHost(host), port, fingerprint };
            const index = entries.findIndex((item) => item.host === entry.host && item.port === port);
            if (index >= 0)
                entries[index] = entry;
            else
                entries.push(entry);
            const temporaryPath = join(dirname(this.filePath), `.host-keys-${randomUUID()}.tmp`);
            try {
                await mkdir(dirname(this.filePath), { recursive: true });
                await writeFile(temporaryPath, JSON.stringify(entries), { encoding: "utf8", mode: 0o600, flag: "wx" });
                await rename(temporaryPath, this.filePath);
            }
            catch {
                const { rm } = await import("node:fs/promises");
                await rm(temporaryPath, { force: true }).catch(() => undefined);
                throw new Error("Unable to save trusted SSH host key");
            }
        });
    }
    async read() {
        try {
            const parsed = JSON.parse(await readFile(this.filePath, "utf8"));
            if (!Array.isArray(parsed))
                throw new Error("invalid store");
            return parsed.filter((entry) => typeof entry?.host === "string" && Number.isInteger(entry?.port) &&
                typeof entry?.fingerprint === "string");
        }
        catch (error) {
            if (error.code === "ENOENT")
                return [];
            throw new Error("Unable to read trusted SSH host keys");
        }
    }
    async enqueue(work) {
        const result = this.writeQueue.then(work);
        this.writeQueue = result.then(() => undefined, () => undefined);
        return result;
    }
}
function normalizeHost(host) {
    return host.trim().toLocaleLowerCase("en-US");
}
