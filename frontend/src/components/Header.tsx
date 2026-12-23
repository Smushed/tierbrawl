import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, FolderKanban, LogOut, Plus } from 'lucide-react';
import { useAuth } from '../lib/authContext';
import { BrandIcon } from './BrandIcon';

export function Header() {
  const { user, isAuthenticated, openAuthModal, signOutUser } = useAuth();
  const [joinCode, setJoinCode] = useState('');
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

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = joinCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleaned.length < 4) return;
    setJoinCode('');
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
                aria-current={location.pathname === '/my-boards' ? 'page' : undefined}
                className={`nav-link ${location.pathname === '/my-boards' ? 'is-active' : ''}`}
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
        </div>
      </div>
    </header>
  );
}
