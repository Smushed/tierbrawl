import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/authContext';

export function DiscordCompletePage() {
  const { config, loading, completeDiscordSignIn } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  // Capture URL fragment synchronously on first mount before scrubbing URL bar
  const capturedRef = useRef<{ token: string | null; next: string } | null>(null);
  const redeemedRef = useRef(false);

  if (capturedRef.current === null && typeof window !== 'undefined') {
    const hash = window.location.hash.replace(/^#/, '');
    const params = new URLSearchParams(hash);
    const token = params.get('token');
    const next = params.get('next') || '/';
    capturedRef.current = {
      token,
      next: next.startsWith('/') && !next.startsWith('//') ? next : '/',
    };
    window.history.replaceState(null, '', '/auth/discord-complete');
  }

  useEffect(() => {
    // Wait until AuthProvider finishes loading config & initializing Firebase Auth client
    if (loading || !config || redeemedRef.current) return;

    const captured = capturedRef.current;
    if (!captured?.token) {
      setError('Discord sign-in token missing or expired. Please try signing in again.');
      return;
    }

    redeemedRef.current = true;
    void completeDiscordSignIn(captured.token)
      .then(() => {
        navigate(captured.next, { replace: true });
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Could not complete Discord sign-in.');
      });
  }, [completeDiscordSignIn, config, loading, navigate]);

  return (
    <div className="container page-pad">
      <div className="panel-card empty-state-card">
        <h1>{error ? 'Discord Sign-In Failed' : 'Completing Discord Sign-In…'}</h1>
        <p>{error ?? 'Verifying your Discord war room session and claiming any guest ballots.'}</p>
      </div>
    </div>
  );
}
