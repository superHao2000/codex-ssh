import type { App as McpApp } from "@modelcontextprotocol/ext-apps";
import type { ConnectionSecret, ConnectionSummary, ProfileInput } from "../shared/schemas.js";
import type { SessionInfo, SessionChunk } from "../server/ssh/session-manager.js";

type ToolResult = {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
};

export class SshAppApi {
  constructor(private readonly bridge: McpApp) {}

  async listConnections(): Promise<ConnectionSummary[]> {
    const result = await this.call("ssh.profile.list", {});
    return (result.structuredContent?.connections as ConnectionSummary[] | undefined) ?? [];
  }

  async saveConnection(profile: ProfileInput, secret?: ConnectionSecret): Promise<void> {
    await this.call("ssh.profile.save", { profile, ...(secret ? { secret } : {}) });
  }

  async deleteConnection(connectionId: string): Promise<void> {
    await this.call("ssh.profile.delete", { connectionId });
  }

  async connect(connectionId: string, cols: number, rows: number, attemptId: string): Promise<
    | { session: SessionInfo }
    | { confirmation: { fingerprint: string; previousFingerprint?: string; state: "unknown" | "changed" } }
  > {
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
    const session = result.structuredContent?.session as SessionInfo | undefined;
    if (!session) throw new Error("SSH 服务没有返回终端会话");
    return { session };
  }

  async cancelConnect(attemptId: string): Promise<void> {
    await this.call("ssh.session.cancel_connect", { attemptId });
  }

  async acceptHostKey(connectionId: string, fingerprint: string): Promise<void> {
    await this.call("ssh.host_key.accept", { connectionId, fingerprint });
  }

  async send(sessionId: string, sequence: number, data: string): Promise<void> {
    await this.call("ssh.session.send", { sessionId, sequence, data });
  }

  async read(sessionId: string, afterSequence: number): Promise<{ chunks: SessionChunk[]; state: SessionInfo["state"]; agentState: SessionInfo["state"] }> {
    const result = await this.call("ssh.session.read", { sessionId, afterSequence, maxBytes: 65536, waitMs: 20000, coalesceMs: 0 });
    return {
      chunks: (result.structuredContent?.chunks as SessionChunk[] | undefined) ?? [],
      agentState: result.structuredContent?.agentState === "connected" ? "connected" : "disconnected",
      state: result.structuredContent?.state === "disconnected" ? "disconnected" : "connected",
    };
  }

  async resize(sessionId: string, cols: number, rows: number): Promise<void> {
    await this.call("ssh.session.resize", { sessionId, cols, rows });
  }

  async close(sessionId: string): Promise<void> {
    await this.call("ssh.session.close", { sessionId });
  }

  private async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const result = await this.callRaw(name, args);
    if (result.isError) throw new Error(textFrom(result) || "SSH 操作失败");
    return result;
  }

  private async callRaw(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    return await this.bridge.callServerTool({ name, arguments: args }) as ToolResult;
  }
}

function textFrom(result: ToolResult): string | undefined {
  return result.content?.find((item) => item.type === "text")?.text;
}
