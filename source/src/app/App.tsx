import type { App as McpApp } from "@modelcontextprotocol/ext-apps";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ConnectionSummary, ConnectionSecret, ProfileInput } from "../shared/schemas.js";
import { SshAppApi } from "./api.js";
import { ConnectionForm } from "./components/ConnectionForm.js";
import { Icon } from "./components/Icon.js";
import { TerminalPanel } from "./components/TerminalPanel.js";
import type { SessionInfo } from "../server/ssh/session-manager.js";
import { resolveLocale, resolveTheme, type AppTheme } from "./host-context.js";
import { t, type MessageKey } from "./messages.js";

type PendingTrust = { connectionId: string; fingerprint: string; previousFingerprint?: string; state: "unknown" | "changed" };

export function App({ bridge }: { bridge?: McpApp }) {
  const api = useMemo(() => bridge ? new SshAppApi(bridge) : undefined, [bridge]);
  const [connections, setConnections] = useState<ConnectionSummary[]>([]);
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [editing, setEditing] = useState<ConnectionSummary | undefined>();
  const [showForm, setShowForm] = useState(false);
  const [pendingTrust, setPendingTrust] = useState<PendingTrust | null>(null);
  const [locale, setLocale] = useState(() => resolveLocale(undefined, typeof navigator !== "undefined" ? navigator.language : undefined));
  const [statusKey, setStatusKey] = useState<MessageKey>("connecting");
  const [collapsed, setCollapsed] = useState(false);
  const [filter, setFilter] = useState("");
  const [deleting, setDeleting] = useState<ConnectionSummary | null>(null);
  const activeServer = connections.find(c => c.id === session?.connectionId);
  const text = (key: MessageKey) => t(locale, key);
  const [error, setError] = useState("");
  const [busyConnectionId, setBusyConnectionId] = useState<string | null>(null);
  const status = text(busyConnectionId ? "connectingShort" : session ? "connected" : statusKey);
  const sessionRef = useRef<SessionInfo | null>(null);
  const connectAttemptRef = useRef<string | null>(null);
  const [theme, setTheme] = useState<AppTheme>(() => resolveTheme(undefined, typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches === true));
  const [paletteVersion, setPaletteVersion] = useState(0);
  const localeRef = useRef(locale);
  useEffect(() => { localeRef.current = locale; }, [locale]);

  const refreshVersion = useRef(0);
  const refreshConnections = useCallback(async () => {
    if (!api) return;
    const revision = ++refreshVersion.current;
    const next = await api.listConnections();
    if (refreshVersion.current === revision) setConnections(next);
  }, [api]);

  useEffect(() => {
    if (!bridge || !api) return;
    let active = true;
    const appliedVariables = new Set<string>();
    let previousTheme: AppTheme | undefined;
    const previousColors = new Map<string, string>();
    let palette = "";
    const applyHostContext = (context: NonNullable<ReturnType<McpApp["getHostContext"]>>) => {
      const nextTheme = resolveTheme(context.theme, window.matchMedia?.("(prefers-color-scheme: dark)").matches === true);
      setTheme(nextTheme);
      document.documentElement.dataset.theme = nextTheme;
      setLocale(resolveLocale(context.locale, navigator.language));
      document.documentElement.lang = resolveLocale(context.locale, navigator.language);
      const variables = (context.styles?.variables ?? {}) as Record<string, string | undefined>;
      // Some hosts send just the new background and retain the previous foreground in their merged context.
      const nextPalette = JSON.stringify([nextTheme, variables]);
      if (palette === nextPalette) return;
      palette = nextPalette;
      const style = document.documentElement.style;
      if (previousTheme !== nextTheme) {
        previousColors.clear();
        for (const name of appliedVariables) {
          if (name.startsWith("--color-")) previousColors.set(name, style.getPropertyValue(name));
        }
      }
      previousTheme = nextTheme;
      for (const name of appliedVariables) style.removeProperty(name);
      appliedVariables.clear();
      for (const [name, value] of Object.entries(variables)) {
        if (!value || !name.startsWith("--") || previousColors.get(name) === value) continue;
        style.setProperty(name, value);
        appliedVariables.add(name);
      }
      setPaletteVersion(v => v + 1);
    };
    bridge.onhostcontextchanged = (patch) => applyHostContext({ ...bridge.getHostContext(), ...patch });
    void bridge.connect().then(async () => {
      if (!active) return;
      const context = bridge.getHostContext();
      if (context) applyHostContext(context);
      await refreshConnections();
      if (active) setStatusKey("ready");
    }).catch(() => { if (active) setStatusKey("serviceUnavailable"); });
    return () => {
      active = false;
      bridge.onhostcontextchanged = undefined;
      for (const name of appliedVariables) document.documentElement.style.removeProperty(name);
      delete document.documentElement.dataset.theme;
      if (connectAttemptRef.current) void api.cancelConnect(connectAttemptRef.current).catch(() => undefined);
      connectAttemptRef.current = null;
      if (sessionRef.current) void api.close(sessionRef.current.sessionId).catch(() => undefined);
    };
  }, [api, bridge, refreshConnections]);

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!media) return;
    const update = () => {
      if (!bridge?.getHostContext()?.theme) setTheme(resolveTheme(undefined, media.matches));
    };
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [bridge]);

  async function saveConnection(profile: ProfileInput, secret?: ConnectionSecret) {
    if (!api) return;
    await api.saveConnection(profile, secret);
    await refreshConnections();
    setFilter("");
    setCollapsed(false);
    setShowForm(false);
    setEditing(undefined);
    setError("");
    setStatusKey("saved");
  }

  const refresh = useCallback(() => {
    void refreshConnections().catch(() => setError(t(localeRef.current, "serviceUnavailable")));
  }, [refreshConnections]);

  useEffect(() => {
    const visible = () => { if (!document.hidden) refresh(); };
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  }, [refresh]);

  function openForm(connection?: ConnectionSummary) {
    setEditing(connection);
    setShowForm(true);
    setError("");
  }

  function hideForm() {
    setShowForm(false);
    setEditing(undefined);
    setError("");
  }

  async function connect(connectionId: string, fingerprint?: string) {
    if (!api || connectAttemptRef.current) return;
    hideForm();
    if (sessionRef.current) return;
    setBusyConnectionId(connectionId);
    const attemptId = crypto.randomUUID();
    connectAttemptRef.current = attemptId;
    try {
      if (fingerprint) await api.acceptHostKey(connectionId, fingerprint);
      if (connectAttemptRef.current !== attemptId) return;
      setPendingTrust(null);
      const result = await api.connect(connectionId, 100, 30, attemptId);
      if (connectAttemptRef.current !== attemptId) {
        if ("session" in result) await api.close(result.session.sessionId);
        return;
      }
      if ("confirmation" in result) {
        setPendingTrust({ connectionId, ...result.confirmation });
        return;
      }
      sessionRef.current = result.session;
      setSession(result.session);
      if (window.innerWidth < 680) setCollapsed(true);
      refresh();
    } catch (reason) {
      if (connectAttemptRef.current !== attemptId) return;
      const errors: Record<string, MessageKey> = {
        "SSH authentication failed": "authFailed",
        "SSH authentication timed out": "timedOut",
        "SSH shell request failed": "shellFailed",
        "SSH connection failed": "unavailable",
        "Unable to decrypt saved SSH credential": "decryptFailed",
      };
      setPendingTrust(null);
      setError(text(reason instanceof Error ? errors[reason.message] ?? "connectFailed" : "connectFailed"));
    } finally {
      if (connectAttemptRef.current === attemptId) {
        connectAttemptRef.current = null;
        setBusyConnectionId(null);
      }
    }
  }

  function cancelConnection() {
    const attempt = connectAttemptRef.current;
    if (!api || !attempt) return;
    connectAttemptRef.current = null;
    setBusyConnectionId(null);
    void api.cancelConnect(attempt).catch(() => undefined);
  }

  const closeSession = useCallback((remote = false) => {
    const current = sessionRef.current;
    if (!api || !current) return;
    sessionRef.current = null;
    setSession(null);
    setStatusKey(remote ? "disconnectedByHost" : "disconnected");
    void api.close(current.sessionId).catch(() => undefined).finally(refresh);
  }, [api, refresh]);
  const handleTerminalDisconnected = useCallback(() => closeSession(true), [closeSession]);

  const handleAgentState = useCallback((agentState: SessionInfo["state"]) => {
    const id = sessionRef.current?.connectionId;
    if (id) setConnections(current => current.map(c => c.id === id ? { ...c, agentState } : c));
  }, []);

  async function deleteConnection(connectionId: string) {
    if (!api) return;
    setError("");
    setDeleting(null);
    try {
      await api.deleteConnection(connectionId);
      if (sessionRef.current?.connectionId === connectionId) {
        sessionRef.current = null;
        setSession(null);
      }
      if (editing?.id === connectionId) hideForm();
      setFilter("");
      refresh();
      setStatusKey("connectionDeleted");
    } catch { setError(text("deleteFailed")); }
  }

  const matches = connections.filter(c =>
    [c.label, c.host, c.username].some(part => part.toLowerCase().includes(filter.trim().toLowerCase())));
  const panelTitle = text(collapsed ? "expand" : "collapse");
  const form = showForm && <ConnectionForm key={editing?.id ?? "new"} initial={editing} locale={locale} onSave={saveConnection} onCancel={hideForm} />;

  return (
    <main className="ssh-app" data-theme={theme} data-collapsed={collapsed} lang={locale}>
      <aside className="connection-sidebar" hidden={collapsed} aria-label={text("connectionList")}>
        <header className="sidebar-title">
          <Icon name="terminal" size={20}/><h1>{text("title")}</h1>
          <button className="icon-button" type="button" aria-label={text("refresh")} title={text("refresh")} onClick={refresh}><Icon name="refresh"/></button>
          <button className="icon-button" type="button" aria-label={text("newConnection")} title={text("newConnection")} disabled={!!busyConnectionId} onClick={() => openForm()}><Icon name="add" size={19}/></button>
        </header>
        {connections.length > 3 || filter ? <label className="search"><Icon name="search"/><input type="search" aria-label={text("search")} placeholder={text("search")} value={filter} onChange={event=>setFilter(event.target.value)} /></label> : null}
        <div className="sidebar-heading"><h2>{text("savedConnections")}</h2><span>{connections.length}</span></div>
        <div className="connection-list">
          {matches.map(connection => {
            const selected = session?.connectionId === connection.id;
            const online = selected || connection.terminalState === "connected";
            const agent = connection.agentState === "connected";
            const address = connection.username + "@" + connection.host + ":" + connection.port;
            const connectKey = selected && showForm ? "back" : busyConnectionId === connection.id ? "connectingShort" : "connect";
            return (
              <article key={connection.id} className={"connection-card" + (selected ? " selected" : "")}>
                <div className="connection-card-main">
                  <Icon name="server" size={17}/>
                  <strong title={connection.label}>{connection.label}</strong>
                  <button className="icon-button" aria-label={text("edit")+" "+connection.label} title={text("edit")} onClick={() => openForm(connection)} disabled={online || !!busyConnectionId}><Icon name="edit" size={15}/></button>
                  <button className="icon-button danger-text" aria-label={text("delete")+" "+connection.label} title={text("delete")} onClick={() => setDeleting(connection)} disabled={!!busyConnectionId}><Icon name="remove" size={15}/></button>
                </div>
                <div className="address" title={address}>{address}</div>
                <div className="channel-states">
                  <span><i className={online ? "live-dot" : "idle-dot"}/>{text(online ? "terminalOn" : "terminalOff")}</span>
                  <span><i className={agent ? "live-dot" : "idle-dot"}/>{text(agent ? "agentOn" : "agentOff")}</span>
                </div>
                {!selected || showForm ? <button className="connect-button" disabled={!!busyConnectionId || (!!session && !selected)} onClick={() => void connect(connection.id)}>{text(connectKey)}<Icon name="arrow" size={14}/></button> : null}
              </article>
            );
          })}
          {!matches.length && <p className="empty-connections">{text(connections.length ? "noMatch" : "noConnections")}</p>}
        </div>
        <footer><Icon name="lock" size={14}/>{text("credentialLocal")}</footer>
      </aside>

      <section className="main-panel">
        <header className="toolbar">
          <button className="icon-button" aria-label={panelTitle} title={panelTitle} aria-expanded={!collapsed} onClick={()=>setCollapsed(!collapsed)}><Icon name="panel" size={18}/></button>
          <h2>{showForm ? text(editing ? "editConnection" : "addConnection") : activeServer?.label ?? text("terminalLabel")}</h2>
          {session && activeServer && !showForm && <span className="toolbar-address">{activeServer.username}@{activeServer.host}</span>}
          <span className="header-status" role="status"><i className={session ? "live-dot" : "idle-dot"} />{status}</span>
          {busyConnectionId && <button className="quiet-button" onClick={cancelConnection}>{text("cancelConnection")}</button>}
          {session && !showForm && <button className="disconnect-button" onClick={() => closeSession()}><Icon name="power" size={14}/>{text("disconnect")}</button>}
        </header>
        {error && <p className="global-error" role="alert">{error}</p>}
        <div className="workspace">
          {session && api && <TerminalPanel api={api} session={session} theme={theme} locale={locale} covered={showForm || !!deleting} paletteVersion={paletteVersion} onAgentState={handleAgentState} onDisconnected={handleTerminalDisconnected} />}
          {showForm ? <div className="form-overlay">{form}</div> : !session && (
            <div className="welcome-panel">
              <div className="welcome-mark" aria-hidden="true"><Icon name="terminal" size={28}/></div>
              <h2>{text(connections.length ? "choose" : "connectServer")}</h2>
              <p>{text(connections.length ? "chooseHint" : "intro")}</p>
              <button className="primary-button" disabled={!!busyConnectionId} onClick={()=>collapsed && connections.length ? setCollapsed(false) : openForm()}>
                <Icon name={collapsed && connections.length ? "panel" : "add"}/>{text(collapsed && connections.length ? "expand" : "addSsh")}
              </button>
            </div>
          )}
        </div>
      </section>
      {deleting && <div className="dialog-backdrop"><section className="trust-dialog" role="dialog" aria-modal="true" aria-label={text("delete")}>
        <h2>{deleting.label}</h2><p>{text("removePrompt")}</p>
        <div className="dialog-actions"><button className="quiet-button" autoFocus onClick={()=>setDeleting(null)}>{text("cancel")}</button><button className="disconnect-button" onClick={()=>void deleteConnection(deleting.id)}>{text("delete")}</button></div>
      </section></div>}
      {pendingTrust ? (
        <div className="dialog-backdrop">
          <section className="trust-dialog" role="dialog" aria-modal="true" aria-labelledby="host-key-title">
            <div className="trust-icon">!</div>
            <p className="eyebrow">{t(locale, "securityConfirmation")}</p>
            <h2 id="host-key-title">{pendingTrust.state === "changed" ? t(locale, "changedFingerprint") : t(locale, "firstConnection")}</h2>
            <p>{pendingTrust.state === "changed" ? t(locale, "changedHint") : t(locale, "firstHint")}</p>
            {pendingTrust.previousFingerprint ? <div className="fingerprint"><span>{t(locale, "oldFingerprint")}</span><code>{pendingTrust.previousFingerprint}</code></div> : null}
            <div className="fingerprint"><span>{t(locale, "newFingerprint")}</span><code>{pendingTrust.fingerprint}</code></div>
            <div className="dialog-actions"><button className="quiet-button" type="button" disabled={busyConnectionId !== null} onClick={() => setPendingTrust(null)}>{t(locale, "cancel")}</button><button className="primary-button" type="button" onClick={() => void connect(pendingTrust.connectionId, pendingTrust.fingerprint)} disabled={busyConnectionId !== null}>{busyConnectionId ? t(locale, "connectingShort") : t(locale, "trustAndConnect")}</button></div>
          </section>
        </div>
      ) : null}
    </main>
  );
}
