import { spawnSync } from "node:child_process";
import { access, copyFile, cp, lstat, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workspaceRoot = packageRoot;
const runtimePath = resolve(packageRoot, "runtime");
const markerName = ".codex-ssh-runtime";
const markerContents = "generated runtime for @codex-ssh/ssh-manager\n";
const temporaryRoot = await mkdtemp(resolve(workspaceRoot, ".runtime-build-"));
const deploymentPath = resolve(temporaryRoot, "runtime");

async function verifyDeployment(path) {
  await Promise.all([
    access(resolve(path, "LICENSE")),
    access(resolve(path, "README.md")),
    access(resolve(path, "dist/server/index.js")),
    access(resolve(path, "launch-mcp.ps1")),
    access(resolve(path, "dist/ui/app.js")),
    access(resolve(path, "assets/ssh-icon.svg")),
    access(resolve(path, "node_modules/@modelcontextprotocol/server/package.json")),
    access(resolve(path, "node_modules/@openai/mcp-extensions/package.json")),
    access(resolve(path, "node_modules/ssh2/package.json")),
    access(resolve(path, "node_modules/@primno/dpapi/package.json")),
  ]);

  const dependency = await lstat(resolve(path, "node_modules/@modelcontextprotocol/server"));
  if (dependency.isSymbolicLink()) {
    throw new Error("The deployed MCP server dependency must be a real directory, not a link.");
  }
}

async function replaceGeneratedRuntime() {
  let runtimeExists = false;
  try {
    const stats = await lstat(runtimePath);
    runtimeExists = true;
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new Error(`Refusing to replace unexpected runtime target: ${runtimePath}`);
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  let previousRuntime;
  if (runtimeExists) {
    const marker = await readFile(resolve(runtimePath, markerName), "utf8");
    if (marker.replace(/\r?\n$/, "") !== markerContents.replace(/\r?\n$/, "")) {
      throw new Error(`Refusing to replace unrecognized runtime contents: ${runtimePath}`);
    }
    previousRuntime = resolve(temporaryRoot, "previous-runtime");
    await rename(runtimePath, previousRuntime);
  }

  try {
    try {
      await rename(deploymentPath, runtimePath);
    } catch (error) {
      // Windows can reject a directory rename while the freshly deployed tree
      // is still being scanned. Fall back to a recursive copy after the old
      // generated runtime has already been moved out of the way.
      if (!['EPERM', 'EACCES', 'ENOTEMPTY'].includes(error?.code)) throw error;
      await rm(runtimePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      await cp(deploymentPath, runtimePath, { recursive: true, force: true });
      await rm(deploymentPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
    await writeFile(resolve(runtimePath, markerName), markerContents, "utf8");
  } catch (error) {
    await rm(runtimePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
    if (previousRuntime) await rename(previousRuntime, runtimePath).catch(() => undefined);
    throw error;
  }

  if (previousRuntime) await rm(previousRuntime, { recursive: true });
}

try {
  const pnpmArgs = [
    "--config.node-linker=hoisted",
    "--filter=@codex-ssh/ssh-manager",
    "deploy",
    "--prod",
    "--legacy",
    deploymentPath,
  ];
  const pnpmScript = process.env.npm_execpath;
  if (!pnpmScript) {
    throw new Error("Run runtime packaging through the package's pnpm build script.");
  }
  // pnpm 11 legacy deploy overwrites this file with its production-only options.
  // Preserve the actual development installation for subsequent workspace commands.
  const workspaceStatePath = resolve(workspaceRoot, "node_modules/.pnpm-workspace-state-v1.json");
  const workspaceState = await readFile(workspaceStatePath).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  let result;
  try {
    // Windows may expose npm_execpath as either a native pnpm.exe or a JavaScript entry point.
    // Run JavaScript entry points through Node, and execute only the native .exe directly.
    const isNativeWindowsExecutable = process.platform === "win32" && /\.exe$/i.test(pnpmScript);
    const command = isNativeWindowsExecutable ? pnpmScript : process.execPath;
    const args = isNativeWindowsExecutable ? pnpmArgs : [pnpmScript, ...pnpmArgs];
    result = spawnSync(command, args, {
      cwd: packageRoot,
      stdio: "inherit",
    });
  } finally {
    if (workspaceState) await writeFile(workspaceStatePath, workspaceState);
  }

  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`pnpm deploy failed with exit code ${result.status ?? "unknown"}.`);
  }

  await Promise.all([
    copyFile(resolve(workspaceRoot, "LICENSE"), resolve(deploymentPath, "LICENSE")),
    copyFile(resolve(workspaceRoot, "README.md"), resolve(deploymentPath, "README.md")),
  ]);
  await verifyDeployment(deploymentPath);
  await replaceGeneratedRuntime();
  console.log("Self-contained SSH runtime packaged successfully.");
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}
