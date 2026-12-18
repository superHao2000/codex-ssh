import { randomBytes, randomUUID } from "node:crypto";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { HostKeyConfirmationRequired } from "../ssh/session-manager.js";
import { SECRET_CARD_RESOURCE_URI } from "./ui-resource.js";
import { SECRET_REQUEST_META_KEY, SECRET_VALUE_META_KEY } from "../../shared/secret-card.js";
const REQUEST_TTL_MS = 2 * 60 * 1000;
const MAX_FILE_BYTES = 128 * 1024;
const MAX_VALUE_BYTES = 16 * 1024;
export function registerSecretTools(server, services) {
    const appServer = server;
    const pending = new Map();
    registerAppTool(appServer, "ssh.secret.request", {
        title: "请求在聊天卡片中显示远程敏感值",
        description: "在用户要求查看远程文件中的敏感字段时调用。remotePath 使用服务器上的文件路径。只创建一个待用户确认的安全卡片，不读取文件值；不要改用 ssh.run_command 输出该值。selector 是 .env 变量名或 JSON 点分路径。",
        inputSchema: z.object({
            connectionId: z.string().trim().min(1).max(200),
            remotePath: z.string().min(1).max(2048).refine(value => !value.includes("\0")),
            selector: z.string().trim().min(1).max(256),
        }).strict(),
        _meta: { ui: { resourceUri: SECRET_CARD_RESOURCE_URI, visibility: ["model"] } },
    }, async ({ connectionId, remotePath, selector }) => {
        try {
            pruneRequests(pending);
            if (pending.size >= 100)
                return requestFailure();
            const profile = await resolveProfile(services.profiles, connectionId);
            const request = {
                requestId: randomUUID(),
                connectionId: profile.id,
                connectionLabel: profile.label,
                remotePath,
                selector,
                expiresAt: Date.now() + REQUEST_TTL_MS,
                capability: randomBytes(32).toString("hex"),
                profileIdentity: profileIdentity(profile),
            };
            pending.set(request.requestId, request);
            return {
                content: [{ type: "text", text: "安全查看卡片已准备好；请用户确认后再读取并显示字段值。" }],
                structuredContent: {
                    requestId: request.requestId,
                    connectionId: request.connectionId,
                    connectionLabel: request.connectionLabel,
                    remotePath: request.remotePath,
                    selector: request.selector,
                    expiresAt: new Date(request.expiresAt).toISOString(),
                },
                _meta: { [SECRET_REQUEST_META_KEY]: { capability: request.capability } },
            };
        }
        catch {
            return requestFailure();
        }
    });
    registerAppTool(appServer, "ssh.secret.reveal", {
        title: "确认并读取 SSH 敏感字段",
        description: "仅供聊天内安全卡片在用户点击确认后调用。真实值只放在 UI 私有元数据中，不放入模型可见结果。",
        inputSchema: z.object({ requestId: z.string().uuid(), capability: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
        _meta: { ui: { visibility: ["app"] } },
    }, async ({ requestId, capability }) => {
        pruneRequests(pending);
        const request = pending.get(requestId);
        if (!request || request.capability !== capability)
            return revealFailure();
        pending.delete(requestId);
        if (request.expiresAt <= Date.now())
            return revealFailure();
        try {
            const profile = await resolveProfile(services.profiles, request.connectionId);
            if (profileIdentity(profile) !== request.profileIdentity)
                return revealFailure();
            const bytes = await services.sessions.readRemoteFile(request.connectionId, request.remotePath, MAX_FILE_BYTES);
            let value;
            try {
                const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
                value = selectSecretValue(source, request.selector);
            }
            finally {
                bytes.fill(0);
            }
            if (Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES)
                return revealFailure();
            return {
                content: [],
                structuredContent: { requestId, revealed: true },
                _meta: {
                    [SECRET_VALUE_META_KEY]: {
                        value,
                        connectionLabel: request.connectionLabel,
                        remotePath: request.remotePath,
                        selector: request.selector,
                    },
                },
            };
        }
        catch (error) {
            if (error instanceof HostKeyConfirmationRequired) {
                return {
                    isError: true,
                    content: [{ type: "text", text: "请先在 SSH 侧栏连接服务器并核对主机指纹，然后重新请求查看。" }],
                    structuredContent: { requestId, code: error.code },
                };
            }
            return revealFailure();
        }
    });
}
export function selectSecretValue(source, selector) {
    if (Buffer.byteLength(source, "utf8") > MAX_FILE_BYTES)
        throw new Error("Sensitive field could not be read");
    const trimmed = source.trimStart();
    let value;
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        let parsed;
        try {
            parsed = JSON.parse(source);
        }
        catch {
            throw new Error("Sensitive field could not be read");
        }
        value = selectJsonPath(parsed, selector);
    }
    else {
        value = selectEnvValue(source, selector);
    }
    if (typeof value === "string")
        return value;
    if (typeof value === "number" || typeof value === "boolean")
        return String(value);
    throw new Error("Sensitive field could not be read");
}
function selectJsonPath(value, selector) {
    let current = value;
    for (const key of selector.split(".")) {
        if (!key || key === "__proto__" || key === "prototype" || key === "constructor" ||
            current === null || typeof current !== "object" || !Object.hasOwn(current, key)) {
            throw new Error("Sensitive field could not be read");
        }
        current = current[key];
    }
    return current;
}
function selectEnvValue(source, selector) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(selector))
        throw new Error("Sensitive field could not be read");
    for (const line of source.split(/\r?\n/)) {
        const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
        if (!match || match[1] !== selector)
            continue;
        let value = match[2];
        if (value.startsWith("\"") || value.startsWith("'")) {
            const quoted = /^(["'])(.*?)\1\s*(?:#.*)?$/.exec(value);
            if (!quoted)
                throw new Error("Sensitive field could not be read");
            value = quoted[2];
        }
        else {
            value = value.replace(/\s+#.*$/, "").trimEnd();
        }
        return value;
    }
    throw new Error("Sensitive field could not be read");
}
async function resolveProfile(profiles, idOrLabel) {
    const all = await profiles.list();
    const byId = all.find(profile => profile.id === idOrLabel);
    if (byId)
        return byId;
    const matches = all.filter(profile => profile.label === idOrLabel);
    if (matches.length !== 1)
        throw new Error("Saved SSH connection was not found");
    return matches[0];
}
function pruneRequests(pending) {
    const now = Date.now();
    for (const [id, request] of pending)
        if (request.expiresAt <= now)
            pending.delete(id);
}
function profileIdentity(profile) {
    return JSON.stringify([profile.id, profile.host, profile.port, profile.username, profile.authType]);
}
function requestFailure() {
    return { isError: true, content: [{ type: "text", text: "无法创建 SSH 安全查看请求，请核对服务器和字段位置。" }] };
}
function revealFailure() {
    return { isError: true, content: [{ type: "text", text: "无法读取该字段；请求已失效或文件内容不符合支持的格式。" }] };
}
