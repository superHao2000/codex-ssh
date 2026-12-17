import { createHash, generateKeyPairSync } from "node:crypto";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";

const require = createRequire(import.meta.url);
const { Server, utils } = require("ssh2") as any;

export async function startLocalSshServer(options: {
  password?: string;
  rejectShell?: boolean;
  rejectExec?: boolean;
  userKey?: Buffer;
  execDelayMs?: number;
  onExecStart?: () => void;
  onExecEnd?: () => void;
} = {}) {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const hostKey = privateKey.export({ type: "pkcs1", format: "pem" });
  const parsedHostKey = utils.parseKey(hostKey);
  const fingerprint = `SHA256:${createHash("sha256")
    .update(parsedHostKey.getPublicSSH())
    .digest("base64")
    .replace(/=+$/, "")}`;
  let connections = 0;
  const commands: string[] = [];
  const sizes: number[][] = [];
  let shell: any;
  let authenticationAttempts = 0;
  let activeExecs = 0;
  let maxConcurrentExecs = 0;

  const server = new Server({ hostKeys: [hostKey] }, (client: any) => {
    connections++;
    client.setNoDelay(true);
    client.on("error", () => undefined);
    client.on("authentication", (context: any) => {
      authenticationAttempts += 1;
      if (context.method === "publickey" && options.userKey?.equals(context.key.data)) return context.accept();
      if (
        context.method === "password" &&
        context.username === "tester" &&
        context.password === (options.password ?? "fake-password")
      ) context.accept();
      else context.reject();
    });
    client.on("ready", () => {
      client.on("session", (accept: () => any) => {
        const session = accept();
        session.on("pty", (acceptPty: () => void, _: unknown, info: any) => {
          sizes.push([info.cols, info.rows]);
          acceptPty();
        });
        session.on("window-change", (_accept: unknown, _: unknown, info: any) => sizes.push([info.cols, info.rows]));
        session.on("shell", (acceptShell: () => any, reject: () => void) => {
          if (options.rejectShell) return reject();
          const channel = shell = acceptShell();
          channel.write("shell-ready\r\n");
          channel.on("data", (data: Buffer) => channel.write(data));
        });
        session.on("exec", (acceptExec: () => any, reject: () => void, info: { command: string }) => {
          commands.push(info.command);
          activeExecs++;
          maxConcurrentExecs = Math.max(maxConcurrentExecs, activeExecs);
          options.onExecStart?.();
          if (options.rejectExec) {
            activeExecs--;
            options.onExecEnd?.();
            return reject();
          }
          const channel = acceptExec();
          channel.once("close", () => {
            activeExecs--;
            options.onExecEnd?.();
          });
          if (info.command === "wait") return;
          if (info.command === "read-stdin") {
            let input = "";
            channel.on("data", (data: Buffer) => { input += data.toString(); });
            channel.once("end", () => {
              channel.write(`stdin:${input}`);
              channel.exit(0);
              channel.end();
            });
            return;
          }
          let completed = false;
          const finish = () => {
            if (completed) return;
            completed = true;
            activeExecs--;
            options.onExecEnd?.();
            channel.write(`ran:${info.command}`);
            channel.stderr.write("synthetic-stderr");
            channel.exit(7);
            channel.end();
          };
          if (options.execDelayMs) setTimeout(finish, options.execDelayMs);
          else finish();
        });
      });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  return {
    host: "127.0.0.1",
    port: address.port,
    fingerprint,
    get connections() { return connections; },
    get maxConcurrentExecs() { return maxConcurrentExecs; },
    commands, sizes,
    output: (data: string | Buffer) => shell.write(data),
    endShell: () => shell.end(),
    get authenticationAttempts() { return authenticationAttempts; },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
