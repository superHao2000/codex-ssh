import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useRef, useState } from "react";
import { t } from "../messages.js";
import { TerminalInputQueue } from "../terminal-input.js";
export function TerminalPanel({ api, session, locale, theme, covered, paletteVersion, onAgentState, onDisconnected }) {
    const container = useRef(null);
    const terminalRef = useRef(undefined);
    const retryInputRef = useRef(undefined);
    const localeRef = useRef(locale);
    const themeRef = useRef(theme);
    const [inputError, setInputError] = useState(null);
    const [clipboardError, setClipboardError] = useState(null);
    const [contextMenu, setContextMenu] = useState(null);
    const selectionAvailableRef = useRef(false);
    useEffect(() => { localeRef.current = locale; }, [locale]);
    useEffect(() => { themeRef.current = theme; }, [theme]);
    useEffect(() => {
        let terminal;
        let fit;
        let sequence = 0;
        let agentState;
        let stopped = false;
        let timer;
        let polling = false;
        let retryDelay = 0;
        let pollFailures = 0;
        let inputQueue;
        let input;
        let selectionChange;
        let resizeObserver;
        let resizeFrame = 0;
        let removeContextMenu;
        async function initialize() {
            const [{ Terminal }, { FitAddon }] = await Promise.all([
                import("@xterm/xterm"),
                import("@xterm/addon-fit"),
            ]);
            if (stopped || !container.current)
                return;
            terminal = new Terminal({
                cursorBlink: true,
                convertEol: false,
                lineHeight: 1.15,
                scrollback: 3000,
                fontFamily: getComputedStyle(container.current).fontFamily,
                fontSize: 13,
                theme: getTerminalTheme(themeRef.current, container.current),
            });
            terminalRef.current = terminal;
            fit = new FitAddon();
            terminal.loadAddon(fit);
            terminal.open(container.current);
            fit.fit();
            terminal.focus();
            selectionChange = terminal.onSelectionChange(() => {
                const selected = Boolean(terminal?.getSelection());
                // xterm may briefly report an empty selection while focus moves from
                // the terminal to the embedded context menu. Keep the last known
                // selection available until the user copies it or starts a new
                // left-button selection.
                if (selected || !selectionAvailableRef.current) {
                    selectionAvailableRef.current = selected;
                }
            });
            const terminalElement = container.current;
            const preserveSelectionOnRightClick = (event) => {
                if (event.button === 2) {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    return;
                }
                selectionAvailableRef.current = false;
            };
            const openContextMenu = (event) => {
                event.preventDefault();
                event.stopImmediatePropagation();
                const bounds = terminalElement.getBoundingClientRect();
                const menuWidth = 132;
                const menuHeight = 106;
                setContextMenu({
                    x: Math.max(6, Math.min(event.clientX - bounds.left, bounds.width - menuWidth - 6)),
                    y: Math.max(6, Math.min(event.clientY - bounds.top, bounds.height - menuHeight - 6)),
                    canCopy: Boolean(terminal?.getSelection()) || selectionAvailableRef.current,
                });
            };
            // xterm installs its own context-menu handler. Capture first so the app
            // can provide a predictable Codex-style menu in the embedded sidebar.
            terminalElement.addEventListener("mousedown", preserveSelectionOnRightClick, true);
            terminalElement.addEventListener("contextmenu", openContextMenu, true);
            removeContextMenu = () => {
                terminalElement.removeEventListener("mousedown", preserveSelectionOnRightClick, true);
                terminalElement.removeEventListener("contextmenu", openContextMenu, true);
            };
            inputQueue = new TerminalInputQueue((sequence, data) => api.send(session.sessionId, sequence, data), (status) => {
                if (!stopped)
                    setInputError(status);
            });
            retryInputRef.current = () => inputQueue?.retry();
            input = terminal.onData((data) => inputQueue?.enqueue(data));
            const poll = async () => {
                if (stopped || polling || !terminal)
                    return;
                polling = true;
                try {
                    const result = await api.read(session.sessionId, sequence);
                    if (stopped)
                        return;
                    if (agentState !== result.agentState) {
                        agentState = result.agentState;
                        onAgentState(agentState);
                    }
                    pollFailures = 0;
                    let output = "";
                    for (const chunk of result.chunks) {
                        sequence = Math.max(sequence, chunk.sequence);
                        if (chunk.truncated)
                            output += `\r\n${t(localeRef.current, "outputTruncated")}\r\n`;
                        output += chunk.data;
                    }
                    // Never let a fast remote stream fill xterm's unbounded asynchronous write queue.
                    if (output.length > 8192)
                        await new Promise(done => terminal.write(output, done));
                    else if (output)
                        terminal.write(output);
                    if (result.state === "disconnected") {
                        if (!stopped) {
                            pollFailures = 5;
                            onDisconnected();
                        }
                        return;
                    }
                    retryDelay = result.chunks.length ? 0 : 30;
                }
                catch {
                    pollFailures += 1;
                    if (pollFailures >= 5 && !stopped)
                        onDisconnected();
                    retryDelay = Math.min(1500, 100 * 2 ** pollFailures);
                }
                finally {
                    polling = false;
                    if (!stopped && pollFailures < 5) {
                        if (retryDelay)
                            timer = setTimeout(() => void poll(), retryDelay);
                        else
                            void poll();
                    }
                }
            };
            void poll();
            let previousSize = "";
            resizeObserver = new ResizeObserver(() => {
                cancelAnimationFrame(resizeFrame);
                resizeFrame = requestAnimationFrame(() => {
                    if (!terminal || stopped || !container.current?.clientWidth)
                        return;
                    fit?.fit();
                    const size = `${terminal.cols}x${terminal.rows}`;
                    if (size !== previousSize) {
                        previousSize = size;
                        void api.resize(session.sessionId, Math.min(500, terminal.cols), Math.min(500, terminal.rows))
                            .catch(() => { previousSize = ""; });
                    }
                });
            });
            resizeObserver.observe(container.current);
        }
        void initialize().catch(() => { if (!stopped)
            onDisconnected(); });
        return () => {
            stopped = true;
            if (timer)
                clearTimeout(timer);
            cancelAnimationFrame(resizeFrame);
            terminalRef.current = undefined;
            selectionAvailableRef.current = false;
            retryInputRef.current = undefined;
            removeContextMenu?.();
            removeContextMenu = undefined;
            selectionChange?.dispose();
            selectionChange = undefined;
            resizeObserver?.disconnect();
            input?.dispose();
            inputQueue?.close();
            terminal?.dispose();
            setContextMenu(null);
        };
    }, [api, onAgentState, onDisconnected, session.sessionId]);
    useEffect(() => {
        if (terminalRef.current && container.current)
            terminalRef.current.options.theme = getTerminalTheme(theme, container.current);
    }, [theme, paletteVersion]);
    useEffect(() => {
        if (!covered)
            terminalRef.current?.focus();
    }, [covered]);
    useEffect(() => {
        if (!contextMenu)
            return;
        const close = (event) => {
            const target = event.target;
            if (target instanceof Element && target.closest(".terminal-context-menu"))
                return;
            setContextMenu(null);
        };
        document.addEventListener("pointerdown", close, true);
        return () => {
            document.removeEventListener("pointerdown", close, true);
        };
    }, [contextMenu]);
    async function copySelection() {
        const terminal = terminalRef.current;
        if (!terminal)
            return;
        const selection = terminal.getSelection();
        if (!selection)
            return;
        try {
            await writeClipboardText(selection);
            terminal.clearSelection();
            selectionAvailableRef.current = false;
            setContextMenu(null);
        }
        catch {
            setClipboardError("copyFailed");
        }
    }
    async function pasteClipboard() {
        try {
            if (!(await clipboardAccessAllowed("clipboard-read")))
                throw new Error("clipboard read denied");
            const value = await navigator.clipboard.readText();
            if (value)
                terminalRef.current?.paste(value);
            setContextMenu(null);
        }
        catch {
            setClipboardError("pasteFailed");
        }
    }
    return (_jsxs("section", { className: "terminal-panel", inert: covered, "aria-label": t(locale, "terminalLabel"), children: [inputError ? _jsxs("div", { className: "terminal-error", role: "alert", children: [t(locale, inputError), _jsx("button", { type: "button", onClick: () => retryInputRef.current?.(), children: t(locale, "retryInput") })] }) : null, clipboardError ? _jsxs("div", { className: "terminal-error", role: "alert", children: [t(locale, clipboardError), _jsx("button", { type: "button", onClick: () => setClipboardError(null), children: t(locale, "cancel") })] }) : null, _jsx("div", { className: "terminal-container", ref: container, children: contextMenu ? _jsxs("div", { className: "terminal-context-menu", role: "menu", style: { left: contextMenu.x, top: contextMenu.y }, children: [_jsx("button", { type: "button", role: "menuitem", disabled: !contextMenu.canCopy, onClick: () => void copySelection(), children: t(locale, "copy") }), _jsx("button", { type: "button", role: "menuitem", onClick: () => void pasteClipboard(), children: t(locale, "paste") }), _jsx("button", { type: "button", role: "menuitem", onClick: () => {
                                terminalRef.current?.selectAll();
                                selectionAvailableRef.current = true;
                                setContextMenu(null);
                            }, children: t(locale, "selectAll") })] }) : null })] }));
}
async function writeClipboardText(value) {
    if (navigator.clipboard?.writeText && await clipboardAccessAllowed("clipboard-write")) {
        try {
            await navigator.clipboard.writeText(value);
            return;
        }
        catch {
            // Continue with the legacy browser fallback when the host denies the
            // asynchronous clipboard permission.
        }
    }
    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    try {
        if (!document.execCommand("copy"))
            throw new Error("copy command failed");
    }
    finally {
        textarea.remove();
    }
}
async function clipboardAccessAllowed(name) {
    try {
        const query = navigator.permissions?.query;
        if (!query)
            return true;
        const status = await query.call(navigator.permissions, { name });
        return status.state !== "denied";
    }
    catch {
        // Older embedded Chromium versions may not expose clipboard permission
        // descriptors. Let the clipboard operation decide in that case.
        return true;
    }
}
function getTerminalTheme(theme, element) {
    const style = getComputedStyle(element);
    const dark = theme === "dark";
    return {
        background: style.backgroundColor, foreground: style.color, cursor: style.color,
        selectionBackground: dark ? "#435877" : "#cce2fc",
        blue: dark ? "#86b6ff" : "#245aae", green: dark ? "#65cb98" : "#157348",
        red: dark ? "#ff9085" : "#b72d32", yellow: dark ? "#efd16c" : "#9a6606",
        cyan: dark ? "#57d9da" : "#0b707f", magenta: dark ? "#e7a4fc" : "#9647ac",
    };
}
