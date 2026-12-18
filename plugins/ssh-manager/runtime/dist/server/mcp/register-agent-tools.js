import { z } from "zod";
import { HostKeyConfirmationRequired } from "../ssh/session-manager.js";
const connectionReadAnnotations = {
    title: "只读本机已保存连接",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
};
const remoteCommandAnnotations = {
    title: "在 SSH 服务器执行命令",
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
};
const maxParallelCommands = 4;
const maxParallelHosts = 4;
const maxCrossHostTargets = 10;
const maxCrossHostCommands = 20;
const maxBatchOutputBytes = 256 * 1024;
export function registerAgentTools(server, services) {
    server.registerTool("ssh.list_connections", {
        title: "列出已保存 SSH 连接",
        description: "仅当目标不明确或重名时列出已保存的服务器。已知 ID 或准确名称可直接执行。terminalState 和 agentState 分别表示本进程终端与 Agent 连接状态。",
        annotations: connectionReadAnnotations,
        inputSchema: z.object({}).strict(),
    }, async () => {
        const connections = (await services.profiles.list()).map((profile) => ({
            ...profile,
            ...services.sessions.connectionStates(profile.id),
        }));
        return {
            content: [{ type: "text", text: JSON.stringify(connections) }],
            structuredContent: { connections },
        };
    });
    const options = {
        connectionId: z.string().trim().min(1).describe("已保存的连接 ID 或唯一的完整连接名称"),
        timeoutMs: z.number().int().min(100).max(120000).optional(),
        maxOutputBytes: z.number().int().min(1024).max(4194304).optional(),
    };
    const batchOptions = {
        ...options,
        maxOutputBytes: z.number().int().min(1024).max(maxBatchOutputBytes).optional(),
    };
    const command = z.string().min(1).max(16384);
    const target = async (value) => {
        if (z.string().uuid().safeParse(value).success)
            return value;
        const matches = (await services.profiles.list()).filter(item => item.label === value);
        if (!matches.length)
            throw new Error("Saved SSH connection was not found");
        if (matches.length > 1)
            throw new Error("Multiple matching connections");
        return matches[0].id;
    };
    server.registerTool("ssh.run_command", {
        title: "执行 SSH 命令",
        description: "已知连接 ID 或完整名称时直接调用。自动复用连接。可执行任意远程命令，按用户授权使用；主机指纹首次出现或变化时须在侧栏确认。",
        annotations: remoteCommandAnnotations,
        inputSchema: z.object({ ...options, command }).strict(),
    }, async ({ connectionId, command, timeoutMs, maxOutputBytes }, { mcpReq }) => {
        try {
            const id = await target(connectionId);
            const result = await services.sessions.runCommand(id, command, timeoutMs, maxOutputBytes, () => {
                notifyQueued(mcpReq, "正在等待同一服务器上的命令完成…");
            });
            return { content: [{ type: "text", text: formatResult(result) + duration(result.timings) }], structuredContent: { connectionId: id, ...result } };
        }
        catch (error) {
            return failure(error);
        }
    });
    server.registerTool("ssh.run_commands", {
        title: "顺序执行 SSH 命令批次",
        description: "在同一服务器上按顺序执行 1 至 20 条命令并单独返回结果。它们共享一次连接，但前一条完成后才启动下一条；需使用上一条结果或有先后依赖时使用。该工具可执行任意命令，并不强制只读。",
        annotations: remoteCommandAnnotations,
        inputSchema: z.object({ ...batchOptions, commands: z.array(command).min(1).max(20) }).strict(),
    }, async ({ connectionId, commands, timeoutMs, maxOutputBytes }, { mcpReq }) => {
        try {
            const id = await target(connectionId);
            const batch = await services.sessions.runCommands(id, commands, timeoutMs, maxOutputBytes, () => {
                notifyQueued(mcpReq, "顺序批次正在等待同一服务器上的命令完成…");
            });
            return batchResponse(id, commands, batch);
        }
        catch (error) {
            return failure(error);
        }
    });
    server.registerTool("ssh.run_commands_parallel", {
        title: "并发执行 SSH 只读查询",
        description: "在同一服务器上并发执行最多 20 条彼此独立的只读查询，最多同时运行 4 条，并按输入顺序返回各自结果。只应传入用户已授权、互不依赖的只读查询；本工具不会分析或阻止有副作用的命令。超时或连接中断的命令不会自动重试。",
        annotations: remoteCommandAnnotations,
        inputSchema: z.object({ ...batchOptions, commands: z.array(command).min(1).max(20) }).strict(),
    }, async ({ connectionId, commands, timeoutMs, maxOutputBytes }, { mcpReq }) => {
        try {
            const id = await target(connectionId);
            const batch = await services.sessions.runCommandsParallel(id, commands, timeoutMs, maxOutputBytes, () => {
                notifyQueued(mcpReq, "并发查询正在等待同一服务器上的命令批次完成…");
            });
            return batchResponse(id, commands, batch);
        }
        catch (error) {
            return failure(error);
        }
    });
    server.registerTool("ssh.run_with_stdin", {
        title: "通过 SSH 标准输入运行命令",
        description: "把 stdin 文本直接写入远程命令的标准输入，不会先在服务器创建脚本文件。适用于明确指定解释器的短脚本，例如 bash -s 或 python3 -；stdin 最多 64 KiB。工具可执行任意远程命令，按用户授权使用。",
        annotations: remoteCommandAnnotations,
        inputSchema: z.object({ ...options, command, stdin: z.string().max(65_536) }).strict(),
    }, async ({ connectionId, command, stdin, timeoutMs, maxOutputBytes }, { mcpReq }) => {
        try {
            const id = await target(connectionId);
            const result = await services.sessions.runWithStdin(id, command, stdin, timeoutMs, maxOutputBytes, () => {
                notifyQueued(mcpReq, "标准输入命令正在等待同一服务器上的命令完成…");
            });
            return { content: [{ type: "text", text: formatResult(result) + duration(result.timings) }], structuredContent: { connectionId: id, ...result } };
        }
        catch (error) {
            return failure(error);
        }
    });
    const crossHostTarget = z.object({
        connectionId: z.string().trim().min(1).describe("已保存的连接 ID 或唯一的完整连接名称"),
        commands: z.array(command).min(1).max(maxCrossHostCommands),
    }).strict();
    server.registerTool("ssh.run_commands_across_connections", {
        title: "跨服务器批量查询",
        description: "对明确指定的 2 至 10 台已保存服务器执行查询。整批最多 20 条命令；每台服务器内部按顺序执行，最多并发处理 4 台服务器。逐台返回结果，单台失败不会取消其他目标。只用于用户明确授权的、相互独立的只读查询；工具不会判断命令副作用。",
        annotations: remoteCommandAnnotations,
        inputSchema: z.object({
            targets: z.array(crossHostTarget).min(2).max(maxCrossHostTargets),
            timeoutMs: z.number().int().min(100).max(120000).optional(),
            maxOutputBytes: z.number().int().min(1024).max(256 * 1024).optional(),
        }).strict().superRefine(({ targets }, context) => {
            const count = targets.reduce((total, item) => total + item.commands.length, 0);
            if (count > maxCrossHostCommands) {
                context.addIssue({ code: "custom", path: ["targets"], message: `Cross-server batches are limited to ${maxCrossHostCommands} commands` });
            }
        }),
    }, async ({ targets, timeoutMs, maxOutputBytes }, { mcpReq }) => {
        try {
            const profiles = await services.profiles.list();
            const prepared = targets.map((item) => {
                const byId = profiles.find(profile => profile.id === item.connectionId);
                if (byId)
                    return { connectionId: byId.id, label: byId.label, commands: item.commands };
                const matches = profiles.filter(profile => profile.label === item.connectionId);
                if (matches.length === 1)
                    return { connectionId: matches[0].id, label: matches[0].label, commands: item.commands };
                return {
                    connectionId: item.connectionId,
                    commands: item.commands,
                    error: matches.length ? "存在重名连接，请改用连接 ID。" : "未找到该连接，请核对服务器名称或连接 ID。",
                };
            });
            const frequencies = new Map();
            for (const item of prepared)
                if (!item.error)
                    frequencies.set(item.connectionId, (frequencies.get(item.connectionId) ?? 0) + 1);
            for (const item of prepared) {
                if (!item.error && frequencies.get(item.connectionId) > 1)
                    item.error = "同一批次不能重复指定同一服务器。";
            }
            const results = await mapConcurrent(prepared, maxParallelHosts, async (item) => {
                if (item.error)
                    return { connectionId: item.connectionId, label: item.label, error: item.error };
                try {
                    const batch = await services.sessions.runCommands(item.connectionId, item.commands, timeoutMs, maxOutputBytes, () => {
                        notifyQueued(mcpReq, `服务器「${item.label}」正在等待其命令队列…`);
                    });
                    return { connectionId: item.connectionId, label: item.label, ...batch, skipped: item.commands.length - batch.results.length };
                }
                catch (error) {
                    return { connectionId: item.connectionId, label: item.label, ...failureData(error) };
                }
            });
            const lines = results.map((item, index) => {
                const heading = `服务器 ${index + 1} · ${item.label ?? item.connectionId}`;
                if ("error" in item && item.error)
                    return `${heading}\n${item.error}`;
                const rows = "results" in item
                    ? item.results.map((result, resultIndex) => `命令 ${resultIndex + 1}\n${formatResult(result)}`)
                    : [];
                const skipped = "skipped" in item ? item.skipped : 0;
                if (skipped)
                    rows.push(`未执行剩余 ${skipped} 条命令。`);
                const totalMs = "timings" in item ? item.timings.totalMs : 0;
                return `${heading}\n${rows.join("\n\n")}\n耗时 ${totalMs} ms`;
            });
            return {
                content: [{ type: "text", text: lines.join("\n\n") }],
                structuredContent: { targets: results, concurrencyLimit: maxParallelHosts },
            };
        }
        catch {
            return failure(new Error("SSH operation failed"));
        }
    });
}
function formatResult(result) {
    return [
        result.stdout || "（无输出）",
        result.stderr && "标准错误\n" + result.stderr,
        result.error && "错误\n" + result.error,
        "退出码 " + (result.exitCode ?? "未知"),
        result.timedOut && "命令已超时，执行结果不确定",
        result.truncated && "输出已截断",
    ].filter(Boolean).join("\n");
}
function batchResponse(id, commands, batch) {
    const skipped = commands.length - batch.results.length;
    const lines = batch.results.map((item, index) => `命令 ${index + 1} · ${item.timings?.commandMs} ms\n${formatResult(item)}`);
    if (skipped)
        lines.push(`未执行剩余 ${skipped} 条命令。`);
    return {
        content: [{ type: "text", text: lines.join("\n\n") + duration(batch.timings) }],
        structuredContent: { connectionId: id, ...batch, skipped },
    };
}
function duration(t) {
    return t ? `\n耗时（毫秒）  排队 ${t.queueWaitMs} · 读取配置 ${t.profileReadMs} · ${t.reconnected ? "重连" : t.reused ? "复用" : "建连"} ${t.connectMs} · 执行 ${t.commandMs} · 总计 ${t.totalMs}` : "";
}
const errors = new Map([
    ["Multiple matching connections", "存在重名连接，请列出连接并核对目标 ID。"],
    ["Saved SSH connection was not found", "未找到该连接，请核对服务器名称或连接 ID。"],
    ["Unable to decrypt saved SSH credential", "本机无法解密凭据，请在侧栏重新保存。"],
    ["SSH authentication failed", "认证失败，请在侧栏检查登录方式和凭据。"],
    ["SSH authentication timed out", "SSH 认证超时，请检查网络。"],
    ["SSH connection failed", "SSH 连接失败，请检查服务器地址和网络。"],
    ["SSH command could not be started", "远端命令启动失败，请先核对执行状态。"],
    ["SSH command interrupted", "执行期间连接中断，命令结果未知。"],
]);
function failureData(error) {
    if (error instanceof HostKeyConfirmationRequired) {
        return {
            error: "请先在 SSH 侧栏核对并确认服务器主机指纹。",
            code: error.code,
            fingerprint: error.fingerprint,
            previousFingerprint: error.previousFingerprint,
            state: error.state,
        };
    }
    const message = error instanceof Error ? errors.get(error.message) : undefined;
    return { error: message ?? "SSH 操作未完成，请检查连接和命令参数。" };
}
function failure(error) {
    const result = failureData(error);
    if ("code" in result) {
        return {
            isError: true,
            content: [{ type: "text", text: result.error }],
            structuredContent: {
                code: result.code,
                fingerprint: result.fingerprint,
                previousFingerprint: result.previousFingerprint,
                state: result.state,
            },
        };
    }
    return { isError: true, content: [{ type: "text", text: result.error }] };
}
function notifyQueued(mcpReq, message) {
    const progressToken = mcpReq._meta?.progressToken;
    if (progressToken !== undefined) {
        void mcpReq.notify({ method: "notifications/progress", params: { progressToken, progress: 0, message } }).catch(() => undefined);
    }
}
async function mapConcurrent(items, concurrency, action) {
    const output = new Array(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (next < items.length) {
            const index = next++;
            output[index] = await action(items[index]);
        }
    }));
    return output;
}
