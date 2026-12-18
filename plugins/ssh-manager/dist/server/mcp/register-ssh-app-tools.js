import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { connectionSecretSchema, profileInputSchema } from "../../shared/schemas.js";
import { HostKeyConfirmationRequired } from "../ssh/session-manager.js";
export function registerSshAppTools(server, services) {
    const appServer = server;
    const appOnly = { ui: { visibility: ["app"] } };
    registerAppTool(appServer, "ssh.profile.list", {
        title: "读取 SSH 连接",
        description: "读取已保存连接的安全资料，不包含登录凭据。",
        inputSchema: z.object({}).strict(),
        _meta: appOnly,
    }, async () => ({
        content: [],
        structuredContent: {
            connections: (await services.profiles.list()).map((profile) => ({
                ...profile,
                ...services.sessions.connectionStates(profile.id),
            })),
        },
    }));
    registerAppTool(appServer, "ssh.profile.save", {
        title: "保存 SSH 连接",
        description: "由侧栏界面保存连接资料和本机受保护的登录凭据。",
        inputSchema: z.object({
            profile: profileInputSchema,
            secret: connectionSecretSchema.optional(),
        }).strict(),
        _meta: appOnly,
    }, async ({ profile, secret }) => {
        if (profile.id && services.sessions.isConnectionActive(profile.id)) {
            throw new Error("Disconnect this SSH session before editing its connection details");
        }
        const saved = await services.profiles.save(profile, secret);
        if (profile.id)
            await services.sessions.disconnectConnection(profile.id);
        return { content: [], structuredContent: { connectionId: saved.id, saved: true } };
    });
    registerAppTool(appServer, "ssh.profile.delete", {
        title: "删除 SSH 连接",
        description: "删除连接资料并关闭它的终端会话。",
        inputSchema: z.object({ connectionId: z.string().uuid() }).strict(),
        _meta: appOnly,
    }, async ({ connectionId }) => {
        await services.sessions.disconnectConnection(connectionId);
        await services.profiles.delete(connectionId);
        return { content: [], structuredContent: { deleted: true } };
    });
    registerAppTool(appServer, "ssh.host_key.accept", {
        title: "确认 SSH 主机指纹",
        description: "仅接受最近一次连接尝试显示给用户确认的主机指纹。",
        inputSchema: z.object({ connectionId: z.string().uuid(), fingerprint: z.string().min(1) }).strict(),
        _meta: appOnly,
    }, async ({ connectionId, fingerprint }) => {
        await services.sessions.acceptHostKey(connectionId, fingerprint);
        return { content: [], structuredContent: { accepted: true } };
    });
    registerAppTool(appServer, "ssh.session.connect", {
        title: "连接 SSH 终端",
        description: "连接已保存的服务器并打开一个交互终端。",
        inputSchema: z.object({
            connectionId: z.string().uuid(),
            attemptId: z.string().uuid(),
            cols: z.number().int().min(1).max(500),
            rows: z.number().int().min(1).max(500),
        }).strict(),
        _meta: appOnly,
    }, async ({ connectionId, attemptId, cols, rows }) => {
        try {
            const session = await services.sessions.connect(connectionId, cols, rows, attemptId);
            return { content: [], structuredContent: { session } };
        }
        catch (error) {
            if (error instanceof HostKeyConfirmationRequired) {
                return {
                    isError: true,
                    content: [{ type: "text", text: "需要确认 SSH 主机指纹" }],
                    structuredContent: {
                        code: error.code,
                        fingerprint: error.fingerprint,
                        previousFingerprint: error.previousFingerprint,
                        state: error.state,
                    },
                };
            }
            return { isError: true, content: [{ type: "text", text: safeErrorMessage(error) }] };
        }
    });
    registerAppTool(appServer, "ssh.session.cancel_connect", {
        title: "取消 SSH 连接",
        inputSchema: z.object({ attemptId: z.string().uuid() }).strict(),
        _meta: appOnly,
    }, async ({ attemptId }) => {
        services.sessions.cancelConnect(attemptId);
        return { content: [], structuredContent: { cancelled: true } };
    });
    registerAppTool(appServer, "ssh.session.send", {
        title: "发送终端输入",
        inputSchema: z.object({ sessionId: z.string().uuid(), sequence: z.number().int().min(0), data: z.string().max(16384) }).strict(),
        _meta: appOnly,
    }, async ({ sessionId, sequence, data }) => {
        await services.sessions.send(sessionId, data, sequence);
        return { content: [], structuredContent: { sent: true } };
    });
    registerAppTool(appServer, "ssh.session.read", {
        title: "读取终端输出",
        inputSchema: z.object({
            sessionId: z.string().uuid(),
            afterSequence: z.number().int().min(0),
            maxBytes: z.number().int().min(1).max(131072).optional(),
            waitMs: z.number().int().min(0).max(20000).optional(),
            coalesceMs: z.number().int().min(0).max(20).optional(),
        }).strict(),
        _meta: appOnly,
    }, async ({ sessionId, afterSequence, maxBytes, waitMs, coalesceMs }) => ({
        content: [],
        structuredContent: await services.sessions.read(sessionId, afterSequence, maxBytes, waitMs, coalesceMs),
    }));
    registerAppTool(appServer, "ssh.session.resize", {
        title: "调整终端大小",
        inputSchema: z.object({
            sessionId: z.string().uuid(),
            cols: z.number().int().min(1).max(500),
            rows: z.number().int().min(1).max(500),
        }).strict(),
        _meta: appOnly,
    }, async ({ sessionId, cols, rows }) => {
        await services.sessions.resize(sessionId, cols, rows);
        return { content: [], structuredContent: { resized: true } };
    });
    registerAppTool(appServer, "ssh.session.close", {
        title: "断开 SSH 终端",
        inputSchema: z.object({ sessionId: z.string().uuid() }).strict(),
        _meta: appOnly,
    }, async ({ sessionId }) => {
        await services.sessions.close(sessionId);
        return { content: [], structuredContent: { closed: true } };
    });
}
function safeErrorMessage(error) {
    if (error instanceof Error && [
        "SSH authentication failed",
        "SSH authentication timed out",
        "SSH connection cancelled",
        "SSH shell request failed",
        "SSH connection failed",
        "Saved SSH connection was not found",
        "Unable to decrypt saved SSH credential",
        "Unable to verify SSH host key",
    ].includes(error.message))
        return error.message;
    return "SSH operation failed";
}
