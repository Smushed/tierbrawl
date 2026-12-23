import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FolderKanban, Lock, Shield, Trash2, Users, X } from 'lucide-react';
import '../styles/legal.css';
import type { RoomListItem } from '../../../shared/types';
import { api } from '../lib/api';
import { useAuth } from '../lib/authContext';
import { useNativeDialog } from '../lib/useNativeDialog';

export function MyBoardsPage() {
  const { user, isAuthenticated, loading: authLoading, openAuthModal } = useAuth();
  const [boards, setBoards] = useState<RoomListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyCode, setBusyCode] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<RoomListItem | null>(null);
  const navigate = useNavigate();

  const confirmDialogRef = useNativeDialog(Boolean(pendingDelete), () => {
    if (busyCode !== pendingDelete?.code) {
      setPendingDelete(null);
    }
  });

  useEffect(() => {
    const prevTitle = document.title;
    document.title = 'My Boards | Tier Brawl';
    return () => {
      document.title = prevTitle;
    };
  }, []);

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

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    const code = pendingDelete.code;
    setBusyCode(code);
    try {
      await api.deleteRoom(code);
      setBoards((prev) => prev.filter((b) => b.code !== code));
      setPendingDelete(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete board.');
      setPendingDelete(null);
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
          <div className="empty-state-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => openAuthModal('Sign in to view your saved boards.')}
            >
              Sign In
            </button>
            <Link to="/packs" className="btn btn-secondary">
              Browse Packs
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="container page-pad page-stack">
      <div className="page-head-row">
        <div>
          <h1 className="page-title">My Boards</h1>
          <p className="page-sub">{user?.displayName}</p>
        </div>
        <div className="myboards-head-actions">
          <Link to="/privacy#account-deletion" className="btn btn-ghost btn-sm">
            <Shield size={14} aria-hidden="true" />
            <span>Privacy</span>
          </Link>
          <Link to="/create" className="btn btn-primary btn-sm">
            New Room
          </Link>
        </div>
      </div>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {loading ? (
        <div className="loading-stage">Loading boards…</div>
      ) : boards.length === 0 ? (
        <div className="panel-card empty-state-card">
          <Lock size={26} aria-hidden="true" />
          <h2>No rooms yet</h2>
          <div className="empty-state-actions">
            <Link to="/create" className="btn btn-primary">
              Host Your First Room
            </Link>
            <Link to="/packs" className="btn btn-secondary">
              Browse Packs
            </Link>
          </div>
        </div>
      ) : (
        <div className="myboards-grid">
          {boards.map((board) => (
            <article key={board.code} className="board-summary-card">
              <div className="board-summary-top">
                <span
                  className={`board-status-tag ${board.phase === 'revealed' ? 'is-revealed' : 'is-live'}`}
                >
                  {board.phase === 'revealed' ? 'REVEALED' : 'BLIND LIVE'}
                </span>
                <span className="mono-dim">
                  #{board.code} · {board.isHost ? 'HOST' : 'PLAYER'}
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
                <Link to={`/r/${board.code}`} className="btn btn-ink btn-xs">
                  Open
                </Link>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={busyCode === board.code}
                  onClick={() => void handleRematch(board.code)}
                >
                  Rematch
                </button>
                <Link
                  to={`/create?clone=${encodeURIComponent(board.code)}`}
                  className="btn btn-ghost btn-xs"
                >
                  Edit &amp; Clone
                </Link>
                {board.isHost && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    disabled={busyCode === board.code}
                    aria-label={`Delete room ${board.code}`}
                    onClick={() => setPendingDelete(board)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      <dialog
        ref={confirmDialogRef}
        className="native-dialog confirm-dialog"
        aria-labelledby="delete-board-title"
        {...({ closedby: 'any' } as Record<string, string>)}
      >
        {pendingDelete && (
          <>
            <div className="dialog-header">
              <div className="dialog-title-wrap">
                <h2 id="delete-board-title">Delete Room #{pendingDelete.code}?</h2>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                disabled={busyCode === pendingDelete.code}
                onClick={() => setPendingDelete(null)}
                aria-label="Close delete confirmation"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="dialog-body">
              <p className="confirm-copy">
                This will permanently delete <strong>{pendingDelete.title}</strong> and remove all
                participant ballots. This action cannot be undone.
              </p>
              <div className="confirm-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={busyCode === pendingDelete.code}
                  onClick={() => setPendingDelete(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={busyCode === pendingDelete.code}
                  onClick={() => void handleConfirmDelete()}
                >
                  <Trash2 size={14} aria-hidden="true" />
                  <span>{busyCode === pendingDelete.code ? 'Deleting…' : 'Delete Room'}</span>
                </button>
              </div>
            </div>
          </>
        )}
      </dialog>
    </div>
  );
}
