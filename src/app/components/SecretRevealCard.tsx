import type { App as McpApp } from "@modelcontextprotocol/ext-apps";
import { useEffect, useRef, useState } from "react";
import { resolveLocale, resolveTheme, type AppLocale, type AppTheme } from "../host-context.js";
import { SECRET_REQUEST_META_KEY, SECRET_VALUE_META_KEY } from "../../shared/secret-card.js";

type SecretRequest = {
  requestId: string;
  connectionLabel: string;
  remotePath: string;
  selector: string;
  capability: string;
};

type SafeToolResult = {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
};

export function SecretRevealCard({ bridge }: { bridge?: McpApp }) {
  const [request, setRequest] = useState<SecretRequest | null>(null);
  const [value, setValue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [consumed, setConsumed] = useState(false);
  const [error, setError] = useState("");
  const [locale, setLocale] = useState<AppLocale>(() => resolveLocale(undefined, typeof navigator === "undefined" ? undefined : navigator.language));
  const [theme, setTheme] = useState<AppTheme>(() => resolveTheme(undefined, typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches === true));
  const localeRef = useRef(locale);
  const activeRef = useRef(false);
  const busyRef = useRef(false);
  const versionRef = useRef(0);
  useEffect(() => { localeRef.current = locale; }, [locale]);

  useEffect(() => {
    if (!bridge) return;
    let active = true;
    activeRef.current = true;
    const appliedVariables = new Set<string>();
    const onToolResult = (raw: unknown) => {
      const result = raw as SafeToolResult;
      // Reveal responses carry the secret only in UI-private metadata. Do not
      // mistake that result for a new request and clear the displayed value.
      if (!active || result._meta?.[SECRET_VALUE_META_KEY]) return;
      if (result.isError) {
        setError(localeRef.current === "zh-CN" ? "无法准备安全查看请求。" : "Could not prepare the secure reveal request.");
        return;
      }
      const data = result.structuredContent;
      if (!data || typeof data.requestId !== "string") return;
      const privateRequest = result._meta?.[SECRET_REQUEST_META_KEY] as { capability?: unknown } | undefined;
      if (typeof privateRequest?.capability !== "string" || !/^[a-f0-9]{64}$/.test(privateRequest.capability)) {
        setError(localeRef.current === "zh-CN" ? "宿主未提供卡片专属凭证，已停止读取。" : "The host did not provide the private card credential. Reading was blocked.");
        return;
      }
      const next: SecretRequest = {
        requestId: data.requestId,
        connectionLabel: typeof data.connectionLabel === "string" ? data.connectionLabel : "SSH",
        remotePath: typeof data.remotePath === "string" ? data.remotePath : "",
        selector: typeof data.selector === "string" ? data.selector : "",
        capability: privateRequest.capability,
      };
      versionRef.current++;
      busyRef.current = false;
      setRequest(next);
      setValue(null);
      setBusy(false);
      setConsumed(false);
      setError("");
    };
    const onHostContext = (patch: NonNullable<ReturnType<McpApp["getHostContext"]>>) => {
      const context = { ...bridge.getHostContext(), ...patch };
      setTheme(resolveTheme(context.theme, window.matchMedia?.("(prefers-color-scheme: dark)").matches === true));
      setLocale(resolveLocale(context.locale, navigator.language));
      for (const [name, val] of Object.entries(context.styles?.variables ?? {})) {
        if (!name.startsWith("--") || typeof val !== "string") continue;
        document.documentElement.style.setProperty(name, val);
        appliedVariables.add(name);
      }
    };
    const clearValue = () => {
      versionRef.current++;
      busyRef.current = false;
      setBusy(false);
      setValue(null);
    };
    const onVisibility = () => { if (document.hidden) clearValue(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", clearValue);

    bridge.ontoolresult = onToolResult;
    bridge.onhostcontextchanged = onHostContext;
    void bridge.connect().then(() => {
      if (active) onHostContext(bridge.getHostContext() ?? {});
    }).catch(() => {
      if (active) setError(localeRef.current === "zh-CN" ? "无法连接 Codex 安全卡片。" : "Could not connect the secure card to Codex.");
    });

    return () => {
      active = false;
      activeRef.current = false;
      versionRef.current++;
      if (bridge.ontoolresult === onToolResult) bridge.ontoolresult = undefined;
      bridge.onhostcontextchanged = undefined;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", clearValue);
      for (const name of appliedVariables) document.documentElement.style.removeProperty(name);
    };
  }, [bridge]);

  useEffect(() => {
    if (value === null) return;
    const timer = window.setTimeout(() => setValue(null), 60_000);
    return () => window.clearTimeout(timer);
  }, [value]);

  async function reveal() {
    if (!bridge || !request || busyRef.current || consumed) return;
    busyRef.current = true;
    const version = versionRef.current;
    setBusy(true);
    setConsumed(true);
    setError("");
    try {
      const result = await bridge.callServerTool({ name: "ssh.secret.reveal", arguments: { requestId: request.requestId, capability: request.capability } }) as SafeToolResult;
      if (!activeRef.current || versionRef.current !== version || document.hidden) return;
      if (result.isError) {
        if (result.structuredContent?.code === "HOST_KEY_CONFIRMATION_REQUIRED") {
          setError(locale === "zh-CN"
            ? "请先在 SSH 管理器中连接此服务器并核对主机指纹，再让 Agent 重新创建卡片。"
            : "Connect to this server and verify its host key in SSH Manager, then ask the agent to create a new card.");
          return;
        }
        throw new Error("reveal-failed");
      }
      const secret = result._meta?.[SECRET_VALUE_META_KEY] as { value?: unknown } | undefined;
      if (!secret || typeof secret.value !== "string") throw new Error("reveal-failed");
      setValue(secret.value);
    } catch {
      if (activeRef.current && versionRef.current === version) setError(locale === "zh-CN" ? "读取失败或请求已过期。请让 Agent 重新创建卡片。" : "Read failed or the request expired. Ask the agent to create a new card.");
    } finally {
      if (activeRef.current && versionRef.current === version) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }

  const zh = locale === "zh-CN";
  return (
    <article className="secret-card" data-theme={theme} lang={locale} aria-label={zh ? "SSH 敏感值安全卡片" : "SSH secure secret card"}>
      <header className="secret-card-header">
        <span className="secret-card-mark" aria-hidden="true">◆</span>
        <div>
          <h2>{zh ? "敏感值安全显示" : "Secure secret reveal"}</h2>
          <p>{zh ? "仅在你确认后读取" : "Read only after your confirmation"}</p>
        </div>
        <span className="secret-card-lock" title={zh ? "值不会放入模型可见的工具结果" : "Value is excluded from model-visible tool output"} aria-label={zh ? "受保护" : "Protected"}>●</span>
      </header>

      {request ? (
        <div className="secret-card-body">
          <dl className="secret-card-source">
            <div><dt>{zh ? "服务器" : "Server"}</dt><dd>{request.connectionLabel}</dd></div>
            <div><dt>{zh ? "文件" : "File"}</dt><dd title={request.remotePath}>{request.remotePath}</dd></div>
            <div><dt>{zh ? "字段" : "Field"}</dt><dd>{request.selector}</dd></div>
          </dl>
          {value === null && (!consumed || busy) ? (
            <button className="secret-card-action" type="button" onClick={() => void reveal()} disabled={busy}>
              {busy ? (zh ? "正在安全读取…" : "Reading securely…") : (zh ? "确认并显示实际值" : "Confirm and reveal value")}
            </button>
          ) : value !== null ? (
            <section className="secret-card-value" aria-live="polite">
              <div className="secret-card-value-heading">
                <strong>{zh ? "实际值" : "Actual value"}</strong>
                <button type="button" className="secret-card-hide" onClick={() => setValue(null)}>{zh ? "隐藏" : "Hide"}</button>
              </div>
              <pre tabIndex={0}>{value || (zh ? "（空值）" : "(empty value)")}</pre>
              <p>{zh ? "此值将在 60 秒后自动隐藏。" : "This value will be hidden automatically after 60 seconds."}</p>
            </section>
          ) : <p className="secret-card-wait">{zh ? "本次请求已结束。如需再次查看，请让 Agent 创建新卡片。" : "This request has ended. Ask the agent to create a new card to view it again."}</p>}
          <p className="secret-card-boundary">
            {zh
              ? "注意：若 Agent 仍有任意 SSH 命令权限，它可能通过其他命令读取同一文件。"
              : "Note: if the agent has unrestricted SSH command access, it may read this file through another command."}
          </p>
        </div>
      ) : (
        <p className="secret-card-wait" role="status">{zh ? "等待 Agent 创建查看请求…" : "Waiting for the agent to prepare a request…"}</p>
      )}
      {error ? <p className="secret-card-error" role="alert">{error}</p> : null}
    </article>
  );
}
