import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Trash2 } from 'lucide-react';
import '../styles/legal.css';
import { useAuth } from '../lib/authContext';

export function PrivacyPage() {
  const { user, isAuthenticated, deleteAccount, openAuthModal } = useAuth();

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteResult, setDeleteResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const prevTitle = document.title;
    document.title = 'Privacy Policy | Tier Brawl';
    return () => {
      document.title = prevTitle;
    };
  }, []);

  const handleDeleteAccount = async () => {
    setDeleting(true);
    setError(null);
    try {
      const res = await deleteAccount();
      setDeleteResult(
        `Account deleted and anonymized across ${res.roomsAnonymized} room(s). Confirmation code: ${res.confirmationCode}.`
      );
      setConfirmDelete(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Account deletion failed.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="container page-pad legal-page">
      <h1 className="page-title">Privacy Policy</h1>
      <p className="legal-updated">Effective Date: December 23, 2026</p>

      <section className="panel-card privacy-pledge-card" aria-label="Zero-ad and no-data-sale pledge">
        <p className="privacy-pledge-lead">
          <strong>Zero ads. Zero trackers. Zero data sales.</strong> Tier Brawl runs{' '}
          <strong>no third-party display ads</strong>,{' '}
          <strong>no ad-tech or cross-site tracking pixels</strong>, and{' '}
          <strong>never sells, licenses, or brokers</strong> user emails, IP addresses, or rankings
          to data brokers or marketers.
        </p>
      </section>

      <article className="panel-card legal-prose">
        <h2>1. Zero Ads &amp; How Tier Brawl Stays Sustainable</h2>
        <p>
          Tier Brawl is designed to stay fast, clean, and private. We do not run programmatic
          advertising (such as Google AdSense), behavioral profiling, or commercial data licensing.
          If we introduce monetization in the future, it will come from transparent options such as
          optional creator tools or clearly labeled direct sponsorships—never by selling your
          personal data.
        </p>

        <h2>2. Data We Process to Run the Game</h2>
        <ul>
          <li>
            <strong>Zero-Signup Guest Session Cookie:</strong> When you host or join a room without
            signing in, we set a single HMAC-signed, <code>HttpOnly</code> <code>__session</code>{' '}
            cookie strictly to identify your seat in that room, protect OAuth sign-in state, and
            prevent abuse.
          </li>
          <li>
            <strong>Optional Account Sign-In (Google, Twitch, or Discord):</strong> Signing in is completely
            optional. If you sign in, we store your Firebase UID, display name, OAuth provider ID,
            and email (when supplied by the provider) so you can archive rooms in My Boards and
            upload up to 40 custom photos per room.
          </li>
          <li>
            <strong>Gameplay Content:</strong> Room titles, item pools, S–F tier placements, lock-in
            states, reaction chirps, fan poll votes, and anonymous aggregate Solo vs. Global Crowd
            counts.
          </li>
          <li>
            <strong>Operational Security &amp; Logs:</strong> We use minimal operational logs and
            short-lived rate-limit checks to keep the service reliable and stop spam. We do not log
            plaintext email addresses, IP addresses, guest IDs, bearer tokens, OAuth codes, raw
            session cookies, or blind-phase rankings.
          </li>
        </ul>

        <h2>3. Blind-Phase Ballot Confidentiality</h2>
        <p>
          While a multiplayer room is in its Blind Ranking phase, individual S–F placements are
          enforced server-side and never included in opponent API responses, SSR HTML payloads, or
          link-preview images until Consensus Reveal occurs.
        </p>

        <h2>4. Retention &amp; Automatic Deletion</h2>
        <ul>
          <li>
            <strong>Guest Rooms (30 Days):</strong> Rooms created by guests automatically expire and
            are deleted after 30 days.
          </li>
          <li>
            <strong>Signed-In Accounts:</strong> You can delete individual rooms you hosted from My
            Boards, or permanently delete your entire account at any time below.
          </li>
        </ul>

        <h2>5. Contact</h2>
        <p>
          Privacy requests, data questions, or takedown notices:{' '}
          <a href="mailto:privacy@tierbrawl.com">privacy@tierbrawl.com</a>.
        </p>
      </article>

      {/* Instant Self-Service Account Deletion */}
      <section id="account-deletion" className="panel-card danger-card">
        <h2>
          <AlertTriangle size={18} aria-hidden="true" /> Instant Self-Service Account Deletion
        </h2>
        <p>
          Delete your Tier Brawl account immediately. We remove your user profile, revoke your
          authentication credentials, clear your session cookie, and anonymize your display name to
          &ldquo;Deleted User&rdquo; across all rooms you hosted or joined.
        </p>

        {deleteResult && (
          <p className="form-success" role="status">
            <Check size={14} aria-hidden="true" /> {deleteResult}
          </p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        {!isAuthenticated ? (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => openAuthModal('Sign in to delete your account.')}
          >
            Sign In to Delete Account
          </button>
        ) : !confirmDelete ? (
          <button
            type="button"
            className="btn btn-danger btn-sm"
            onClick={() => setConfirmDelete(true)}
            data-delete-account-init
          >
            <Trash2 size={14} aria-hidden="true" />
            <span>Delete My Account ({user?.displayName})</span>
          </button>
        ) : (
          <div className="danger-confirm-row">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              autoFocus
              onClick={() => setConfirmDelete(false)}
            >
              Cancel (Keep Account)
            </button>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={deleting}
              onClick={() => void handleDeleteAccount()}
              data-delete-account-confirm
            >
              {deleting ? 'Deleting…' : 'Confirm Permanent Deletion'}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
