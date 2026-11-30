import React, { useCallback, useEffect, useRef, useState } from 'react';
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
  Timer,
  Unlock,
  Users,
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
import { copyTextToClipboard } from '../lib/share';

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

  // Local optimistic placements synced debounced to server
  const [placements, setPlacements] = useState<BallotPlacements>({});
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [actionBusy, setActionBusy] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [rematchBusy, setRematchBusy] = useState(false);

  // Server-synced countdown clock & monotonic autosave sequence guard
  const clockOffsetRef = useRef<number>(0);
  const [remainingMs, setRemainingMs] = useState<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const saveSeqRef = useRef(0);
  const latestPlacementsRef = useRef<BallotPlacements>({});

  useEffect(() => {
    latestPlacementsRef.current = placements;
  }, [placements]);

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

  const flushPendingSave = useCallback(async () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (!dirtyRef.current) return;
    const seq = ++saveSeqRef.current;
    const snapshot = latestPlacementsRef.current;
    try {
      const res = await api.saveBallot(upperCode, snapshot);
      if (seq === saveSeqRef.current) {
        dirtyRef.current = false;
        setSaveState('saved');
        applyServerRoom(res.room, false);
      }
    } catch {
      // Ignore if room already revealed
    }
  }, [applyServerRoom, upperCode]);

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

  const handlePlacementsChange = useCallback(
    (next: BallotPlacements) => {
      setPlacements(next);
      latestPlacementsRef.current = next;
      dirtyRef.current = true;
      setSaveState('saving');
      const seq = ++saveSeqRef.current;

      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void api
          .saveBallot(upperCode, next)
          .then((res) => {
            // Only clear dirty & apply server room if no newer edit occurred while in-flight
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
      }, 900);
    },
    [applyServerRoom, upperCode]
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
        lock ? latestPlacementsRef.current : undefined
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
    if (!isAuthenticated) {
      navigate(`/create?clone=${encodeURIComponent(upperCode)}`);
      return;
    }
    setRematchBusy(true);
    try {
      const res = await api.rematchRoom(upperCode);
      setShareOpen(false);
      navigate(`/r/${res.room.code}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not launch rematch.');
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
            <span>
              Want to save this board to <strong>My Boards</strong> and claim your ballot &amp; fan
              votes permanently?
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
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
            <span className="pill pill-crimson">
              <EyeOff size={13} aria-hidden="true" /> BLIND RANKING LIVE
            </span>
            <span className="pill pill-mono">CODE #{room.code}</span>
          </div>

          <h1 className="join-gate-title">{room.title}</h1>
          <p className="join-gate-sub">
            Hosted by <strong>{room.hostDisplayName}</strong> • {room.items.length} contenders •{' '}
            {room.progress.lockedCount}/{room.progress.joinedCount} locked in
          </p>

          <form className="join-gate-form" onSubmit={(e) => void handleJoin(e)}>
            <label className="field">
              <span>Enter Your Display / Nickname (Zero Signup)</span>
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
              <span>{joining ? 'Entering War Room…' : 'Enter Blind Ranking'}</span>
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
                Sign in instead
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

  return (
    <div className="container page-pad room-ranking-page">
      {/* Live War Room Header */}
      <section className="warroom-header">
        <div className="warroom-title-block">
          <div className="warroom-badges">
            <span className="pill pill-crimson">
              <EyeOff size={12} aria-hidden="true" /> BLIND PHASE — ZERO PEEKING
            </span>
            <span className="pill pill-mono">#{room.code}</span>
            <span className="pill pill-dark" data-lock-progress>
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
                  className="btn btn-accent btn-xs"
                  disabled={actionBusy}
                  onClick={() => void handleStartTimer()}
                >
                  <Play size={12} aria-hidden="true" />
                  <span>Start Clock</span>
                </button>
              )}
              {!room.timerStartedAt && !room.viewer.isHost && (
                <span className="clock-wait">WAITING FOR HOST</span>
              )}
            </div>
          )}

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void handleCopyInvite()}
          >
            {copiedInvite ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
            <span>{copiedInvite ? 'Invite Copied' : `Invite #${room.code}`}</span>
          </button>

          {room.viewer.isHost && (
            <button
              type="button"
              className="btn btn-accent btn-sm"
              disabled={actionBusy}
              onClick={() => void handleRevealNow()}
            >
              <Eye size={15} aria-hidden="true" />
              <span>Reveal Consensus</span>
            </button>
          )}
        </div>
      </section>

      {/* Live Squad Roster Progress Strip (Zero Opponent Picks Exposed) */}
      <section className="squad-roster-strip" aria-label="Squad lock-in status">
        {room.participants.map((p) => (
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
                `${p.isYou ? placedCount : p.placedCount}/${room.items.length}`
              )}
            </span>
          </div>
        ))}
      </section>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {isLocked && (
        <div className="locked-waiting-banner" role="status">
          <div className="locked-waiting-copy">
            <Lock size={18} aria-hidden="true" />
            <div>
              <strong>BALLOT SEALED IN VAULT</strong>
              <p>
                Waiting for the rest of the squad ({room.progress.lockedCount}/
                {room.progress.joinedCount} locked in). Consensus reveals automatically once
                everyone locks in — or when the host triggers Reveal.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={actionBusy}
            onClick={() => void handleToggleLock(false)}
          >
            <Unlock size={14} aria-hidden="true" />
            <span>Unlock to Edit</span>
          </button>
        </div>
      )}

      <TierBoardRanking
        items={room.items}
        tiers={room.tiers}
        placements={placements}
        locked={isLocked}
        onChangePlacements={handlePlacementsChange}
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
                <span>Lock In Ballot ({placedCount}/{room.items.length})</span>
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
    </div>
  );
}
