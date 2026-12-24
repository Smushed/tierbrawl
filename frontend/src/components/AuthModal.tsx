import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useAuth } from '../lib/authContext';
import { useNativeDialog } from '../lib/useNativeDialog';

function GoogleIcon() {
  return (
    <svg
      className="oauth-svg-icon"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}

function DiscordIcon() {
  return (
    <svg
      className="oauth-svg-icon oauth-svg-discord"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="currentColor"
        d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"
      />
    </svg>
  );
}

function TwitchIcon() {
  return (
    <svg
      className="oauth-svg-icon oauth-svg-twitch"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="currentColor"
        d="M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0L1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143l-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714Z"
      />
    </svg>
  );
}

export function AuthModal() {
  const {
    config,
    authModalOpen,
    authModalReason,
    closeAuthModal,
    signInProvider,
    startDiscordSignIn,
    startTwitchSignIn,
  } = useAuth();

  const dialogRef = useNativeDialog(authModalOpen, closeAuthModal);

  const [localDisplayName, setLocalDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!authModalOpen) {
      setError(null);
      setBusy(false);
    }
  }, [authModalOpen]);

  const runAction = async (fn: () => Promise<void>) => {
    setError(null);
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

  const isLocalMode = config?.authMode === 'local';
  const googleReady = Boolean(config?.providers.google);
  const discordReady = Boolean(config?.providers.discord);
  const twitchReady = Boolean(config?.providers.twitch);
  const isFinePointer =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: fine)').matches;

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog auth-dialog"
      aria-labelledby="auth-dialog-title"
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dialog-header">
        <div className="dialog-title-wrap">
          <h2 id="auth-dialog-title">Sign In</h2>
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
        {authModalReason ? (
          <p className="dialog-reason">{authModalReason}</p>
        ) : (
          <p className="dialog-lead">
            Host &amp; play free as a guest. Sign in with Google, Twitch, or Discord to archive
            boards in My Boards and upload up to 40 custom photos.
          </p>
        )}

        {isLocalMode && (
          <div className="local-auth-banner">
            <p className="local-auth-note">
              <strong>Local Dev Mode (127.0.0.1 only):</strong> Choose Google, Twitch, or Discord
              below to mint a signed local dev session. Disabled in production.
            </p>
            <label htmlFor="local-dev-display-name" className="field local-dev-name-field">
              <span>Dev Display Name (optional)</span>
              <input
                id="local-dev-display-name"
                type="text"
                maxLength={32}
                placeholder="Google / Twitch / Discord Host"
                value={localDisplayName}
                onChange={(e) => setLocalDisplayName(e.target.value)}
              />
            </label>
          </div>
        )}

        <div className="oauth-stack">
          <button
            type="button"
            className="btn btn-oauth"
            autoFocus={isFinePointer}
            disabled={busy || (!isLocalMode && !googleReady)}
            title={!isLocalMode && !googleReady ? 'Google Sign-In is not configured yet' : undefined}
            onClick={() =>
              void runAction(() =>
                signInProvider('google', isLocalMode ? localDisplayName : undefined)
              )
            }
          >
            <span className="oauth-badge oauth-google" aria-hidden="true">
              <GoogleIcon />
            </span>
            <span>{busy ? 'Authenticating…' : 'Continue with Google'}</span>
          </button>

          <button
            type="button"
            className="btn btn-oauth"
            disabled={busy || (!isLocalMode && !twitchReady)}
            title={
              !isLocalMode && !twitchReady
                ? 'Twitch OAuth2 credentials not configured yet'
                : undefined
            }
            onClick={() => {
              if (isLocalMode) {
                void runAction(() => signInProvider('twitch', localDisplayName));
              } else {
                startTwitchSignIn();
              }
            }}
          >
            <span className="oauth-badge oauth-twitch" aria-hidden="true">
              <TwitchIcon />
            </span>
            <span>
              {!isLocalMode && !twitchReady ? 'Twitch (Setup Pending)' : 'Continue with Twitch'}
            </span>
          </button>

          <button
            type="button"
            className="btn btn-oauth"
            disabled={busy || (!isLocalMode && !discordReady)}
            title={
              !isLocalMode && !discordReady
                ? 'Discord OAuth2 credentials not configured yet'
                : undefined
            }
            onClick={() => {
              if (isLocalMode) {
                void runAction(() => signInProvider('discord', localDisplayName));
              } else {
                startDiscordSignIn();
              }
            }}
          >
            <span className="oauth-badge oauth-discord" aria-hidden="true">
              <DiscordIcon />
            </span>
            <span>
              {!isLocalMode && !discordReady ? 'Discord (Setup Pending)' : 'Continue with Discord'}
            </span>
          </button>
        </div>

        {error && (
          <p className="form-error auth-modal-error" role="alert">
            {error}
          </p>
        )}

        <p className="auth-guest-note">
          No account required to host or join rooms. By signing in you agree to our{' '}
          <a href="/terms">Terms</a> and <a href="/privacy">Privacy Policy</a>.
        </p>
      </div>
    </dialog>
  );
}
