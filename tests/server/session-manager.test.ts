import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { startLocalSshServer } from "../fixtures/local-ssh-server.js";
import { ProfileStore } from "../../src/server/storage/profile-store.js";
import { HostKeyConfirmationRequired, SessionManager } from "../../src/server/ssh/session-manager.js";
import { HostKeyStore } from "../../src/server/storage/host-key-store.js";
import { createRequire } from "node:module";

const directories: string[] = [];
const servers: Array<{ close(): Promise<void> }> = [];
const managers: SessionManager[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(managers.splice(0).map((manager) => manager.shutdown()));
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })));
});

test("blocks authentication until the user explicitly trusts an unknown host key", async () => {
  const server = await startLocalSshServer();
  servers.push(server);
  const { manager, connectionId } = await createManager(server);
  await expect(manager.connect(connectionId, 80, 24)).rejects.toMatchObject({
    code: "HOST_KEY_CONFIRMATION_REQUIRED",
    fingerprint: server.fingerprint,
    state: "unknown",
  } satisfies Partial<HostKeyConfirmationRequired>);
  expect(server.authenticationAttempts).toBe(0);
});

async function trusted(options = {}, password?: string) {
  const server = await startLocalSshServer(options);
  servers.push(server);
  const setup = await createManager(server, password);
  await setup.hostKeys.accept(server.host, server.port, server.fingerprint);
  return { ...setup, server };
}

test("uses one verified transport for shell and exec with independent lifetimes and no repeated decryption", async () => {
  const { manager, connectionId, server, profiles } = await trusted();
  const decrypt = vi.spyOn(testVault, "unprotect");
  const session = await manager.connect(connectionId, 80, 24);
  expect(server.connections).toBe(1);
  expect(manager.connectionStates(connectionId)).toMatchObject({ agentState: "disconnected", terminalState: "connected" });
  const batch = await manager.runCommands(connectionId, ["first", "second"]);
  expect(await manager.read(session.sessionId,0)).toMatchObject({agentState:"connected"});
  expect(batch.results.map(r => r.stdout)).toEqual(["ran:first", "ran:second"]);
  expect(batch.timings).toMatchObject({ reused: true, connectMs: 0 });
  expect(manager.connectionStates(connectionId)).toMatchObject({ agentState: "connected", terminalState: "connected" });
  expect(server.connections).toBe(1);
  expect(decrypt).toHaveBeenCalledTimes(1);
  await manager.close(session.sessionId);
  expect(manager.connectionStates(connectionId)).toMatchObject({ agentState: "connected", terminalState: "disconnected" });
  await manager.runCommand(connectionId, "third");
  expect(server.connections).toBe(1);
  expect(decrypt).toHaveBeenCalledTimes(1);
  await profiles.save({ id: connectionId, label:"changed", host:server.host, port:server.port, username:"tester", authType:"password" }, { kind:"password", password:"changed-secret" });
  await expect(manager.runCommand(connectionId, "blocked")).rejects.toThrow("SSH authentication failed");
  expect(server.commands).not.toContain("blocked");
  expect(decrypt).toHaveBeenCalledTimes(2);
});

test("runs independent commands concurrently with a bound and returns results in input order", async () => {
  const { manager, connectionId, server } = await trusted({ execDelayMs: 40 });
  const commands = ["slow:first", "slow:second", "slow:third", "slow:fourth", "slow:fifth", "slow:sixth"];
  const batch = await manager.runCommandsParallel(connectionId, commands);
  expect(server.maxConcurrentExecs).toBe(4);
  expect(batch.results.map(result => result.stdout)).toEqual(commands.map(command => `ran:${command}`));
  expect(batch.timings.commandMs).toBeGreaterThan(0);
});

test("passes script data only over SSH command stdin and rejects oversized input before dispatch", async () => {
  const { manager, connectionId, server } = await trusted();
  const script = "printf 'hello from stdin'\nprintf 'second line'";
  const result = await manager.runWithStdin(connectionId, "read-stdin", script);
  expect(result.stdout).toBe(`stdin:${script}`);
  expect(server.commands).toEqual(["read-stdin"]);
  await expect(manager.runWithStdin(connectionId, "read-stdin", "x".repeat(65_537))).rejects.toThrow("SSH input exceeds the size limit");
  expect(server.commands).toEqual(["read-stdin"]);
});

test("uses one decrypt for a cold batch, coalesces simultaneous queries and reports queued work", async () => {
  const { manager, connectionId, server } = await trusted();
  const decrypt = vi.spyOn(testVault, "unprotect");
  const queued = vi.fn();
  const first = manager.runCommands(connectionId, ["a","b"]);
  const second = manager.runCommand(connectionId, "c", 1000, 1024, queued);
  const third = manager.runCommand(connectionId, "c", 1000, 1024);
  const [batch, one, two] = await Promise.all([first,second,third]);
  expect(queued).toHaveBeenCalledOnce();
  expect(batch.timings).toMatchObject({ reused: false, profileReadMs: expect.any(Number) });
  expect(one.timings!.totalMs).toBeGreaterThanOrEqual(one.timings!.queueWaitMs);
  expect(one).toEqual(two);
  expect(server.commands).toEqual(["a","b","c"]);
  expect(decrypt).toHaveBeenCalledTimes(1);
});

