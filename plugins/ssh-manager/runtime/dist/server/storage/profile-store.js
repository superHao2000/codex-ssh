import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { storedConnectionSchema, validateConnectionSecret, validateProfileInput } from "../../shared/schemas.js";
export function defaultProfileStorePath() {
    return join(process.env.LOCALAPPDATA ?? homedir(), "CodexSshManager", "profiles.json");
}
export class ProfileStore {
    filePath;
    vault;
    snapshot;
    writeQueue = Promise.resolve();
    constructor(filePath, vault) {
        this.filePath = filePath;
        this.vault = vault;
    }
    async list() {
        const records = await this.readRecords();
        return records.map(({ profile }) => toMetadata(profile));
    }
    // Writes replace the file atomically. Check its identity even when another MCP process saved it.
    async lookup(connectionId) {
        const info = await stat(this.filePath, { bigint: true }).catch((error) => {
            if (error.code === "ENOENT")
                return null;
            throw new Error("Unable to read saved SSH connections");
        });
        if (!info)
            return null;
        const version = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join("-");
        if (this.snapshot?.version !== version) {
            this.snapshot = { version, records: await this.readRecords() };
        }
        const record = this.snapshot.records.find(({ profile }) => profile.id === connectionId);
        if (!record)
            return null;
        const { profile, protectedSecret } = record;
        const revision = createHash("sha256").update(JSON.stringify([
            profile.host, profile.port, profile.username, profile.authType, protectedSecret,
        ])).digest("hex");
        return {
            profile: toMetadata(profile), revision,
            unlock: async () => {
                try {
                    return await this.vault.unprotect(protectedSecret);
                }
                catch {
                    throw new Error("Unable to decrypt saved SSH credential");
                }
            },
        };
    }
    async getForSsh(connectionId) {
        const record = await this.lookup(connectionId);
        return record ? { profile: record.profile, secret: await record.unlock() } : null;
    }
    async save(input, secret) {
        const cleanInput = validateProfileInput(input);
        return this.enqueue(async () => {
            const records = await this.readRecords();
            const index = cleanInput.id ? records.findIndex(({ profile }) => profile.id === cleanInput.id) : -1;
            const previous = index >= 0 ? records[index] : undefined;
            const now = new Date().toISOString();
            let protectedSecret;
            if (secret !== undefined) {
                protectedSecret = await this.vault.protect(validateConnectionSecret(secret, cleanInput.authType));
            }
            else if (previous && previous.profile.authType === cleanInput.authType) {
                protectedSecret = previous.protectedSecret;
            }
            else {
                throw new Error("A matching SSH credential is required");
            }
            const profile = {
                ...cleanInput,
                id: previous?.profile.id ?? randomUUID(),
                createdAt: previous?.profile.createdAt ?? now,
                updatedAt: now,
                lastConnectedAt: previous?.profile.lastConnectedAt ?? null,
            };
            const record = { profile, protectedSecret };
            if (index >= 0)
                records[index] = record;
            else
                records.push(record);
            await this.writeRecords(records);
            return toMetadata(profile);
        });
    }
    async markConnected(connectionId, at) {
        await this.enqueue(async () => {
            const records = await this.readRecords();
            const record = records.find(({ profile }) => profile.id === connectionId);
            if (!record)
                return;
            record.profile.lastConnectedAt = at;
            await this.writeRecords(records);
        });
    }
    async delete(connectionId) {
        await this.enqueue(async () => {
            const records = await this.readRecords();
            await this.writeRecords(records.filter(({ profile }) => profile.id !== connectionId));
        });
    }
    async enqueue(work) {
        const result = this.writeQueue.then(async () => {
            const release = await this.acquireFileLock();
            try {
                return await work();
            }
            finally {
                await release();
            }
        });
        this.writeQueue = result.then(() => undefined, () => undefined);
        return result;
    }
    async readRecords() {
        try {
            const content = await readFile(this.filePath, "utf8");
            const records = JSON.parse(content);
            if (!Array.isArray(records))
                throw new Error("invalid store");
            const valid = [];
            let hasInvalidRecords = false;
            for (const record of records) {
                const parsed = storedConnectionSchema.safeParse(record);
                if (parsed.success)
                    valid.push(parsed.data);
                else
                    hasInvalidRecords = true;
            }
            if (hasInvalidRecords) {
                const backupPath = `${this.filePath}.recovery.bak`;
                await copyFile(this.filePath, backupPath).catch(() => undefined);
            }
            return valid;
        }
        catch (error) {
            if (error.code === "ENOENT")
                return [];
            throw new Error("Unable to read saved SSH connections");
        }
    }
    async acquireFileLock() {
        const lockPath = `${this.filePath}.lock`;
        await mkdir(dirname(this.filePath), { recursive: true });
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
            try {
                const handle = await open(lockPath, "wx", 0o600);
                await handle.writeFile(String(process.pid), "utf8");
                await handle.close();
                return async () => { await rm(lockPath, { force: true }); };
            }
            catch (error) {
                if (error.code !== "EEXIST")
                    throw error;
                const owner = Number(await readFile(lockPath, "utf8").catch(() => ""));
                if (!Number.isSafeInteger(owner) || owner < 1 || !isProcessRunning(owner)) {
                    const stalePath = `${lockPath}.stale-${randomUUID()}`;
                    await rename(lockPath, stalePath).then(() => rm(stalePath, { force: true })).catch(() => undefined);
                    continue;
                }
                await new Promise((resolve) => setTimeout(resolve, 25));
            }
        }
        throw new Error("Timed out waiting to update saved SSH connections");
    }
    async writeRecords(records) {
        const directory = dirname(this.filePath);
        const temporaryPath = join(directory, `.profiles-${randomUUID()}.tmp`);
        try {
            await mkdir(directory, { recursive: true });
            await writeFile(temporaryPath, JSON.stringify(records), { encoding: "utf8", mode: 0o600, flag: "wx" });
            await rename(temporaryPath, this.filePath);
        }
        catch {
            const { rm } = await import("node:fs/promises");
            await rm(temporaryPath, { force: true }).catch(() => undefined);
            throw new Error("Unable to save SSH connections");
        }
    }
}
function isProcessRunning(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (error) {
        return error.code === "EPERM";
    }
}
function toMetadata(profile) {
    return {
        id: profile.id,
        label: profile.label,
        host: profile.host,
        port: profile.port,
        username: profile.username,
        authType: profile.authType,
        group: profile.group ?? null,
        createdAt: profile.createdAt,
        updatedAt: profile.updatedAt,
        lastConnectedAt: profile.lastConnectedAt,
    };
}
