import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import axios from "axios";
import { API_URL } from "../../config";

function ResetPassword() {
  const [values, setValues] = useState({ email: "", code: "", newPassword: "" });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const navigate = useNavigate();

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) =>
    setValues({ ...values, [e.target.name]: e.target.value });

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      await axios.post(`${API_URL}/reset-password`, { ...values }, { withCredentials: true });
      setDone(true);
    } catch (err) {
      const message = (err as { response?: { data?: { message?: string } } }).response?.data?.message;
      setError(message || "Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-wrapper">
      <div className="auth-card">
        <h1 className="h2">Reset password</h1>
        {done ? (
          <div role="status">
            <p className="auth-subtitle">
              Your password was changed and every device was signed out. That recovery code no longer works, so
              create a new one from Account after you log in.
            </p>
            <button type="button" className="btn btn-auth" onClick={() => navigate("/login")}>Go to login</button>
          </div>
        ) : (
          <form onSubmit={handleSubmit}>
            <p className="auth-subtitle">
              Use the recovery code you saved from the Account page. BlueChip doesn't send emails, so a
              forgotten password can't be reset without that code.
            </p>
            <div className="mb-3">
              <label className="form-label" htmlFor="email">Email</label>
              <input id="email" type="email" name="email" autoComplete="email" className="form-control"
                placeholder="you@example.com" onChange={handleChange} required />
            </div>
            <div className="mb-3">
              <label className="form-label" htmlFor="code">Recovery code</label>
              <input id="code" type="text" name="code" autoComplete="off" autoCapitalize="characters" spellCheck={false}
                className="form-control" placeholder="XXXXXX-XXXXXX-XXXXXX-XXXXXX" maxLength={64}
                onChange={handleChange} required />
            </div>
            <div className="mb-3">
              <label className="form-label" htmlFor="newPassword">New password</label>
              <input id="newPassword" type="password" name="newPassword" autoComplete="new-password"
                className="form-control" placeholder="Min. 8 characters" minLength={8} maxLength={128}
                onChange={handleChange} required />
            </div>
            {error && <p role="alert">{error}</p>}
            <button type="submit" className="btn btn-auth" disabled={loading}>
              {loading ? "Saving…" : "Set new password"}
            </button>
            <span className="auth-switch"><Link to="/login">Back to login</Link></span>
          </form>
        )}
      </div>
    </div>
  );
}

export default ResetPassword;
