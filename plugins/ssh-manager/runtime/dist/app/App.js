import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SshAppApi } from "./api.js";
import { ConnectionForm } from "./components/ConnectionForm.js";
import { Icon } from "./components/Icon.js";
import { TerminalPanel } from "./components/TerminalPanel.js";
import { resolveLocale, resolveTheme } from "./host-context.js";
import { t } from "./messages.js";
export function App({ bridge }) {
    const api = useMemo(() => bridge ? new SshAppApi(bridge) : undefined, [bridge]);
    const [connections, setConnections] = useState([]);
    const [session, setSession] = useState(null);
    const [editing, setEditing] = useState();
    const [showForm, setShowForm] = useState(false);
    const [pendingTrust, setPendingTrust] = useState(null);
    const [locale, setLocale] = useState(() => resolveLocale(undefined, typeof navigator !== "undefined" ? navigator.language : undefined));
    const [statusKey, setStatusKey] = useState("connecting");
    const [collapsed, setCollapsed] = useState(false);
    const [filter, setFilter] = useState("");
    const [deleting, setDeleting] = useState(null);
    const activeServer = connections.find(c => c.id === session?.connectionId);
    const text = (key) => t(locale, key);
    const [error, setError] = useState("");
    const [busyConnectionId, setBusyConnectionId] = useState(null);
    const status = text(busyConnectionId ? "connectingShort" : session ? "connected" : statusKey);
    const sessionRef = useRef(null);
    const connectAttemptRef = useRef(null);
    const [theme, setTheme] = useState(() => resolveTheme(undefined, typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches === true));
    const [paletteVersion, setPaletteVersion] = useState(0);
    const localeRef = useRef(locale);
    useEffect(() => { localeRef.current = locale; }, [locale]);
    const refreshVersion = useRef(0);
    const refreshConnections = useCallback(async () => {
        if (!api)
            return;
        const revision = ++refreshVersion.current;
        const next = await api.listConnections();
        if (refreshVersion.current === revision)
            setConnections(next);
    }, [api]);
    useEffect(() => {
        if (!bridge || !api)
            return;
        let active = true;
        const appliedVariables = new Set();
        let previousTheme;
        const previousColors = new Map();
        let palette = "";
        const applyHostContext = (context) => {
            const nextTheme = resolveTheme(context.theme, window.matchMedia?.("(prefers-color-scheme: dark)").matches === true);
            setTheme(nextTheme);
            document.documentElement.dataset.theme = nextTheme;
            setLocale(resolveLocale(context.locale, navigator.language));
            document.documentElement.lang = resolveLocale(context.locale, navigator.language);
            const variables = (context.styles?.variables ?? {});
            // Some hosts send just the new background and retain the previous foreground in their merged context.
            const nextPalette = JSON.stringify([nextTheme, variables]);
            if (palette === nextPalette)
                return;
            palette = nextPalette;
            const style = document.documentElement.style;
            if (previousTheme !== nextTheme) {
                previousColors.clear();
                for (const name of appliedVariables) {
                    if (name.startsWith("--color-"))
                        previousColors.set(name, style.getPropertyValue(name));
                }
            }
            previousTheme = nextTheme;
            for (const name of appliedVariables)
                style.removeProperty(name);
            appliedVariables.clear();
            for (const [name, value] of Object.entries(variables)) {
                if (!value || !name.startsWith("--") || previousColors.get(name) === value)
                    continue;
                style.setProperty(name, value);
                appliedVariables.add(name);
            }
            setPaletteVersion(v => v + 1);
        };
        bridge.onhostcontextchanged = (patch) => applyHostContext({ ...bridge.getHostContext(), ...patch });
        void bridge.connect().then(async () => {
            if (!active)
                return;
            const context = bridge.getHostContext();
            if (context)
                applyHostContext(context);
            await refreshConnections();
            if (active)
                setStatusKey("ready");
        }).catch(() => { if (active)
            setStatusKey("serviceUnavailable"); });
        return () => {
            active = false;
            bridge.onhostcontextchanged = undefined;
            for (const name of appliedVariables)
                document.documentElement.style.removeProperty(name);
            delete document.documentElement.dataset.theme;
            if (connectAttemptRef.current)
                void api.cancelConnect(connectAttemptRef.current).catch(() => undefined);
            connectAttemptRef.current = null;
            if (sessionRef.current)
                void api.close(sessionRef.current.sessionId).catch(() => undefined);
        };
    }, [api, bridge, refreshConnections]);
    useEffect(() => {
        const media = window.matchMedia?.("(prefers-color-scheme: dark)");
        if (!media)
            return;
        const update = () => {
            if (!bridge?.getHostContext()?.theme)
                setTheme(resolveTheme(undefined, media.matches));
        };
        media.addEventListener("change", update);
        return () => media.removeEventListener("change", update);
    }, [bridge]);
    async function saveConnection(profile, secret) {
        if (!api)
            return;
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
        const visible = () => { if (!document.hidden)
            refresh(); };
        document.addEventListener("visibilitychange", visible);
        return () => document.removeEventListener("visibilitychange", visible);
    }, [refresh]);
    function openForm(connection) {
        setEditing(connection);
        setShowForm(true);
        setError("");
    }
    function hideForm() {
        setShowForm(false);
        setEditing(undefined);
        setError("");
    }
    async function connect(connectionId, fingerprint) {
        if (!api || connectAttemptRef.current)
            return;
        hideForm();
        if (sessionRef.current)
            return;
        setBusyConnectionId(connectionId);
        const attemptId = crypto.randomUUID();
        connectAttemptRef.current = attemptId;
        try {
            if (fingerprint)
                await api.acceptHostKey(connectionId, fingerprint);
            if (connectAttemptRef.current !== attemptId)
                return;
            setPendingTrust(null);
            const result = await api.connect(connectionId, 100, 30, attemptId);
            if (connectAttemptRef.current !== attemptId) {
                if ("session" in result)
                    await api.close(result.session.sessionId);
                return;
            }
            if ("confirmation" in result) {
                setPendingTrust({ connectionId, ...result.confirmation });
                return;
            }
            sessionRef.current = result.session;
            setSession(result.session);
            if (window.innerWidth < 680)
                setCollapsed(true);
            refresh();
        }
        catch (reason) {
            if (connectAttemptRef.current !== attemptId)
                return;
            const errors = {
                "SSH authentication failed": "authFailed",
                "SSH authentication timed out": "timedOut",
                "SSH shell request failed": "shellFailed",
                "SSH connection failed": "unavailable",
                "Unable to decrypt saved SSH credential": "decryptFailed",
            };
            setPendingTrust(null);
            setError(text(reason instanceof Error ? errors[reason.message] ?? "connectFailed" : "connectFailed"));
        }
        finally {
            if (connectAttemptRef.current === attemptId) {
                connectAttemptRef.current = null;
                setBusyConnectionId(null);
            }
        }
    }
    function cancelConnection() {
        const attempt = connectAttemptRef.current;
        if (!api || !attempt)
            return;
        connectAttemptRef.current = null;
        setBusyConnectionId(null);
        void api.cancelConnect(attempt).catch(() => undefined);
    }
    const closeSession = useCallback((remote = false) => {
        const current = sessionRef.current;
        if (!api || !current)
            return;
        sessionRef.current = null;
        setSession(null);
        setStatusKey(remote ? "disconnectedByHost" : "disconnected");
        void api.close(current.sessionId).catch(() => undefined).finally(refresh);
    }, [api, refresh]);
    const handleTerminalDisconnected = useCallback(() => closeSession(true), [closeSession]);
    const handleAgentState = useCallback((agentState) => {
        const id = sessionRef.current?.connectionId;
        if (id)
            setConnections(current => current.map(c => c.id === id ? { ...c, agentState } : c));
    }, []);
    async function deleteConnection(connectionId) {
        if (!api)
            return;
        setError("");
        setDeleting(null);
        try {
            await api.deleteConnection(connectionId);
            if (sessionRef.current?.connectionId === connectionId) {
                sessionRef.current = null;
                setSession(null);
            }
            if (editing?.id === connectionId)
                hideForm();
            setFilter("");
            refresh();
            setStatusKey("connectionDeleted");
        }
        catch {
            setError(text("deleteFailed"));
        }
    }
    const matches = connections.filter(c => [c.label, c.host, c.username].some(part => part.toLowerCase().includes(filter.trim().toLowerCase())));
    const panelTitle = text(collapsed ? "expand" : "collapse");
    const form = showForm && _jsx(ConnectionForm, { initial: editing, locale: locale, onSave: saveConnection, onCancel: hideForm }, editing?.id ?? "new");
    return (_jsxs("main", { className: "ssh-app", "data-theme": theme, "data-collapsed": collapsed, lang: locale, children: [_jsxs("aside", { className: "connection-sidebar", hidden: collapsed, "aria-label": text("connectionList"), children: [_jsxs("header", { className: "sidebar-title", children: [_jsx(Icon, { name: "terminal", size: 20 }), _jsx("h1", { children: text("title") }), _jsx("button", { className: "icon-button", type: "button", "aria-label": text("refresh"), title: text("refresh"), onClick: refresh, children: _jsx(Icon, { name: "refresh" }) }), _jsx("button", { className: "icon-button", type: "button", "aria-label": text("newConnection"), title: text("newConnection"), disabled: !!busyConnectionId, onClick: () => openForm(), children: _jsx(Icon, { name: "add", size: 19 }) })] }), connections.length > 3 || filter ? _jsxs("label", { className: "search", children: [_jsx(Icon, { name: "search" }), _jsx("input", { type: "search", "aria-label": text("search"), placeholder: text("search"), value: filter, onChange: event => setFilter(event.target.value) })] }) : null, _jsxs("div", { className: "sidebar-heading", children: [_jsx("h2", { children: text("savedConnections") }), _jsx("span", { children: connections.length })] }), _jsxs("div", { className: "connection-list", children: [matches.map(connection => {
                                const selected = session?.connectionId === connection.id;
                                const online = selected || connection.terminalState === "connected";
                                const agent = connection.agentState === "connected";
                                const address = connection.username + "@" + connection.host + ":" + connection.port;
                                const connectKey = selected && showForm ? "back" : busyConnectionId === connection.id ? "connectingShort" : "connect";
                                return (_jsxs("article", { className: "connection-card" + (selected ? " selected" : ""), children: [_jsxs("div", { className: "connection-card-main", children: [_jsx(Icon, { name: "server", size: 17 }), _jsx("strong", { title: connection.label, children: connection.label }), _jsx("button", { className: "icon-button", "aria-label": text("edit") + " " + connection.label, title: text("edit"), onClick: () => openForm(connection), disabled: online || !!busyConnectionId, children: _jsx(Icon, { name: "edit", size: 15 }) }), _jsx("button", { className: "icon-button danger-text", "aria-label": text("delete") + " " + connection.label, title: text("delete"), onClick: () => setDeleting(connection), disabled: !!busyConnectionId, children: _jsx(Icon, { name: "remove", size: 15 }) })] }), _jsx("div", { className: "address", title: address, children: address }), _jsxs("div", { className: "channel-states", children: [_jsxs("span", { children: [_jsx("i", { className: online ? "live-dot" : "idle-dot" }), text(online ? "terminalOn" : "terminalOff")] }), _jsxs("span", { children: [_jsx("i", { className: agent ? "live-dot" : "idle-dot" }), text(agent ? "agentOn" : "agentOff")] })] }), !selected || showForm ? _jsxs("button", { className: "connect-button", disabled: !!busyConnectionId || (!!session && !selected), onClick: () => void connect(connection.id), children: [text(connectKey), _jsx(Icon, { name: "arrow", size: 14 })] }) : null] }, connection.id));
                            }), !matches.length && _jsx("p", { className: "empty-connections", children: text(connections.length ? "noMatch" : "noConnections") })] }), _jsxs("footer", { children: [_jsx(Icon, { name: "lock", size: 14 }), text("credentialLocal")] })] }), _jsxs("section", { className: "main-panel", children: [_jsxs("header", { className: "toolbar", children: [_jsx("button", { className: "icon-button", "aria-label": panelTitle, title: panelTitle, "aria-expanded": !collapsed, onClick: () => setCollapsed(!collapsed), children: _jsx(Icon, { name: "panel", size: 18 }) }), _jsx("h2", { children: showForm ? text(editing ? "editConnection" : "addConnection") : activeServer?.label ?? text("terminalLabel") }), session && activeServer && !showForm && _jsxs("span", { className: "toolbar-address", children: [activeServer.username, "@", activeServer.host] }), _jsxs("span", { className: "header-status", role: "status", children: [_jsx("i", { className: session ? "live-dot" : "idle-dot" }), status] }), busyConnectionId && _jsx("button", { className: "quiet-button", onClick: cancelConnection, children: text("cancelConnection") }), session && !showForm && _jsxs("button", { className: "disconnect-button", onClick: () => closeSession(), children: [_jsx(Icon, { name: "power", size: 14 }), text("disconnect")] })] }), error && _jsx("p", { className: "global-error", role: "alert", children: error }), _jsxs("div", { className: "workspace", children: [session && api && _jsx(TerminalPanel, { api: api, session: session, theme: theme, locale: locale, covered: showForm || !!deleting, paletteVersion: paletteVersion, onAgentState: handleAgentState, onDisconnected: handleTerminalDisconnected }), showForm ? _jsx("div", { className: "form-overlay", children: form }) : !session && (_jsxs("div", { className: "welcome-panel", children: [_jsx("div", { className: "welcome-mark", "aria-hidden": "true", children: _jsx(Icon, { name: "terminal", size: 28 }) }), _jsx("h2", { children: text(connections.length ? "choose" : "connectServer") }), _jsx("p", { children: text(connections.length ? "chooseHint" : "intro") }), _jsxs("button", { className: "primary-button", disabled: !!busyConnectionId, onClick: () => collapsed && connections.length ? setCollapsed(false) : openForm(), children: [_jsx(Icon, { name: collapsed && connections.length ? "panel" : "add" }), text(collapsed && connections.length ? "expand" : "addSsh")] })] }))] })] }), deleting && _jsx("div", { className: "dialog-backdrop", children: _jsxs("section", { className: "trust-dialog", role: "dialog", "aria-modal": "true", "aria-label": text("delete"), children: [_jsx("h2", { children: deleting.label }), _jsx("p", { children: text("removePrompt") }), _jsxs("div", { className: "dialog-actions", children: [_jsx("button", { className: "quiet-button", autoFocus: true, onClick: () => setDeleting(null), children: text("cancel") }), _jsx("button", { className: "disconnect-button", onClick: () => void deleteConnection(deleting.id), children: text("delete") })] })] }) }), pendingTrust ? (_jsx("div", { className: "dialog-backdrop", children: _jsxs("section", { className: "trust-dialog", role: "dialog", "aria-modal": "true", "aria-labelledby": "host-key-title", children: [_jsx("div", { className: "trust-icon", children: "!" }), _jsx("p", { className: "eyebrow", children: t(locale, "securityConfirmation") }), _jsx("h2", { id: "host-key-title", children: pendingTrust.state === "changed" ? t(locale, "changedFingerprint") : t(locale, "firstConnection") }), _jsx("p", { children: pendingTrust.state === "changed" ? t(locale, "changedHint") : t(locale, "firstHint") }), pendingTrust.previousFingerprint ? _jsxs("div", { className: "fingerprint", children: [_jsx("span", { children: t(locale, "oldFingerprint") }), _jsx("code", { children: pendingTrust.previousFingerprint })] }) : null, _jsxs("div", { className: "fingerprint", children: [_jsx("span", { children: t(locale, "newFingerprint") }), _jsx("code", { children: pendingTrust.fingerprint })] }), _jsxs("div", { className: "dialog-actions", children: [_jsx("button", { className: "quiet-button", type: "button", disabled: busyConnectionId !== null, onClick: () => setPendingTrust(null), children: t(locale, "cancel") }), _jsx("button", { className: "primary-button", type: "button", onClick: () => void connect(pendingTrust.connectionId, pendingTrust.fingerprint), disabled: busyConnectionId !== null, children: busyConnectionId ? t(locale, "connectingShort") : t(locale, "trustAndConnect") })] })] }) })) : null] }));
}
