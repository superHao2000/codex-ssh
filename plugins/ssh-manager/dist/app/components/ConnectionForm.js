import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useState } from "react";
import { t } from "../messages.js";
export function ConnectionForm({ initial, locale, onSave, onCancel }) {
    const [label, setLabel] = useState(initial?.label ?? "");
    const [host, setHost] = useState(initial?.host ?? "");
    const [port, setPort] = useState(String(initial?.port ?? 22));
    const [username, setUsername] = useState(initial?.username ?? "");
    const [authType, setAuthType] = useState(initial?.authType ?? "password");
    const [password, setPassword] = useState("");
    const [privateKey, setPrivateKey] = useState("");
    const [passphrase, setPassphrase] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    async function submit() {
        if (busy)
            return;
        setError("");
        setBusy(true);
        try {
            const parsedPort = Number(port);
            if (!label.trim() || !host.trim() || !username.trim())
                return setError(t(locale, "fillRequired"));
            if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535)
                return setError(t(locale, "invalidPort"));
            const profile = {
                ...(initial ? { id: initial.id } : {}),
                label,
                host,
                port: parsedPort,
                username,
                authType,
                group: initial?.group ?? null,
            };
            const secret = authType === "password"
                ? (password ? { kind: "password", password } : undefined)
                : (privateKey ? { kind: "privateKey", privateKey, ...(passphrase ? { passphrase } : {}) } : undefined);
            if ((!initial || initial.authType !== authType) && !secret)
                return setError(t(locale, "fillCredential"));
            await onSave(profile, secret);
            setPassword("");
            setPrivateKey("");
            setPassphrase("");
        }
        catch {
            setError(t(locale, "saveFailed"));
        }
        finally {
            setBusy(false);
        }
    }
    function handleKeyDown(event) {
        if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
            event.preventDefault();
            void submit();
        }
    }
    return (_jsxs("div", { className: "connection-form", role: "form", "aria-label": t(locale, "formTitle"), onKeyDown: handleKeyDown, children: [_jsxs("div", { className: "form-heading", children: [_jsx("h2", { children: t(locale, "formTitle") }), _jsx("button", { className: "quiet-button", type: "button", onClick: onCancel, disabled: busy, children: t(locale, "cancel") })] }), _jsxs("label", { children: [t(locale, "connectionName"), _jsx("input", { "aria-label": t(locale, "connectionName"), autoComplete: "off", value: label, onChange: (e) => setLabel(e.target.value), required: true })] }), _jsxs("div", { className: "form-row", children: [_jsxs("label", { children: [t(locale, "hostAddress"), _jsx("input", { "aria-label": t(locale, "hostAddress"), autoComplete: "off", value: host, onChange: (e) => setHost(e.target.value), placeholder: "example.com", required: true })] }), _jsxs("label", { className: "port-field", children: [t(locale, "port"), _jsx("input", { "aria-label": t(locale, "port"), type: "number", min: "1", max: "65535", value: port, onChange: (e) => setPort(e.target.value), required: true })] })] }), _jsxs("label", { children: [t(locale, "username"), _jsx("input", { "aria-label": t(locale, "username"), autoComplete: "username", value: username, onChange: (e) => setUsername(e.target.value), required: true })] }), _jsxs("label", { children: [t(locale, "loginMethod"), _jsxs("select", { "aria-label": t(locale, "loginMethod"), value: authType, onChange: (e) => setAuthType(e.target.value), children: [_jsx("option", { value: "password", children: t(locale, "password") }), _jsx("option", { value: "privateKey", children: t(locale, "privateKey") })] })] }), authType === "password" ? (_jsxs("label", { children: [t(locale, "password"), _jsx("input", { "aria-label": t(locale, "password"), type: "password", autoComplete: "new-password", value: password, onChange: (e) => setPassword(e.target.value), required: !initial })] })) : (_jsxs(_Fragment, { children: [_jsxs("label", { children: [t(locale, "privateKeyContent"), _jsx("textarea", { "aria-label": t(locale, "privateKeyContent"), rows: 5, spellCheck: false, value: privateKey, onChange: (e) => setPrivateKey(e.target.value), required: !initial, placeholder: t(locale, "pasteKey") })] }), _jsxs("label", { children: [t(locale, "privateKeyPassphrase"), _jsx("input", { "aria-label": t(locale, "privateKeyPassphrase"), type: "password", autoComplete: "new-password", value: passphrase, onChange: (e) => setPassphrase(e.target.value) })] })] })), initial ? _jsx("p", { className: "form-hint", children: t(locale, "editCredentialHint") }) : null, error ? _jsx("p", { className: "form-error", role: "alert", children: error }) : null, _jsx("button", { className: "primary-button", type: "button", onClick: () => void submit(), disabled: busy, children: busy ? t(locale, "saving") : t(locale, "saveConnection") })] }));
}
