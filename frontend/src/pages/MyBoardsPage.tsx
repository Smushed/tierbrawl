import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  FolderKanban,
  Lock,
  Plus,
  RotateCcw,
  Shield,
  Trash2,
  Users,
} from 'lucide-react';
import type { RoomListItem } from '../../../shared/types';
import { api } from '../lib/api';
import { useAuth } from '../lib/authContext';

export function MyBoardsPage() {
  const { user, isAuthenticated, loading: authLoading, openAuthModal } = useAuth();
  const [boards, setBoards] = useState<RoomListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyCode, setBusyCode] = useState<string | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    if (authLoading) return;
    if (!isAuthenticated) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void api
      .getMyBoards()
      .then((res) => {
        setBoards(res.boards);
        setError(null);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to load your boards.');
      })
      .finally(() => setLoading(false));
  }, [authLoading, isAuthenticated]);

  const handleDelete = async (code: string) => {
    if (!window.confirm(`Permanently delete room #${code}?`)) return;
    setBusyCode(code);
    try {
      await api.deleteRoom(code);
      setBoards((prev) => prev.filter((b) => b.code !== code));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete board.');
    } finally {
      setBusyCode(null);
    }
  };

  const handleRematch = async (code: string) => {
    setBusyCode(code);
    try {
      const res = await api.rematchRoom(code);
      navigate(`/r/${res.room.code}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create rematch.');
    } finally {
      setBusyCode(null);
    }
  };

  if (!authLoading && !isAuthenticated) {
    return (
      <div className="container page-pad">
        <div className="panel-card empty-state-card">
          <FolderKanban size={28} aria-hidden="true" />
          <h1>Sign In to Access My Boards</h1>
          <p>
            Save rooms you host and automatically archive every room you joined as a guest once you
            sign in.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => openAuthModal('Sign in to view your saved boards.')}
          >
            Sign In
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="container page-pad page-stack">
      <div className="page-head-row">
        <div>
          <span className="eyebrow-tag">ARCHIVE &amp; HOSTED ROOMS</span>
          <h1 className="page-title">My Boards</h1>
          <p className="page-sub">
            Signed in as <strong>{user?.displayName}</strong>
            {user?.email ? ` (${user.email})` : ''}.
          </p>
        </div>
        <div className="myboards-head-actions">
          <Link to="/privacy#account-deletion" className="btn btn-ghost btn-sm">
            <Shield size={14} aria-hidden="true" />
            <span>Privacy &amp; Account</span>
          </Link>
          <Link to="/create" className="btn btn-primary btn-sm">
            <Plus size={15} aria-hidden="true" />
            <span>New War Room</span>
          </Link>
        </div>
      </div>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {loading ? (
        <div className="loading-stage">Loading your saved boards…</div>
      ) : boards.length === 0 ? (
        <div className="panel-card empty-state-card">
          <Lock size={26} aria-hidden="true" />
          <h2>No War Rooms Yet</h2>
          <p>Launch a blind tier-list war room or join a friend&apos;s room link to see it saved here.</p>
          <Link to="/create" className="btn btn-primary">
            Host Your First Room
          </Link>
        </div>
      ) : (
        <div className="myboards-grid">
          {boards.map((board) => (
            <article key={board.code} className="board-summary-card">
              <div className="board-summary-top">
                <span className={`pill ${board.phase === 'revealed' ? 'pill-lime' : 'pill-crimson'}`}>
                  {board.phase === 'revealed' ? 'REVEALED' : 'BLIND LIVE'}
                </span>
                <span className="mono-dim">
                  #{board.code} • {board.isHost ? 'HOST' : 'PLAYER'}
                </span>
              </div>
              <h3>{board.title}</h3>
              <div className="board-summary-foot">
                <span>
                  <Users size={13} aria-hidden="true" /> {board.lockedCount}/{board.participantCount}{' '}
                  locked
                </span>
                <span>{board.itemCount} items</span>
                <span>{board.isPublic ? 'Public' : 'Private'}</span>
              </div>
              <div className="board-card-actions">
                <Link to={`/r/${board.code}`} className="btn btn-primary btn-xs">
                  <span>Open Board</span>
                  <ArrowRight size={13} aria-hidden="true" />
                </Link>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={busyCode === board.code}
                  onClick={() => void handleRematch(board.code)}
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  <span>Rematch</span>
                </button>
                {board.isHost && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    disabled={busyCode === board.code}
                    aria-label={`Delete room ${board.code}`}
                    onClick={() => void handleDelete(board.code)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
