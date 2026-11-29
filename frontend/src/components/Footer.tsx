import { Link } from 'react-router-dom';
import { Lock, ShieldCheck } from 'lucide-react';
import { useAuth } from '../lib/authContext';

export function Footer() {
  const { privacy } = useAuth();

  return (
    <footer className="site-footer">
      <div className="container footer-inner">
        <div className="footer-brand">
          <div className="footer-brand-row">
            <Lock size={14} aria-hidden="true" />
            <strong>TIERLOCK</strong>
            <span className="footer-sep">//</span>
            <span>Multiplayer Blind Tier-List &amp; Consensus War Room</span>
          </div>
          <p className="footer-sub">
            Free, ad-supported competitive ranking studio. Zero signup needed to join a room.
          </p>
        </div>

        <nav className="footer-links" aria-label="Footer">
          <Link to="/packs">Starter Packs</Link>
          <Link to="/create">Host Room</Link>
          <Link to="/terms">Terms</Link>
          <Link to="/privacy">Privacy</Link>
          <Link to="/privacy#do-not-sell" className="privacy-choice-link">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>
              Your Privacy Choices {privacy.doNotSell ? '(Opted Out)' : ''}
            </span>
          </Link>
        </nav>
      </div>
    </footer>
  );
}
