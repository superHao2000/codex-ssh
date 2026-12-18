import { createHash } from "node:crypto";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const timeout = 15_000;
export class HostKeyConfirmationRequired extends Error {
    fingerprint;
    state;
    previousFingerprint;
    code = "HOST_KEY_CONFIRMATION_REQUIRED";
    constructor(fingerprint, state, previousFingerprint) {
        super("SSH host key confirmation is required");
        this.fingerprint = fingerprint;
        this.state = state;
        this.previousFingerprint = previousFingerprint;
    }
}
export function checkCancelled(signal) {
    if (signal?.aborted)
        throw new Error("SSH connection cancelled");
}
// A cancelled sidebar request must not tear down a handshake another channel is waiting for.
async function waitForReady(transport, signal) {
    if (!signal)
        return transport.ready;
    checkCancelled(signal);
    let cancel;
    const cancelled = new Promise((_, reject) => {
        cancel = () => reject(new Error("SSH connection cancelled"));
        signal.addEventListener("abort", cancel, { once: true });
    });
    try {
        await Promise.race([transport.ready, cancelled]);
    }
    finally {
        signal.removeEventListener("abort", cancel);
    }
}
export class ConnectionPool {
    profiles;
    keys;
    agentReady;
    active = new Map();
    pending = new Map();
    stopped = false;
    updates = new Set();
    constructor(profiles, keys, agentReady) {
        this.profiles = profiles;
        this.keys = keys;
        this.agentReady = agentReady;
    }
    async accept(id, fingerprint) {
        const pending = this.pending.get(id);
        const record = await this.profiles.lookup(id);
        if (!pending || pending.fingerprint !== fingerprint || pending.host !== record?.profile.host || pending.port !== record.profile.port) {
            throw new Error("SSH host key confirmation does not match the pending server fingerprint");
        }
        await this.keys.accept(pending.host, pending.port, fingerprint);
        this.pending.delete(id);
        for (const [key, entry] of this.active) {
            if (entry.peer.host === pending.host && entry.peer.port === pending.port && entry.peer.fingerprint !== fingerprint)
                this.invalidate(key);
        }
    }
    async acquire(id, use, signal) {
        const start = Date.now();
        const record = await this.profiles.lookup(id);
        checkCancelled(signal);
        if (!record) {
            this.invalidate(id);
            throw new Error("Saved SSH connection was not found");
        }
        const { host, port } = record.profile;
        const trusted = await this.keys.getAcceptedFingerprint(host, port);
        checkCancelled(signal);
        if (this.stopped)
            throw new Error("SSH connection cancelled");
        const lookedUp = Date.now();
        let entry = this.active.get(id);
        if (entry && (entry.revision !== record.revision || entry.peer.fingerprint !== (trusted ?? ""))) {
            this.invalidate(id);
            entry = undefined;
        }
        const reused = !!entry?.connected;
        if (!entry) {
            const { Client } = require("ssh2");
            const client = new Client();
            entry = { client, revision: record.revision, peer: { host, port, fingerprint: trusted ?? "" },
                agent: false, shells: 0, waiters: 0, connected: false, ready: Promise.resolve() };
            this.active.set(id, entry);
            this.track(id, entry);
            entry.ready = this.authenticate(record, entry);
        }
        entry.waiters++;
        try {
            await waitForReady(entry, signal);
            checkCancelled(signal);
            if (!entry.connected || this.active.get(id) !== entry)
                throw new Error("SSH connection failed");
            if (use === "agent") {
                if (!entry.agent) {
                    entry.agent = true;
                    this.agentReady(id);
                }
            }
            else
                entry.shells++;
            return { entry, reused, profileReadMs: lookedUp - start, connectMs: reused ? 0 : Date.now() - lookedUp };
        }
        finally {
            entry.waiters--;
            this.releaseIfIdle(id, entry);
        }
    }
    track(id, entry) {
        const lost = () => {
            entry.connected = false;
            if (this.active.get(id) === entry)
                this.active.delete(id);
        };
        entry.client.once("close", lost);
        entry.client.once("end", lost);
        entry.client.on("error", () => {
            lost();
            entry.client.destroy();
        });
    }
    async authenticate(record, entry) {
        const { id, host, port, username } = record.profile;
        const { client, peer } = entry;
        const secret = await record.unlock();
        if (this.active.get(id) !== entry)
            throw new Error("SSH connection cancelled");
        await new Promise((resolve, reject) => {
            let mismatch;
            const timer = setTimeout(() => finish(new Error("SSH authentication timed out")), timeout);
            const failed = (cause) => finish(mismatch ?? new Error(/auth|permission denied/i.test(cause?.message ?? "") ? "SSH authentication failed" :
                /timed out/i.test(cause?.message ?? "") ? "SSH authentication timed out" : "SSH connection failed"));
            const ready = () => finish();
            function finish(error) {
                clearTimeout(timer);
                client.off("ready", ready);
                client.off("error", failed);
                client.off("close", failed);
                if (error)
                    reject(error);
                else
                    resolve();
            }
            client.once("error", failed);
            client.once("close", failed);
            client.once("ready", ready);
            try {
                client.connect({
                    host, port, username, readyTimeout: timeout, keepaliveInterval: 10_000, keepaliveCountMax: 3,
                    ...(secret.kind === "password" ? { password: secret.password } : { privateKey: secret.privateKey, passphrase: secret.passphrase }),
                    hostVerifier: (key) => {
                        const fingerprint = "SHA256:" + createHash("sha256").update(key).digest("base64").replace(/=+$/, "");
                        if (fingerprint === peer.fingerprint)
                            return true;
                        if (this.active.get(id) === entry)
                            this.pending.set(id, { host, port, fingerprint });
                        mismatch = new HostKeyConfirmationRequired(fingerprint, peer.fingerprint ? "changed" : "unknown", peer.fingerprint || undefined);
                        return false;
                    },
                });
                client.setNoDelay(true);
            }
            catch {
                finish(new Error("SSH authentication failed"));
            }
        });
        if (this.active.get(id) !== entry)
            throw new Error("SSH connection failed");
        this.pending.delete(id);
        entry.connected = true;
        const update = this.profiles.markConnected(id, new Date().toISOString()).catch(() => undefined);
        this.updates.add(update);
        void update.finally(() => this.updates.delete(update));
    }
    agentConnected(id) {
        const entry = this.active.get(id);
        return !!(entry?.agent && entry.connected);
    }
    releaseIfIdle(id, entry) {
        if (!entry.agent && !entry.shells && !entry.waiters)
            this.drop(id, entry);
    }
    drop(id, entry) {
        if (this.active.get(id) === entry)
            this.active.delete(id);
        entry.connected = false;
        entry.client.destroy();
    }
    invalidate(id) {
        this.pending.delete(id);
        const entry = this.active.get(id);
        if (entry)
            this.drop(id, entry);
    }
    async shutdown() {
        this.stopped = true;
        for (const id of this.active.keys())
            this.invalidate(id);
        this.pending.clear();
        await Promise.all(this.updates);
    }
}
