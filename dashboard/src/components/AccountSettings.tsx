import React, { useEffect, useState } from "react";
import axios from "axios";
import { toast } from "react-toastify";

import { API_URL } from "../config";

const errorMessage = (err: unknown) =>
  (axios.isAxiosError(err) && err.response?.data?.message) || "Something went wrong. Please try again.";

const PasswordField = ({ id, label, value, onChange, isNew = false }: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  isNew?: boolean;
}) => (
  <div className="account-field">
    <label htmlFor={id}>{label}</label>
    <input
      id={id}
      type="password"
      className="search"
      autoComplete={isNew ? "new-password" : "current-password"}
      minLength={isNew ? 8 : undefined}
      maxLength={128}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      required
    />
  </div>
);

const RecoveryCode = ({ hasCode, onCreated }: { hasCode: boolean | null; onCreated: () => void }) => {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const { data } = await axios.post<{ code: string }>(
        `${API_URL}/account/recovery-code`, { password }, { withCredentials: true });
      setCode(data.code);
      setPassword("");
      onCreated();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      toast.success("Recovery code copied");
    } catch {
      toast.error("Couldn't copy it. Select the code and copy it yourself.");
    }
  };

  return (
    <section className="panel account-panel" aria-labelledby="recovery-title">
      <h2 id="recovery-title">Recovery code</h2>
      <p>
        If you forget your password, this code is the only way to set a new one: BlueChip doesn't send
        emails. It works once.
      </p>
      {code ? (
        <div role="status">
          <p>Save this code somewhere safe now. It won't be shown again.</p>
          <code className="recovery-code">{code}</code>
          <button type="button" className="btn btn-grey" onClick={copy}>Copy code</button>
        </div>
      ) : (
        <form onSubmit={submit}>
          {hasCode !== null && (
            <p>
              {hasCode
                ? "You already have a code. Creating a new one makes the old one stop working."
                : "You don't have a code yet."}
            </p>
          )}
          <PasswordField id="recovery-password" label="Password" value={password} onChange={setPassword} />
          <button className="btn btn-grey" disabled={saving}>
            {saving ? "Creating…" : hasCode ? "Replace recovery code" : "Create recovery code"}
          </button>
        </form>
      )}
    </section>
  );
};

const ChangePassword = ({ onChanged }: { onChanged: () => void }) => {
  const [currentPassword, setCurrent] = useState("");
  const [newPassword, setNew] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await axios.post(`${API_URL}/account/password`, { currentPassword, newPassword }, { withCredentials: true });
      setCurrent("");
      setNew("");
      toast.success("Password changed. Other devices were signed out.");
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="panel account-panel" aria-labelledby="password-title">
      <h2 id="password-title">Change password</h2>
      <p>This signs out your other devices and cancels your recovery code, so create a new code afterwards.</p>
      <form onSubmit={submit}>
        <PasswordField id="current-password" label="Current password" value={currentPassword} onChange={setCurrent} />
        <PasswordField id="new-password" label="New password (min. 8 characters)" value={newPassword} onChange={setNew} isNew />
        <button className="btn btn-grey" disabled={saving}>{saving ? "Saving…" : "Change password"}</button>
      </form>
    </section>
  );
};

const AccountSettings = () => {
  const [hasCode, setHasCode] = useState<boolean | null>(null); // null: not known
  // A new password cancels the code, so a code still on screen must go too.
  const [passwordVersion, setPasswordVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    axios
      .get<{ hasRecoveryCode: boolean }>(`${API_URL}/api/session`, { withCredentials: true })
      .then((res) => { if (!cancelled) setHasCode(res.data.hasRecoveryCode === true); })
      .catch(() => { /* the form works without knowing */ });
    return () => { cancelled = true; };
  }, []);

  return (
    <>
      <h1 className="title">Account</h1>
      <RecoveryCode key={passwordVersion} hasCode={hasCode} onCreated={() => setHasCode(true)} />
      <ChangePassword onChanged={() => { setHasCode(false); setPasswordVersion((v) => v + 1); }} />
    </>
  );
};

export default AccountSettings;
