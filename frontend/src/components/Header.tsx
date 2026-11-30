import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, FolderKanban, LogIn, LogOut, Plus, Swords } from 'lucide-react';
import { useAuth } from '../lib/authContext';

export function Header() {
  const { user, isAuthenticated, openAuthModal, signOutUser } = useAuth();
  const [joinCode, setJoinCode] = useState('');
  const navigate = useNavigate();
  const location = useLocation();

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = joinCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleaned.length < 4) return;
    setJoinCode('');
    navigate(`/r/${cleaned}`);
  };

  return (
    <header className="site-header">
      <div className="container header-inner">
        <div className="header-left">
          <Link to="/" className="brand-mark" aria-label="Tier Brawl Home">
            <span className="brand-emblem" aria-hidden="true">
              <Swords size={15} strokeWidth={2.75} />
            </span>
            <span className="brand-wordmark">TIER BRAWL</span>
            <span className="brand-tag">LIVE</span>
          </Link>

          <nav className="header-nav" aria-label="Primary">
            <Link
              to="/packs"
              className={`nav-link ${location.pathname === '/packs' ? 'is-active' : ''}`}
            >
              Packs
            </Link>
            <Link
              to="/solo/fast-food-chains"
              className={`nav-link ${location.pathname.startsWith('/solo') ? 'is-active' : ''}`}
            >
              Solo Mode
            </Link>
            {isAuthenticated && (
              <Link
                to="/my-boards"
                className={`nav-link ${location.pathname === '/my-boards' ? 'is-active' : ''}`}
              >
                <FolderKanban size={15} aria-hidden="true" />
                My Boards
              </Link>
            )}
          </nav>
        </div>

        <div className="header-right">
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
              placeholder="ROOM CODE"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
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

          <Link to="/create" className="btn btn-primary btn-sm">
            <Plus size={15} strokeWidth={2.6} aria-hidden="true" />
            <span>Host Room</span>
          </Link>

          {isAuthenticated && user ? (
            <div className="header-user">
              <Link to="/my-boards" className="user-pill" title={user.email ?? user.displayName}>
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
              className="btn btn-secondary btn-sm"
              onClick={() => openAuthModal()}
            >
              <LogIn size={15} aria-hidden="true" />
              <span>Sign In</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
