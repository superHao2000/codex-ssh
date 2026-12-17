import type { ClientChannel } from "ssh2";
import type { ConnectionPool, Transport } from "./connection-pool.js";

type Timings = {
  queueWaitMs: number;
  profileReadMs: number;
  connectMs: number;
  commandMs: number;
  totalMs: number;
  reused: boolean;
  reconnected: boolean;
};
export type CommandResult = {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  truncated: boolean;
  error?: string;
  timings?: Timings;
};
type Batch = { results: CommandResult[]; timings: Timings };
type CommandTask = { command: string; stdin?: string };
type ExecutionMode = "sequential" | "parallel";
const limit = 64 * 1024;
const stdinLimit = 64 * 1024;
const parallelLimit = 4;

export class AgentCommands {
  private readonly queues = new Map<string, Promise<void>>();
  private readonly inFlight = new Map<string, Promise<Batch>>();
  constructor(private pool: ConnectionPool) {}

  async runCommand(id: string, command: string, timeoutMs = 30_000, maxBytes = limit, onQueued?: () => void): Promise<CommandResult> {
    const batch = await this.enqueue(id, [{ command }], timeoutMs, maxBytes, "sequential", onQueued);
    return { ...batch.results[0]!, timings: batch.timings };
  }

  async runCommands(id: string, commands: string[], timeoutMs = 30_000, maxBytes = limit, onQueued?: () => void): Promise<Batch> {
    if (commands.length < 1 || commands.length > 20) throw new Error("Invalid batch size");
    return this.enqueue(id, commands.map(command => ({ command })), timeoutMs, maxBytes, "sequential", onQueued);
  }

  async runCommandsParallel(id: string, commands: string[], timeoutMs = 30_000, maxBytes = limit, onQueued?: () => void): Promise<Batch> {
    if (commands.length < 1 || commands.length > 20) throw new Error("Invalid batch size");
    return this.enqueue(id, commands.map(command => ({ command })), timeoutMs, maxBytes, "parallel", onQueued);
  }

  async runWithStdin(id: string, command: string, stdin: string, timeoutMs = 30_000, maxBytes = limit, onQueued?: () => void): Promise<CommandResult> {
    validateAgentCommand(command, timeoutMs, maxBytes);
    if (Buffer.byteLength(stdin, "utf8") > stdinLimit) throw new Error("SSH input exceeds the size limit");
    const batch = await this.enqueue(id, [{ command, stdin }], timeoutMs, maxBytes, "sequential", onQueued);
    return { ...batch.results[0]!, timings: batch.timings };
  }

  private async enqueue(id: string, tasks: CommandTask[], timeoutMs: number, maxBytes: number, mode: ExecutionMode, onQueued?: () => void): Promise<Batch> {
    for (const task of tasks) validateAgentCommand(task.command, timeoutMs, maxBytes);
    const key = JSON.stringify([id, tasks, timeoutMs, maxBytes, mode]);
    const existing = this.inFlight.get(key);
    if (existing) {
      onQueued?.();
      return existing;
    }
    const start = Date.now();
    const previous = this.queues.get(id);
    if (previous) onQueued?.();
    const job = (previous ?? Promise.resolve()).then(() => this.execute(id, tasks, timeoutMs, maxBytes, mode, start));
    const tail = job.then(() => {}, () => {});
    this.queues.set(id, tail);
    this.inFlight.set(key, job);
    try { return await job; }
    finally {
      if (this.queues.get(id) === tail) this.queues.delete(id);
      this.inFlight.delete(key);
    }
  }

