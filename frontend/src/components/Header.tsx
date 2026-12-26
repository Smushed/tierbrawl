import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  FolderKanban,
  LayoutGrid,
  LogOut,
  Menu,
  Plus,
  Sparkles,
  User as UserIcon,
  X,
} from 'lucide-react';
import { useAuth } from '../lib/authContext';
import { BrandIcon } from './BrandIcon';

export function Header() {
  const { user, isAuthenticated, openAuthModal, signOutUser } = useAuth();
  const [joinCode, setJoinCode] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const isHome = location.pathname === '/';
  const isCreateRoute = location.pathname === '/create';
  const isRoomRoute = location.pathname.startsWith('/r/');
  const isSoloRoute = location.pathname.startsWith('/solo');
  const isGameRoute = isRoomRoute || isSoloRoute || isCreateRoute;
  const searchParams = new URLSearchParams(location.search);
  const packsMode = location.pathname === '/packs' ? searchParams.get('mode') : null;
  const isPacksActive = location.pathname === '/packs' && packsMode !== 'solo';
  const isSoloActive = isSoloRoute || (location.pathname === '/packs' && packsMode === 'solo');
  const isTemplatesActive =
    location.pathname === '/templates' || location.pathname.startsWith('/tier-list/');
  const isMyBoardsActive = location.pathname === '/my-boards';

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!menuOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    };

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (
        menuRef.current &&
        !menuRef.current.contains(target) &&
        menuButtonRef.current &&
        !menuButtonRef.current.contains(target)
      ) {
        setMenuOpen(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [menuOpen]);

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = joinCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleaned.length < 4) return;
    setJoinCode('');
    setMenuOpen(false);
    navigate(`/r/${cleaned}`);
  };

  return (
    <header
      className={`site-header ${isRoomRoute ? 'is-room-route' : ''} ${isGameRoute ? 'is-game-route' : ''}`}
    >
      <div className="container header-inner">
        <div className="header-left">
          <Link to="/" className="brand-mark" aria-label="Tier Brawl Home">
            <BrandIcon className="brand-stamp" />
            <span className="brand-wordmark">Tier Brawl</span>
          </Link>

          <nav className="header-nav" aria-label="Primary">
            <Link
              to="/packs"
              aria-current={isPacksActive ? 'page' : undefined}
              className={`nav-link ${isPacksActive ? 'is-active' : ''}`}
            >
              Packs
            </Link>
            <Link
              to="/packs?mode=solo"
              aria-current={isSoloActive ? 'page' : undefined}
              className={`nav-link ${isSoloActive ? 'is-active' : ''}`}
            >
              Solo
            </Link>
            {isAuthenticated && (
              <Link
                to="/my-boards"
                aria-current={isMyBoardsActive ? 'page' : undefined}
                className={`nav-link ${isMyBoardsActive ? 'is-active' : ''}`}
              >
                <FolderKanban size={15} aria-hidden="true" />
                <span>My Boards</span>
              </Link>
            )}
          </nav>
        </div>

        <div className="header-right">
          {!isHome && !isCreateRoute && !isRoomRoute && (
            <form className="header-code-form" onSubmit={handleJoinSubmit} role="search">
              <label htmlFor="header-room-code" className="sr-only">
                Join room by 6-character code
              </label>
              <input
                id="header-room-code"
                type="text"
                inputMode="text"
                autoCapitalize="characters"
                maxLength={8}
                placeholder="CODE"
                value={joinCode}
                onChange={(e) =>
                  setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
                }
                className="code-input"
              />
              <button
                type="submit"
                className="code-go-btn"
                disabled={joinCode.trim().length < 4}
                aria-label="Join room"
              >
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </form>
          )}

          {!isCreateRoute && !isSoloRoute && (
            <Link to="/create?custom=1" className="btn btn-header-host btn-sm">
              <Plus size={15} strokeWidth={2.5} aria-hidden="true" />
              <span className="hide-on-xs">Custom Board</span>
              <span className="show-on-xs">Custom</span>
            </Link>
          )}

          {isAuthenticated && user ? (
            <div className="header-user">
              <Link to="/my-boards" className="user-pill" title={user.displayName}>
                <span className="user-dot" aria-hidden="true" />
                <span className="user-name">{user.displayName}</span>
              </Link>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={() => void signOutUser()}
                aria-label="Sign out"
                title="Sign out"
              >
                <LogOut size={16} aria-hidden="true" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="header-signin-link"
              onClick={() => openAuthModal()}
            >
              Sign In
            </button>
          )}

          <button
            ref={menuButtonRef}
            type="button"
            className="header-menu-btn"
            aria-expanded={menuOpen}
            aria-controls="mobile-nav-menu"
            aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            onClick={() => setMenuOpen((prev) => !prev)}
          >
            {menuOpen ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
          </button>
        </div>
      </div>

      {menuOpen && (
        <div
          ref={menuRef}
          id="mobile-nav-menu"
          className="mobile-menu-panel"
        >
          <nav className="mobile-menu-nav" aria-label="Mobile navigation">
            <Link
              to="/packs"
              aria-current={isPacksActive ? 'page' : undefined}
              className={`mobile-menu-link ${isPacksActive ? 'is-active' : ''}`}
              onClick={() => setMenuOpen(false)}
            >
              <LayoutGrid size={18} aria-hidden="true" />
              <span>Packs</span>
            </Link>
            <Link
              to="/packs?mode=solo"
              aria-current={isSoloActive ? 'page' : undefined}
              className={`mobile-menu-link ${isSoloActive ? 'is-active' : ''}`}
              onClick={() => setMenuOpen(false)}
            >
              <UserIcon size={18} aria-hidden="true" />
              <span>Solo</span>
            </Link>
            <Link
              to="/create?custom=1"
              aria-current={isCreateRoute ? 'page' : undefined}
              className={`mobile-menu-link ${isCreateRoute ? 'is-active' : ''}`}
              onClick={() => setMenuOpen(false)}
            >
              <Plus size={18} aria-hidden="true" />
              <span>Custom Board</span>
            </Link>
            <Link
              to="/templates"
              aria-current={isTemplatesActive ? 'page' : undefined}
              className={`mobile-menu-link ${isTemplatesActive ? 'is-active' : ''}`}
              onClick={() => setMenuOpen(false)}
            >
              <Sparkles size={18} aria-hidden="true" />
              <span>Community Templates</span>
            </Link>
            {isAuthenticated && (
              <Link
                to="/my-boards"
                aria-current={isMyBoardsActive ? 'page' : undefined}
                className={`mobile-menu-link ${isMyBoardsActive ? 'is-active' : ''}`}
                onClick={() => setMenuOpen(false)}
              >
                <FolderKanban size={18} aria-hidden="true" />
                <span>My Boards</span>
              </Link>
            )}
          </nav>

          <form className="mobile-menu-code-form" onSubmit={handleJoinSubmit} role="search">
            <label htmlFor="mobile-menu-room-code" className="mobile-menu-code-label">
              Join Room by Code
            </label>
            <div className="mobile-menu-code-row">
              <input
                id="mobile-menu-room-code"
                type="text"
                inputMode="text"
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                maxLength={8}
                placeholder="ABC123"
                value={joinCode}
                onChange={(e) =>
                  setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
                }
                className="mobile-menu-code-input"
              />
              <button
                type="submit"
                className="btn btn-primary mobile-menu-code-submit"
                disabled={joinCode.trim().length < 4}
              >
                <span>Join</span>
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            </div>
          </form>

          {isAuthenticated && user && (
            <div className="mobile-menu-footer">
              <button
                type="button"
                className="mobile-menu-signout"
                onClick={() => {
                  setMenuOpen(false);
                  void signOutUser();
                }}
              >
                <LogOut size={16} aria-hidden="true" />
                <span>Sign Out ({user.displayName})</span>
              </button>
            </div>
          )}
        </div>
      )}
    </header>
  );
}
