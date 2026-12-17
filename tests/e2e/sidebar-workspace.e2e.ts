import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, test } from "@playwright/test";
import { createServer } from "../../src/server/index.js";
import { startLocalSshServer } from "../fixtures/local-ssh-server.js";

const hostUrl = "https://ssh-workspace.test/";
const resourceUrl = new URL("app", hostUrl).href;
const hostHtml = `<!doctype html>
<title>SSH host</title>
<script>
  addEventListener("message", async ({ source, data }) => {
    if (source !== document.querySelector("iframe").contentWindow || data?.jsonrpc !== "2.0") return;
    let result;
    if (data.method === "ui/initialize") {
      result = { protocolVersion: "2026-01-26", hostInfo: { name: "SSH host", version: "1" }, hostCapabilities: { serverTools: {} }, hostContext: { displayMode: "fullscreen", availableDisplayModes: ["fullscreen"], theme: "light", locale: "zh-CN", styles: { variables: { "--color-background-primary": "rgb(240, 241, 242)", "--color-text-primary": "rgb(30, 31, 32)" } } } };
    } else if (data.method === "tools/call") result = await window.callMcpTool(data.params);
    else return;
    source.postMessage({ jsonrpc: "2.0", id: data.id, result }, "*");
  });
  addEventListener("ssh-test-host-context", ({ detail }) => {
    document.querySelector("iframe").contentWindow.postMessage({
      jsonrpc: "2.0",
      method: "ui/notifications/host-context-changed",
      params: detail
    }, "*");
  });
</script>
<iframe title="SSH 管理器" src="/app" sandbox="allow-scripts" style="width:100%;height:760px;border:0"></iframe>`;