  private async execute(id: string, tasks: CommandTask[], timeoutMs: number, maxBytes: number, mode: ExecutionMode, start: number): Promise<Batch> {
    const queueWaitMs = Date.now() - start;
    let { entry, reused, profileReadMs, connectMs } = await this.pool.acquire(id, "agent");
    let reconnected = false;
    const results: CommandResult[] = [];
    let commandMs = 0;
    if (mode === "parallel") {
      const commandStarted = Date.now();
      let nextIndex = 0;
      const worker = async () => {
        while (nextIndex < tasks.length) {
          const index = nextIndex++;
          const task = tasks[index]!;
          const started = Date.now();
          let result: CommandResult;
          try {
            result = await executeOnce(entry, task.command, timeoutMs, maxBytes, task.stdin);
          } catch (error) {
            result = {
              stdout: "", stderr: "", exitCode: null, timedOut: false, truncated: false,
              error: error instanceof NotDispatched ? "命令尚未发送到服务器。" : "命令执行中断，执行结果未知。",
            };
          }
          const elapsed = Date.now() - started;
          results[index] = { ...result, timings: { queueWaitMs: 0, profileReadMs: 0, connectMs: 0,
            commandMs: elapsed, totalMs: elapsed, reused, reconnected: false } };
        }
      };
      await Promise.all(Array.from({ length: Math.min(parallelLimit, tasks.length) }, worker));
      commandMs = Date.now() - commandStarted;
      return { results, timings: { queueWaitMs, profileReadMs, connectMs, commandMs, reused, reconnected, totalMs: Date.now() - start } };
    }

    for (const task of tasks) {
      let started = Date.now();
      let result: CommandResult;
      try {
        result = await executeOnce(entry, task.command, timeoutMs, maxBytes, task.stdin);
      } catch (error) {
        // A callback error after exec was sent is ambiguous. Only retry a proven pre-dispatch failure.
        if (!(error instanceof NotDispatched) || reconnected || (!reused && !results.length)) throw error;
        this.pool.drop(id, entry);
        const next = await this.pool.acquire(id, "agent");
        entry = next.entry;
        profileReadMs += next.profileReadMs;
        connectMs += next.connectMs;
        reconnected = true;
        started = Date.now();
        result = await executeOnce(entry, task.command, timeoutMs, maxBytes, task.stdin);
      }
      const elapsed = Date.now() - started;
      commandMs += elapsed;
      results.push({ ...result, timings: { queueWaitMs: 0, profileReadMs: 0, connectMs: 0,
        commandMs: elapsed, totalMs: elapsed, reused: reused || results.length > 0, reconnected: false } });
      if (result.timedOut || !entry.connected) break;
    }
    return { results, timings: { queueWaitMs, profileReadMs, connectMs, commandMs, reused, reconnected, totalMs: Date.now() - start } };
  }
}

class NotDispatched extends Error {}

function executeOnce(entry: Transport, command: string, timeoutMs: number, maxBytes: number, stdin?: string) {
  return new Promise<CommandResult>((resolve, reject) => {
    let stream: ClientChannel | undefined;
    const out: Buffer[] = [], err: Buffer[] = [];
    let remaining = maxBytes;
    let truncated = false;
    let settled = false;
    const collect = (target: Buffer[], data: Buffer) => {
      if (data.length > remaining) truncated = true;
      if (remaining > 0) target.push(data.subarray(0, remaining));
      remaining = Math.max(0, remaining - data.length);
    };
    const finish = (exitCode: number | null, timedOut = false, error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      entry.client.off("close", lost);
      if (error) reject(error);
      else resolve({ stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString(), exitCode: exitCode ?? null, timedOut, truncated });
    };
    const lost = () => finish(null, false, new Error("SSH command interrupted"));
    const timer = setTimeout(() => {
      finish(null, true);
      stream?.close();
    }, timeoutMs);
    entry.client.once("close", lost);
    try {
      if (!entry.connected) throw new NotDispatched();
      entry.client.exec(command, (error, channel) => {
        if (settled) return void channel?.close();
        if (error) return finish(null, false, new Error("SSH command could not be started"));
        stream = channel;
        channel.on("data", (data: Buffer) => collect(out, data));
        channel.stderr.on("data", (data: Buffer) => collect(err, data));
        channel.on("error", lost);
        channel.once("close", (code: number) => finish(code));
        if (stdin !== undefined) channel.end(stdin);
      });
    } catch (error) {
      const stale = error instanceof NotDispatched || (error instanceof Error && error.message === "Not connected");
      finish(null, false, stale ? new NotDispatched("SSH connection failed") : new Error("SSH command could not be started"));
    }
  });
}

function validateAgentCommand(command: string, timeoutMs: number, maxOutputBytes: number): void {
  if (!command.trim()) throw new Error("A remote command is required");
  if (Buffer.byteLength(command, "utf8") > 16 * 1024) throw new Error("Remote command exceeds the size limit");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) {
    throw new Error("Command timeout must be from 100 to 120000 milliseconds");
  }
  if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 1024 || maxOutputBytes > 4 * 1024 * 1024) {
    throw new Error("Command output limit must be from 1024 to 4194304 bytes");
  }
}

\n