import React, { useState } from 'react';
import { Lock, Mail, X } from 'lucide-react';
import { useAuth } from '../lib/authContext';
import { useNativeDialog } from '../lib/useNativeDialog';

export function AuthModal() {
  const {
    config,
    authModalOpen,
    authModalReason,
    closeAuthModal,
    signInProvider,
    startDiscordSignIn,
    signInEmail,
    registerEmail,
    sendPasswordReset,
  } = useAuth();

  const dialogRef = useNativeDialog(authModalOpen, closeAuthModal);

  const [mode, setMode] = useState<'signin' | 'signup' | 'reset'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const runAction = async (fn: () => Promise<void>) => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Authentication failed.';
      setError(msg.replace(/^Firebase:\s*/i, ''));
    } finally {
      setBusy(false);
    }
  };

  const handleEmailSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'reset') {
      void runAction(async () => {
        await sendPasswordReset(email.trim());
        setNotice('Password reset instructions sent if an account matches that email.');
      });
      return;
    }
    if (mode === 'signup') {
      void runAction(() => registerEmail(email.trim(), password, displayName.trim()));
      return;
    }
    void runAction(() => signInEmail(email.trim(), password));
  };

  const isLocalMode = config?.authMode === 'local';
  const discordReady = Boolean(config?.providers.discord);

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog auth-dialog"
      aria-labelledby="auth-dialog-title"
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dialog-header">
        <div className="dialog-title-wrap">
          <span className="dialog-eyebrow">
            <Lock size={13} aria-hidden="true" /> TIER BRAWL ACCOUNT
          </span>
          <h1 id="auth-dialog-title">
            {mode === 'signup'
              ? 'Create Host Account'
              : mode === 'reset'
                ? 'Reset Password'
                : 'Sign In to Host & Save Boards'}
          </h1>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          onClick={closeAuthModal}
          aria-label="Close sign in dialog"
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body">
        {authModalReason && <p className="dialog-reason">{authModalReason}</p>}
        <p className="dialog-lead">
          Sign in to start rooms, claim guest ballots, and archive results to My Boards. Invited
          friends always join free with zero signup.
        </p>

        {isLocalMode && (
          <div className="local-auth-banner">
            <strong>Local Dev Mode Active:</strong> Click any provider or enter any email + 6-char
            password to sign in locally.
          </div>
        )}

        <div className="oauth-grid">
          <button
            type="button"
            className="btn btn-oauth"
            disabled={busy}
            onClick={() => void runAction(() => signInProvider('google'))}
          >
            <span className="oauth-badge oauth-google" aria-hidden="true">G</span>
            <span>Continue with Google</span>
          </button>

          <button
            type="button"
            className="btn btn-oauth"
            disabled={busy || (!isLocalMode && !discordReady)}
            title={!isLocalMode && !discordReady ? 'Discord OAuth2 credentials not configured yet' : undefined}
            onClick={() => {
              if (isLocalMode) {
                void runAction(() => signInProvider('google'));
              } else {
                startDiscordSignIn();
              }
            }}
          >
            <span className="oauth-badge oauth-discord" aria-hidden="true">D</span>
            <span>
              Continue with Discord
              {!isLocalMode && !discordReady ? ' (Setup Pending)' : ''}
            </span>
          </button>

          <button
            type="button"
            className="btn btn-oauth"
            disabled={busy}
            onClick={() => void runAction(() => signInProvider('github'))}
          >
            <span className="oauth-badge oauth-github" aria-hidden="true">GH</span>
            <span>GitHub</span>
          </button>

          <button
            type="button"
            className="btn btn-oauth"
            disabled={busy}
            onClick={() => void runAction(() => signInProvider('apple'))}
          >
            <span className="oauth-badge oauth-apple" aria-hidden="true">AP</span>
            <span>Apple</span>
          </button>

          <button
            type="button"
            className="btn btn-oauth oauth-full"
            disabled={busy}
            onClick={() => void runAction(() => signInProvider('facebook'))}
          >
            <span className="oauth-badge oauth-facebook" aria-hidden="true">f</span>
            <span>Continue with Facebook</span>
          </button>
        </div>

        <div className="divider-label">
          <span>OR EMAIL &amp; PASSWORD</span>
        </div>

        <form className="auth-form" onSubmit={handleEmailSubmit}>
          {mode === 'signup' && (
            <label className="field">
              <span>Display Name</span>
              <input
                type="text"
                required
                maxLength={32}
                placeholder="CoachMike"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                autoComplete="nickname"
              />
            </label>
          )}

          <label className="field">
            <span>Email</span>
            <input
              type="email"
              required
              placeholder="you@domain.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              autoFocus
            />
          </label>

          {mode !== 'reset' && (
            <label className="field">
              <span>Password</span>
              <input
                type="password"
                required
                minLength={6}
                placeholder="At least 6 characters"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              />
            </label>
          )}

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          {notice && (
            <p className="form-success" role="status">
              {notice}
            </p>
          )}

          <button type="submit" className="btn btn-primary btn-full" disabled={busy}>
            <Mail size={16} aria-hidden="true" />
            <span>
              {busy
                ? 'Authenticating…'
                : mode === 'signup'
                  ? 'Create Account'
                  : mode === 'reset'
                    ? 'Send Reset Email'
                    : 'Sign In'}
            </span>
          </button>
        </form>

        <div className="auth-mode-switch">
          {mode === 'signin' ? (
            <>
              <button type="button" className="text-link-btn" onClick={() => setMode('signup')}>
                Need an account? Create one
              </button>
              <button type="button" className="text-link-btn" onClick={() => setMode('reset')}>
                Forgot password?
              </button>
            </>
          ) : (
            <button type="button" className="text-link-btn" onClick={() => setMode('signin')}>
              Already have an account? Sign in
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}
