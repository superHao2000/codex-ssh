import { useState, type KeyboardEvent } from "react";
import type { ConnectionSummary, ProfileInput } from "../../shared/schemas.js";
import type { AppLocale } from "../host-context.js";
import { t } from "../messages.js";

type Props = {
  initial?: ConnectionSummary;
  locale: AppLocale;
  onSave(profile: ProfileInput, secret?: { kind: "password"; password: string } | { kind: "privateKey"; privateKey: string; passphrase?: string }): Promise<void>;
  onCancel(): void;
};

export function ConnectionForm({ initial, locale, onSave, onCancel }: Props) {
  const [label, setLabel] = useState(initial?.label ?? "");
  const [host, setHost] = useState(initial?.host ?? "");
  const [port, setPort] = useState(String(initial?.port ?? 22));
  const [username, setUsername] = useState(initial?.username ?? "");
  const [authType, setAuthType] = useState<"password" | "privateKey">(initial?.authType ?? "password");
  const [password, setPassword] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      const parsedPort = Number(port);
      if (!label.trim() || !host.trim() || !username.trim()) return setError(t(locale, "fillRequired"));
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) return setError(t(locale, "invalidPort"));
      const profile: ProfileInput = {
        ...(initial ? { id: initial.id } : {}),
        label,
        host,
        port: parsedPort,
        username,
        authType,
        group: initial?.group ?? null,
      };
      const secret = authType === "password"
        ? (password ? { kind: "password" as const, password } : undefined)
        : (privateKey ? { kind: "privateKey" as const, privateKey, ...(passphrase ? { passphrase } : {}) } : undefined);
      if ((!initial || initial.authType !== authType) && !secret) return setError(t(locale, "fillCredential"));
      await onSave(profile, secret);
      setPassword("");
      setPrivateKey("");
      setPassphrase("");
    } catch {
      setError(t(locale, "saveFailed"));
    } finally {
      setBusy(false);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      void submit();
    }
  }

  return (
    <div className="connection-form" role="form" aria-label={t(locale, "formTitle")} onKeyDown={handleKeyDown}>
      <div className="form-heading">
        <h2>{t(locale, "formTitle")}</h2>
        <button className="quiet-button" type="button" onClick={onCancel} disabled={busy}>{t(locale, "cancel")}</button>
      </div>
      <label>{t(locale, "connectionName")}<input aria-label={t(locale, "connectionName")} autoComplete="off" value={label} onChange={(e) => setLabel(e.target.value)} required /></label>
      <div className="form-row">
        <label>{t(locale, "hostAddress")}<input aria-label={t(locale, "hostAddress")} autoComplete="off" value={host} onChange={(e) => setHost(e.target.value)} placeholder="example.com" required /></label>
        <label className="port-field">{t(locale, "port")}<input aria-label={t(locale, "port")} type="number" min="1" max="65535" value={port} onChange={(e) => setPort(e.target.value)} required /></label>
      </div>
      <label>{t(locale, "username")}<input aria-label={t(locale, "username")} autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required /></label>
      <label>{t(locale, "loginMethod")}
        <select aria-label={t(locale, "loginMethod")} value={authType} onChange={(e) => setAuthType(e.target.value as "password" | "privateKey")}>
          <option value="password">{t(locale, "password")}</option>
          <option value="privateKey">{t(locale, "privateKey")}</option>
        </select>
      </label>
      {authType === "password" ? (
        <label>{t(locale, "password")}<input aria-label={t(locale, "password")} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required={!initial} /></label>
      ) : (
        <>
          <label>{t(locale, "privateKeyContent")}<textarea aria-label={t(locale, "privateKeyContent")} rows={5} spellCheck={false} value={privateKey} onChange={(e) => setPrivateKey(e.target.value)} required={!initial} placeholder={t(locale, "pasteKey")} /></label>
          <label>{t(locale, "privateKeyPassphrase")}<input aria-label={t(locale, "privateKeyPassphrase")} type="password" autoComplete="new-password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} /></label>
        </>
      )}
      {initial ? <p className="form-hint">{t(locale, "editCredentialHint")}</p> : null}
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <button className="primary-button" type="button" onClick={() => void submit()} disabled={busy}>{busy ? t(locale, "saving") : t(locale, "saveConnection")}</button>
    </div>
  );
}