test("saves a password connection and opens a trusted SSH terminal in the Codex App", async ({ page }, testInfo) => {
  const directory = await mkdtemp(join(tmpdir(), "codex-ssh-sidebar-"));
  const ssh = await startLocalSshServer();
  const server = createServer({
    profilePath: join(directory, "profiles.json"),
    hostKeyPath: join(directory, "host-keys.json"),
    vault: {
      async protect(value: unknown) { return Buffer.from(JSON.stringify(value)).toString("base64"); },
      async unprotect(value: string) { return JSON.parse(Buffer.from(value, "base64").toString("utf8")); },
    },
  });
  const client = new Client({ name: "sidebar-e2e", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const toolCalls: string[] = [];
  const browserErrors: string[] = [];

  try {
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error) => browserErrors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") browserErrors.push(message.text()); });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const { contents: [resource] } = await client.readResource({ uri: "ui://ssh-manager/workspace/v2" });
    if (!resource || !("text" in resource)) throw new Error("Missing SSH App resource");
    await page.exposeFunction("callMcpTool", async (params: Parameters<Client["callTool"]>[0]) => {
      toolCalls.push(params.name);
      return client.callTool(params);
    });
    await page.route("**/*", async (route) => {
      if (route.request().url() === hostUrl) {
        await route.fulfill({ contentType: "text/html; charset=utf-8", body: hostHtml });
      } else if (route.request().url() === resourceUrl) {
        await route.fulfill({
          contentType: "text/html; charset=utf-8",
          headers: { "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'" },
          body: resource.text,
        });
      } else await route.abort();
    });
    await page.goto(hostUrl);
    const app = page.frameLocator('iframe[title="SSH 管理器"]');

    await expect(app.getByRole("heading", { name: "SSH 连接" })).toBeVisible();
    await expect.poll(() => app.locator(".ssh-app").evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
    await expect.poll(() => app.locator(".ssh-app").evaluate((element) => parseFloat(getComputedStyle(element).paddingTop))).toBeLessThanOrEqual(12);
    await expect.poll(() => app.locator("html").getAttribute("data-theme")).toBe("light");
    await expect.poll(() => app.locator("html").evaluate((element) => getComputedStyle(element).getPropertyValue("--color-background-primary").trim())).toBe("rgb(240, 241, 242)");
    await app.getByRole("button", { name: "新建连接" }).click();
    await app.getByLabel("连接名称").fill("本机测试服务器");
    await app.getByLabel("主机地址").fill(ssh.host);
    await app.getByLabel("端口").fill(String(ssh.port));
    await app.getByLabel("用户名").fill("tester");
    await page.screenshot({path:testInfo.outputPath("form.png")});
    await app.getByLabel("密码").fill("fake-password");
    await expect(app.getByRole("form", { name: "SSH 连接" })).toBeVisible();
    await app.getByRole("button", { name: "保存连接" }).click();
    await page.screenshot({ path: testInfo.outputPath("after-save-click.png") });
    expect(browserErrors).toEqual([]);
    await expect.poll(() => toolCalls).toEqual(["ssh.profile.list", "ssh.profile.save", "ssh.profile.list"]);
    await expect(app.getByText("本机测试服务器")).toBeVisible();
    await app.getByRole("button", { name: "新建连接" }).click();
    await expect(app.getByRole("form", { name: "SSH 连接" })).toBeVisible();
    await app.getByRole("button", { name: "连接", exact: true }).click();

    await expect(app.getByRole("dialog")).toContainText(ssh.fingerprint);
    await app.getByRole("button", { name: "确认指纹并连接" }).click();
    await expect(app.getByRole("status")).toContainText("已连接", { timeout: 10_000 });
    await expect(app.getByRole("form", { name: "SSH 连接" })).toBeHidden();
    await expect(app.locator(".xterm")).toBeVisible();
    await expect.poll(() => app.locator(".terminal-container").evaluate((element) => {
      const rows = element.querySelector(".xterm-rows");
      if (!rows?.lastElementChild) return Number.POSITIVE_INFINITY;
      const row = rows.lastElementChild.getBoundingClientRect();
      const container = element.getBoundingClientRect();
      return Math.max(0, row.bottom - container.bottom);
    })).toBeLessThanOrEqual(1);
    await expect(app.getByText("Agent 未连接", {exact: true})).toBeVisible();
    await expect(app.locator(".terminal-titlebar")).toHaveCount(0);
    await expect(app.getByRole("button", {name:"收起连接列表"})).toBeVisible();
    await app.getByRole("button", {name:"收起连接列表"}).click();
    await expect(app.locator(".connection-sidebar")).toBeHidden();
    await app.getByRole("button", {name:"展开连接列表"}).click();
    await page.screenshot({path:testInfo.outputPath("light.png")});
    const terminalInput = app.locator(".xterm-helper-textarea");
    await terminalInput.pressSequentially("typed-before-enter");
    await expect(app.locator(".terminal-container .xterm-rows")).toContainText("typed-before-enter");
    const samples: number[] = [];
    for (const key of "0123456789") {
      const start = performance.now();
      await terminalInput.press(key);
      await app.locator(".xterm-rows").evaluate((el, expected) => {
        if (el.textContent?.includes(expected)) return;
        return new Promise<void>((resolve,reject) => {
          const timer = setTimeout(() => { observer.disconnect(); reject(new Error("missing echo")); }, 2000);
          const observer = new MutationObserver(() => {
            if (el.textContent?.includes(expected)) { clearTimeout(timer); observer.disconnect(); resolve(); }
          });
          observer.observe(el,{subtree:true,childList:true,characterData:true});
        });
      }, "typed-before-enter" + "0123456789".slice(0,Number(key)+1));
      samples.push(performance.now()-start);
    }
    samples.sort((a,b)=>a-b);
    console.log("Local echo (ms), n=10, median", ((samples[4]+samples[5])/2).toFixed(1), "max", samples[9].toFixed(1));
    await terminalInput.press("Enter");
    await app.locator(".xterm-screen").click({ button: "right", position: { x: 80, y: 40 } });
    await expect(app.getByRole("menu")).toBeVisible();
    await expect(app.getByRole("menuitem", { name: "复制" })).toBeDisabled();
    await expect(app.getByRole("menuitem", { name: "粘贴" })).toBeVisible();
    await expect(app.getByRole("menuitem", { name: "全选" })).toBeVisible();
    await app.getByRole("menuitem", { name: "全选" }).click();
    await app.locator(".xterm-screen").click({ button: "right", position: { x: 80, y: 40 } });
    await expect(app.getByRole("menuitem", { name: "复制" })).toBeEnabled();
    await app.getByRole("menuitem", { name: "复制" }).click();
    const callsBeforeContextChange = [...toolCalls];
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("ssh-test-host-context", { detail: { theme: "dark", locale: "en-US", styles: { variables: { "--color-background-primary": "rgb(20, 21, 22)" } } } })));
    await expect.poll(() => app.locator("html").getAttribute("data-theme")).toBe("dark");
    await expect.poll(() => app.locator("html").evaluate((element) => getComputedStyle(element).getPropertyValue("--color-background-primary").trim())).toBe("rgb(20, 21, 22)");
    await expect(app.locator(".ssh-app")).toHaveAttribute("data-theme", "dark");
    await expect(app.locator(".ssh-app")).toHaveAttribute("lang", "en");
    await expect(app.getByRole("heading", { name: "Saved connections" })).toBeVisible();
    await expect(app.getByRole("status")).toContainText("SSH connected");
    await expect(app.getByRole("button", { name: "Disconnect" })).toBeVisible();
    expect(toolCalls.slice(callsBeforeContextChange.length).filter((name) => name !== "ssh.session.read" && name !== "ssh.session.send")).toEqual([]);
    await app.getByRole("button", { name: "New connection" }).click();
    await expect(app.getByRole("form", { name: "SSH connection" })).toBeVisible();
    await expect(app.locator(".xterm")).toBeVisible();
    await app.getByRole("button", { name: "Back to terminal" }).click();
    await expect(app.getByRole("form")).toBeHidden();
    await page.screenshot({path:testInfo.outputPath("dark.png")});
    await expect.poll(() => app.locator(".terminal-container").evaluate(el => Number(getComputedStyle(el).color.match(/\d+/)?.[0]))).toBeGreaterThan(160);
    const lastEcho = "bulk-output-ready";
    ssh.output(("test-输出\r\n").repeat(6500) + lastEcho);
    await expect(app.locator(".xterm-rows")).toContainText(lastEcho);
    expect(await app.locator(".xterm-rows").textContent()).not.toContain("�");
    await client.callTool({name:"ssh.run_command",arguments:{connectionId:"本机测试服务器",command:"status"}});
    const listCount = toolCalls.filter(name => name === "ssh.profile.list").length;
    await expect(app.getByText("Agent connected",{exact:true})).toBeVisible();
    expect(ssh.connections).toBe(2);
    expect(toolCalls.filter(name => name === "ssh.profile.list")).toHaveLength(listCount);
    await page.screenshot({path:testInfo.outputPath("bulk.png")});
    await page.setViewportSize({width:400,height:790});
    await expect.poll(()=>app.locator(".ssh-app").evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({path:testInfo.outputPath("narrow.png")});
    await page.setViewportSize({width:1280,height:800});
    await expect(app.locator(".xterm")).toBeVisible();
    await expect(app.getByRole("button", { name: "Edit 本机测试服务器" })).toBeDisabled();
    await app.getByRole("button", { name: "Disconnect" }).click();
    await expect(app.locator(".xterm")).toHaveCount(0);
    await expect.poll(()=>toolCalls.filter(n=>n==="ssh.session.close").length).toBe(1);
    expect(browserErrors).toEqual([]);
  } finally {
    await client.close();
    await server.close();
    await ssh.close();
    await rm(directory, { recursive: true, force: true });
  }
});
