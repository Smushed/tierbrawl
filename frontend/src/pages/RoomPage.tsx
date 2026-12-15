import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  Copy,
  Eye,
  EyeOff,
  Lock,
  LogIn,
  Play,
  QrCode,
  Shield,
  Timer,
  Unlock,
  Users,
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
  const [rosterExpanded, setRosterExpanded] = useState(false);
  const [rematchBusy, setRematchBusy] = useState(false);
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
        {!isAuthenticated && (
          <div className="guest-upgrade-bar">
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

  // ---- PHASE: BLIND RANKING — JOIN GATE (if viewer hasn't joined yet) ----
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

  // ---- PHASE: BLIND RANKING — ACTIVE WAR ROOM ----
  const isLocked = room.viewer.lockedIn;
  const placedCount = Object.keys(placements).length;
  const urgentClock = remainingMs !== null && remainingMs <= 15_000;
  const displayCode = streamerMode ? '••••••' : room.code;

  // Compact >12 player rosters cleanly for up to 60-player streamer/party lobbies
  const orderedRoster = (() => {
    if (rosterExpanded || room.participants.length <= 12) return room.participants;
    const pinned = room.participants.filter((p) => p.isYou || p.isHost);
    const pinnedIds = new Set(pinned.map((p) => p.id));
    const rest = room.participants.filter((p) => !pinnedIds.has(p.id));
    return [...pinned, ...rest].slice(0, 12);
  })();
  const hiddenRosterCount = room.participants.length - orderedRoster.length;

  return (
    <div className="container page-pad room-ranking-page">
      {/* Live War Room Header */}
      <section className="warroom-header">
        <div className="warroom-title-block">
          <div className="warroom-badges">
            <span className="pill pill-blind">
              <EyeOff size={12} aria-hidden="true" /> BLIND PHASE
            </span>
            <span className="pill pill-stone" data-room-code-badge>
              #{displayCode}
            </span>
            <span className="pill pill-stone" data-lock-progress>
              <Users size={12} aria-hidden="true" /> {room.progress.lockedCount}/
              {room.progress.joinedCount} Ranked &amp; Locked In
            </span>
          </div>
          <h1 className="warroom-title">{room.title}</h1>
        </div>

        <div className="warroom-controls">
          {room.timerSeconds > 0 && (
            <div className={`clock-readout ${urgentClock ? 'is-urgent' : ''}`}>
              <Timer size={16} aria-hidden="true" />
              <span className="mono-clock">
                {remainingMs !== null
                  ? formatClock(remainingMs)
                  : formatClock(room.timerSeconds * 1000)}
              </span>
              {!room.timerStartedAt && room.viewer.isHost && (
                <button
                  type="button"
                  className="btn btn-on-dark-primary btn-xs"
                  disabled={actionBusy}
                  onClick={() => void handleStartTimer()}
                >
                  <Play size={12} aria-hidden="true" />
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
            {copiedInvite ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
            <span>{copiedInvite ? 'Copied' : `Invite #${displayCode}`}</span>
          </button>

          <button
            type="button"
            className="btn btn-secondary btn-sm btn-icon-mobile"
            onClick={() => setQrOpen(true)}
            title="Show scannable join QR code"
            aria-label="Show QR code"
            data-qr-open-btn
          >
            <QrCode size={15} aria-hidden="true" />
            <span className="hide-on-xs">QR</span>
          </button>

          <button
            type="button"
            className={`btn btn-sm btn-icon-mobile ${streamerMode ? 'btn-ink' : 'btn-ghost'}`}
            aria-pressed={streamerMode}
            onClick={() => setStreamerMode((v) => !v)}
            title="Hide room code on screen for OBS / streaming (copy link still works)"
            data-streamer-mode-btn
          >
            <Shield size={14} aria-hidden="true" />
            <span className="hide-on-xs">{streamerMode ? 'Code Hidden' : 'Streamer'}</span>
          </button>

          {room.viewer.isHost && (
            <>
              <span className="warroom-ctrl-sep" aria-hidden="true" />
              <button
                type="button"
                className={`btn btn-sm ${
                  room.progress.joinedCount >= 2 &&
                  room.progress.lockedCount === room.progress.joinedCount
                    ? 'btn-primary'
                    : 'btn-secondary'
                }`}
                disabled={actionBusy}
                onClick={() => setRevealConfirmOpen(true)}
                data-reveal-now-btn
              >
                <Eye size={15} aria-hidden="true" />
                <span>Reveal Now</span>
              </button>
            </>
          )}
        </div>
      </section>

      {/* Live Squad Roster Progress Strip (Zero Opponent Picks Exposed) */}
      <section className="squad-roster-strip" aria-label="Squad lock-in status">
        {orderedRoster.map((p) => (
          <div
            key={p.id}
            className={`roster-pill ${p.lockedIn ? 'is-locked' : ''} ${p.isYou ? 'is-you' : ''}`}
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
                `${p.isYou ? placedCount : p.placedCount}/${room.items.length} ranked`
              )}
            </span>
          </div>
        ))}
        {hiddenRosterCount > 0 && (
          <button
            type="button"
            className="roster-pill roster-expand-btn"
            onClick={() => setRosterExpanded(true)}
          >
            +{hiddenRosterCount} more players
          </button>
        )}
        {rosterExpanded && room.participants.length > 12 && (
          <button
            type="button"
            className="roster-pill roster-expand-btn"
            onClick={() => setRosterExpanded(false)}
          >
            Show fewer
          </button>
        )}
      </section>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {isLocked && (
        <div className="locked-waiting-banner" role="status">
          <div className="locked-waiting-copy">
            <Lock size={17} aria-hidden="true" />
            <div>
              <strong>BALLOT SEALED · {room.progress.lockedCount}/{room.progress.joinedCount} LOCKED</strong>
              <p>
                {room.autoRevealWhenAllLocked
                  ? `Auto-reveals once at least ${room.autoRevealMinPlayers} players join and everyone locks in.`
                  : room.viewer.isHost
                    ? 'Everyone ready? Trigger Consensus Reveal whenever your squad is in.'
                    : `Waiting for ${room.hostDisplayName} to trigger Consensus Reveal.`}
              </p>
            </div>
          </div>
          <div className="locked-waiting-actions">
            {room.viewer.isHost && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={actionBusy}
                onClick={() => setRevealConfirmOpen(true)}
              >
                <Eye size={14} aria-hidden="true" />
                <span>Reveal Consensus</span>
              </button>
            )}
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
              <Lock size={14} aria-hidden="true" />
              <span>Lock In Ballot</span>
            </button>
          ) : null
        }
        actionSlot={
          <div className="lock-action-wrap">
            <span className="save-indicator">
              {saveState === 'saving' ? 'Saving…' : saveState === 'saved' ? 'Sealed draft saved' : ''}
            </span>
            {!isLocked ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={actionBusy || placedCount === 0}
                onClick={() => void handleToggleLock(true)}
                data-lock-btn
              >
                <Lock size={14} aria-hidden="true" />
                <span>Lock In Ballot ({placedCount}/{room.items.length} ranked)</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={actionBusy}
                onClick={() => void handleToggleLock(false)}
              >
                <Unlock size={14} aria-hidden="true" />
                <span>Unlock Ballot</span>
              </button>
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
            <h1 id="qr-dialog-title">{room.title}</h1>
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
              <h1 id="reveal-confirm-title">Reveal the group board now?</h1>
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
