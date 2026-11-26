import { useState } from "react";
import type { FormEvent } from "react";
import { AlertCircle, Loader2, Lock, User } from "lucide-react";
import { api, apiErrorMessage } from "../api";
import type { AuthResponse } from "../types";
import { LogoMark } from "./LogoMark";

type Mode = "login" | "signup";

type Props = {
  onAuthenticated: (auth: AuthResponse) => void;
  externalError?: string;
};

export function AuthScreen({ onAuthenticated, externalError }: Props) {
  const [mode, setMode] = useState<Mode>("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const switchMode = (next: Mode) => {
    setMode(next);
    setError("");
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) {
      return;
    }
    const name = username.trim();

    if (!name || !password) {
      setError("Enter your username and password.");
      return;
    }
    if (mode === "signup" && password.length < 6) {
      setError("Password must be at least 6 characters.");
      return;
    }

    setSubmitting(true);
    setError("");
    try {
      const auth =
        mode === "login"
          ? await api.login(name, password)
          : await api.signup(name, password);
      onAuthenticated(auth);
    } catch (submitError) {
      setError(apiErrorMessage(submitError));
    } finally {
      setSubmitting(false);
    }
  };

  const message = error || externalError || "";

  return (
    <main className="auth-page">
      <div className="auth-shapes" aria-hidden="true">
        <svg
          className="auth-shape-top"
          width="180"
          height="180"
          viewBox="0 0 180 180"
          fill="none"
        >
          <circle cx="40" cy="40" r="26" fill="#2c99d5" opacity="0.08" />
          <circle cx="96" cy="24" r="10" fill="#2c99d5" opacity="0.14" />
          <rect x="120" y="56" width="34" height="34" rx="10" fill="#2c99d5" opacity="0.1" />
          <path d="M60 108l4 9 9 4-9 4-4 9-4-9-9-4 9-4z" fill="#2c99d5" opacity="0.14" />
        </svg>
        <svg
          className="auth-shape-bottom"
          width="200"
          height="160"
          viewBox="0 0 200 160"
          fill="none"
        >
          <rect x="24" y="40" width="30" height="30" rx="9" fill="#2c99d5" opacity="0.1" />
          <circle cx="104" cy="60" r="20" fill="#2c99d5" opacity="0.08" />
          <circle cx="160" cy="36" r="8" fill="#2c99d5" opacity="0.16" />
          <path
            d="M150 108l3.5 8 8 3.5-8 3.5-3.5 8-3.5-8-8-3.5 8-3.5z"
            fill="#2c99d5"
            opacity="0.12"
          />
        </svg>
      </div>

      <div className="auth-card">
        <div className="auth-brand">
          <LogoMark size={40} />
        </div>

        <div className="auth-heading">
          <h1>{mode === "login" ? "Welcome back" : "Create your account"}</h1>
          <p>
            {mode === "login"
              ? "Log in to jump back into your conversations."
              : "Choose a username and start chatting in seconds."}
          </p>
        </div>

        <form className="auth-form" onSubmit={handleSubmit} noValidate>
          <label className="field">
            <span className="field-label">Username</span>
            <div className="field-input">
              <User size={18} aria-hidden="true" />
              <input
                type="text"
                className="with-icon"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="Your username"
                autoComplete="username"
                maxLength={20}
                autoFocus
              />
            </div>
          </label>

          <label className="field">
            <span className="field-label">Password</span>
            <div className="field-input">
              <Lock size={18} aria-hidden="true" />
              <input
                type="password"
                className="with-icon"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={
                  mode === "signup" ? "At least 6 characters" : "Your password"
                }
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                maxLength={128}
              />
            </div>
          </label>

          {message ? (
            <p className="form-error" role="alert">
              <AlertCircle size={16} aria-hidden="true" />
              {message}
            </p>
          ) : null}

          <button
            type="submit"
            className="primary-button auth-submit"
            disabled={submitting}
          >
            {submitting ? <Loader2 size={16} className="spin" aria-hidden="true" /> : null}
            {submitting
              ? mode === "login"
                ? "Logging in"
                : "Creating account"
              : mode === "login"
                ? "Log in"
                : "Create account"}
          </button>
        </form>

        <p className="auth-switch">
          {mode === "login" ? "New to Kchat?" : "Already have an account?"}{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => switchMode(mode === "login" ? "signup" : "login")}
          >
            {mode === "login" ? "Create an account" : "Log in instead"}
          </button>
        </p>
      </div>
    </main>
  );
}