test("streams input before return, orders retries, preserves split UTF-8 and resizes the remote PTY", async () => {
  const { manager, connectionId, server } = await trusted();
  const session = await manager.connect(connectionId, 80, 24);
  const id = session.sessionId;
  const read = async () => (await manager.read(id,0)).chunks.map(c=>c.data).join("");
  await vi.waitFor(async () => expect(await read()).toContain("shell-ready"));
  const initial = await manager.read(id,0);
  const waiting = manager.read(id, initial.chunks.at(-1)!.sequence, 1024, 2000);
  await manager.send(id,"b",1);
  await manager.send(id,"d",0);
  await manager.send(id,"d",0);
  expect((await waiting).chunks[0]?.data).toContain("d");
  const bytes = Buffer.from("中文");
  server.output(bytes.subarray(0,2));
  server.output(bytes.subarray(2));
  await manager.resize(id,100,30);
  await vi.waitFor(async()=>expect(await read()).toContain("db中文"));
  await vi.waitFor(()=>expect(server.sizes).toEqual([[80,24],[100,30]]));
  server.output("x".repeat(140*1024)+"tail-marker");
  await vi.waitFor(async () => {
    const chunks = (await manager.read(id,0,131072)).chunks;
    expect(chunks.at(-1)?.data.endsWith("tail-marker")).toBe(true);
    expect(chunks[0]?.truncated).toBe(true);
  });
  server.endShell();
  await vi.waitFor(()=>expect(manager.isConnectionActive(connectionId)).toBe(false));
});

test("cancellation does not authenticate or leave a session", async () => {
  const { manager, connectionId, server } = await trusted();
  const attempt = "00000000-0000-4000-8000-000000000002";
  const promise = manager.connect(connectionId, 80, 24, attempt);
  manager.cancelConnect(attempt);
  await expect(promise).rejects.toThrow("SSH connection cancelled");
  expect(server.authenticationAttempts).toBe(0);
});

test("a changed fingerprint blocks both paths before authentication", async () => {
  const { manager, connectionId, server, hostKeys } = await trusted();
  await hostKeys.accept(server.host,server.port,"SHA256:old");
  await expect(manager.connect(connectionId,80,24)).rejects.toMatchObject({state:"changed",previousFingerprint:"SHA256:old"});
  await expect(manager.runCommand(connectionId,"a")).rejects.toMatchObject({state:"changed"});
  expect(server.authenticationAttempts).toBe(0);
});

test("uses a passphrase-protected private key for shell and agent without writing credentials to disk", async () => {
  const { utils } = createRequire(import.meta.url)("ssh2");
  const pair = utils.generateKeyPairSync("ed25519", { passphrase:"test-phrase",cipher:"aes256-cbc" });
  const { manager, connectionId, server, profiles } = await trusted({ userKey: Buffer.from(pair.public.split(" ")[1], "base64") });
  await profiles.save({ id:connectionId,label:"key",host:server.host,port:server.port,username:"tester",authType:"privateKey" }, { kind:"privateKey", privateKey:pair.private,passphrase:"test-phrase" });
  await manager.runCommand(connectionId,"check");
  await manager.connect(connectionId,80,24);
  expect(server.connections).toBe(1);
});

test("does not replay a rejected exec or a timed out command", async () => {
  const first = await trusted({ rejectExec:true });
  await expect(first.manager.runCommand(first.connectionId,"refused")).rejects.toThrow();
  expect(first.server.commands).toEqual(["refused"]);
  const second = await trusted();
  expect((await second.manager.runCommand(second.connectionId,"wait",150)).timedOut).toBe(true);
  expect(second.server.commands).toEqual(["wait"]);
});

test("reconnects once for a stale cached client before dispatch, without replaying prior commands", async () => {
  const { manager, connectionId, server } = await trusted();
  const { Client } = createRequire(import.meta.url)("ssh2");
  await manager.runCommand(connectionId, "before");
  vi.spyOn(Client.prototype,"exec").mockImplementationOnce(() => { throw new Error("Not connected"); });
  const result = await manager.runCommand(connectionId, "next");
  expect(result.timings?.reconnected).toBe(true);
  expect(server.commands).toEqual(["before","next"]);
  expect(server.connections).toBe(2);
});

test("opens concurrent shell and agent channels using the same handshake", async () => {
  const { manager, connectionId, server } = await trusted();
  const [session, command] = await Promise.all([manager.connect(connectionId,80,24),manager.runCommand(connectionId,"parallel")]);
  expect(command.stdout).toBe("ran:parallel");
  expect(session.state).toBe("connected");
  expect(server.connections).toBe(1);
  expect(server.commands).toEqual(["parallel"]);
});

test("reports safe errors for a rejected PTY and wrong password", async () => {
  const { manager, connectionId } = await trusted({ rejectShell: true });
  await expect(manager.connect(connectionId,80,24)).rejects.toThrow("SSH shell request failed");
  expect(manager.isConnectionActive(connectionId)).toBe(false);
  const another = await trusted({}, "wrong-secret");
  await expect(another.manager.connect(another.connectionId,80,24)).rejects.toThrow(/^SSH authentication failed$/);
});

async function createManager(server: Awaited<ReturnType<typeof startLocalSshServer>>, password = "fake-password") {
  const directory = await mkdtemp(join(tmpdir(), "codex-ssh-session-"));
  directories.push(directory);
  const hostKeys = new HostKeyStore(join(directory, "host-keys.json"));
  const profiles = new ProfileStore(join(directory, "profiles.json"), testVault);
  const profile = await profiles.save({
    label: "Loopback test",
    host: server.host,
    port: server.port,
    username: "tester",
    authType: "password",
  }, { kind: "password", password });
  const manager = new SessionManager(profiles, hostKeys);
  managers.push(manager);
  return { manager, connectionId: profile.id, hostKeys, profiles };
}

const testVault = {
  async protect(value: unknown) { return Buffer.from(JSON.stringify(value)).toString("base64"); },
  async unprotect(value: string) { return JSON.parse(Buffer.from(value, "base64").toString("utf8")); },
};

\n