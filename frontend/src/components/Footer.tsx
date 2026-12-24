import { Link } from 'react-router-dom';
import { BrandIcon } from './BrandIcon';

export function Footer() {
  return (
    <footer className="site-footer">
      <div className="container footer-inner">
        <Link to="/" className="footer-brand">
          <BrandIcon className="brand-stamp" />
          <strong>Tier Brawl</strong>
        </Link>

        <nav className="footer-links" aria-label="Footer">
          <Link to="/packs">Packs</Link>
          <Link to="/templates">Templates</Link>
          <Link to="/credits">Credits</Link>
          <Link to="/privacy">Privacy</Link>
          <Link to="/terms">Terms</Link>
        </nav>
      </div>
    </footer>
  );
}
