import { useState } from 'react';
import { AlertTriangle, Check, ShieldCheck, Trash2 } from 'lucide-react';
import { useAuth } from '../lib/authContext';

export function PrivacyPage() {
  const { user, isAuthenticated, privacy, updateDoNotSell, deleteAccount, openAuthModal } =
    useAuth();

  const [savingPref, setSavingPref] = useState(false);
  const [prefNotice, setPrefNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteResult, setDeleteResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleToggleDoNotSell = async (nextVal: boolean) => {
    setSavingPref(true);
    setError(null);
    setPrefNotice(null);
    try {
      await updateDoNotSell(nextVal);
      setPrefNotice(
        nextVal
          ? 'Opt-out saved. commercialSaleEligible is now FALSE for your session and account.'
          : 'Preference updated. Standard ad-supported commercial monetization is active.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update privacy preference.');
    } finally {
      setSavingPref(false);
    }
  };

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
      <span className="eyebrow-tag">PLAIN-ENGLISH PRIVACY &amp; DATA TRANSPARENCY</span>
      <h1 className="page-title">Privacy Policy &amp; Your Privacy Choices</h1>
      <p className="legal-updated">Effective Date: November 28, 2026</p>

      {/* Interactive CCPA/CPRA Do Not Sell or Share Control */}
      <section id="do-not-sell" className="panel-card privacy-control-card">
        <div className="privacy-control-head">
          <div>
            <h2>
              <ShieldCheck size={18} aria-hidden="true" /> Do Not Sell or Share My Personal
              Information (CCPA / CPRA / GPC)
            </h2>
            <p>
              Toggle this switch at any time to opt out of commercial data sales, third-party data
              licensing, and cross-context ad-tech sharing. We also automatically honor browser{' '}
              <code>Sec-GPC: 1</code> (Global Privacy Control) signals.
            </p>
          </div>
          <label className="toggle-switch">
            <input
              type="checkbox"
              checked={privacy.doNotSell}
              disabled={savingPref}
              onChange={(e) => void handleToggleDoNotSell(e.target.checked)}
              data-do-not-sell-toggle
            />
            <span className="toggle-track" aria-hidden="true" />
            <span className="toggle-label">
              {privacy.doNotSell ? 'Opted Out (Do Not Sell Active)' : 'Opt Out of Sale / Sharing'}
            </span>
          </label>
        </div>

        <div className="privacy-status-strip">
          <span>
            GPC Signal Detected: <strong>{privacy.gpcDetected ? 'YES (Honored)' : 'No'}</strong>
          </span>
          <span>
            Commercial Data Sale Eligible:{' '}
            <strong data-commercial-eligible>
              {privacy.commercialSaleEligible ? 'YES' : 'NO (Opted Out)'}
            </strong>
          </span>
        </div>

        {prefNotice && (
          <p className="form-success" role="status">
            <Check size={14} aria-hidden="true" /> {prefNotice}
          </p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </section>

      <article className="panel-card legal-prose">
        <h2>1. Data We Collect &amp; Log</h2>
        <p>
          We run Tier Brawl as a free ad-supported media platform and keep transparent structured
          application and commercial event logs. When you use Tier Brawl, we collect and log:
        </p>
        <ul>
          <li>
            <strong>Technical &amp; Network Data:</strong> IP addresses, user-agent strings, request
            timestamps, referral paths, and a single HMAC-signed <code>__session</code> cookie used
            for zero-signup guest play, OAuth state protection, and storing your privacy toggle.
          </li>
          <li>
            <strong>Account Identifiers:</strong> Firebase UID, display name, OAuth provider
            (Google, Discord, Facebook, Apple, GitHub, or Email/Password), your email address, and a
            lowercase SHA-256 hash of your email (<code>emailSha256</code>) for ad-tech and audience
            matching.
          </li>
          <li>
            <strong>Gameplay &amp; Activity Data:</strong> Room topics, item pools, your individual
            S–F tier rankings, lock-in timestamps, consensus superlatives, reaction chirps, public
            fan poll votes, Solo vs. Global Crowd ballots, and share/export actions.
          </li>
        </ul>

        <h2>2. How We Use, Monetize &amp; Share Data</h2>
        <p>
          In plain English: Tier Brawl is free to play because we monetize the platform through normal
          digital media business channels. Unless you opt out using the{' '}
          <strong>Do Not Sell or Share</strong> control above (or send a <code>Sec-GPC: 1</code>{' '}
          signal), we may use, license, share, or sell collected audience, preference, and activity
          data (including IP addresses, user-agents, hashed emails <code>emailSha256</code>, ranked
          brand/entertainment preferences, superlatives, and engagement metrics) for:
        </p>
        <ul>
          <li>Delivering and measuring programmatic advertising (e.g., Google AdSense) and sponsorships.</li>
          <li>Email marketing, audience building, and promotional partner campaigns.</li>
          <li>
            Commercial data licensing, consumer brand-affinity analytics, and data sales to
            advertising, research, and media partners.
          </li>
          <li>
            Operating the game itself, preventing abuse/cheating, and updating global Crowd Tier
            averages.
          </li>
        </ul>
        <p>
          <strong>Strict Secret Redaction:</strong> We never log or sell authentication secrets.
          Passwords, Bearer JWTs, OAuth authorization codes, raw session cookies, and signing
          secrets are automatically redacted from all server logs.
        </p>

        <h2>3. Blind-Phase Ballot Confidentiality</h2>
        <p>
          While a multiplayer room is in its Blind Ranking phase, your individual S–F placements are
          strictly redacted on our servers and never exposed to other participants until Consensus
          Reveal occurs.
        </p>

        <h2>4. Facebook / Meta Data Deletion</h2>
        <p>
          If you signed in with Facebook and request data deletion through Facebook Settings, Meta
          automatically notifies our HMAC-verified callback endpoint, which deletes your profile,
          anonymizes your room participations, and returns a verifiable confirmation status URL.
        </p>

        <h2>5. Contact</h2>
        <p>
          Privacy requests:{' '}
          <a href="mailto:smushedcode@gmail.com">smushedcode@gmail.com</a>.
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
              Cancel — Keep Account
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
