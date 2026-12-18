import { randomUUID } from "node:crypto";
import { checkCancelled, ConnectionPool } from "./connection-pool.js";
import { AgentCommands } from "./agent-commands.js";
import { TerminalOutputBuffer } from "./terminal-output-buffer.js";
export { HostKeyConfirmationRequired } from "./connection-pool.js";
const MAX_TERMINAL_BUFFER_BYTES = 128 * 1024;
export class SessionManager {
    sessions = new Map();
    connectAttempts = new Map();
    pool;
    runCommands;
    runCommandsParallel;
    runCommand;
    runWithStdin;
    constructor(profiles, hostKeys) {
        this.pool = new ConnectionPool(profiles, hostKeys, id => {
            for (const session of this.sessions.values()) {
                if (session.info.connectionId === id)
                    session.output.notifyStateChange();
            }
        });
        const commands = new AgentCommands(this.pool);
        this.runCommand = commands.runCommand.bind(commands);
        this.runCommands = commands.runCommands.bind(commands);
        this.runCommandsParallel = commands.runCommandsParallel.bind(commands);
        this.runWithStdin = commands.runWithStdin.bind(commands);
    }
    async connect(connectionId, cols, rows, attemptId = randomUUID()) {
        validateSize(cols, rows);
        if (this.connectAttempts.has(attemptId))
            throw new Error("SSH connection attempt is already running");
        const controller = new AbortController();
        this.connectAttempts.set(attemptId, controller);
        const { signal } = controller;
        try {
            const { entry } = await this.pool.acquire(connectionId, "shell", signal);
            let channel;
            const release = () => {
                entry.shells--;
                this.pool.releaseIfIdle(connectionId, entry);
            };
            try {
                channel = await openShell(entry, cols, rows, signal);
                checkCancelled(signal);
                if (!entry.connected)
                    throw new Error("SSH connection failed");
            }
            catch (error) {
                channel?.close();
                release();
                throw error;
            }
            const info = { sessionId: randomUUID(), connectionId, state: "connected", cols, rows };
            const output = new TerminalOutputBuffer(MAX_TERMINAL_BUFFER_BYTES);
            const finish = () => {
                if (info.state === "disconnected")
                    return;
                info.state = "disconnected";
                entry.client.off("close", finish);
                output.close();
                release();
            };
            this.sessions.set(info.sessionId, { info, channel, output, finish, reportedAgent: false,
                nextInputSequence: 0, pendingInput: new Map(), pendingInputBytes: 0 });
            entry.client.once("close", finish);
            channel.on("error", finish);
            channel.once("close", finish);
            channel.once("end", finish);
            channel.setEncoding("utf8").on("data", (text) => output.append(text));
            channel.stderr.setEncoding("utf8").on("data", (text) => output.append(text));
            return { ...info };
        }
        finally {
            this.connectAttempts.delete(attemptId);
        }
    }
    cancelConnect(attemptId) {
        this.connectAttempts.get(attemptId)?.abort();
    }
    async send(sessionId, data, inputSequence) {
        const session = this.requireSession(sessionId);
        if (session.info.state !== "connected")
            throw new Error("SSH terminal is disconnected");
        if (Buffer.byteLength(data, "utf8") > 16 * 1024)
            throw new Error("Terminal input exceeds the size limit");
        const sequence = inputSequence ?? session.nextInputSequence;
        if (!Number.isSafeInteger(sequence) || sequence < 0)
            throw new Error("Invalid terminal input sequence");
        if (sequence < session.nextInputSequence)
            return;
        if (sequence - session.nextInputSequence > 32)
            throw new Error("Terminal input is out of order");
        if (sequence > session.nextInputSequence) {
            const existing = session.pendingInput.get(sequence);
            if (existing !== undefined && existing !== data)
                throw new Error("Terminal input sequence was reused");
            if (existing === undefined) {
                const bytes = Buffer.byteLength(data, "utf8");
                if (session.pendingInputBytes + bytes > 64 * 1024)
                    throw new Error("Terminal input queue is full");
                session.pendingInput.set(sequence, data);
                session.pendingInputBytes += bytes;
            }
            return;
        }
        writeSequencedInput(session, sequence, data);
        while (session.pendingInput.has(session.nextInputSequence)) {
            const nextSequence = session.nextInputSequence;
            const nextData = session.pendingInput.get(nextSequence);
            session.pendingInput.delete(nextSequence);
            session.pendingInputBytes -= Buffer.byteLength(nextData, "utf8");
            writeSequencedInput(session, nextSequence, nextData);
        }
    }
    async read(sessionId, afterSequence, maxBytes = 32 * 1024, waitMs = 0, coalesceMs = 0) {
        const session = this.requireSession(sessionId);
        if (!Number.isSafeInteger(afterSequence) || afterSequence < 0)
            throw new Error("Invalid terminal output sequence");
        if (!Number.isInteger(maxBytes) || maxBytes < 1)
            throw new Error("Invalid terminal output limit");
        if (!Number.isInteger(waitMs) || waitMs < 0 || waitMs > 20_000)
            throw new Error("Invalid terminal output wait interval");
        if (!Number.isInteger(coalesceMs) || coalesceMs < 0 || coalesceMs > 20)
            throw new Error("Invalid terminal output coalescing interval");
        if (session.reportedAgent === this.pool.agentConnected(session.info.connectionId) && session.output.latestSequence <= afterSequence && session.info.state === "connected" && waitMs > 0) {
            const changed = await session.output.waitForChange(afterSequence, waitMs);
            if (changed && coalesceMs > 0)
                await new Promise((resolve) => setTimeout(resolve, coalesceMs));
        }
        session.reportedAgent = this.pool.agentConnected(session.info.connectionId);
        return {
            agentState: session.reportedAgent ? "connected" : "disconnected",
            chunks: session.output.read(afterSequence, maxBytes),
            state: session.info.state,
        };
    }
    async resize(sessionId, cols, rows) {
        validateSize(cols, rows);
        const session = this.requireSession(sessionId);
        if (session.info.state !== "connected")
            throw new Error("SSH terminal is disconnected");
        session.channel.setWindow(rows, cols, 0, 0);
        session.info.cols = cols;
        session.info.rows = rows;
    }
    async close(sessionId) {
        const session = this.sessions.get(sessionId);
        if (!session)
            return;
        this.sessions.delete(sessionId);
        session.channel.close();
        session.finish();
    }
    async readRemoteFile(connectionId, remotePath, maxBytes) {
        if (!remotePath.trim() || remotePath.includes("\0") || remotePath.length > 2048) {
            throw new Error("Remote file could not be read");
        }
        if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > 128 * 1024) {
            throw new Error("Remote file could not be read");
        }
        const { entry } = await this.pool.acquire(connectionId, "agent");
        return readSftpFile(entry.client, remotePath, maxBytes);
    }
    async disconnectConnection(id) {
        for (const session of this.sessions.values()) {
            if (session.info.connectionId === id)
                await this.close(session.info.sessionId);
        }
        this.pool.invalidate(id);
    }
    connectionStates(id) {
        const terminalState = this.isConnectionActive(id) ? "connected" : "disconnected";
        const agentState = this.pool.agentConnected(id) ? "connected" : "disconnected";
        return { terminalState, agentState, state: terminalState };
    }
    isConnectionActive(id) {
        for (const { info } of this.sessions.values()) {
            if (info.connectionId === id && info.state === "connected")
                return true;
        }
        return false;
    }
    acceptHostKey(id, fingerprint) { return this.pool.accept(id, fingerprint); }
    async shutdown() {
        for (const attempt of this.connectAttempts.values())
            attempt.abort();
        await Promise.all([...this.sessions.keys()].map(id => this.close(id)));
        await this.pool.shutdown();
    }
    requireSession(sessionId) {
        const session = this.sessions.get(sessionId);
        if (!session)
            throw new Error("SSH terminal session was not found");
        return session;
    }
}
function openSftp(client) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (error, sftp) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            client.off("close", closed);
            if (error || !sftp)
                reject(new Error("Remote file could not be read"));
            else
                resolve(sftp);
        };
        const closed = () => finish(new Error("SSH connection failed"));
        const timer = setTimeout(() => finish(new Error("SFTP request timed out")), 10_000);
        client.once("close", closed);
        client.sftp((error, sftp) => {
            finish(error, sftp);
        });
    });
}
async function readSftpFile(client, remotePath, maxBytes) {
    const sftp = await openSftp(client);
    return new Promise((resolve, reject) => {
        let handle;
        let settled = false;
        const timer = setTimeout(() => finish(new Error("Remote file could not be read")), 10_000);
        const finish = (error, content) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            if (handle)
                sftp.close(handle, () => undefined);
            sftp.end();
            if (error || !content)
                reject(new Error("Remote file could not be read"));
            else
                resolve(content);
        };
        sftp.open(remotePath, "r", (openError, openedHandle) => {
            if (openError || !openedHandle)
                return finish(openError ?? new Error("Remote file could not be read"));
            handle = openedHandle;
            sftp.fstat(openedHandle, (statError, stats) => {
                if (statError || !Number.isSafeInteger(stats?.size) || stats.size < 0 || stats.size > maxBytes) {
                    return finish(statError ?? new Error("Remote file exceeds the size limit"));
                }
                const content = Buffer.alloc(stats.size);
                let offset = 0;
                const readNext = () => {
                    if (offset === content.length)
                        return finish(undefined, content);
                    const length = Math.min(16 * 1024, content.length - offset);
                    sftp.read(openedHandle, content, offset, length, offset, (readError, bytesRead) => {
                        if (readError || bytesRead <= 0)
                            return finish(readError ?? new Error("Remote file could not be read"));
                        offset += bytesRead;
                        readNext();
                    });
                };
                readNext();
            });
        });
    });
}
function openShell(entry, cols, rows, signal) {
    checkCancelled(signal);
    return new Promise((resolve, reject) => {
        let done = false;
        const cancel = () => finish("SSH connection cancelled");
        const failed = () => finish("SSH shell request failed");
        const timer = setTimeout(failed, 15_000);
        function finish(message, channel) {
            if (done)
                return void channel?.close();
            done = true;
            clearTimeout(timer);
            signal.removeEventListener("abort", cancel);
            entry.client.off("close", failed);
            if (channel)
                resolve(channel);
            else
                reject(new Error(message));
        }
        signal.addEventListener("abort", cancel, { once: true });
        entry.client.once("close", failed);
        try {
            entry.client.shell({ term: "xterm-256color", cols, rows }, (error, stream) => {
                if (error)
                    failed();
                else
                    finish("", stream);
            });
        }
        catch {
            failed();
        }
    });
}
function validateSize(cols, rows) {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > 500 || rows > 500) {
        throw new Error("Terminal size must be from 1 to 500 columns and rows");
    }
}
function writeSequencedInput(session, sequence, data) {
    session.channel.write(data);
    session.nextInputSequence = sequence + 1;
}
