export class SshAppApi {
    bridge;
    constructor(bridge) {
        this.bridge = bridge;
    }
    async listConnections() {
        const result = await this.call("ssh.profile.list", {});
        return result.structuredContent?.connections ?? [];
    }
    async saveConnection(profile, secret) {
        await this.call("ssh.profile.save", { profile, ...(secret ? { secret } : {}) });
    }
    async deleteConnection(connectionId) {
        await this.call("ssh.profile.delete", { connectionId });
    }
    async connect(connectionId, cols, rows, attemptId) {
        const result = await this.callRaw("ssh.session.connect", { connectionId, cols, rows, attemptId });
        if (result.isError) {
            const details = result.structuredContent;
            if (details?.code === "HOST_KEY_CONFIRMATION_REQUIRED") {
                return {
                    confirmation: {
                        fingerprint: String(details.fingerprint ?? ""),
                        previousFingerprint: typeof details.previousFingerprint === "string" ? details.previousFingerprint : undefined,
                        state: details.state === "changed" ? "changed" : "unknown",
                    },
                };
            }
            throw new Error(textFrom(result) || "SSH 连接失败");
        }
        const session = result.structuredContent?.session;
        if (!session)
            throw new Error("SSH 服务没有返回终端会话");
        return { session };
    }
    async cancelConnect(attemptId) {
        await this.call("ssh.session.cancel_connect", { attemptId });
    }
    async acceptHostKey(connectionId, fingerprint) {
        await this.call("ssh.host_key.accept", { connectionId, fingerprint });
    }
    async send(sessionId, sequence, data) {
        await this.call("ssh.session.send", { sessionId, sequence, data });
    }
    async read(sessionId, afterSequence) {
        const result = await this.call("ssh.session.read", { sessionId, afterSequence, maxBytes: 65536, waitMs: 20000, coalesceMs: 0 });
        return {
            chunks: result.structuredContent?.chunks ?? [],
            agentState: result.structuredContent?.agentState === "connected" ? "connected" : "disconnected",
            state: result.structuredContent?.state === "disconnected" ? "disconnected" : "connected",
        };
    }
    async resize(sessionId, cols, rows) {
        await this.call("ssh.session.resize", { sessionId, cols, rows });
    }
    async close(sessionId) {
        await this.call("ssh.session.close", { sessionId });
    }
    async call(name, args) {
        const result = await this.callRaw(name, args);
        if (result.isError)
            throw new Error(textFrom(result) || "SSH 操作失败");
        return result;
    }
    async callRaw(name, args) {
        return await this.bridge.callServerTool({ name, arguments: args });
    }
}
function textFrom(result) {
    return result.content?.find((item) => item.type === "text")?.text;
}
