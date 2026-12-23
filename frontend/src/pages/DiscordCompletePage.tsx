import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/authContext';

export function DiscordCompletePage() {
  const { config, loading, completeDiscordSignIn } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const redeemedRef = useRef(false);

  useEffect(() => {
    document.title = 'Discord Sign-In | Tier Brawl';
    if (typeof window !== 'undefined' && (window.location.hash || window.location.search)) {
      window.history.replaceState(null, '', '/auth/discord-complete');
    }
  }, []);

  useEffect(() => {
    // Wait until AuthProvider finishes loading config & initializing Firebase Auth client
    if (loading || !config || redeemedRef.current) return;
    redeemedRef.current = true;

    void api
      .exchangeDiscordToken()
      .then(async ({ customToken, nextPath }) => {
        if (!customToken) {
          throw new Error('Discord sign-in session missing or expired. Please try signing in again.');
        }
        await completeDiscordSignIn(customToken);
        const safeNext =
          typeof nextPath === 'string' && nextPath.startsWith('/') && !nextPath.startsWith('//')
            ? nextPath
            : '/';
        navigate(safeNext, { replace: true });
      })
      .catch((err) => {
        setError(
          err instanceof Error
            ? err.message
            : 'Discord sign-in token missing or expired. Please try signing in again.'
        );
      });
  }, [completeDiscordSignIn, config, loading, navigate]);

  return (
    <div className="container page-pad">
      <div className="panel-card empty-state-card">
        <h1>{error ? 'Discord Sign-In Failed' : 'Completing Discord Sign-In…'}</h1>
        <p>{error ?? 'Verifying your Discord war room session and claiming any guest ballots.'}</p>
        {error && (
          <div className="empty-state-actions">
            <Link to="/" className="btn btn-primary">
              Back Home
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
