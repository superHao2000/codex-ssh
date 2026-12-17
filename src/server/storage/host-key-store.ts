import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

type TrustedHostKey = { host: string; port: number; fingerprint: string };
export type HostKeyState = "unknown" | "trusted" | "changed";

export function defaultHostKeyStorePath(): string {
  return join(process.env.LOCALAPPDATA ?? homedir(), "CodexSshManager", "known-hosts.json");
}

export class HostKeyStore {
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  async inspect(host: string, port: number, fingerprint: string): Promise<HostKeyState> {
    const known = (await this.read()).find((entry) => entry.host === normalizeHost(host) && entry.port === port);
    if (!known) return "unknown";
    return known.fingerprint === fingerprint ? "trusted" : "changed";
  }

  async getAcceptedFingerprint(host: string, port: number): Promise<string | null> {
    return (await this.read()).find((entry) => entry.host === normalizeHost(host) && entry.port === port)?.fingerprint ?? null;
  }

  async accept(host: string, port: number, fingerprint: string): Promise<void> {
    if (!host.trim() || !Number.isInteger(port) || port < 1 || port > 65535 || !fingerprint.trim()) {
      throw new Error("A valid host and fingerprint are required");
    }
    await this.enqueue(async () => {
      const entries = await this.read();
      const entry: TrustedHostKey = { host: normalizeHost(host), port, fingerprint };
      const index = entries.findIndex((item) => item.host === entry.host && item.port === port);
      if (index >= 0) entries[index] = entry;
      else entries.push(entry);
      const temporaryPath = join(dirname(this.filePath), `.host-keys-${randomUUID()}.tmp`);
      try {
        await mkdir(dirname(this.filePath), { recursive: true });
        await writeFile(temporaryPath, JSON.stringify(entries), { encoding: "utf8", mode: 0o600, flag: "wx" });
        await rename(temporaryPath, this.filePath);
      } catch {
        const { rm } = await import("node:fs/promises");
        await rm(temporaryPath, { force: true }).catch(() => undefined);
        throw new Error("Unable to save trusted SSH host key");
      }
    });
  }

  private async read(): Promise<TrustedHostKey[]> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.filePath, "utf8"));
      if (!Array.isArray(parsed)) throw new Error("invalid store");
      return parsed.filter((entry): entry is TrustedHostKey =>
        typeof entry?.host === "string" && Number.isInteger(entry?.port) &&
        typeof entry?.fingerprint === "string",
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new Error("Unable to read trusted SSH host keys");
    }
  }

  private async enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.writeQueue.then(work);
    this.writeQueue = result.then(() => undefined, () => undefined);
    return result;
  }
}

function normalizeHost(host: string): string {
  return host.trim().toLocaleLowerCase("en-US");
}
