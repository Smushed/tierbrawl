import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/authContext';

export function TwitchCompletePage() {
  const { config, loading, completeTwitchSignIn } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const redeemedRef = useRef(false);

  useEffect(() => {
    document.title = 'Twitch Sign-In | Tier Brawl';
    if (typeof window !== 'undefined' && (window.location.hash || window.location.search)) {
      window.history.replaceState(null, '', '/auth/twitch-complete');
    }
  }, []);

  useEffect(() => {
    // Wait until AuthProvider finishes loading config & initializing Firebase Auth client
    if (loading || !config || redeemedRef.current) return;
    redeemedRef.current = true;

    void api
      .exchangeTwitchToken()
      .then(async ({ customToken, nextPath }) => {
        if (!customToken) {
          throw new Error('Twitch sign-in session missing or expired. Please try signing in again.');
        }
        await completeTwitchSignIn(customToken);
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
            : 'Twitch sign-in token missing or expired. Please try signing in again.'
        );
      });
  }, [completeTwitchSignIn, config, loading, navigate]);

  return (
    <div className="container page-pad">
      <div className="panel-card empty-state-card">
        <h1>{error ? 'Twitch Sign-In Failed' : 'Completing Twitch Sign-In…'}</h1>
        <p role={error ? 'alert' : undefined}>
          {error ?? 'Verifying your Twitch war room session and claiming any guest ballots.'}
        </p>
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
