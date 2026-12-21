import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  Lock,
  LogIn,
  MoreHorizontal,
  Play,
  QrCode,
  Shield,
  Timer,
  Unlock,
  X,
} from 'lucide-react';
import type {
  BallotPlacements,
  FanPollCategory,
  ReactionKind,
  RoomPublicResponse,
} from '../../../shared/types';
import { AdSlot } from '../components/AdSlot';
import { ConsensusReveal } from '../components/ConsensusReveal';
import { ShareModal } from '../components/ShareModal';
import { TierBoardRanking } from '../components/TierBoardRanking';
import { api, ApiError, clearRoomEtagCache } from '../lib/api';
import { useAuth } from '../lib/authContext';
import { isEditorialPack } from '../lib/packHints';
import { buildQrSvgPath } from '../lib/qrSvg';
import { copyTextToClipboard } from '../lib/share';
import { useNativeDialog } from '../lib/useNativeDialog';

function formatClock(msRemaining: number): string {
  const totalSec = Math.max(0, Math.ceil(msRemaining / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function RoomPage() {
  const { code = '' } = useParams<{ code: string }>();
  const upperCode = code.trim().toUpperCase();
  const navigate = useNavigate();
  const { user, isAuthenticated, openAuthModal } = useAuth();

  const [room, setRoom] = useState<RoomPublicResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Join gate state
  const [joinName, setJoinName] = useState('');
  const [joining, setJoining] = useState(false);

  // Local optimistic placements & within-tier order synced debounced to server
  const [placements, setPlacements] = useState<BallotPlacements>({});
  const [placementOrder, setPlacementOrder] = useState<string[]>([]);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [actionBusy, setActionBusy] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [revealConfirmOpen, setRevealConfirmOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [streamerMode, setStreamerMode] = useState(false);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [rosterExpanded, setRosterExpanded] = useState(false);
  const [rematchBusy, setRematchBusy] = useState(false);
  const [renamingHost, setRenamingHost] = useState(false);
  const [hostNameDraft, setHostNameDraft] = useState('');
  const [renamingBusy, setRenamingBusy] = useState(false);
  const overflowWrapRef = useRef<HTMLDivElement | null>(null);
  const overflowBtnRef = useRef<HTMLButtonElement | null>(null);
  const overflowMenuRef = useRef<HTMLDivElement | null>(null);
  const overflowMenuId = useId();
  const overflowTriggerId = useId();
  const revealDialogRef = useNativeDialog(revealConfirmOpen, () => setRevealConfirmOpen(false));
  const qrDialogRef = useNativeDialog(qrOpen, () => setQrOpen(false));

  const inviteUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/r/${upperCode}` : `/r/${upperCode}`;
  const qrData = useMemo(() => (qrOpen ? buildQrSvgPath(inviteUrl) : null), [inviteUrl, qrOpen]);

  // Server-synced countdown clock & monotonic autosave sequence guard
  const clockOffsetRef = useRef<number>(0);
  const [remainingMs, setRemainingMs] = useState<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const saveSeqRef = useRef(0);
  const latestPlacementsRef = useRef<BallotPlacements>({});
  const latestOrderRef = useRef<string[]>([]);

  useEffect(() => {
    latestPlacementsRef.current = placements;
  }, [placements]);

  useEffect(() => {
    latestOrderRef.current = placementOrder;
  }, [placementOrder]);

  useEffect(() => {
    if (user?.displayName && !joinName) {
      setJoinName(user.displayName);
    }
  }, [joinName, user?.displayName]);

  const applyServerRoom = useCallback((nextRoom: RoomPublicResponse, forcePlacements = false) => {
    clockOffsetRef.current = nextRoom.serverNow - Date.now();
    setRoom(nextRoom);
    if (forcePlacements || !dirtyRef.current || nextRoom.phase === 'revealed') {
      setPlacements(nextRoom.viewer.placements);
      latestPlacementsRef.current = nextRoom.viewer.placements;
      const nextOrd = nextRoom.viewer.placementOrder ?? [];
      setPlacementOrder(nextOrd);
      latestOrderRef.current = nextOrd;
    }
  }, []);

  const fetchRoom = useCallback(
    async (useEtag = true, forcePlacements = false) => {
      if (!upperCode) return;
      try {
        const res = await api.getRoom(upperCode, useEtag);
        setNotFound(false);
        setError(null);
        applyServerRoom(res.room, forcePlacements);
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          setNotFound(true);
        } else {
          setError(err instanceof Error ? err.message : 'Failed to load room.');
        }
      } finally {
        setLoading(false);
      }
    },
    [applyServerRoom, upperCode]
  );

  // Reset room state cleanly on route code change (e.g. Rematch) or auth sign-in switch
  useEffect(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    dirtyRef.current = false;
    saveSeqRef.current += 1;
    setPlacements({});
    latestPlacementsRef.current = {};
    setSaveState('idle');
    setError(null);
    setShareOpen(false);
    setOverflowOpen(false);
    setRenamingHost(false);
    setHostNameDraft('');
    setLoading(true);
    clearRoomEtagCache(upperCode);
    void fetchRoom(false, true);

    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [fetchRoom, upperCode, user?.uid]);

  // Tab-visibility-aware ETag polling (backs off cleanly once revealed to protect free tier)
  useEffect(() => {
    if (!room) return;
    const intervalMs = room.phase === 'ranking' ? 2500 : 15000;
    let timerId: number | null = null;
    let ticks = 0;

    const schedule = () => {
      if (document.hidden) return;
      timerId = window.setInterval(() => {
        if (!document.hidden) {
          ticks += 1;
          // Stop indefinite background polling on idle revealed boards after ~15 minutes
          if (room.phase === 'revealed' && ticks > 60) {
            if (timerId !== null) window.clearInterval(timerId);
            return;
          }
          void fetchRoom(true, false);
        }
      }, intervalMs);
    };

    const onVisibility = () => {
      if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
      if (!document.hidden) {
        ticks = 0;
        void fetchRoom(true, false);
        schedule();
      }
    };

    schedule();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (timerId !== null) window.clearInterval(timerId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [fetchRoom, room?.phase]);

  const flushPendingSave = useCallback(
    async (keepalive = false) => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (!dirtyRef.current) return;
      const seq = ++saveSeqRef.current;
      const snapshot = latestPlacementsRef.current;
      const orderSnapshot = latestOrderRef.current;
      try {
        const res = await api.saveBallot(upperCode, snapshot, orderSnapshot, { keepalive });
        if (seq === saveSeqRef.current) {
          dirtyRef.current = false;
          setSaveState('saved');
          applyServerRoom(res.room, false);
        }
      } catch {
        // Ignore if room already revealed
      }
    },
    [applyServerRoom, upperCode]
  );

  // Flush unsaved ballot edits cleanly on tab hide or page unload using keepalive
  useEffect(() => {
    const flushKeepalive = () => {
      if (dirtyRef.current) {
        void flushPendingSave(true);
      }
    };
    const onVisChange = () => {
      if (document.visibilityState === 'hidden') flushKeepalive();
    };
    window.addEventListener('pagehide', flushKeepalive);
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      window.removeEventListener('pagehide', flushKeepalive);
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, [flushPendingSave]);

  // Countdown clock ticker (flushes pending draft 1s before expiry!)
  useEffect(() => {
    if (!room || room.phase !== 'ranking' || !room.timerEndsAt) {
      setRemainingMs(null);
      return;
    }

    let flushedNearEnd = false;
    let triggeredExpiry = false;
    const tick = () => {
      const serverNow = Date.now() + clockOffsetRef.current;
      const diff = room.timerEndsAt! - serverNow;
      setRemainingMs(Math.max(0, diff));
      if (diff <= 1_200 && !flushedNearEnd && dirtyRef.current) {
        flushedNearEnd = true;
        void flushPendingSave();
      }
      if (diff <= 0 && !triggeredExpiry) {
        triggeredExpiry = true;
        clearRoomEtagCache(upperCode);
        void fetchRoom(false, true);
      }
    };

    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [fetchRoom, flushPendingSave, room?.phase, room?.timerEndsAt, upperCode]);

  // Dismiss room overflow menu on outside click, focus exit, Tab, or Escape
  useEffect(() => {
    if (!overflowOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (overflowWrapRef.current && !overflowWrapRef.current.contains(e.target as Node)) {
        setOverflowOpen(false);
      }
    };
    const onFocusIn = (e: FocusEvent) => {
      if (overflowWrapRef.current && !overflowWrapRef.current.contains(e.target as Node)) {
        setOverflowOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOverflowOpen(false);
        overflowBtnRef.current?.focus();
      } else if (e.key === 'Tab') {
        setOverflowOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('focusin', onFocusIn);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [overflowOpen]);

  const handleOverflowTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOverflowOpen(true);
      window.requestAnimationFrame(() => {
        const first = overflowMenuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
        first?.focus();
      });
    }
  };

  const handleOverflowMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const items = Array.from(
      overflowMenuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []
    );
    if (items.length === 0) return;
    e.preventDefault();
    const cur = items.indexOf(document.activeElement as HTMLButtonElement);
    let nextIdx = 0;
    if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = items.length - 1;
    } else if (e.key === 'ArrowDown') {
      nextIdx = cur < 0 ? 0 : (cur + 1) % items.length;
    } else {
      nextIdx = cur <= 0 ? items.length - 1 : cur - 1;
    }
    items[nextIdx]?.focus();
  };

  const handleRenameHost = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = hostNameDraft.trim();
    if (!trimmed || !room) return;
    setRenamingBusy(true);
    setError(null);
    try {
      const res = await api.joinRoom(room.code, trimmed);
      applyServerRoom(res.room, false);
      setRenamingHost(false);
      setHostNameDraft('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update display name.');
    } finally {
      setRenamingBusy(false);
    }
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = joinName.trim();
    if (!clean) return;
    setJoining(true);
    setError(null);
    try {
      const res = await api.joinRoom(upperCode, clean);
      dirtyRef.current = false;
      applyServerRoom(res.room, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not join room.');
    } finally {
      setJoining(false);
    }
  };

  const scheduleBallotSave = useCallback(
    (nextPlacements: BallotPlacements, nextOrder: string[]) => {
      dirtyRef.current = true;
      setSaveState('saving');
      const seq = ++saveSeqRef.current;

      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void api
          .saveBallot(upperCode, nextPlacements, nextOrder)
          .then((res) => {
            if (seq === saveSeqRef.current) {
              dirtyRef.current = false;
              setSaveState('saved');
              applyServerRoom(res.room, false);
            }
          })
          .catch((err) => {
            if (seq === saveSeqRef.current) {
              setError(err instanceof Error ? err.message : 'Failed to save ballot.');
              setSaveState('idle');
            }
          });
      }, 450);
    },
    [applyServerRoom, upperCode]
  );

  const handlePlacementsChange = useCallback(
    (next: BallotPlacements) => {
      setPlacements(next);
      latestPlacementsRef.current = next;
      scheduleBallotSave(next, latestOrderRef.current);
    },
    [scheduleBallotSave]
  );

  const handlePlacementOrderChange = useCallback(
    (nextOrder: string[]) => {
      setPlacementOrder(nextOrder);
      latestOrderRef.current = nextOrder;
      scheduleBallotSave(latestPlacementsRef.current, nextOrder);
    },
    [scheduleBallotSave]
  );

  const handleToggleLock = async (lock: boolean) => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const seq = ++saveSeqRef.current;
    setActionBusy(true);
    setError(null);
    try {
      const res = await api.lockBallot(
        upperCode,
        lock,
        lock ? latestPlacementsRef.current : undefined,
        lock ? latestOrderRef.current : undefined
      );
      if (seq === saveSeqRef.current) {
        dirtyRef.current = false;
        setSaveState('saved');
        applyServerRoom(res.room, true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update lock state.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleStartTimer = async () => {
    setActionBusy(true);
    setError(null);
    try {
      const res = await api.startTimer(upperCode);
      applyServerRoom(res.room, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start timer.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRevealNow = async () => {
    setRevealConfirmOpen(false);
    setActionBusy(true);
    setError(null);
    try {
      // Flush any unsaved local ballot edits before revealing!
      await flushPendingSave();
      const res = await api.revealRoom(upperCode);
      dirtyRef.current = false;
      applyServerRoom(res.room, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reveal consensus.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleCopyInvite = async () => {
    const ok = await copyTextToClipboard(`${window.location.origin}/r/${upperCode}`);
    if (ok) {
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2000);
    }
  };

  const handlePostReaction = async (payload: {
    kind: ReactionKind;
    targetParticipantId?: string | null;
    targetItemId?: string | null;
  }) => {
    const res = await api.postReaction(upperCode, payload);
    applyServerRoom(res.room, false);
  };

  const handleCastFanVote = async (category: FanPollCategory, targetParticipantId: string) => {
    const res = await api.castFanVote(upperCode, category, targetParticipantId);
    applyServerRoom(res.room, false);
  };

  const handleRematch = async () => {
    setRematchBusy(true);
    try {
      const res = await api.rematchRoom(upperCode);
      setShareOpen(false);
      navigate(`/r/${res.room.code}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        openAuthModal(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Could not launch rematch.');
      }
    } finally {
      setRematchBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="container page-pad">
        <div className="loading-stage">Connecting to War Room #{upperCode}…</div>
      </div>
    );
  }

  if (notFound || !room) {
    return (
      <div className="container page-pad">
        <div className="panel-card empty-state-card">
          <AlertTriangle size={28} aria-hidden="true" />
          <h1>Room #{upperCode} Not Found</h1>
          <p>Check the 6-character invite code or launch a brand new Tier Brawl war room.</p>
          <div className="empty-state-actions">
            <Link to="/create" className="btn btn-primary">
              Host a War Room
            </Link>
            <Link to="/" className="btn btn-secondary">
              Back Home
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // ---- PHASE: REVEALED ----
  if (room.phase === 'revealed') {
    return (
      <div className="container page-pad">
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        <ConsensusReveal
          room={room}
          onOpenShare={() => setShareOpen(true)}
          onPostReaction={handlePostReaction}
          onCastFanVote={handleCastFanVote}
          onRematch={() => void handleRematch()}
          rematchBusy={rematchBusy}
        />

        {!isAuthenticated && (
          <div className="guest-upgrade-bar spacer-top">
            <span>Save this board and claim your ballot?</span>
            <button
              type="button"
              className="btn btn-ink btn-xs"
              onClick={() => openAuthModal('Sign in to claim your guest ballot and save this board.')}
            >
              <LogIn size={13} aria-hidden="true" />
              <span>Sign In &amp; Claim</span>
            </button>
          </div>
        )}

        <div className="spacer-top">
          <AdSlot variant="leaderboard" placement="room-reveal-bottom" />
        </div>

        <ShareModal
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          room={room}
          personalPlacementOrder={placementOrder}
          onRematch={() => void handleRematch()}
          rematchBusy={rematchBusy}
        />
      </div>
    );
  }

  // ---- PHASE: BLIND RANKING - JOIN GATE (if viewer hasn't joined yet) ----
  if (!room.viewer.participantId) {
    return (
      <div className="container page-pad join-gate-wrap">
        <section className="panel-card join-gate-card">
          <div className="join-gate-badges">
            <span className="pill pill-blind">
              <EyeOff size={13} aria-hidden="true" /> BLIND RANKING
            </span>
            <span className="pill pill-stone">#{room.code}</span>
          </div>

          <h1 className="join-gate-title">{room.title}</h1>
          <p className="join-gate-sub">
            Host: <strong>{room.hostDisplayName}</strong> · {room.items.length} items ·{' '}
            {room.progress.lockedCount}/{room.progress.joinedCount} locked
          </p>

          <form className="join-gate-form" onSubmit={(e) => void handleJoin(e)}>
            <label className="field">
              <span>Your Nickname</span>
              <input
                type="text"
                required
                maxLength={32}
                placeholder="e.g. Jordan, HotTakeKing, Sam"
                value={joinName}
                onChange={(e) => setJoinName(e.target.value)}
                autoFocus
              />
            </label>

            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}

            <button
              type="submit"
              className="btn btn-primary btn-lg btn-full"
              disabled={joining || !joinName.trim()}
            >
              <Lock size={17} aria-hidden="true" />
              <span>{joining ? 'Entering…' : 'Enter Blind Ranking'}</span>
            </button>
          </form>

          {!isAuthenticated && (
            <div className="join-gate-alt">
              <span>Have an account?</span>
              <button
                type="button"
                className="text-link-btn"
                onClick={() => openAuthModal('Sign in to save this room directly to My Boards.')}
              >
                Sign in
              </button>
            </div>
          )}
        </section>
      </div>
    );
  }

  // ---- PHASE: BLIND RANKING - ACTIVE WAR ROOM ----
  const isLocked = room.viewer.lockedIn;
  const placedCount = Object.keys(placements).length;
  const allPlaced = room.items.length > 0 && placedCount === room.items.length;
  const everyoneLocked =
    room.progress.joinedCount >= 2 &&
    room.progress.lockedCount === room.progress.joinedCount;
  const urgentClock = remainingMs !== null && remainingMs <= 15_000;
  const displayCode = streamerMode ? '••••••' : room.code;
  const isEditorial =
    'packId' in room && typeof room.packId === 'string'
      ? isEditorialPack(room.packId)
      : false;
  const rosterCollapsibleOnDesktop = room.participants.length > 6;

  return (
    <div className="container page-pad room-ranking-page">
      {/* Streamlined 1-Row Live War Room Header */}
      <section className="warroom-header">
        <div className="warroom-title-block">
          <h1 className="warroom-title">{room.title}</h1>
          <div className="warroom-meta-line">
            <span className="warroom-code-text" data-room-code-badge>
              #{displayCode}
            </span>
            <span aria-hidden="true">·</span>
            <span className="warroom-lock-text" data-lock-progress>
              {room.progress.lockedCount}/{room.progress.joinedCount} locked
            </span>
            {room.viewer.isHost && room.viewer.displayName === 'Host' && (
              <>
                <span aria-hidden="true">·</span>
                {renamingHost ? (
                  <form
                    className="host-rename-form"
                    onSubmit={(e) => void handleRenameHost(e)}
                  >
                    <label className="sr-only" htmlFor="host-rename-input">
                      Your display name
                    </label>
                    <input
                      id="host-rename-input"
                      type="text"
                      className="host-rename-input"
                      maxLength={32}
                      placeholder="Your name"
                      value={hostNameDraft}
                      onChange={(e) => setHostNameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          setRenamingHost(false);
                          setHostNameDraft('');
                        }
                      }}
                      autoFocus
                    />
                    <button
                      type="submit"
                      className="btn btn-secondary btn-xs"
                      disabled={renamingBusy || !hostNameDraft.trim()}
                    >
                      {renamingBusy ? 'Saving…' : 'Save'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() => {
                        setRenamingHost(false);
                        setHostNameDraft('');
                      }}
                    >
                      Cancel
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    className="host-rename-trigger"
                    onClick={() => {
                      setHostNameDraft('');
                      setRenamingHost(true);
                    }}
                  >
                    Playing as Host · Rename
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        <div className="warroom-controls">
          {room.timerSeconds > 0 && (
            <div className={`clock-readout ${urgentClock ? 'is-urgent' : ''}`}>
              <Timer size={15} aria-hidden="true" />
              <span className="mono-clock">
                {remainingMs !== null
                  ? formatClock(remainingMs)
                  : formatClock(room.timerSeconds * 1000)}
              </span>
              {!room.timerStartedAt && room.viewer.isHost && (
                <button
                  type="button"
                  className="btn btn-secondary btn-xs clock-start-btn"
                  disabled={actionBusy}
                  onClick={() => void handleStartTimer()}
                >
                  <Play size={11} aria-hidden="true" />
                  <span>Start</span>
                </button>
              )}
              {!room.timerStartedAt && !room.viewer.isHost && (
                <span className="clock-wait">PAUSED</span>
              )}
            </div>
          )}

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void handleCopyInvite()}
          >
            {copiedInvite ? (
              <Check size={14} aria-hidden="true" />
            ) : (
              <Copy size={14} aria-hidden="true" />
            )}
            <span>{copiedInvite ? 'Copied' : 'Invite'}</span>
          </button>

          {room.viewer.isHost && (
            <button
              type="button"
              className={`btn btn-sm ${everyoneLocked ? 'btn-primary' : 'btn-secondary'}`}
              disabled={actionBusy}
              onClick={() => setRevealConfirmOpen(true)}
              data-reveal-now-btn
            >
              <span>Reveal Now</span>
            </button>
          )}

          <div className="room-overflow-wrap" ref={overflowWrapRef}>
            <button
              ref={overflowBtnRef}
              id={overflowTriggerId}
              type="button"
              className={`btn btn-ghost btn-icon room-overflow-btn ${
                streamerMode ? 'is-streamer-active' : ''
              }`}
              aria-haspopup="menu"
              aria-expanded={overflowOpen}
              aria-controls={overflowMenuId}
              aria-label="Room options"
              title="Room options"
              onClick={() => setOverflowOpen((v) => !v)}
              onKeyDown={handleOverflowTriggerKeyDown}
              data-room-overflow-btn
            >
              <MoreHorizontal size={16} aria-hidden="true" />
              {streamerMode && <span className="room-overflow-dot" aria-hidden="true" />}
            </button>

            {overflowOpen && (
              <div
                ref={overflowMenuRef}
                id={overflowMenuId}
                className="room-overflow-menu"
                role="menu"
                aria-labelledby={overflowTriggerId}
                onKeyDown={handleOverflowMenuKeyDown}
              >
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={streamerMode}
                  className={`room-overflow-item ${streamerMode ? 'is-checked' : ''}`}
                  onClick={() => setStreamerMode((v) => !v)}
                  data-streamer-mode-btn
                >
                  <Shield size={14} aria-hidden="true" />
                  <span className="room-overflow-label">Streamer Mode</span>
                  <span className="room-overflow-check" aria-hidden="true">
                    {streamerMode ? <Check size={14} /> : null}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="room-overflow-item"
                  onClick={() => {
                    setOverflowOpen(false);
                    setQrOpen(true);
                  }}
                  data-qr-open-btn
                >
                  <QrCode size={14} aria-hidden="true" />
                  <span className="room-overflow-label">Show QR Code</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Live Squad Roster Progress Strip (Zero Opponent Picks Exposed) */}
      <section
        className={`squad-roster-section ${
          rosterCollapsibleOnDesktop ? 'is-large-squad' : ''
        } ${rosterExpanded ? 'is-expanded' : ''}`}
        aria-label="Squad lock-in status"
      >
        <button
          type="button"
          className={`squad-roster-toggle ${
            rosterCollapsibleOnDesktop ? '' : 'is-mobile-only'
          }`}
          aria-expanded={rosterExpanded}
          aria-controls="squad-roster-list"
          onClick={() => setRosterExpanded((v) => !v)}
        >
          <span>
            Squad ({room.progress.lockedCount}/{room.progress.joinedCount} locked)
          </span>
          <ChevronDown
            size={14}
            aria-hidden="true"
            className={`squad-roster-chevron ${rosterExpanded ? 'is-open' : ''}`}
          />
        </button>

        <div
          id="squad-roster-list"
          className={`squad-roster-strip ${
            rosterCollapsibleOnDesktop && !rosterExpanded ? 'is-collapsed' : ''
          } ${!rosterCollapsibleOnDesktop && !rosterExpanded ? 'is-mobile-collapsed' : ''}`}
        >
          {room.participants.map((p) => (
            <div
              key={p.id}
              className={`roster-pill ${p.lockedIn ? 'is-locked' : ''} ${
                p.isYou ? 'is-you' : ''
              }`}
            >
              <span className="roster-name">
                {p.displayName}
                {p.isHost ? ' ★' : ''}
                {p.isYou ? ' (You)' : ''}
              </span>
              <span className="roster-state">
                {p.lockedIn ? (
                  <>
                    <Lock size={11} aria-hidden="true" /> LOCKED
                  </>
                ) : (
                  `${p.isYou ? placedCount : p.placedCount}/${room.items.length}`
                )}
              </span>
            </div>
          ))}
        </div>
      </section>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {isLocked && (
        <div className="locked-waiting-banner" role="status">
          <div className="locked-waiting-copy">
            <Lock size={16} aria-hidden="true" />
            <div>
              <strong>
                BALLOT SEALED · {room.progress.lockedCount}/{room.progress.joinedCount} LOCKED
              </strong>
              <p>
                {room.autoRevealWhenAllLocked
                  ? `Auto-reveals once at least ${room.autoRevealMinPlayers} players join and everyone locks in.`
                  : room.viewer.isHost
                    ? 'Use Reveal Now above when your squad is ready.'
                    : `Waiting for ${room.hostDisplayName} to trigger Consensus Reveal.`}
              </p>
            </div>
          </div>
          <div className="locked-waiting-actions">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={actionBusy}
              onClick={() => void handleToggleLock(false)}
            >
              <Unlock size={14} aria-hidden="true" />
              <span>Unlock</span>
            </button>
          </div>
        </div>
      )}

      <TierBoardRanking
        items={room.items}
        tiers={room.tiers}
        placements={placements}
        placementOrder={placementOrder}
        locked={isLocked}
        editorialArt={isEditorial}
        onChangePlacements={handlePlacementsChange}
        onChangePlacementOrder={handlePlacementOrderChange}
        dockPrimaryAction={
          !isLocked ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={actionBusy || placedCount === 0}
              onClick={() => void handleToggleLock(true)}
            >
              <span>Lock In</span>
            </button>
          ) : null
        }
        actionSlot={
          <div className="lock-action-wrap">
            {saveState === 'saving' && <span className="save-indicator">Saving…</span>}
            {saveState === 'saved' && !isLocked && (
              <span className="save-indicator">Saved</span>
            )}
            {!isLocked ? (
              <button
                type="button"
                className={`btn btn-sm ${allPlaced ? 'btn-primary' : 'btn-secondary'}`}
                disabled={actionBusy || placedCount === 0}
                onClick={() => void handleToggleLock(true)}
                data-lock-btn
              >
                <span>Lock In</span>
              </button>
            ) : (
              <span className="ballot-sealed-status">Ballot sealed</span>
            )}
          </div>
        }
      />

      {/* Scannable Join QR Code Modal (Living-room TV & Streamer Friendly) */}
      <dialog
        ref={qrDialogRef}
        className="native-dialog qr-dialog"
        aria-labelledby="qr-dialog-title"
        {...({ closedby: 'any' } as Record<string, string>)}
      >
        <div className="dialog-header">
          <div className="dialog-title-wrap">
            <span className="dialog-eyebrow">
              <QrCode size={13} aria-hidden="true" /> SCAN TO JOIN · ZERO SIGNUP
            </span>
            <h2 id="qr-dialog-title">{room.title}</h2>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={() => setQrOpen(false)}
            aria-label="Close QR dialog"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="dialog-body qr-dialog-body">
          {qrData && (
            <div className="qr-frame">
              <svg
                viewBox={`0 0 ${qrData.size} ${qrData.size}`}
                width={240}
                height={240}
                role="img"
                aria-label={`QR code to join room ${displayCode}`}
                shapeRendering="crispEdges"
              >
                <rect width={qrData.size} height={qrData.size} fill="#FFFFFF" />
                <path d={qrData.pathD} fill="#0B0D12" />
              </svg>
            </div>
          )}
          <div className="qr-code-callout">
            <span className="mono-dim">ROOM CODE</span>
            <strong className="qr-code-text">#{displayCode}</strong>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-full"
            onClick={() => void handleCopyInvite()}
          >
            {copiedInvite ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
            <span>{copiedInvite ? 'Invite Link Copied!' : 'Copy Invite Link'}</span>
          </button>
        </div>
      </dialog>

      {room.viewer.isHost && (
        <dialog
          ref={revealDialogRef}
          className="native-dialog confirm-dialog"
          aria-labelledby="reveal-confirm-title"
          {...({ closedby: 'any' } as Record<string, string>)}
        >
          <div className="dialog-header">
            <div className="dialog-title-wrap">
              <span className="dialog-eyebrow">
                <Eye size={13} aria-hidden="true" /> CONSENSUS REVEAL
              </span>
              <h2 id="reveal-confirm-title">Reveal the group board now?</h2>
            </div>
          </div>
          <div className="dialog-body">
            <p className="confirm-copy">
              <strong>
                {room.progress.lockedCount} of {room.progress.joinedCount}
              </strong>{' '}
              joined player{room.progress.joinedCount === 1 ? '' : 's'}{' '}
              {room.progress.lockedCount === 1 ? 'is' : 'are'} locked in. Revealing closes this room
              to late joiners and scores consensus from all saved ballots.
            </p>
            <div className="confirm-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                autoFocus
                onClick={() => setRevealConfirmOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={actionBusy}
                onClick={() => void handleRevealNow()}
                data-confirm-reveal-btn
              >
                <Eye size={14} aria-hidden="true" />
                <span>{actionBusy ? 'Revealing…' : 'Reveal Consensus Now'}</span>
              </button>
            </div>
          </div>
        </dialog>
      )}
    </div>
  );
}
