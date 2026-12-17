import React, { useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, FolderKanban, LogOut, Moon, Plus, Sun } from 'lucide-react';
import { getDailySpotlight } from '../../../shared/suggestions';
import { useAuth } from '../lib/authContext';
import { useTheme } from '../lib/themeContext';
import { BrandIcon } from './BrandIcon';

export function Header() {
  const { user, isAuthenticated, openAuthModal, signOutUser } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [joinCode, setJoinCode] = useState('');
  const navigate = useNavigate();
  const location = useLocation();
  const isHome = location.pathname === '/';
  const isRoomRoute = location.pathname.startsWith('/r/');
  const dailySoloHref = useMemo(() => `/solo/${getDailySpotlight().pack.slug}`, []);

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = joinCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleaned.length < 4) return;
    setJoinCode('');
    navigate(`/r/${cleaned}`);
  };

  return (
    <header className={`site-header ${isRoomRoute ? 'is-room-route' : ''}`}>
      <div className="container header-inner">
        <div className="header-left">
          <Link to="/" className="brand-mark" aria-label="Tier Brawl Home">
            <BrandIcon className="brand-stamp" />
            <span className="brand-wordmark">Tier Brawl</span>
          </Link>

          <nav className="header-nav" aria-label="Primary">
            <Link
              to="/packs"
              className={`nav-link ${location.pathname === '/packs' ? 'is-active' : ''}`}
            >
              Packs
            </Link>
            <Link
              to={dailySoloHref}
              className={`nav-link ${location.pathname.startsWith('/solo') ? 'is-active' : ''}`}
            >
              Solo
            </Link>
            {isAuthenticated && (
              <Link
                to="/my-boards"
                className={`nav-link ${location.pathname === '/my-boards' ? 'is-active' : ''}`}
              >
                <FolderKanban size={15} aria-hidden="true" />
                <span>My Boards</span>
              </Link>
            )}
          </nav>
        </div>

        <div className="header-right">
          {!isHome && (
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

          <Link to="/create" className="btn btn-header-host btn-sm">
            <Plus size={15} strokeWidth={2.5} aria-hidden="true" />
            <span>Host Room</span>
          </Link>

          <button
            type="button"
            className="btn btn-ghost btn-icon theme-toggle-btn"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            data-theme-toggle
          >
            {theme === 'dark' ? (
              <Sun size={16} aria-hidden="true" />
            ) : (
              <Moon size={16} aria-hidden="true" />
            )}
          </button>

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
