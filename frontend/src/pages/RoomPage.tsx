import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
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
  RefreshCw,
  Share2,
  Shield,
  Sparkles,
  Timer,
  Tv,
  Unlock,
  X,
  Zap,
} from 'lucide-react';
import {
  PASS_TIER_KEY,
  type BallotPlacements,
  type FanPollCategory,
  type ReactionKind,
  type RoomPhase,
  type RoomPublicResponse,
} from '../../../shared/types';
import { ConsensusReveal } from '../components/ConsensusReveal';
import { ShareModal } from '../components/ShareModal';
import { TierBoardRanking } from '../components/TierBoardRanking';
import { api, ApiError, clearRoomEtagCache } from '../lib/api';
import { useAuth } from '../lib/authContext';
import { isEditorialPack } from '../lib/packHints';
import { copyTextToClipboard } from '../lib/share';
import { playSound } from '../lib/soundEffects';
import { useNativeDialog } from '../lib/useNativeDialog';
import '../styles/board.css';

const LAST_JOIN_NAME_KEY = 'tb_last_join_name';

function readStoredJoinName(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.sessionStorage.getItem(LAST_JOIN_NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeStoredJoinName(name: string): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = name.trim().slice(0, 32);
    if (clean && clean !== 'Host') {
      window.sessionStorage.setItem(LAST_JOIN_NAME_KEY, clean);
    }
  } catch {
    // Ignore storage failures
  }
}

