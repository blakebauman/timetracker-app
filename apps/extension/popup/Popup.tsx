import { useState, useEffect, useRef } from "react";
import { ArrowUpRight, LoaderCircle, Play, Settings, Square } from "lucide-react";
import { clockGlyph, MARK_FACE_RATIO } from "@timetracker/core/brand-mark";
import { appLinkFor, normalizeApiUrl, DEFAULT_API_URL } from "../lib/apiUrl";
import { makeAuthClient, type ExtAuthClient } from "../lib/auth-client";
import { TaskCapture } from "./TaskCapture";

interface TimerState {
  running: boolean;
  entryId: string;
  startedAt: number;
  description: string;
  projectId: string | null;
}

// The shared mark (packages/core/src/brand-mark.ts) on the theme's red — the
// same geometry as the toolbar icon and the web app's rail.
const MARK_INNER =
  `<circle cx="16" cy="16" r="16" fill="var(--primary)"/>` + clockGlyph(16, 16, 32 * MARK_FACE_RATIO);

function BrandMark() {
  return <svg viewBox="0 0 32 32" aria-hidden="true" dangerouslySetInnerHTML={{ __html: MARK_INNER }} />;
}

function formatElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export function Popup() {
  const [timerState, setTimerState] = useState<TimerState | null>(null);
  const [description, setDescription] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const [initializing, setInitializing] = useState(true);
  const [loading, setLoading] = useState(false);
  // A start or stop the server refused. ("Session expired" never shows here:
  // the worker clears the token first and the popup is already on sign-in.)
  const [timerError, setTimerError] = useState<string | null>(null);
  // The settings field's text (a draft until saved) and the validated base
  // the popup actually uses — only the latter reaches a request or a link.
  const [apiUrl, setApiUrl] = useState<string>(DEFAULT_API_URL);
  const [apiBase, setApiBase] = useState<string>(DEFAULT_API_URL);
  const [showSettings, setShowSettings] = useState(false);
  const [apiUrlError, setApiUrlError] = useState<string | null>(null);
  const [user, setUser] = useState<{ email: string; name?: string } | null>(null);
  const clientRef = useRef<ExtAuthClient | null>(null);
  const [loginEmail, setLoginEmail] = useState("");
  const [loginCode, setLoginCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginLoading, setLoginLoading] = useState(false);
  // Set by the service worker when the server rejected the stored token
  // (`expireSession`): the sign-in form says why it's back.
  const [sessionExpired, setSessionExpired] = useState(false);

  // Load state on mount. GET_STATE gives us the stored apiUrl + timer state (and
  // nudges the service worker to refresh timer state from the server). We then
  // build the auth client against that apiUrl and validate the session.
  useEffect(() => {
    chrome.runtime.sendMessage({ type: "GET_STATE" }, async (res) => {
      const base = (res?.apiUrl && normalizeApiUrl(res.apiUrl)) || DEFAULT_API_URL;
      setApiUrl(base);
      setApiBase(base);
      if (res?.timerState) {
        setTimerState(res.timerState);
        setDescription(res.timerState.description);
      }
      const client = makeAuthClient(base);
      clientRef.current = client;
      try {
        const { data, error } = await client.getSession();
        if (data?.user) {
          setUser({ email: data.user.email, name: data.user.name });
        } else if (!error && res?.authToken) {
          // The server answered and doesn't know this token: it expired or was
          // revoked before a background poll noticed. Expire it the same way.
          chrome.runtime.sendMessage({ type: "SESSION_EXPIRED" });
          setSessionExpired(true);
        }
      } catch {
        // Offline or unreachable backend — treat as signed out for now.
      }
      setInitializing(false);
    });

    chrome.storage.local.get("sessionExpired", (stored) => {
      if (stored.sessionExpired) setSessionExpired(true);
    });

    chrome.storage.session.get("pageContext", ({ pageContext }) => {
      if (pageContext) setDescription((d) => d || (pageContext as string));
    });
  }, []);

  // Reactively drop to the login form when the token is cleared from storage —
  // e.g. the service worker got a 401 on a poll and cleared it (authedFetch).
  useEffect(() => {
    const handler = (
      changes: { [key: string]: chrome.storage.StorageChange },
      area: string
    ) => {
      if (area !== "local") return;
      if ("authToken" in changes && !changes.authToken?.newValue) {
        setUser(null);
        setTimerState(null);
      }
      if ("sessionExpired" in changes) setSessionExpired(Boolean(changes.sessionExpired?.newValue));
    };
    chrome.storage.onChanged.addListener(handler);
    return () => chrome.storage.onChanged.removeListener(handler);
  }, []);

  // Tick
  useEffect(() => {
    if (!timerState?.running) return;
    const tick = () =>
      setElapsed(Math.floor((Date.now() - timerState.startedAt) / 1000));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [timerState?.running, timerState?.startedAt]);

  const handleSendCode = async () => {
    const client = clientRef.current;
    if (!client || !loginEmail.trim()) return;
    setLoginLoading(true);
    setLoginError(null);
    const { error } = await client.emailOtp.sendVerificationOtp({
      email: loginEmail,
      type: "sign-in",
    });
    setLoginLoading(false);
    if (error) {
      setLoginError(error.message ?? "Failed to send code");
      return;
    }
    setCodeSent(true);
  };

  const handleVerifyCode = async () => {
    const client = clientRef.current;
    if (!client || !loginCode.trim()) return;
    setLoginLoading(true);
    setLoginError(null);
    // Standard better-auth client. The bearer() plugin returns the token in the
    // `set-auth-token` header, which the client's onSuccess persists to
    // chrome.storage.local for the service worker to reuse.
    const { data, error } = await client.signIn.emailOtp({
      email: loginEmail,
      otp: loginCode,
    });
    setLoginLoading(false);
    if (error || !data) {
      setLoginError(error?.message ?? "Invalid or expired code");
      return;
    }
    setUser({ email: data.user.email, name: data.user.name });
    setSessionExpired(false);
    setLoginCode("");
    setCodeSent(false);
    // Now that a token is stored, nudge the worker to refresh the badge/timer.
    chrome.runtime.sendMessage({ type: "GET_STATE" }, (state) => {
      if (state?.timerState) {
        setTimerState(state.timerState);
        setDescription(state.timerState.description);
      }
    });
  };

  const handleSignOut = async () => {
    // Revoke server-side first (needs the bearer token, still in storage), then
    // clear local state and reset the badge.
    try {
      await clientRef.current?.signOut();
    } catch {
      // Ignore network errors — we clear locally regardless.
    }
    await chrome.storage.local.remove(["authToken", "timerState"]);
    chrome.runtime.sendMessage({ type: "SIGN_OUT" });
    setUser(null);
    setTimerState(null);
    setDescription("");
    setElapsed(0);
    setShowSettings(false);
  };

  const handleStart = () => {
    if (loading) return;
    setLoading(true);
    setTimerError(null);
    chrome.runtime.sendMessage({ type: "START_TIMER", description }, (res) => {
      setLoading(false);
      if (!res?.ok) {
        setTimerError("Couldn't start the timer. Check your connection and try again.");
        return;
      }
      setTimerState({
        running: true,
        entryId: res.entry.id,
        startedAt: new Date(res.entry.start).getTime(),
        description,
        projectId: null,
      });
    });
  };

  const handleStop = () => {
    if (loading) return;
    setLoading(true);
    setTimerError(null);
    chrome.runtime.sendMessage({ type: "STOP_TIMER" }, (res) => {
      setLoading(false);
      if (!res?.ok && res?.error !== "No running timer") {
        setTimerError("Couldn't stop the timer. Check your connection and try again.");
        return;
      }
      // Stopped — or already stopped elsewhere ("No running timer"): idle either way.
      setTimerState(null);
      setDescription("");
      setElapsed(0);
    });
  };

  const handleSaveApiUrl = () => {
    const normalized = normalizeApiUrl(apiUrl);
    if (!normalized) {
      setApiUrlError("Must be https://timetracker.run or a localhost dev server");
      return;
    }
    setApiUrlError(null);
    chrome.runtime.sendMessage(
      { type: "SET_API_URL", url: normalized },
      async (res) => {
        if (res?.ok) {
          const base = res.url ?? normalized;
          setApiUrl(base);
          setApiBase(base);
          // Rebuild the client against the new backend and re-check the session.
          const client = makeAuthClient(base);
          clientRef.current = client;
          try {
            const { data } = await client.getSession();
            setUser(data?.user ? { email: data.user.email, name: data.user.name } : null);
          } catch {
            setUser(null);
          }
          setShowSettings(false);
        } else {
          setApiUrlError(res?.error ?? "Could not save API URL");
        }
      }
    );
  };

  const isRunning = timerState?.running;

  // ── Loading ──────────────────────────────────────────────────────────────
  // The readout's idle face, so a signed-in open doesn't flash another layout.
  if (initializing) {
    return (
      <div aria-busy="true">
        <header className="header">
          <span className="readout">00:00:00</span>
        </header>
        <div className="section" style={{ height: 64 }} />
      </div>
    );
  }

  // ── Sign in ──────────────────────────────────────────────────────────────
  if (!user) {
    const submitLogin = () => (codeSent ? handleVerifyCode() : handleSendCode());
    return (
      <div>
        <header className="header">
          <span className="brand">
            <BrandMark />
            Time Tracker
          </span>
        </header>

        <form
          className="section stack"
          onSubmit={(e) => {
            e.preventDefault();
            submitLogin();
          }}
        >
          {sessionExpired && (
            <p role="status" className="note">
              Your session expired. Sign in to pick up where you left off.
            </p>
          )}
          <h1 className="headline">Sign in to Time Tracker</h1>
          <label className="stack" style={{ gap: 4 }}>
            <span className="label">Email</span>
            <input
              type="email"
              className="field"
              value={loginEmail}
              onChange={(e) => {
                setLoginEmail(e.target.value);
                setCodeSent(false);
                setLoginCode("");
              }}
              placeholder="you@example.com"
              autoComplete="email"
              autoFocus={!codeSent}
              required
            />
          </label>
          {codeSent && (
            <label className="stack" style={{ gap: 4 }}>
              <span className="label">6-digit code from your email</span>
              <input
                className="field"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={loginCode}
                onChange={(e) => setLoginCode(e.target.value)}
                placeholder="123456"
                autoFocus
                style={{ fontFamily: "var(--font-mono)", letterSpacing: "0.1em" }}
              />
            </label>
          )}
          {loginError && (
            <p className="note" data-tone="error" role="alert">
              {loginError}
            </p>
          )}
          <button
            type="submit"
            className="btn btn-primary btn-block"
            disabled={loginLoading || (codeSent ? !loginCode.trim() : !loginEmail.trim())}
            aria-busy={loginLoading || undefined}
          >
            {loginLoading && <LoaderCircle className="spinner" aria-hidden="true" />}
            {codeSent ? (loginLoading ? "Verifying…" : "Verify code") : loginLoading ? "Sending…" : "Email me a code"}
          </button>
        </form>
      </div>
    );
  }

  // ── Signed in ────────────────────────────────────────────────────────────
  return (
    <div>
      <header className="header">
        <span
          className="readout"
          data-running={isRunning || undefined}
          aria-label={isRunning ? `${formatElapsed(elapsed * 1000)} elapsed` : "No timer running"}
        >
          {isRunning && <span className="running-dot" aria-hidden="true" />}
          {isRunning ? formatElapsed(elapsed * 1000) : "00:00:00"}
        </span>
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          onClick={() => setShowSettings(!showSettings)}
          aria-label="Settings"
          title="Settings"
          aria-expanded={showSettings}
          aria-controls="settings-panel"
        >
          <Settings aria-hidden="true" />
        </button>
      </header>

      {showSettings && (
        <div id="settings-panel" className="panel stack">
          <form
            className="stack"
            style={{ gap: 4 }}
            onSubmit={(e) => {
              e.preventDefault();
              handleSaveApiUrl();
            }}
          >
            <label className="label" htmlFor="api-url">
              API URL
            </label>
            <div className="row" style={{ gap: 8 }}>
              <input
                id="api-url"
                className="field field-sm grow"
                value={apiUrl}
                onChange={(e) => {
                  setApiUrl(e.target.value);
                  setApiUrlError(null);
                }}
                placeholder="https://timetracker.run"
                aria-invalid={apiUrlError ? true : undefined}
                aria-describedby={apiUrlError ? "api-url-error" : undefined}
              />
              <button type="submit" className="btn btn-outline btn-sm">
                Save
              </button>
            </div>
            {apiUrlError && (
              <p id="api-url-error" className="note" data-tone="error">
                {apiUrlError}
              </p>
            )}
          </form>
          <div className="row" style={{ gap: 8 }}>
            <p className="note truncate grow" title={user.email}>
              Signed in as {user.email}
            </p>
            <button type="button" className="btn btn-outline btn-sm" onClick={handleSignOut}>
              Sign out
            </button>
          </div>
        </div>
      )}

      {/* The transport: the disc sits at the row's right-hand end in both
          states, so Start and Stop are pressed in the same spot. */}
      <div className="section stack">
        <div className="row">
          {isRunning ? (
            <p
              className="description truncate grow"
              data-empty={!timerState.description || undefined}
              title={timerState.description || undefined}
            >
              {timerState.description || "No description"}
            </p>
          ) : (
            <input
              className="field grow"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleStart()}
              placeholder="What are you working on?"
              aria-label="Description"
              autoFocus
            />
          )}
          <div className="disc-wrap">
            {isRunning && <span className="pulse" aria-hidden="true" />}
            <button
              type="button"
              className="btn btn-primary btn-icon disc"
              data-state={isRunning ? "running" : "idle"}
              onClick={isRunning ? handleStop : handleStart}
              aria-label={isRunning ? "Stop timer" : "Start timer"}
              title={isRunning ? "Stop timer" : "Start timer"}
              aria-busy={loading || undefined}
            >
              {loading ? (
                <LoaderCircle className="spinner" aria-hidden="true" />
              ) : isRunning ? (
                <Square aria-hidden="true" />
              ) : (
                <Play aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
        {timerError && (
          <p className="note" data-tone="error" role="alert">
            {timerError}
          </p>
        )}
      </div>

      {/* Task capture — alongside the timer, not instead of it: a thought
          worth planning arrives whether or not a timer is running. */}
      <TaskCapture />

      <footer className="footer">
        <a className="link" href={appLinkFor(apiBase)} target="_blank" rel="noreferrer">
          Open Time Tracker
          <ArrowUpRight aria-hidden="true" />
        </a>
      </footer>
    </div>
  );
}
