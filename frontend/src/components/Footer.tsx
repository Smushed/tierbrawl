import { Link } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { useAuth } from '../lib/authContext';
import { BrandIcon } from './BrandIcon';

export function Footer() {
  const { privacy } = useAuth();

  return (
    <footer className="site-footer">
      <div className="container footer-inner">
        <Link to="/" className="footer-brand">
          <BrandIcon className="brand-stamp" />
          <strong>Tier Brawl</strong>
        </Link>

        <nav className="footer-links" aria-label="Footer">
          <Link to="/packs">Packs</Link>
          <Link to="/create?custom=1">Custom Board</Link>
          <Link to="/terms">Terms</Link>
          <Link to="/privacy">Privacy</Link>
          <Link to="/credits">Credits</Link>
          <Link to="/privacy#do-not-sell" className="privacy-choice-link">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>Privacy Choices{privacy.doNotSell ? ' (Opted Out)' : ''}</span>
          </Link>
        </nav>
      </div>
    </footer>
  );
}