function formatClock(msRemaining: number): string {
  const totalSec = Math.max(0, Math.ceil(msRemaining / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

interface RoomCountdownClockProps {
  timerSeconds: number;
  timerStartedAt: number | null;
  timerEndsAt: number | null;
  phase: RoomPhase;
  clockOffsetRef: React.MutableRefObject<number>;
  isHost: boolean;
  actionBusy: boolean;
  onStartTimer: () => void;
  onNearExpiry: () => void;
  onExpired: () => void;
  onMilestone: (message: string) => void;
}

const RoomCountdownClock = React.memo(function RoomCountdownClock({
  timerSeconds,
  timerStartedAt,
  timerEndsAt,
  phase,
  clockOffsetRef,
  isHost,
  actionBusy,
  onStartTimer,
  onNearExpiry,
  onExpired,
  onMilestone,
}: RoomCountdownClockProps) {
  const [remainingMs, setRemainingMs] = useState<number | null>(null);
  const onNearExpiryRef = useRef(onNearExpiry);
  onNearExpiryRef.current = onNearExpiry;
  const onExpiredRef = useRef(onExpired);
  onExpiredRef.current = onExpired;
  const onMilestoneRef = useRef(onMilestone);
  onMilestoneRef.current = onMilestone;

  useEffect(() => {
    if (phase !== 'ranking' || !timerEndsAt) {
      setRemainingMs(null);
      return;
    }

    let flushedNearEnd = false;
    let triggeredExpiry = false;
    const announced = new Set<number>();

    const tick = () => {
      const serverNow = Date.now() + clockOffsetRef.current;
      const diff = timerEndsAt - serverNow;
      const clamped = Math.max(0, diff);
      setRemainingMs(clamped);

      const secLeft = Math.ceil(clamped / 1000);
      if (secLeft <= 60 && secLeft > 30 && !announced.has(60) && timerSeconds > 60) {
        announced.add(60);
        onMilestoneRef.current('1 minute remaining on the countdown clock.');
      } else if (secLeft <= 30 && secLeft > 10 && !announced.has(30)) {
        announced.add(30);
        onMilestoneRef.current('30 seconds remaining.');
      } else if (secLeft <= 10 && secLeft > 0 && !announced.has(10)) {
        announced.add(10);
        onMilestoneRef.current('10 seconds remaining.');
      }

      if (diff <= 1_200 && !flushedNearEnd) {
        flushedNearEnd = true;
        onNearExpiryRef.current();
      }
      if (diff <= 0 && !triggeredExpiry) {
        triggeredExpiry = true;
        onMilestoneRef.current('Time is up — revealing consensus.');
        onExpiredRef.current();
      }
    };

    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [clockOffsetRef, phase, timerEndsAt, timerSeconds]);

  if (timerSeconds <= 0) return null;

  const urgentClock = remainingMs !== null && remainingMs <= 15_000;

  return (
    <div className={`clock-readout ${urgentClock ? 'is-urgent' : ''}`}>
      <Timer size={15} aria-hidden="true" />
      <span className="mono-clock">
        {remainingMs !== null ? formatClock(remainingMs) : formatClock(timerSeconds * 1000)}
      </span>
      {!timerStartedAt && isHost && (
        <button
          type="button"
          className="btn btn-secondary btn-xs clock-start-btn"
          disabled={actionBusy}
          onClick={onStartTimer}
        >
          <Play size={11} aria-hidden="true" />
          <span>Start</span>
        </button>
      )}
      {!timerStartedAt && !isHost && <span className="clock-wait">PAUSED</span>}
    </div>
  );
});

export function RoomPage() {
  const { code = '' } = useParams<{ code: string }>();
  const upperCode = code.trim().toUpperCase();
  const navigate = useNavigate();
  const location = useLocation();
  const { user, isAuthenticated, openAuthModal } = useAuth();
  const navStateStreamerMode = Boolean(
    (location.state as { streamerMode?: boolean } | null)?.streamerMode
  );

  const [room, setRoom] = useState<RoomPublicResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryCode, setRetryCode] = useState('');
  const [roomAnnouncement, setRoomAnnouncement] = useState('');
  const [peeking, setPeeking] = useState(false);
  const peekingRef = useRef(false);
  peekingRef.current = peeking;

  // Join gate state (remembers nickname across Round 2 rematches for 1-click rejoin)
  const [joinName, setJoinName] = useState(() => readStoredJoinName());
  const [joining, setJoining] = useState(false);

  // Local optimistic placements & within-tier order synced debounced to server
  const [placements, setPlacements] = useState<BallotPlacements>({});
  const [placementOrder, setPlacementOrder] = useState<string[]>([]);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [actionBusy, setActionBusy] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [copiedOverlay, setCopiedOverlay] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [revealConfirmOpen, setRevealConfirmOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [streamerMode, setStreamerMode] = useState(navStateStreamerMode);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [rosterExpanded, setRosterExpanded] = useState(false);
  const [rematchBusy, setRematchBusy] = useState(false);
  const [renamingHost, setRenamingHost] = useState(false);
  const [hostNameDraft, setHostNameDraft] = useState('');
  const [renamingBusy, setRenamingBusy] = useState(false);
  const [propHaterId, setPropHaterId] = useState('');
  const [propPolarizingId, setPropPolarizingId] = useState('');
  const [propBetBusy, setPropBetBusy] = useState(false);
  const [propBetSaved, setPropBetSaved] = useState(false);
  const [propBetError, setPropBetError] = useState<string | null>(null);
  const overflowWrapRef = useRef<HTMLDivElement | null>(null);
  const overflowBtnRef = useRef<HTMLButtonElement | null>(null);
  const overflowMenuRef = useRef<HTMLDivElement | null>(null);
  const overflowMenuId = useId();
  const overflowTriggerId = useId();
  const revealDialogRef = useNativeDialog(revealConfirmOpen, () => setRevealConfirmOpen(false));
  const qrDialogRef = useNativeDialog(qrOpen, () => setQrOpen(false));

  const inviteUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/r/${upperCode}` : `/r/${upperCode}`;
  const overlayUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/r/${upperCode}/overlay`
      : `/r/${upperCode}/overlay`;
  const [qrData, setQrData] = useState<{ size: number; pathD: string } | null>(null);

  useEffect(() => {
    if (!qrOpen) return;
    let cancelled = false;
    void import('../lib/qrSvg')
      .then(({ buildQrSvgPath }) => {
        if (!cancelled) setQrData(buildQrSvgPath(inviteUrl));
      })
      .catch(() => {
        if (!cancelled) setQrData(null);
      });
    return () => {
      cancelled = true;
    };
  }, [inviteUrl, qrOpen]);

  // Server-synced countdown clock offset, monotonic room version & autosave sequence guards
  const clockOffsetRef = useRef<number>(0);
  const roomVersionRef = useRef<number>(-1);
  const syncedStreamerCodeRef = useRef<string | null>(null);
  const prevProgressRef = useRef<{
    lockedCount: number;
    phase: RoomPhase | null;
    lateJoinBlind: boolean;
  }>({
    lockedCount: -1,
    phase: null,
    lateJoinBlind: false,
  });
  const saveTimerRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const saveSeqRef = useRef(0);
  const latestPlacementsRef = useRef<BallotPlacements>({});
  const latestOrderRef = useRef<string[]>([]);
  const showtimeInflightRef = useRef(false);
  const pendingShowtimeStageRef = useRef<{ hasPending: boolean; stage: number | null }>({
    hasPending: false,
    stage: null,
  });

  const announceRoom = useCallback((msg: string) => {
    setRoomAnnouncement('');
    window.requestAnimationFrame(() => setRoomAnnouncement(msg));
  }, []);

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

  useEffect(() => {
    if (room?.viewer.participantId && room.viewer.displayName) {
      writeStoredJoinName(room.viewer.displayName);
    }
  }, [room?.viewer.displayName, room?.viewer.participantId]);

  // Dynamic document title for the room
  useEffect(() => {
    if (room) {
      const shownCode = streamerMode ? '••••••' : room.code;
      document.title =
        room.phase === 'revealed' && !room.viewer.lateJoinBlind
          ? `${room.title} — Consensus | Tier Brawl`
          : `${room.title} (#${shownCode}) | Tier Brawl`;
    } else if (notFound) {
      document.title = `Room #${upperCode} Not Found | Tier Brawl`;
    } else {
      document.title = `War Room #${upperCode} | Tier Brawl`;
    }
  }, [notFound, room, streamerMode, upperCode]);

  // Auto-expand mobile squad roster when viewer locks in
  const viewerLockedIn = Boolean(room?.viewer.lockedIn);
  useEffect(() => {
    if (viewerLockedIn) {
      setRosterExpanded(true);
    }
  }, [viewerLockedIn]);

  // Sync saved Blind Prop Bet picks from server viewer state
  const viewerPrediction = room?.viewer.prediction ?? null;
  useEffect(() => {
    if (!viewerPrediction) return;
    setPropHaterId(viewerPrediction.haterParticipantId ?? '');
    setPropPolarizingId(viewerPrediction.polarizingItemId ?? '');
  }, [
    viewerPrediction?.haterParticipantId,
    viewerPrediction?.polarizingItemId,
    viewerPrediction?.submittedAt,
  ]);

  // Announce lock-in milestones and reveal transitions via persistent aria-live region + SFX
  useEffect(() => {
    if (!room) return;
    const prev = prevProgressRef.current;
    const revealedNow =
      (prev.phase === 'ranking' && room.phase === 'revealed' && !room.viewer.lateJoinBlind) ||
      (prev.phase === 'revealed' &&
        prev.lateJoinBlind &&
        !room.viewer.lateJoinBlind &&
        room.viewer.lockedIn);
    if (revealedNow) {
      playSound('reveal');
      announceRoom('Consensus revealed! Viewing group tier board.');
    } else if (
      prev.lockedCount >= 0 &&
      room.phase === 'ranking' &&
      room.progress.lockedCount > prev.lockedCount
    ) {
      announceRoom(
        `${room.progress.lockedCount} of ${room.progress.joinedCount} players locked in.`
      );
    }
    prevProgressRef.current = {
      lockedCount: room.progress.lockedCount,
      phase: room.phase,
      lateJoinBlind: Boolean(room.viewer.lateJoinBlind),
    };
  }, [announceRoom, room]);

  const applyServerRoom = useCallback((nextRoom: RoomPublicResponse, forcePlacements = false) => {
    if (roomVersionRef.current >= 0 && nextRoom.version < roomVersionRef.current) {
      return;
    }
    const isSameVersion = nextRoom.version === roomVersionRef.current;
    roomVersionRef.current = nextRoom.version;
    clockOffsetRef.current = nextRoom.serverNow - Date.now();

    if (syncedStreamerCodeRef.current !== nextRoom.code) {
      syncedStreamerCodeRef.current = nextRoom.code;
      if (nextRoom.streamerMode) {
        setStreamerMode(true);
      }
    }

    setRoom((prev) => {
      if (prev && nextRoom.version < prev.version) return prev;
      if (prev && prev === nextRoom) return prev;
      return nextRoom;
    });

    if (
      forcePlacements ||
      (!dirtyRef.current && !isSameVersion) ||
      (nextRoom.phase === 'revealed' && !nextRoom.viewer.lateJoinBlind && !isSameVersion)
    ) {
      setPlacements(nextRoom.viewer.placements);
      latestPlacementsRef.current = nextRoom.viewer.placements;
      const nextOrd = nextRoom.viewer.placementOrder;
      if (nextOrd && nextOrd.length > 0) {
        setPlacementOrder(nextOrd);
        latestOrderRef.current = nextOrd;
      } else {
        setPlacementOrder((prev) => (prev.length === 0 ? prev : []));
        if (latestOrderRef.current.length > 0) latestOrderRef.current = [];
      }
    }
  }, []);

  const fetchRoom = useCallback(
    async (useEtag = true, forcePlacements = false, peekOverride?: boolean) => {
      if (!upperCode) return;
      const shouldPeek = peekOverride ?? peekingRef.current;
      try {
        const res = await api.getRoom(upperCode, { useEtag, peek: shouldPeek });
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
    roomVersionRef.current = -1;
    syncedStreamerCodeRef.current = null;
    prevProgressRef.current = { lockedCount: -1, phase: null, lateJoinBlind: false };
    saveSeqRef.current += 1;
    peekingRef.current = false;
    setPeeking(false);
    pendingShowtimeStageRef.current = { hasPending: false, stage: null };
    setRoom(null);
    setNotFound(false);
    setPlacements({});
    latestPlacementsRef.current = {};
    setPlacementOrder((prev) => (prev.length === 0 ? prev : []));
    latestOrderRef.current = [];
    setSaveState('idle');
    setError(null);
    setShareOpen(false);
    setOverflowOpen(false);
    setRosterExpanded(false);
    setStreamerMode(navStateStreamerMode);
    setRenamingHost(false);
    setHostNameDraft('');
    setPropHaterId('');
    setPropPolarizingId('');
    setPropBetSaved(false);
    setPropBetError(null);
    setRetryCode('');
    setLoading(true);
    clearRoomEtagCache(upperCode);
    void fetchRoom(false, true);

    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [fetchRoom, navStateStreamerMode, upperCode, user?.uid]);

  // Tab-visibility-aware ETag polling (fast during ranking/Showtime, prompt for Round 2 handoff, backs off on idle revealed boards)
  const isShowtimeSynced =
    room?.phase === 'revealed' &&
    room.showtimeStage !== null &&
    room.showtimeStage !== undefined;

  useEffect(() => {
    if (!room) return;
    const isRanking = room.phase === 'ranking';
    let timerId: number | null = null;
    let ticks = 0;

    const currentIntervalMs = () => {
      if (isRanking) return 2500;
      if (isShowtimeSynced) return 1200;
      // Poll every 4s for first ~2 mins post-reveal so Round 2 / chirps feel live, then 15s
      return ticks < 30 ? 4000 : 15000;
    };

    const scheduleNext = () => {
      if (document.hidden) return;
      timerId = window.setTimeout(() => {
        timerId = null;
        if (document.hidden) return;
        ticks += 1;
        // Stop indefinite background polling on idle revealed boards after ~15 minutes
        if (!isRanking && !isShowtimeSynced && ticks > 90) {
          return;
        }
        void fetchRoom(true, false);
        scheduleNext();
      }, currentIntervalMs());
    };

    const onVisibility = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      if (!document.hidden) {
        ticks = 0;
        void fetchRoom(true, false);
        scheduleNext();
      }
    };

    scheduleNext();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (timerId !== null) window.clearTimeout(timerId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [fetchRoom, isShowtimeSynced, room?.phase]);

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

  const handleClockNearExpiry = useCallback(() => {
    if (dirtyRef.current) {
      void flushPendingSave();
    }
  }, [flushPendingSave]);

  const handleClockExpired = useCallback(() => {
    clearRoomEtagCache(upperCode);
    void fetchRoom(false, true);
  }, [fetchRoom, upperCode]);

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
      writeStoredJoinName(clean);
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
        if (lock && res.room.phase === 'ranking') {
          playSound('lock');
        }
        applyServerRoom(res.room, true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update lock state.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleStartTimer = useCallback(async () => {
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
  }, [applyServerRoom, upperCode]);

  const handleKickParticipant = useCallback(
    async (participantId: string, displayName: string) => {
      setActionBusy(true);
      setError(null);
      try {
        const res = await api.kickParticipant(upperCode, participantId);
        applyServerRoom(res.room, true);
        announceRoom(`Removed ${displayName} from the room.`);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not remove participant.');
      } finally {
        setActionBusy(false);
      }
    },
    [announceRoom, applyServerRoom, upperCode]
  );

  const handleToggleLobbyLock = useCallback(async () => {
    if (!room) return;
    const nextLocked = !room.lobbyLocked;
    setActionBusy(true);
    setError(null);
    try {
      const res = await api.setLobbyLocked(upperCode, nextLocked);
      applyServerRoom(res.room, false);
      announceRoom(
        nextLocked ? 'Lobby locked to new joiners.' : 'Lobby unlocked — new players can join.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update lobby lock.');
    } finally {
      setActionBusy(false);
    }
  }, [announceRoom, applyServerRoom, room, upperCode]);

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

  const isTouchInvite =
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(pointer: coarse)').matches);

  const handleCopyInvite = async () => {
    const titleText = room?.title ? `"${room.title}"` : `Room #${upperCode}`;
    const inviteBlurb = `Join ${titleText} on Tier Brawl — rank blind before the big reveal: ${inviteUrl}`;

    if (isTouchInvite && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `Tier Brawl: ${room?.title ?? `Room #${upperCode}`}`,
          text: `Rank ${titleText} blind with us on Tier Brawl — picks stay hidden until reveal!`,
          url: inviteUrl,
        });
        setCopiedInvite(true);
        setTimeout(() => setCopiedInvite(false), 2000);
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        // Fallback to clipboard copy
      }
    }

    const ok = await copyTextToClipboard(inviteBlurb);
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

  const handleSetShowtimeStage = useCallback(
    async (stage: number | null) => {
      pendingShowtimeStageRef.current = { hasPending: true, stage };
      if (showtimeInflightRef.current) return;
      showtimeInflightRef.current = true;
      try {
        while (pendingShowtimeStageRef.current.hasPending) {
          const nextStage = pendingShowtimeStageRef.current.stage;
          pendingShowtimeStageRef.current.hasPending = false;
          try {
            const res = await api.setShowtimeStage(upperCode, nextStage);
            applyServerRoom(res.room, false);
          } catch {
            // Non-blocking: local Showtime still works cleanly even if sync call fails
          }
        }
      } finally {
        showtimeInflightRef.current = false;
      }
    },
    [applyServerRoom, upperCode]
  );

  const handleReportRoom = useCallback(
    async (reason?: string) => {
      return api.reportRoom(upperCode, reason);
    },
    [upperCode]
  );

  const handlePeekResults = useCallback(async () => {
    setActionBusy(true);
    setError(null);
    peekingRef.current = true;
    setPeeking(true);
    clearRoomEtagCache(upperCode);
    try {
      await fetchRoom(false, true, true);
    } finally {
      setActionBusy(false);
    }
  }, [fetchRoom, upperCode]);

  const handleSubmitPropBet = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!propHaterId && !propPolarizingId) return;
    setPropBetBusy(true);
    setPropBetError(null);
    setPropBetSaved(false);
    try {
      const res = await api.submitPropBet(upperCode, {
        haterParticipantId: propHaterId || null,
        polarizingItemId: propPolarizingId || null,
      });
      applyServerRoom(res.room, false);
      setPropBetSaved(true);
      playSound('lock');
      announceRoom('Blind prop bet locked in.');
    } catch (err) {
      setPropBetError(err instanceof Error ? err.message : 'Could not save prop bet.');
    } finally {
      setPropBetBusy(false);
    }
  };

  const handleRematch = async (options?: { packId?: string; quickBrawl?: boolean }) => {
    setRematchBusy(true);
    setError(null);
    try {
      const res = await api.rematchRoom(upperCode, options);
      setShareOpen(false);
      navigate(`/r/${res.room.code}`, streamerMode ? { state: { streamerMode: true } } : undefined);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        openAuthModal(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Could not launch next round.');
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

  if (!room && !notFound) {
    return (
      <div className="container page-pad">
        <div className="panel-card empty-state-card">
          <AlertTriangle size={28} aria-hidden="true" />
          <h1>Connection Interrupted</h1>
          <p>{error ?? `Could not reach War Room #${upperCode}. Check your connection and try again.`}</p>
          <div className="empty-state-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setLoading(true);
                setError(null);
                void fetchRoom(false, true);
              }}
            >
              <RefreshCw size={15} aria-hidden="true" />
              <span>Retry</span>
            </button>
            <Link to="/" className="btn btn-secondary">
              Back Home
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (notFound || !room) {
    return (
      <div className="container page-pad">
        <div className="panel-card empty-state-card">
          <AlertTriangle size={28} aria-hidden="true" />
          <h1>Room #{upperCode} Not Found</h1>
          <p>Check the 6-character invite code below or launch a brand new Tier Brawl war room.</p>
          <form
            className="room-retry-form"
            onSubmit={(e) => {
              e.preventDefault();
              const cleaned = retryCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
              if (cleaned.length === 6) {
                navigate(`/r/${cleaned}`);
              }
            }}
          >
            <label htmlFor="room-retry-code" className="sr-only">
              Enter 6-character room code
            </label>
            <input
              id="room-retry-code"
              type="text"
              maxLength={6}
              placeholder="ABC123"
              autoComplete="off"
              spellCheck={false}
              value={retryCode}
              onChange={(e) =>
                setRetryCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))
              }
            />
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={retryCode.trim().length !== 6}
            >
              Try Code
            </button>
          </form>
          <div className="empty-state-actions">
            <Link to="/create" className="btn btn-secondary">
              Host a War Room
            </Link>
            <Link to="/" className="btn btn-ghost">
              Back Home
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // ---- PHASE: REVEALED (not in async blind late-join mode) ----
  if (room.phase === 'revealed' && !room.viewer.lateJoinBlind) {
    return (
      <div className="container page-pad">
        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {roomAnnouncement}
        </div>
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
          onKickParticipant={room.viewer.isHost ? handleKickParticipant : undefined}
          kickBusy={actionBusy}
          onSetShowtimeStage={room.viewer.isHost ? handleSetShowtimeStage : undefined}
          onReportRoom={handleReportRoom}
          onRematch={(opts) => void handleRematch(opts)}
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

  // ---- PHASE: BLIND RANKING OR ASYNC LATE-JOIN GATE (viewer hasn't joined yet) ----
  const isAsyncLateJoin =
    room.phase === 'revealed' && Boolean(room.viewer.lateJoinEligible && room.viewer.lateJoinBlind);

  if (!room.viewer.participantId) {
    return (
      <div className="container page-pad join-gate-wrap">
        <section className="panel-card join-gate-card">
          <div className="join-gate-badges">
            <span className="pill pill-blind">
              <EyeOff size={13} aria-hidden="true" />{' '}
              {isAsyncLateJoin ? 'BLIND CATCH-UP' : 'BLIND RANKING'}
            </span>
            <span className="pill pill-stone">#{room.code}</span>
          </div>

          <h1 className="join-gate-title">{room.title}</h1>
          <p className="join-gate-sub">
            {isAsyncLateJoin ? (
              <>
                Group already revealed ({room.progress.lockedCount}{' '}
                {room.progress.lockedCount === 1 ? 'ballot' : 'ballots'} locked) — rank blind to
                unlock &amp; join the consensus!
              </>
            ) : (
              <>
                Host: <strong>{room.hostDisplayName}</strong> · {room.items.length} items ·{' '}
                {room.progress.lockedCount}/{room.progress.joinedCount} locked
              </>
            )}
          </p>

          <form className="join-gate-form" onSubmit={(e) => void handleJoin(e)}>
            {room.lobbyLocked ? (
              <p className="form-error" role="alert">
                This lobby has been locked by the host and is no longer accepting new joiners.
              </p>
            ) : (
              <>
                <label className="field">
                  <span>Your Nickname</span>
                  <input
                    type="text"
                    required
                    maxLength={32}
                    placeholder="e.g. Jordan, HotTakeKing, Sam"
                    value={joinName}
                    onChange={(e) => setJoinName(e.target.value)}
                    autoFocus={
                      typeof window !== 'undefined' &&
                      Boolean(window.matchMedia?.('(pointer: fine)').matches)
                    }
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
              </>
            )}
          </form>

          {isAsyncLateJoin && (
            <div className="join-gate-alt">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={actionBusy}
                onClick={() => void handlePeekResults()}
                data-peek-results-btn
              >
                <Eye size={14} aria-hidden="true" />
                <span>Skip &amp; Peek Results</span>
              </button>
            </div>
          )}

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

  // ---- PHASE: BLIND RANKING OR ASYNC BLIND CATCH-UP WORKSPACE ----
  const isLateJoinCatchUp = room.phase === 'revealed' && Boolean(room.viewer.lateJoinBlind);
  const isLocked = room.viewer.lockedIn;
  const scoredCount = Object.values(placements).filter((v) => v && v !== PASS_TIER_KEY).length;
  const handledCount = Object.keys(placements).length;
  const allPlaced = room.items.length > 0 && handledCount === room.items.length;
  const currentRound = room.seriesRound ?? 1;
  const everyoneLocked =
    room.progress.joinedCount >= 2 &&
    room.progress.lockedCount === room.progress.joinedCount;
  const displayCode = streamerMode ? '••••••' : room.code;
  const isEditorial =
    'packId' in room && typeof room.packId === 'string'
      ? isEditorialPack(room.packId)
      : false;
  const rosterCollapsibleOnDesktop = room.participants.length > 6;

  return (
    <div className="container page-pad room-ranking-page">
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {roomAnnouncement}
      </div>

      {/* Streamlined 1-Row Live War Room Header */}
      <section className="warroom-header">
        <div className="warroom-title-block">
          <h1 className="warroom-title">{room.title}</h1>
          <div className="warroom-meta-line">
            <span className="blind-mode-pill" data-blind-mode-pill>
              <EyeOff size={12} aria-hidden="true" />
              <span className="blind-mode-full">Blind Mode — picks stay hidden until reveal</span>
              <span className="blind-mode-short" aria-hidden="true">Blind</span>
            </span>
            {currentRound >= 2 && (
              <span className="pill pill-gold" data-series-round-pill>
                ROUND {currentRound}
              </span>
            )}
            {room.quickBrawl && (
              <span className="pill pill-stone" data-quick-brawl-pill>
                <Zap size={11} aria-hidden="true" /> Quick Brawl
              </span>
            )}
            <span className="warroom-code-text" data-room-code-badge>
              #{displayCode}
            </span>
            <span aria-hidden="true">·</span>
            <span className="warroom-lock-text" data-lock-progress>
              {room.progress.lockedCount}/{room.progress.joinedCount} locked
            </span>
            {room.lobbyLocked && (
              <>
                <span aria-hidden="true">·</span>
                <span className="warroom-lock-text" data-lobby-locked-badge>
                  <Lock size={11} aria-hidden="true" /> Lobby locked
                </span>
              </>
            )}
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
          <RoomCountdownClock
            timerSeconds={room.timerSeconds}
            timerStartedAt={room.timerStartedAt}
            timerEndsAt={room.timerEndsAt}
            phase={room.phase}
            clockOffsetRef={clockOffsetRef}
            isHost={room.viewer.isHost}
            actionBusy={actionBusy}
            onStartTimer={() => void handleStartTimer()}
            onNearExpiry={handleClockNearExpiry}
            onExpired={handleClockExpired}
            onMilestone={announceRoom}
          />

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void handleCopyInvite()}
          >
            {copiedInvite ? (
              <Check size={14} aria-hidden="true" />
            ) : isTouchInvite ? (
              <Share2 size={14} aria-hidden="true" />
            ) : (
              <Copy size={14} aria-hidden="true" />
            )}
            <span>{copiedInvite ? (isTouchInvite ? 'Shared' : 'Copied') : 'Invite'}</span>
          </button>

          {room.viewer.isHost && !isLateJoinCatchUp && (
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
                streamerMode || room.lobbyLocked ? 'is-streamer-active' : ''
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
              {(streamerMode || room.lobbyLocked) && (
                <span className="room-overflow-dot" aria-hidden="true" />
              )}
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
                {room.viewer.isHost && (
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={room.lobbyLocked}
                    className={`room-overflow-item ${room.lobbyLocked ? 'is-checked' : ''}`}
                    disabled={actionBusy}
                    onClick={() => void handleToggleLobbyLock()}
                    data-lobby-lock-btn
                  >
                    {room.lobbyLocked ? (
                      <Lock size={14} aria-hidden="true" />
                    ) : (
                      <Unlock size={14} aria-hidden="true" />
                    )}
                    <span className="room-overflow-label">Lock Lobby</span>
                    <span className="room-overflow-check" aria-hidden="true">
                      {room.lobbyLocked ? <Check size={14} /> : null}
                    </span>
                  </button>
                )}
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
                {room.viewer.isHost && (
                  <button
                    type="button"
                    role="menuitem"
                    className="room-overflow-item"
                    onClick={() => {
                      void copyTextToClipboard(overlayUrl).then((ok) => {
                        if (ok) {
                          setCopiedOverlay(true);
                          window.setTimeout(() => setCopiedOverlay(false), 2200);
                          announceRoom('OBS Overlay URL copied to clipboard.');
                        }
                      });
                      setOverflowOpen(false);
                    }}
                    data-copy-obs-url-btn
                  >
                    {copiedOverlay ? (
                      <Check size={14} aria-hidden="true" />
                    ) : (
                      <Tv size={14} aria-hidden="true" />
                    )}
                    <span className="room-overflow-label">
                      {copiedOverlay ? 'OBS URL Copied' : 'Copy OBS Overlay URL'}
                    </span>
                  </button>
                )}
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
                  `${p.isYou ? scoredCount : p.placedCount}/${room.items.length}`
                )}
              </span>
              {room.viewer.isHost && !p.isHost && !p.isYou && (
                <button
                  type="button"
                  className="kick-participant-btn"
                  disabled={actionBusy}
                  aria-label={`Remove ${p.displayName} from room`}
                  title={`Remove ${p.displayName}`}
                  onClick={() => void handleKickParticipant(p.id, p.displayName)}
                  data-kick-participant={p.id}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      {isLateJoinCatchUp && (
        <div className="late-join-banner" role="status" data-late-join-banner>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
            <EyeOff size={15} aria-hidden="true" />
            <span>
              <strong>Blind Catch-Up</strong> — lock in your picks to unlock &amp; update the group
              consensus!
            </span>
          </div>
          <div className="late-join-actions">
            <span className="mono-dim">
              {room.progress.lockedCount} {room.progress.lockedCount === 1 ? 'ballot' : 'ballots'}{' '}
              already in
            </span>
          </div>
        </div>
      )}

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

      {isLocked && room.phase === 'ranking' && room.participants.length >= 2 && (
        <form
          className="prop-bet-card"
          onSubmit={(e) => void handleSubmitPropBet(e)}
          aria-labelledby="prop-bet-heading"
          data-prop-bet-card
        >
          <div className="prop-bet-head">
            <h2 id="prop-bet-heading" className="prop-bet-title">
              <Sparkles size={16} aria-hidden="true" />
              <span>While you wait — Lock in your Blind Prop Bets</span>
            </h2>
            {room.viewer.prediction && (
              <span className="pill pill-blind" data-prop-bet-status>
                <Check size={11} aria-hidden="true" /> Prop Bet Locked
              </span>
            )}
          </div>
          <div className="prop-bet-grid">
            <label className="field" htmlFor="prop-bet-hater">
              <span>Who will be Biggest Hater?</span>
              <select
                id="prop-bet-hater"
                value={propHaterId}
                onChange={(e) => {
                  setPropHaterId(e.target.value);
                  setPropBetSaved(false);
                }}
                data-prop-bet-hater
              >
                <option value="">Skip this pick</option>
                {room.participants.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName}
                    {p.isYou ? ' (You)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="field" htmlFor="prop-bet-polarizing">
              <span>Which contender will be Most Polarizing?</span>
              <select
                id="prop-bet-polarizing"
                value={propPolarizingId}
                onChange={(e) => {
                  setPropPolarizingId(e.target.value);
                  setPropBetSaved(false);
                }}
                data-prop-bet-polarizing
              >
                <option value="">Skip this pick</option>
                {room.items.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {propBetError && (
            <p className="form-error" role="alert">
              {propBetError}
            </p>
          )}
          <div className="prop-bet-actions">
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={propBetBusy || (!propHaterId && !propPolarizingId)}
              data-prop-bet-submit
            >
              {propBetBusy
                ? 'Locking…'
                : room.viewer.prediction
                  ? 'Update Prop Bet'
                  : 'Lock Prop Bet'}
            </button>
            {propBetSaved && (
              <span className="mono-dim" role="status" aria-live="polite">
                Locked! Revealed with consensus.
              </span>
            )}
          </div>
        </form>
      )}

      <TierBoardRanking
        items={room.items}
        tiers={room.tiers}
        placements={placements}
        placementOrder={placementOrder}
        locked={isLocked}
        editorialArt={isEditorial}
        shuffleSeed={room.packId ? room.code : undefined}
        onChangePlacements={handlePlacementsChange}
        onChangePlacementOrder={handlePlacementOrderChange}
        dockCompleteTitle={
          isLateJoinCatchUp ? 'Ready to unlock the group consensus?' : undefined
        }
        dockPrimaryAction={
          !isLocked ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={actionBusy || scoredCount === 0}
              onClick={() => void handleToggleLock(true)}
            >
              <span>{isLateJoinCatchUp ? 'Lock & Unlock' : 'Lock In'}</span>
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
                disabled={actionBusy || scoredCount === 0}
                onClick={() => void handleToggleLock(true)}
                data-lock-btn
              >
                <span>{isLateJoinCatchUp ? 'Lock In & Unlock' : 'Lock In'}</span>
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
