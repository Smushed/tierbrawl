import { useEffect, useState } from 'react';
import { Lock, X } from 'lucide-react';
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
          <h1 id="auth-dialog-title">Sign In to Host &amp; Save Boards</h1>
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
            Host rooms and archive boards with Google or Discord. Invited friends join free as
            guests.
          </p>
        )}

        {isLocalMode && (
          <div className="local-auth-banner">
            <p className="local-auth-note">
              <strong>Local Dev Mode (127.0.0.1 only):</strong> Choose Google or Discord below to
              mint a signed local dev session. Disabled in production.
            </p>
            <label className="field local-dev-name-field">
              <span>Dev Display Name (optional)</span>
              <input
                type="text"
                maxLength={32}
                placeholder="Google Host / Discord Host"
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
            autoFocus
            disabled={busy || (!isLocalMode && !googleReady)}
            title={!isLocalMode && !googleReady ? 'Google Sign-In is not configured yet' : undefined}
            onClick={() =>
              void runAction(() =>
                signInProvider('google', isLocalMode ? localDisplayName : undefined)
              )
            }
          >
            <span className="oauth-badge oauth-google" aria-hidden="true">
              G
            </span>
            <span>{busy ? 'Authenticating…' : 'Continue with Google'}</span>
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
              D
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
          Just joining a friend&apos;s room? No sign-in needed — close this dialog and enter a
          nickname directly in the room.
        </p>
      </div>
    </dialog>
  );
}
