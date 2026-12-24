import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  Check,
  Flag,
  Flame,
  Lock,
  MoreHorizontal,
  Pause,
  Play,
  RotateCcw,
  Shuffle,
  SkipForward,
  Sparkles,
  Swords,
  Trophy,
  Tv,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { computeTierWeights, scoreToTier } from '../../../shared/consensus';
import { STARTER_PACKS } from '../../../shared/packs';
import { SUGGESTION_CATEGORIES } from '../../../shared/suggestions';
import {
  PASS_TIER_KEY,
  REACTION_KINDS,
  type FanPollCategory,
  type ItemConsensus,
  type ReactionKind,
  type ReportRoomResponse,
  type RoomPublicResponse,
  type TierKey,
} from '../../../shared/types';
import { ApiError } from '../lib/api';
import { isEditorialPack, pickRandomPack } from '../lib/packHints';
import { copyTextToClipboard } from '../lib/share';
import {
  isSoundEnabled,
  playSound,
  setSoundEnabled,
  subscribeSoundEnabled,
} from '../lib/soundEffects';
import { useNativeDialog } from '../lib/useNativeDialog';
import { useTileLabelMode } from '../lib/useTileLabelMode';
import '../styles/reveal.css';
import { ItemTile } from './ItemTile';

interface ConsensusRevealProps {
  room: RoomPublicResponse;
  onOpenShare: () => void;
  onPostReaction: (payload: {
    kind: ReactionKind;
    targetParticipantId?: string | null;
    targetItemId?: string | null;
  }) => Promise<void>;
  onCastFanVote: (category: FanPollCategory, targetParticipantId: string) => Promise<void>;
  onKickParticipant?: (participantId: string, displayName: string) => Promise<void>;
  kickBusy?: boolean;
  onSetShowtimeStage?: (stage: number | null) => Promise<void>;
  onReportRoom?: (reason?: string) => Promise<ReportRoomResponse>;
  onRematch: (options?: { packId?: string; quickBrawl?: boolean }) => void;
  rematchBusy: boolean;
}

const REPORT_REASONS = [
  'Offensive or hateful content',
  'NSFW or graphic images',
  'Spam or impersonation',
  'Other',
] as const;

interface ChirpBurstItem {
  id: number;
  kind: ReactionKind;
  label: string;
  offsetPct: number;
}

type RevealPanelKey = 'verdict' | 'hostVsChat' | 'chirps' | 'poll' | 'matrix';

const REACTION_META: Record<ReactionKind, { label: string; tone: string }> = {
  VALID: { label: 'VALID', tone: 'tone-valid' },
  BASED: { label: 'BASED', tone: 'tone-based' },
  CRIMINAL: { label: 'CRIMINAL', tone: 'tone-criminal' },
  RIGGED: { label: 'RIGGED', tone: 'tone-rigged' },
};

export function ConsensusReveal({
  room,
  onOpenShare,
  onPostReaction,
  onCastFanVote,
  onKickParticipant,
  kickBusy = false,
  onSetShowtimeStage,
  onReportRoom,
  onRematch,
  rematchBusy,
}: ConsensusRevealProps) {
  const consensus = room.consensus;
  const isEditorial = isEditorialPack(room.packId);
  const [viewMode, setViewMode] = useState<'consensus' | string>('consensus');
  const [activePanel, setActivePanel] = useState<RevealPanelKey>('verdict');
  const [inspectItemId, setInspectItemId] = useState<string | null>(null);
  const [inspectTargetParticipantId, setInspectTargetParticipantId] = useState<string | null>(null);
  const [inspectChirpSent, setInspectChirpSent] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedOverlay, setCopiedOverlay] = useState(false);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [nextRoundOpen, setNextRoundOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState<string>(REPORT_REASONS[0]);
  const [reportBusy, setReportBusy] = useState(false);
  const [reportResult, setReportResult] = useState<ReportRoomResponse | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [selectedNextPackId, setSelectedNextPackId] = useState<string>(() => {
    const firstDifferent = STARTER_PACKS.find((p) => p.id !== room.packId);
    return firstDifferent?.id ?? STARTER_PACKS[0]?.id ?? '';
  });
  const [nextRoundQuickBrawl, setNextRoundQuickBrawl] = useState<boolean>(() =>
    Boolean(room.quickBrawl)
  );
  const [busyReaction, setBusyReaction] = useState<ReactionKind | null>(null);
  const [busyVote, setBusyVote] = useState<string | null>(null);
  const [socialError, setSocialError] = useState<string | null>(null);
  const [cooldownNote, setCooldownNote] = useState<string | null>(null);
  const [bursts, setBursts] = useState<ChirpBurstItem[]>([]);
  const [sfxEnabled, setSfxEnabled] = useState(() => isSoundEnabled());
  const [pollSearch, setPollSearch] = useState('');
  const [showAllPollPlayers, setShowAllPollPlayers] = useState(false);
  const [matrixMode, setMatrixMode] = useState<'outliers' | 'all'>('outliers');
  const [matrixSearch, setMatrixSearch] = useState('');
  const { labelMode, setLabelMode } = useTileLabelMode();
  const inspectChirpTimerRef = useRef<number | null>(null);
  const cooldownTimerRef = useRef<number | null>(null);
  const burstSeqRef = useRef(0);
  const burstTimersRef = useRef<number[]>([]);
  const seenReactionIdsRef = useRef<Set<string>>(new Set(room.reactions.map((r) => r.id)));

  const overflowWrapRef = useRef<HTMLDivElement | null>(null);
  const overflowTriggerRef = useRef<HTMLButtonElement | null>(null);
  const overflowMenuRef = useRef<HTMLDivElement | null>(null);
  const ballotTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const panelTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const idPrefix = useId();
  const nextRoundDialogRef = useNativeDialog(nextRoundOpen, () => setNextRoundOpen(false));
  const reportDialogRef = useNativeDialog(reportOpen, () => setReportOpen(false));

  useEffect(() => subscribeSoundEnabled(setSfxEnabled), []);

  const spawnChirpBurst = useCallback((kind: ReactionKind, targetName?: string | null) => {
    if (
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }
    const id = ++burstSeqRef.current;
    const offsetPct = 24 + ((id * 19) % 52);
    const label = targetName ? `${kind} @${targetName}` : kind;
    setBursts((prev) => [...prev.slice(-5), { id, kind, label, offsetPct }]);
    const timer = window.setTimeout(() => {
      setBursts((prev) => prev.filter((b) => b.id !== id));
    }, 1600);
    burstTimersRef.current.push(timer);
  }, []);

  // Trigger non-occlusive bursts when new reactions arrive from other players
  useEffect(() => {
    const seen = seenReactionIdsRef.current;
    for (const rx of room.reactions) {
      if (!seen.has(rx.id)) {
        seen.add(rx.id);
        spawnChirpBurst(rx.kind, rx.targetParticipantName ?? null);
      }
    }
  }, [room.reactions, spawnChirpBurst]);

  useEffect(() => {
    return () => {
      if (cooldownTimerRef.current !== null) window.clearTimeout(cooldownTimerRef.current);
      for (const t of burstTimersRef.current) window.clearTimeout(t);
      burstTimersRef.current = [];
    };
  }, []);

  // Synced + manual-step Showtime Reveal drama mode (F -> S tier countdown + sealed verdict envelopes)
  const [localShowtimeStep, setLocalShowtimeStep] = useState<number | null>(() =>
    room.showtimeStage !== null && room.showtimeStage !== undefined ? room.showtimeStage : null
  );
  const [showtimePaused, setShowtimePaused] = useState(false);
  const [dismissedSyncedShowtime, setDismissedSyncedShowtime] = useState(false);
  const [unveiledAwards, setUnveiledAwards] = useState<Set<string>>(() => new Set());
  const prevServerShowtimeRef = useRef<number | null | undefined>(room.showtimeStage);
  const hostExitedLocallyRef = useRef(false);

  const serverShowtime =
    room.showtimeStage !== null && room.showtimeStage !== undefined ? room.showtimeStage : null;

  useEffect(() => {
    const prev = prevServerShowtimeRef.current;
    prevServerShowtimeRef.current = serverShowtime;
    if (serverShowtime === null) {
      hostExitedLocallyRef.current = false;
      if (prev !== null && prev !== undefined && !room.viewer.isHost) {
        setLocalShowtimeStep(null);
      }
      return;
    }
    if (prev === null || prev === undefined) {
      // Fresh synced Showtime started by host
      setDismissedSyncedShowtime(false);
      setUnveiledAwards(new Set());
      setViewMode('consensus');
      if (room.viewer.isHost && !hostExitedLocallyRef.current) {
        setLocalShowtimeStep(serverShowtime);
      }
    }
  }, [room.viewer.isHost, serverShowtime]);

  const showtimeStep: number | null =
    !room.viewer.isHost && serverShowtime !== null && !dismissedSyncedShowtime
      ? serverShowtime
      : localShowtimeStep;
  const isFollowingHostShowtime =
    !room.viewer.isHost && serverShowtime !== null && !dismissedSyncedShowtime;

  const showtimeOrder = useMemo<TierKey[]>(
    () => [...room.tiers].reverse().map((t) => t.key),
    [room.tiers]
  );

  const computeNextNonEmptyStep = useCallback(
    (currentStep: number): number => {
      if (!consensus) return showtimeOrder.length;
      for (let idx = currentStep; idx < showtimeOrder.length; idx += 1) {
        const key = showtimeOrder[idx]!;
        if ((consensus.tiers[key]?.length ?? 0) > 0) {
          return idx + 1;
        }
      }
      return showtimeOrder.length;
    },
    [consensus, showtimeOrder]
  );

  const nextTierKeyInShowtime = useMemo(() => {
    if (showtimeStep === null || !consensus) return null;
    for (let idx = showtimeStep; idx < showtimeOrder.length; idx += 1) {
      const key = showtimeOrder[idx]!;
      if ((consensus.tiers[key]?.length ?? 0) > 0) return key;
    }
    return null;
  }, [consensus, showtimeOrder, showtimeStep]);

  const advanceShowtimeStep = useCallback(() => {
    if (showtimeStep === null || showtimeStep >= showtimeOrder.length) return;
    const next = computeNextNonEmptyStep(showtimeStep);
    playSound('unveil');
    setLocalShowtimeStep(next);
    if (room.viewer.isHost && onSetShowtimeStage) {
      void onSetShowtimeStage(next);
    }
  }, [computeNextNonEmptyStep, onSetShowtimeStage, room.viewer.isHost, showtimeOrder.length, showtimeStep]);

  useEffect(() => {
    if (
      showtimeStep === null ||
      showtimeStep >= showtimeOrder.length ||
      showtimePaused ||
      isFollowingHostShowtime
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      advanceShowtimeStep();
    }, 2200);
    return () => window.clearTimeout(timer);
  }, [advanceShowtimeStep, isFollowingHostShowtime, showtimeOrder.length, showtimePaused, showtimeStep]);

  // Close hero overflow menu on Esc, outside pointerdown, or outside focus
  useEffect(() => {
    if (!overflowOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (!overflowWrapRef.current?.contains(event.target as Node)) {
        setOverflowOpen(false);
      }
    };

    const handleFocusIn = (event: FocusEvent) => {
      if (!overflowWrapRef.current?.contains(event.target as Node)) {
        setOverflowOpen(false);
      }
    };

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOverflowOpen(false);
        overflowTriggerRef.current?.focus();
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [overflowOpen]);

  const focusOverflowItem = (index: number) => {
    const items = overflowMenuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    if (!items || items.length === 0) return;
    const clamped = ((index % items.length) + items.length) % items.length;
    items[clamped]?.focus();
  };

  const handleOverflowMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      setOverflowOpen(false);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(
      overflowMenuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []
    );
    if (items.length === 0) return;
    event.preventDefault();
    const cur = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'Home') {
      items[0]?.focus();
    } else if (event.key === 'End') {
      items[items.length - 1]?.focus();
    } else {
      const delta = event.key === 'ArrowUp' ? -1 : 1;
      const next = cur < 0 ? 0 : (cur + delta + items.length) % items.length;
      items[next]?.focus();
    }
  };

  const startShowtime = () => {
    hostExitedLocallyRef.current = false;
    setViewMode('consensus');
    setActivePanel('verdict');
    setUnveiledAwards(new Set());
    setShowtimePaused(false);
    setDismissedSyncedShowtime(false);
    setLocalShowtimeStep(0);
    if (room.viewer.isHost && onSetShowtimeStage) {
      void onSetShowtimeStage(0);
    }
  };

  const skipShowtime = () => {
    hostExitedLocallyRef.current = true;
    setLocalShowtimeStep(null);
    setShowtimePaused(false);
    setUnveiledAwards(new Set());
    if (room.viewer.isHost && onSetShowtimeStage) {
      void onSetShowtimeStage(null);
    } else if (serverShowtime !== null) {
      setDismissedSyncedShowtime(true);
    }
  };

  const packsByCategory = useMemo(
    () =>
      SUGGESTION_CATEGORIES.map((cat) => ({
        category: cat,
        packs: STARTER_PACKS.filter((p) => p.category === cat),
      })).filter((g) => g.packs.length > 0),
    []
  );

  const isTierRevealedInShowtime = (key: TierKey): boolean => {
    if (showtimeStep === null) return true;
    const orderIdx = showtimeOrder.indexOf(key);
    return orderIdx < showtimeStep;
  };

  const inspectDialogRef = useNativeDialog(Boolean(inspectItemId), () => setInspectItemId(null));

  useEffect(() => {
    setInspectChirpSent(null);
    setInspectTargetParticipantId(null);
    if (inspectChirpTimerRef.current !== null) {
      window.clearTimeout(inspectChirpTimerRef.current);
      inspectChirpTimerRef.current = null;
    }
  }, [inspectItemId]);

  useEffect(() => {
    return () => {
      if (inspectChirpTimerRef.current !== null) {
        window.clearTimeout(inspectChirpTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (viewMode !== 'consensus' && !room.participants.some((p) => p.id === viewMode)) {
      setViewMode('consensus');
    }
  }, [room.participants, viewMode]);

  const hasAnyImages = useMemo(() => room.items.some((it) => Boolean(it.imageUrl)), [room.items]);
  const boardMode = hasAnyImages ? 'visual' : 'text';
  const isDenseBoard = room.items.length >= 28;
  const labelsVisible = labelMode !== 'off';

  const tierByKey = useMemo(
    () => new Map(room.tiers.map((t) => [t.key, t])),
    [room.tiers]
  );
  const tierIndexByKey = useMemo(
    () => new Map(room.tiers.map((t, idx) => [t.key, idx])),
    [room.tiers]
  );
  const tierWeights = useMemo(() => computeTierWeights(room.tiers), [room.tiers]);

  const selectedParticipant = useMemo(
    () =>
      viewMode === 'consensus'
        ? null
        : room.participants.find((p) => p.id === viewMode) ?? null,
    [room.participants, viewMode]
  );

  const inspectedItem: ItemConsensus | null =
    inspectItemId && consensus ? consensus.itemsById[inspectItemId] ?? null : null;

  if (!consensus) return null;

  const ballotCount = consensus.activeBallotCount;

  const handleCopyLink = async () => {
    const ok = await copyTextToClipboard(window.location.href);
    if (ok) {
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    }
  };

  const handleCopyOverlayUrl = async () => {
    const overlayUrl = `${window.location.origin}/r/${room.code}/overlay`;
    const ok = await copyTextToClipboard(overlayUrl);
    if (ok) {
      setCopiedOverlay(true);
      window.setTimeout(() => setCopiedOverlay(false), 2200);
    }
  };

  const triggerReaction = async (
    kind: ReactionKind,
    targetItemId?: string | null,
    targetParticipantId?: string | null,
    fromInspectModal = false
  ) => {
    setSocialError(null);
    setCooldownNote(null);
    setBusyReaction(kind);
    try {
      await onPostReaction({ kind, targetItemId, targetParticipantId });
      playSound('chirp');
      const targetName = targetParticipantId
        ? (room.participants.find((p) => p.id === targetParticipantId)?.displayName ?? null)
        : null;
      if (fromInspectModal) {
        setInspectChirpSent(targetName ? `${kind} @${targetName} sent!` : `${kind} sent!`);
        if (inspectChirpTimerRef.current !== null) {
          window.clearTimeout(inspectChirpTimerRef.current);
        }
        inspectChirpTimerRef.current = window.setTimeout(() => {
          setInspectChirpSent(null);
          inspectChirpTimerRef.current = null;
        }, 2600);
      }
    } catch (err) {
      if (err instanceof ApiError && (err.status === 429 || err.code === 'CHIRP_COOLDOWN')) {
        const msg = err.message || 'Slow down — wait 2 seconds between chirps.';
        setCooldownNote(msg);
        if (cooldownTimerRef.current !== null) window.clearTimeout(cooldownTimerRef.current);
        cooldownTimerRef.current = window.setTimeout(() => {
          setCooldownNote(null);
          cooldownTimerRef.current = null;
        }, Math.max(1500, err.retryAfterMs ?? 2200));
      } else {
        setSocialError(err instanceof Error ? err.message : 'Could not post chirp.');
      }
    } finally {
      setBusyReaction(null);
    }
  };

  const handleSubmitReport = async () => {
    if (!onReportRoom || reportBusy) return;
    setReportBusy(true);
    setReportError(null);
    try {
      const res = await onReportRoom(reportReason);
      setReportResult(res);
    } catch (err) {
      setReportError(err instanceof Error ? err.message : 'Could not submit report.');
    } finally {
      setReportBusy(false);
    }
  };

  const triggerVote = async (category: FanPollCategory, participantId: string) => {
    setSocialError(null);
    setBusyVote(`${category}:${participantId}`);
    try {
      await onCastFanVote(category, participantId);
    } catch (err) {
      setSocialError(err instanceof Error ? err.message : 'Could not record fan poll vote.');
    } finally {
      setBusyVote(null);
    }
  };

  const activeParticipants = room.participants.filter(
    (p) =>
      p.placements &&
      Object.values(p.placements).some((val) => Boolean(val) && val !== PASS_TIER_KEY)
  );
  const hostParticipant = room.participants.find((p) => p.isHost) ?? null;
  const hostVsChat = (() => {
    if (!hostParticipant?.placements) return null;
    const hasNonHostBallot = activeParticipants.some((p) => p.id !== hostParticipant.id);
    if (!hasNonHostBallot) return null;
    const rows: Array<{
      item: (typeof room.items)[number];
      hostTier: TierKey;
      chatTier: TierKey;
      hostIdx: number;
      chatIdx: number;
      tierGap: number;
      weightGap: number;
      signedDiff: number;
      chatMean: number;
      chatVoteCount: number;
      stdDev: number;
    }> = [];
    for (const item of room.items) {
      const hostVal = hostParticipant.placements[item.id];
      if (!hostVal || hostVal === PASS_TIER_KEY) continue;
      const consItem = consensus.itemsById[item.id];
      if (!consItem) continue;
      const chatVotes = consItem.votes.filter((v) => v.participantId !== hostParticipant.id);
      if (chatVotes.length === 0) continue;
      const chatMean = chatVotes.reduce((sum, v) => sum + v.score, 0) / chatVotes.length;
      const chatTier = scoreToTier(chatMean, room.tiers);
      const hostIdx = tierIndexByKey.get(hostVal);
      const chatIdx = tierIndexByKey.get(chatTier);
      if (hostIdx === undefined || chatIdx === undefined) continue;
      rows.push({
        item,
        hostTier: hostVal,
        chatTier,
        hostIdx,
        chatIdx,
        tierGap: Math.abs(hostIdx - chatIdx),
        weightGap: Math.abs(tierWeights[hostVal] - chatMean),
        signedDiff: chatIdx - hostIdx,
        chatMean,
        chatVoteCount: chatVotes.length,
        stdDev: consItem.stdDev,
      });
    }
    if (rows.length === 0) return null;
    const exactMatches = rows.filter((r) => r.tierGap === 0).length;
    const totalGap = rows.reduce((sum, r) => sum + r.tierGap, 0);
    const maxGap = Math.max(1, room.tiers.length - 1);
    const compatibilityPct = Math.max(
      0,
      Math.min(100, Math.round((1 - totalGap / (rows.length * maxGap)) * 100))
    );
    const sortedRows = [...rows].sort(
      (a, b) =>
        b.tierGap - a.tierGap ||
        b.weightGap - a.weightGap ||
        b.stdDev - a.stdDev ||
        a.hostIdx - b.hostIdx
    );
    const clashes = sortedRows.filter((r) => r.tierGap >= 1).slice(0, 3);
    return {
      hostName: hostParticipant.displayName,
      compatibilityPct,
      exactMatches,
      totalCompared: rows.length,
      biggestGap: sortedRows[0]?.tierGap ?? 0,
      clashes: clashes.length > 0 ? clashes : sortedRows.slice(0, 3),
      rows: sortedRows,
    };
  })();

  const wildestAward =
    consensus.superlatives.find((a) => a.id === 'wildestHotTake') ??
    consensus.superlatives[0] ??
    null;
  const wildestItem = wildestAward?.subjectItemId
    ? (consensus.itemsById[wildestAward.subjectItemId]?.item ??
        room.items.find((i) => i.id === wildestAward.subjectItemId) ??
        null)
    : null;

  const ballotTabIds: string[] = ['consensus', ...activeParticipants.map((p) => p.id)];
  const handleBallotTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const total = ballotTabIds.length;
    const nextIdx =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? total - 1
          : (idx + (event.key === 'ArrowLeft' ? -1 : 1) + total) % total;
    const nextId = ballotTabIds[nextIdx];
    if (!nextId) return;
    setViewMode(nextId);
    const nextEl = ballotTabRefs.current[nextIdx];
    nextEl?.focus();
    nextEl?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  const panelTabs: Array<{ id: RevealPanelKey; label: string }> = [
    { id: 'verdict', label: 'The Verdict' },
    ...(hostVsChat ? [{ id: 'hostVsChat' as const, label: 'Host vs. Chat' }] : []),
    { id: 'chirps', label: `Live Chirps (${room.reactions.length})` },
    { id: 'poll', label: 'Fan Poll' },
    { id: 'matrix', label: 'Ballot Matrix' },
  ];
  const effectiveActivePanel: RevealPanelKey =
    activePanel === 'hostVsChat' && !hostVsChat ? 'verdict' : activePanel;

  const handlePanelTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const total = panelTabs.length;
    const nextIdx =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? total - 1
          : (idx + (event.key === 'ArrowLeft' ? -1 : 1) + total) % total;
    const nextTab = panelTabs[nextIdx];
    if (!nextTab) return;
    setActivePanel(nextTab.id);
    const nextEl = panelTabRefs.current[nextIdx];
    nextEl?.focus();
    nextEl?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  const overflowTriggerId = `${idPrefix}-overflow-trigger`;
  const activeBallotTabId = `${idPrefix}-ballot-tab-${viewMode}`;
  const isLargeLobby = activeParticipants.length > 10;

  const matrixParticipants = useMemo(() => {
    const q = matrixSearch.trim().toLowerCase();
    let pool = activeParticipants;
    if (q) {
      pool = pool.filter((p) => p.displayName.toLowerCase().includes(q));
    }
    if (!isLargeLobby || matrixMode === 'all' || q) {
      return pool;
    }
    const contrarianById = new Map(
      consensus.participantStats.map((s) => [s.participantId, s.contrarianIndex])
    );
    const ranked = [...pool].sort((a, b) => {
      if (a.isYou !== b.isYou) return a.isYou ? -1 : 1;
      return (contrarianById.get(b.id) ?? 0) - (contrarianById.get(a.id) ?? 0);
    });
    return ranked.slice(0, 10);
  }, [activeParticipants, consensus.participantStats, isLargeLobby, matrixMode, matrixSearch]);

  const nextTierLabel = nextTierKeyInShowtime
    ? (tierByKey.get(nextTierKeyInShowtime)?.label ?? nextTierKeyInShowtime)
    : null;

  const currentRound = room.seriesRound ?? 1;
  const nextRoundNum = currentRound + 1;
  const psychicWinners = consensus.psychicWinners ?? [];
  const seriesStandings = room.seriesStandings ?? [];

  return (
    <div className="reveal-container">
      {room.nextRoomCode && (
        <div className="next-round-banner" role="status" aria-live="polite" data-next-round-banner>
          <div>
            <span className="pill pill-blind">ROUND {nextRoundNum} LIVE</span>{' '}
            <strong>
              {room.nextRoomTitle
                ? `Next Round: ${room.nextRoomTitle}`
                : `Room #${room.nextRoomCode} is live!`}
            </strong>
          </div>
          <Link to={`/r/${room.nextRoomCode}`} className="btn btn-primary btn-sm">
            Jump In →
          </Link>
        </div>
      )}

      {/* Compact Arcade Reveal Hero */}
      <section className="reveal-hero">
        <div className="reveal-hero-grid">
          <div className="reveal-hero-main">
            <div className="reveal-meta-line">
              <span className="reveal-meta-kicker">Consensus Revealed</span>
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
              <span>#{room.code}</span>
              <span>
                {ballotCount} {ballotCount === 1 ? 'ballot' : 'ballots'}
              </span>
              <span>{consensus.averageAgreementPct}% agreement</span>
            </div>
            <h1 className="reveal-title">{room.title}</h1>
          </div>

          <div className="reveal-hero-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={onOpenShare}>
              Share PNG
            </button>
            <button
              type="button"
              className={`btn btn-sm ${showtimeStep !== null ? 'btn-primary' : 'btn-secondary'}`}
              data-showtime-btn
              onClick={() => {
                if (showtimeStep === null) startShowtime();
                else skipShowtime();
              }}
            >
              <Sparkles size={14} aria-hidden="true" />
              <span>{showtimeStep === null ? 'Showtime' : 'Exit Showtime'}</span>
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={rematchBusy}
              onClick={() => setNextRoundOpen(true)}
              data-next-round-btn
            >
              {rematchBusy ? 'Launching…' : 'Next Round'}
            </button>

            <button
              type="button"
              className={`btn btn-ghost btn-icon sfx-toggle-btn ${sfxEnabled ? 'is-active' : ''}`}
              aria-pressed={sfxEnabled}
              aria-label={sfxEnabled ? 'Mute sound effects' : 'Enable sound effects'}
              title={sfxEnabled ? 'Sound effects on' : 'Sound effects muted'}
              onClick={() => {
                const next = !sfxEnabled;
                setSoundEnabled(next);
                if (next) playSound('chirp');
              }}
              data-sfx-toggle
            >
              {sfxEnabled ? <Volume2 size={15} aria-hidden="true" /> : <VolumeX size={15} aria-hidden="true" />}
            </button>

            <div className="reveal-overflow-wrap" ref={overflowWrapRef}>
              <button
                ref={overflowTriggerRef}
                type="button"
                id={overflowTriggerId}
                className={`btn btn-ghost btn-sm reveal-overflow-trigger ${overflowOpen ? 'is-open' : ''}`}
                aria-haspopup="menu"
                aria-expanded={overflowOpen}
                aria-label="More room actions"
                onClick={(event) => {
                  const nextOpen = !overflowOpen;
                  setOverflowOpen(nextOpen);
                  if (nextOpen && event.detail === 0) {
                    requestAnimationFrame(() => focusOverflowItem(0));
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    setOverflowOpen(true);
                    requestAnimationFrame(() => focusOverflowItem(0));
                  }
                }}
              >
                <MoreHorizontal size={16} aria-hidden="true" />
              </button>

              {overflowOpen && (
                <div
                  ref={overflowMenuRef}
                  className="reveal-overflow-menu"
                  role="menu"
                  aria-labelledby={overflowTriggerId}
                  onKeyDown={handleOverflowMenuKeyDown}
                >
                  <Link
                    to={`/create?clone=${encodeURIComponent(room.code)}`}
                    role="menuitem"
                    className="reveal-overflow-item"
                    onClick={() => setOverflowOpen(false)}
                  >
                    Edit &amp; Clone
                  </Link>
                  <button
                    type="button"
                    role="menuitem"
                    className="reveal-overflow-item"
                    onClick={() => {
                      void handleCopyLink();
                      setOverflowOpen(false);
                    }}
                  >
                    {copiedLink ? 'Room Link Copied' : 'Copy Room Link'}
                  </button>
                  {room.viewer.isHost && (
                    <button
                      type="button"
                      role="menuitem"
                      className="reveal-overflow-item"
                      onClick={() => {
                        void handleCopyOverlayUrl();
                        setOverflowOpen(false);
                      }}
                      data-copy-obs-url-btn
                    >
                      <Tv size={14} aria-hidden="true" />{' '}
                      {copiedOverlay ? 'OBS URL Copied' : 'Copy OBS Overlay URL'}
                    </button>
                  )}
                  {onReportRoom && (
                    <button
                      type="button"
                      role="menuitem"
                      className="reveal-overflow-item"
                      data-report-room-btn
                      onClick={() => {
                        setOverflowOpen(false);
                        setReportResult(null);
                        setReportError(null);
                        setReportOpen(true);
                      }}
                    >
                      Report Room
                    </button>
                  )}
                </div>
              )}
            </div>

            {(copiedLink || copiedOverlay) && (
              <span className="reveal-copied-note" role="status" aria-live="polite">
                {copiedOverlay ? 'OBS URL copied' : 'Link copied'}
              </span>
            )}
          </div>
        </div>

        {showtimeStep !== null && (
          <div className="showtime-control-bar" role="status">
            <span className="showtime-status">
              <Sparkles size={15} aria-hidden="true" />
              {nextTierLabel
                ? isFollowingHostShowtime
                  ? `LIVE SHOWTIME (SYNCED WITH HOST) · NEXT: ${nextTierLabel}-TIER`
                  : showtimePaused
                    ? `SHOWTIME PAUSED · NEXT UP: ${nextTierLabel}-TIER`
                    : `SHOWTIME REVEAL · NEXT UP: ${nextTierLabel}-TIER`
                : 'ALL TIERS UNVEILED · CLICK ANY SEALED VERDICT CARD BELOW'}
            </span>
            <div className="showtime-controls showtime-btns">
              {nextTierLabel && !isFollowingHostShowtime && (
                <>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => setShowtimePaused((p) => !p)}
                    data-showtime-pause-btn
                  >
                    {showtimePaused ? (
                      <Play size={12} aria-hidden="true" />
                    ) : (
                      <Pause size={12} aria-hidden="true" />
                    )}
                    <span>{showtimePaused ? 'Resume' : 'Pause'}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    onClick={advanceShowtimeStep}
                    data-showtime-next-btn
                  >
                    <span>Next: {nextTierLabel}-Tier →</span>
                  </button>
                </>
              )}
              <button type="button" className="btn btn-secondary btn-xs" onClick={skipShowtime}>
                <SkipForward size={12} aria-hidden="true" />
                <span>Reveal All</span>
              </button>
            </div>
          </div>
        )}

        {wildestAward && showtimeStep === null && (
          <div className="headline-drama-strip">
            <div className="headline-drama-lead">
              {wildestItem?.imageUrl ? (
                <img
                  src={wildestItem.imageUrl}
                  alt=""
                  width={36}
                  height={36}
                  className={`reveal-drama-thumb ${wildestItem.imageFit === 'contain' ? 'is-fit-contain' : ''}`}
                  referrerPolicy="no-referrer"
                />
              ) : (
                <Flame size={16} className="headline-drama-icon" aria-hidden="true" />
              )}
              <span className="headline-drama-text">
                <strong>{wildestAward.title}:</strong> {wildestAward.subjectName} ·{' '}
                {wildestAward.callout}
              </span>
            </div>
            <div className="drama-chirp-bar" role="group" aria-label="Chirp wildest hot take">
              {(['CRIMINAL', 'BASED', 'RIGGED'] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className={`btn btn-xs ${REACTION_META[kind].tone}`}
                  disabled={busyReaction !== null}
                  onClick={() =>
                    void triggerReaction(
                      kind,
                      wildestAward.subjectItemId ?? null,
                      wildestAward.subjectParticipantId ?? null
                    )
                  }
                  data-drama-chirp={kind}
                >
                  {kind}
                </button>
              ))}
              {wildestAward.subjectItemId && (
                <button
                  type="button"
                  className="drama-inspect-link"
                  onClick={() => setInspectItemId(wildestAward.subjectItemId!)}
                >
                  Inspect →
                </button>
              )}
            </div>
          </div>
        )}

        {showtimeStep === null && psychicWinners.length > 0 && (
          <div className="psychic-banner" role="status" data-psychic-banner>
            <Sparkles size={16} aria-hidden="true" />
            <span>
              <strong>PSYCHIC CALL:</strong>{' '}
              {psychicWinners
                .map((w) => {
                  const hits: string[] = [];
                  if (w.haterHit) hits.push('Biggest Hater');
                  if (w.polarizingHit) hits.push('Most Polarizing');
                  return `${w.displayName} nailed ${hits.join(' + ')}!`;
                })
                .join(' · ')}
            </span>
          </div>
        )}

        {cooldownNote && (
          <p className="field-hint" role="status" aria-live="polite" data-chirp-cooldown>
            {cooldownNote}
          </p>
        )}
      </section>

      {currentRound >= 2 && seriesStandings.length > 0 && (
        <section
          className="series-standings-strip"
          aria-label="Multi-round series standings"
          data-series-standings
        >
          <div className="series-standings-head">
            <h3>
              <Trophy size={16} aria-hidden="true" />
              <span>Series Standings · Round {currentRound}</span>
            </h3>
            <span className="mono-dim">Night MVP</span>
          </div>
          <div className="series-standings-list">
            {seriesStandings.map((s, idx) => (
              <div
                key={`${s.displayName}-${idx}`}
                className={`series-standing-pill ${idx === 0 ? 'is-mvp' : ''}`}
              >
                <strong>
                  {idx === 0 ? '★ ' : ''}
                  {s.displayName}
                </strong>
                <span className="series-standing-meta">
                  {s.awardsWon} {s.awardsWon === 1 ? 'award' : 'awards'}
                  {s.psychics > 0 ? ` · ${s.psychics} psychic` : ''}
                  {s.hotTakes > 0
                    ? ` · ${s.hotTakes} hot ${s.hotTakes === 1 ? 'take' : 'takes'}`
                    : ''}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Ballot Switcher Bar + Consensus Tier Board */}
      <section className="reveal-board-section" aria-label="Tier board viewer">
        <div className="ballot-switcher-bar">
          <div className="ballot-switcher-tabs" role="tablist" aria-label="Switch board view">
            <button
              ref={(el) => {
                ballotTabRefs.current[0] = el;
              }}
              id={`${idPrefix}-ballot-tab-consensus`}
              type="button"
              role="tab"
              aria-selected={viewMode === 'consensus'}
              tabIndex={viewMode === 'consensus' ? 0 : -1}
              className={`ballot-tab ${viewMode === 'consensus' ? 'is-active' : ''}`}
              onClick={(event) => {
                setViewMode('consensus');
                event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
              }}
              onKeyDown={(event) => handleBallotTabKeyDown(event, 0)}
            >
              <span>Consensus</span>
            </button>
            {activeParticipants.map((p, idx) => {
              const stats = consensus.participantStats.find((s) => s.participantId === p.id);
              const isSelected = viewMode === p.id;
              return (
                <button
                  key={p.id}
                  ref={(el) => {
                    ballotTabRefs.current[idx + 1] = el;
                  }}
                  id={`${idPrefix}-ballot-tab-${p.id}`}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  tabIndex={isSelected ? 0 : -1}
                  className={`ballot-tab ${isSelected ? 'is-active' : ''}`}
                  onClick={(event) => {
                    setViewMode(p.id);
                    event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                  }}
                  onKeyDown={(event) => handleBallotTabKeyDown(event, idx + 1)}
                >
                  <span>
                    {p.displayName}
                    {p.isYou ? ' (You)' : ''}
                  </span>
                  {stats && <span className="ballot-tab-meta">{stats.averageScore.toFixed(1)}</span>}
                </button>
              );
            })}
          </div>

          {((hasAnyImages && !isEditorial) ||
            Boolean(selectedParticipant) ||
            (room.viewer.isHost &&
              onKickParticipant &&
              selectedParticipant &&
              !selectedParticipant.isHost &&
              !selectedParticipant.isYou)) && (
            <div className="board-viewer-controls">
              {selectedParticipant && !selectedParticipant.isYou && (
                <div
                  className="drama-chirp-bar"
                  role="group"
                  aria-label={`Chirp ${selectedParticipant.displayName}'s ballot`}
                >
                  {(['CRIMINAL', 'BASED'] as const).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      className={`btn btn-xs ${REACTION_META[kind].tone}`}
                      disabled={busyReaction !== null}
                      onClick={() => void triggerReaction(kind, null, selectedParticipant.id)}
                      data-player-chirp={`${kind}:${selectedParticipant.id}`}
                    >
                      {kind} @{selectedParticipant.displayName}
                    </button>
                  ))}
                </div>
              )}
              {room.viewer.isHost &&
                onKickParticipant &&
                selectedParticipant &&
                !selectedParticipant.isHost &&
                !selectedParticipant.isYou && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs kick-participant-btn"
                    disabled={kickBusy}
                    aria-label={`Remove ${selectedParticipant.displayName} from room`}
                    title={`Remove ${selectedParticipant.displayName}'s ballot`}
                    onClick={() =>
                      void onKickParticipant(
                        selectedParticipant.id,
                        selectedParticipant.displayName
                      )
                    }
                    data-kick-participant={selectedParticipant.id}
                  >
                    <X size={13} aria-hidden="true" />
                    <span>Remove Ballot</span>
                  </button>
                )}
              {hasAnyImages && !isEditorial && (
                <button
                  type="button"
                  className={`btn btn-secondary btn-xs label-toggle-btn ${
                    labelsVisible ? 'is-active' : ''
                  }`}
                  aria-pressed={labelsVisible}
                  aria-label={labelsVisible ? 'Hide tile labels' : 'Show tile labels'}
                  title={labelsVisible ? 'Hide tile labels' : 'Show tile labels'}
                  onClick={() => setLabelMode(labelsVisible ? 'off' : 'scrim')}
                >
                  Aa
                </button>
              )}
            </div>
          )}
        </div>

        {/* Tier Board */}
        <div
          role="tabpanel"
          aria-labelledby={activeBallotTabId}
          className={`tier-board is-revealed ${boardMode === 'text' ? 'is-text-board' : 'is-visual-board'} ${
            isDenseBoard ? 'is-compact-board' : ''
          }`}
        >
          {room.tiers.map((tier) => {
            if (viewMode === 'consensus') {
              const rowEntries = consensus.tiers[tier.key] ?? [];
              const isEmpty = rowEntries.length === 0;
              const isMaskedByShowtime = !isTierRevealedInShowtime(tier.key);
              return (
                <div
                  key={tier.key}
                  className={`tier-row ${isEmpty && !isMaskedByShowtime ? 'is-empty-row' : ''} ${
                    isMaskedByShowtime ? 'is-showtime-sealed' : ''
                  }`}
                  data-consensus-tier={tier.key}
                >
                  <div
                    className="tier-stamp"
                    style={{ backgroundColor: tier.color, color: tier.textColor }}
                  >
                    <span className="tier-letter">{tier.label}</span>
                    {tier.subtitle && <span className="tier-sub">{tier.subtitle}</span>}
                  </div>
                  <div className="tier-dropzone">
                    {isMaskedByShowtime ? (
                      <span className="showtime-sealed-hint">
                        <Lock size={13} aria-hidden="true" /> Sealed ({rowEntries.length}{' '}
                        {rowEntries.length === 1 ? 'contender' : 'contenders'})
                      </span>
                    ) : isEmpty ? (
                      <span className="tier-empty-hint">-</span>
                    ) : (
                      rowEntries.map((entry) => (
                        <ItemTile
                          key={entry.item.id}
                          item={entry.item}
                          compact={isDenseBoard}
                          boardMode={boardMode}
                          labelMode={labelMode}
                          editorialArt={isEditorial}
                          scoreLabel={entry.mean !== null ? `${entry.mean.toFixed(1)}/5` : null}
                          badge={entry.badge}
                          onClick={() => setInspectItemId(entry.item.id)}
                          ariaLabel={`Inspect votes for ${entry.item.name}, consensus ${tier.label}-Tier (${entry.mean?.toFixed(1)})`}
                        />
                      ))
                    )}
                  </div>
                </div>
              );
            }

            // Individual player ballot view (honors placementOrder if present)
            const playerPlacements = selectedParticipant?.placements ?? {};
            const orderList = (selectedParticipant as { placementOrder?: string[] } | null)
              ?.placementOrder;
            const orderMap = orderList ? new Map(orderList.map((id, i) => [id, i])) : null;
            const rowItems = room.items
              .filter((it) => playerPlacements[it.id] === tier.key)
              .sort((a, b) =>
                orderMap ? (orderMap.get(a.id) ?? 9999) - (orderMap.get(b.id) ?? 9999) : 0
              );
            const isEmpty = rowItems.length === 0;
            return (
              <div
                key={tier.key}
                className={`tier-row ${isEmpty ? 'is-empty-row' : ''}`}
                data-player-tier={tier.key}
              >
                <div
                  className="tier-stamp"
                  style={{ backgroundColor: tier.color, color: tier.textColor }}
                >
                  <span className="tier-letter">{tier.label}</span>
                  {tier.subtitle && <span className="tier-sub">{tier.subtitle}</span>}
                </div>
                <div className="tier-dropzone">
                  {isEmpty ? (
                    <span className="tier-empty-hint">-</span>
                  ) : (
                    rowItems.map((item) => {
                      const itemCons = consensus.itemsById[item.id];
                      const roomTier = itemCons?.consensusTier;
                      const roomTierLabel = roomTier
                        ? (tierByKey.get(roomTier)?.label ?? roomTier)
                        : null;
                      const roomIdx = roomTier ? tierIndexByKey.get(roomTier) : undefined;
                      const playerIdx = tierIndexByKey.get(tier.key);
                      const tierDiff =
                        roomIdx !== undefined && playerIdx !== undefined
                          ? Math.abs(playerIdx - roomIdx)
                          : 0;
                      const diffLabel =
                        roomTier && roomTier !== tier.key && roomTierLabel
                          ? tierDiff >= 2
                            ? `${tier.label}→${roomTierLabel}`
                            : `AVG ${roomTierLabel}`
                          : '✓';
                      return (
                        <ItemTile
                          key={item.id}
                          item={item}
                          compact={isDenseBoard}
                          boardMode={boardMode}
                          labelMode={labelMode}
                          editorialArt={isEditorial}
                          diffLabel={diffLabel}
                          diffKind={tierDiff >= 2 ? 'hot' : tierDiff === 0 ? 'match' : 'neutral'}
                          onClick={() => setInspectItemId(item.id)}
                        />
                      );
                    })
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Tabbed Post-Reveal Panels */}
      <section className="reveal-panels-section" aria-label="Post-reveal breakdown">
        <div className="reveal-panel-tabs" role="tablist" aria-label="Post-reveal breakdown">
          {panelTabs.map((tab, idx) => {
            const isSelected = effectiveActivePanel === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  panelTabRefs.current[idx] = el;
                }}
                id={`${idPrefix}-panel-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={isSelected}
                tabIndex={isSelected ? 0 : -1}
                className={`reveal-panel-tab ${isSelected ? 'is-active' : ''}`}
                data-panel-tab={tab.id}
                onClick={(event) => {
                  setActivePanel(tab.id);
                  event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                }}
                onKeyDown={(event) => handlePanelTabKeyDown(event, idx)}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {socialError && (
          <p className="form-error" role="alert">
            {socialError}
          </p>
        )}

        {effectiveActivePanel === 'verdict' && (
          <div
            role="tabpanel"
            aria-labelledby={`${idPrefix}-panel-tab-verdict`}
            className="reveal-tabpanel superlatives-section"
          >
            {consensus.superlatives.length === 0 ? (
              <p className="empty-copy">No verdict awards available for this board.</p>
            ) : (
              <div className="superlatives-grid">
                {consensus.superlatives.map((award) => {
                  const isSealedEnvelope =
                    showtimeStep !== null && !unveiledAwards.has(award.id);
                  if (isSealedEnvelope) {
                    return (
                      <button
                        key={award.id}
                        type="button"
                        className={`superlative-card superlative-${award.id} is-envelope-sealed`}
                        data-superlative={award.id}
                        onClick={() => {
                          playSound('unveil');
                          setUnveiledAwards((prev) => new Set([...prev, award.id]));
                        }}
                      >
                        <div className="superlative-top">
                          <span className="superlative-tag">{award.tag}</span>
                          <span className="superlative-metric">SEALED</span>
                        </div>
                        <h3 className="superlative-title">{award.title}</h3>
                        <div className="envelope-unveil-cta">
                          <Lock size={15} aria-hidden="true" />
                          <span>Click to unveil winner</span>
                        </div>
                      </button>
                    );
                  }

                  const subjectItem = award.subjectItemId
                    ? (consensus.itemsById[award.subjectItemId]?.item ?? null)
                    : null;

                  return (
                    <article
                      key={award.id}
                      className={`superlative-card superlative-${award.id}`}
                      data-superlative={award.id}
                    >
                      <div className="superlative-top">
                        <span className="superlative-tag">{award.tag}</span>
                        <span className="superlative-metric">{award.metricLabel}</span>
                      </div>
                      <h3 className="superlative-title">{award.title}</h3>
                      <div className="superlative-subject-row">
                        {subjectItem?.imageUrl && (
                          <img
                            src={subjectItem.imageUrl}
                            alt=""
                            width={40}
                            height={40}
                            className={`verdict-item-thumb ${subjectItem.imageFit === 'contain' ? 'is-fit-contain' : ''}`}
                            referrerPolicy="no-referrer"
                          />
                        )}
                        <div className="superlative-subject">{award.subjectName}</div>
                      </div>
                      <p className="superlative-callout">{award.callout}</p>
                      {award.subjectItemId && (
                        <button
                          type="button"
                          className="superlative-inspect-btn"
                          onClick={() => setInspectItemId(award.subjectItemId!)}
                        >
                          Vote Breakdown →
                        </button>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {effectiveActivePanel === 'hostVsChat' && hostVsChat && (
          <div
            role="tabpanel"
            aria-labelledby={`${idPrefix}-panel-tab-hostVsChat`}
            className="reveal-tabpanel panel-card host-vs-chat-panel"
            data-host-vs-chat-panel
          >
            <div className="hvc-stats-bar">
              <div className="hvc-stat-card">
                <span className="hvc-stat-value" data-hvc-compat>
                  {hostVsChat.compatibilityPct}%
                </span>
                <span className="hvc-stat-label">
                  {hostVsChat.hostName} vs. Chat Sync
                </span>
              </div>
              <div className="hvc-stat-card">
                <span className="hvc-stat-value" data-hvc-exact>
                  {hostVsChat.exactMatches}/{hostVsChat.totalCompared}
                </span>
                <span className="hvc-stat-label">Exact Tier Matches</span>
              </div>
              <div className="hvc-stat-card">
                <span className="hvc-stat-value">
                  {hostVsChat.biggestGap === 0
                    ? 'LOCKED'
                    : `${hostVsChat.biggestGap} ${hostVsChat.biggestGap === 1 ? 'TIER' : 'TIERS'}`}
                </span>
                <span className="hvc-stat-label">Biggest Clash Gap</span>
              </div>
            </div>

            <div>
              <h3 className="superlative-title" style={{ marginBottom: '0.5rem' }}>
                <Swords size={15} aria-hidden="true" /> Top Streamer vs. Chat Clashes
              </h3>
              <div className="hvc-clash-grid" data-hvc-clash-grid>
                {hostVsChat.clashes.map((clash) => {
                  const hostCfg = tierByKey.get(clash.hostTier);
                  const chatCfg = tierByKey.get(clash.chatTier);
                  return (
                    <article key={clash.item.id} className="hvc-clash-card">
                      <div className="hvc-clash-head">
                        {clash.item.imageUrl && (
                          <img
                            src={clash.item.imageUrl}
                            alt=""
                            width={34}
                            height={34}
                            className={`matrix-item-thumb ${clash.item.imageFit === 'contain' ? 'is-fit-contain' : ''}`}
                            referrerPolicy="no-referrer"
                          />
                        )}
                        <span>{clash.item.name}</span>
                      </div>
                      <div className="hvc-clash-tiers">
                        <span>
                          {hostVsChat.hostName}:{' '}
                          <span
                            className="mini-tier-pill"
                            style={{
                              backgroundColor: hostCfg?.color ?? '#64748B',
                              color: hostCfg?.textColor ?? '#FFFFFF',
                            }}
                          >
                            {hostCfg?.label ?? clash.hostTier}
                          </span>
                        </span>
                        <span>
                          Chat:{' '}
                          <span
                            className="mini-tier-pill"
                            style={{
                              backgroundColor: chatCfg?.color ?? '#64748B',
                              color: chatCfg?.textColor ?? '#FFFFFF',
                            }}
                          >
                            {chatCfg?.label ?? clash.chatTier}
                          </span>
                        </span>
                      </div>
                      <div className="hvc-clash-tiers">
                        <span>
                          {clash.tierGap === 0
                            ? 'Exact match with chat'
                            : clash.signedDiff > 0
                              ? `${clash.tierGap} ${clash.tierGap === 1 ? 'tier' : 'tiers'} higher than chat`
                              : `${clash.tierGap} ${clash.tierGap === 1 ? 'tier' : 'tiers'} lower than chat`}
                        </span>
                        <button
                          type="button"
                          className="drama-inspect-link"
                          onClick={() => setInspectItemId(clash.item.id)}
                        >
                          Inspect →
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>

            <div className="hvc-rows" aria-label="Side-by-side host vs chat comparison">
              {hostVsChat.rows.map((row) => {
                const hostCfg = tierByKey.get(row.hostTier);
                const chatCfg = tierByKey.get(row.chatTier);
                return (
                  <div key={row.item.id} className="hvc-row">
                    <button
                      type="button"
                      className="matrix-item-btn"
                      onClick={() => setInspectItemId(row.item.id)}
                    >
                      {row.item.imageUrl && (
                        <img
                          src={row.item.imageUrl}
                          alt=""
                          width={28}
                          height={28}
                          className={`matrix-item-thumb ${row.item.imageFit === 'contain' ? 'is-fit-contain' : ''}`}
                          referrerPolicy="no-referrer"
                        />
                      )}
                      <span className="matrix-item-name">{row.item.name}</span>
                    </button>
                    <div className="inspect-vote-right">
                      <span className="mono-dim">Host</span>
                      <span
                        className={`mini-tier-pill ${row.tierGap >= 2 ? 'is-hot-outlier' : ''}`}
                        style={{
                          backgroundColor: hostCfg?.color ?? '#64748B',
                          color: hostCfg?.textColor ?? '#FFFFFF',
                        }}
                      >
                        {hostCfg?.label ?? row.hostTier}
                      </span>
                      <span className="mono-dim">vs. Chat</span>
                      <span
                        className="mini-tier-pill"
                        style={{
                          backgroundColor: chatCfg?.color ?? '#64748B',
                          color: chatCfg?.textColor ?? '#FFFFFF',
                        }}
                      >
                        {chatCfg?.label ?? row.chatTier}
                      </span>
                      <span className="mono-dim">({row.chatMean.toFixed(1)}/5)</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {effectiveActivePanel === 'chirps' && (
          <div
            role="tabpanel"
            aria-labelledby={`${idPrefix}-panel-tab-chirps`}
            className="reveal-tabpanel panel-card reactions-panel"
          >
            <div className="reaction-buttons">
              {REACTION_KINDS.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className={`chirp-btn ${REACTION_META[kind].tone}`}
                  disabled={busyReaction !== null}
                  onClick={() => void triggerReaction(kind)}
                  data-reaction={kind}
                >
                  <span className="chirp-label">{REACTION_META[kind].label}</span>
                  <span className="chirp-count">{room.reactionCounts[kind] ?? 0}</span>
                </button>
              ))}
            </div>

            <div className="reaction-feed" aria-live="polite">
              {room.reactions.length === 0 ? (
                <p className="empty-copy">Drop the first chirp on this consensus board.</p>
              ) : (
                [...room.reactions]
                  .reverse()
                  .slice(0, 12)
                  .map((rx) => {
                    const targetItemObj = rx.targetItemId
                      ? (consensus.itemsById[rx.targetItemId]?.item ??
                          room.items.find((i) => i.id === rx.targetItemId) ??
                          null)
                      : null;
                    const targetPlayerName =
                      rx.targetParticipantName ??
                      (rx.targetParticipantId
                        ? (room.participants.find((p) => p.id === rx.targetParticipantId)
                            ?.displayName ?? null)
                        : null);
                    return (
                      <div key={rx.id} className="reaction-row">
                        <span className={`chirp-tag ${REACTION_META[rx.kind].tone}`}>{rx.kind}</span>
                        <span className="reaction-author">{rx.authorName}</span>
                        {targetPlayerName && (
                          <span className="reaction-target">
                            at <strong>@{targetPlayerName}</strong>
                          </span>
                        )}
                        {targetItemObj && (
                          <span className="reaction-target">
                            on{' '}
                            {targetItemObj.imageUrl && (
                              <img
                                src={targetItemObj.imageUrl}
                                alt=""
                                width={22}
                                height={22}
                                className={`chirp-item-thumb ${targetItemObj.imageFit === 'contain' ? 'is-fit-contain' : ''}`}
                                referrerPolicy="no-referrer"
                              />
                            )}
                            <span>{targetItemObj.name}</span>
                          </span>
                        )}
                      </div>
                    );
                  })
              )}
            </div>
          </div>
        )}

        {effectiveActivePanel === 'poll' && (
          <div
            role="tabpanel"
            aria-labelledby={`${idPrefix}-panel-tab-poll`}
            className="reveal-tabpanel panel-card fanpoll-panel"
          >
            {!room.fanPoll || activeParticipants.length === 0 ? (
              <p className="empty-copy">Fan poll unlocks once ballots are locked in.</p>
            ) : (
              <>
                {isLargeLobby && (
                  <div className="fan-poll-search">
                    <label htmlFor={`${idPrefix}-poll-search`} className="sr-only">
                      Filter fan poll players
                    </label>
                    <input
                      id={`${idPrefix}-poll-search`}
                      type="search"
                      placeholder={`Filter ${activeParticipants.length} players…`}
                      value={pollSearch}
                      onChange={(e) => setPollSearch(e.target.value)}
                    />
                    {!pollSearch.trim() && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        onClick={() => setShowAllPollPlayers((v) => !v)}
                      >
                        {showAllPollPlayers
                          ? 'Show top 10'
                          : `Show all ${activeParticipants.length} players`}
                      </button>
                    )}
                  </div>
                )}
                <div className="fanpoll-groups">
                  {(
                    [
                      {
                        category: 'best' as const,
                        heading: 'Best Overall Ballot',
                        counts: room.fanPoll.best,
                        total: room.fanPoll.totalBestVotes,
                        myPick: room.fanPoll.myVotes.best,
                      },
                      {
                        category: 'unhinged' as const,
                        heading: 'Most Unhinged Ballot',
                        counts: room.fanPoll.unhinged,
                        total: room.fanPoll.totalUnhingedVotes,
                        myPick: room.fanPoll.myVotes.unhinged,
                      },
                    ] as const
                  ).map((poll) => {
                    const q = pollSearch.trim().toLowerCase();
                    let list = q
                      ? activeParticipants.filter((p) => p.displayName.toLowerCase().includes(q))
                      : activeParticipants;
                    if (isLargeLobby) {
                      list = [...list].sort(
                        (a, b) => (poll.counts[b.id] ?? 0) - (poll.counts[a.id] ?? 0)
                      );
                      if (!q && !showAllPollPlayers) {
                        const top = list.slice(0, 10);
                        if (poll.myPick && !top.some((p) => p.id === poll.myPick)) {
                          const myTarget = list.find((p) => p.id === poll.myPick);
                          if (myTarget) top.push(myTarget);
                        }
                        list = top;
                      }
                    }
                    return (
                      <div key={poll.category} className="fanpoll-block">
                        <div className="fanpoll-block-head">
                          <h3>{poll.heading}</h3>
                          <span className="mono-dim">
                            {poll.total} vote{poll.total === 1 ? '' : 's'}
                          </span>
                        </div>
                        <div
                          className={`fanpoll-options ${isLargeLobby ? 'fan-poll-grid' : ''}`}
                        >
                          {list.map((p) => {
                            const count = poll.counts[p.id] ?? 0;
                            const pct = poll.total > 0 ? Math.round((count / poll.total) * 100) : 0;
                            const isVoted = poll.myPick === p.id;
                            return (
                              <button
                                key={p.id}
                                type="button"
                                className={`fanpoll-option ${isVoted ? 'is-voted' : ''}`}
                                disabled={busyVote !== null}
                                onClick={() => void triggerVote(poll.category, p.id)}
                                data-fanpoll={`${poll.category}:${p.id}`}
                              >
                                <span
                                  className="fanpoll-bar"
                                  style={{ width: `${pct}%` }}
                                  aria-hidden="true"
                                />
                                <span className="fanpoll-name">
                                  {p.displayName}
                                  {isVoted ? ' ✓' : ''}
                                </span>
                                <span className="fanpoll-stat">
                                  {count} ({pct}%)
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}

        {effectiveActivePanel === 'matrix' && (
          <div
            role="tabpanel"
            aria-labelledby={`${idPrefix}-panel-tab-matrix`}
            className="reveal-tabpanel panel-card matrix-panel"
          >
            {activeParticipants.length === 0 ? (
              <p className="empty-copy">No ballots to compare yet.</p>
            ) : (
              <>
                {isLargeLobby && (
                  <div className="matrix-filter-bar">
                    <div className="mini-seg" role="group" aria-label="Ballot matrix column filter">
                      <button
                        type="button"
                        aria-pressed={matrixMode === 'outliers'}
                        className={`mini-seg-btn ${matrixMode === 'outliers' ? 'is-active' : ''}`}
                        onClick={() => setMatrixMode('outliers')}
                      >
                        Top 10 Outliers
                      </button>
                      <button
                        type="button"
                        aria-pressed={matrixMode === 'all'}
                        className={`mini-seg-btn ${matrixMode === 'all' ? 'is-active' : ''}`}
                        onClick={() => setMatrixMode('all')}
                      >
                        All {activeParticipants.length}
                      </button>
                    </div>
                    <label htmlFor={`${idPrefix}-matrix-search`} className="sr-only">
                      Filter ballot matrix players
                    </label>
                    <input
                      id={`${idPrefix}-matrix-search`}
                      type="search"
                      placeholder="Find player…"
                      value={matrixSearch}
                      onChange={(e) => setMatrixSearch(e.target.value)}
                    />
                  </div>
                )}
                <div
                  className="matrix-scroll"
                  role="region"
                  tabIndex={0}
                  aria-label="Scrollable ballot comparison table"
                >
                  <table className="matrix-table">
                    <thead>
                      <tr>
                        <th scope="col" className="matrix-sticky-col">
                          Item
                        </th>
                        <th scope="col">Consensus</th>
                        <th scope="col">Avg (/5)</th>
                        <th scope="col">Split</th>
                        {matrixParticipants.map((p) => (
                          <th key={p.id} scope="col">
                            <span>{p.displayName}</span>
                            {room.viewer.isHost && onKickParticipant && !p.isHost && !p.isYou && (
                              <button
                                type="button"
                                className="kick-participant-btn"
                                disabled={kickBusy}
                                aria-label={`Remove ${p.displayName} from room`}
                                title={`Remove ${p.displayName}'s ballot`}
                                onClick={() => void onKickParticipant(p.id, p.displayName)}
                              >
                                <X size={12} aria-hidden="true" />
                              </button>
                            )}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {Object.values(consensus.itemsById)
                        .filter((e) => e.voteCount > 0)
                        .sort((a, b) => b.stdDev - a.stdDev || (b.mean ?? 0) - (a.mean ?? 0))
                        .map((entry) => {
                          const consCfg = entry.consensusTier
                            ? tierByKey.get(entry.consensusTier)
                            : null;
                          return (
                            <tr key={entry.item.id}>
                              <th scope="row" className="matrix-sticky-col">
                                <button
                                  type="button"
                                  className="matrix-item-btn"
                                  onClick={() => setInspectItemId(entry.item.id)}
                                >
                                  {entry.item.imageUrl && (
                                    <img
                                      src={entry.item.imageUrl}
                                      alt=""
                                      width={30}
                                      height={30}
                                      className={`matrix-item-thumb ${entry.item.imageFit === 'contain' ? 'is-fit-contain' : ''}`}
                                      referrerPolicy="no-referrer"
                                    />
                                  )}
                                  <span className="matrix-item-name">{entry.item.name}</span>
                                </button>
                              </th>
                              <td>
                                {consCfg && (
                                  <span
                                    className="mini-tier-pill"
                                    style={{ backgroundColor: consCfg.color, color: consCfg.textColor }}
                                  >
                                    {consCfg.label}
                                  </span>
                                )}
                              </td>
                              <td className="mono-cell">{entry.mean?.toFixed(1) ?? '-'}</td>
                              <td className="mono-cell">
                                {entry.spread === 0
                                  ? 'Locked'
                                  : `${entry.spread} ${entry.spread === 1 ? 'tier' : 'tiers'}`}
                              </td>
                              {matrixParticipants.map((p) => {
                                const votedVal = p.placements?.[entry.item.id];
                                if (votedVal === PASS_TIER_KEY) {
                                  return (
                                    <td key={p.id}>
                                      <span
                                        className="mini-tier-pill"
                                        style={{
                                          backgroundColor: '#24242c',
                                          color: '#9e9eaa',
                                        }}
                                        title="Passed / Never Tried"
                                      >
                                        PASS
                                      </span>
                                    </td>
                                  );
                                }
                                const cfg = votedVal ? tierByKey.get(votedVal) : null;
                                const isHot =
                                  Boolean(votedVal) &&
                                  entry.mean !== null &&
                                  Math.abs(tierWeights[votedVal!] - entry.mean) >= 1.8;
                                return (
                                  <td key={p.id}>
                                    {cfg ? (
                                      <span
                                        className={`mini-tier-pill ${isHot ? 'is-hot-outlier' : ''}`}
                                        style={{ backgroundColor: cfg.color, color: cfg.textColor }}
                                      >
                                        {cfg.label}
                                      </span>
                                    ) : (
                                      <span className="mono-dim">-</span>
                                    )}
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}
      </section>

      {/* Item Vote Breakdown Native Dialog */}
      <dialog
        ref={inspectDialogRef}
        className="native-dialog inspect-dialog"
        aria-labelledby="inspect-dialog-title"
        {...({ closedby: 'any' } as Record<string, string>)}
      >
        {inspectedItem && (
          <>
            <div className="dialog-header">
              <div className="inspect-header-lead">
                {inspectedItem.item.imageUrl && (
                  <img
                    src={inspectedItem.item.imageUrl}
                    alt=""
                    width={48}
                    height={48}
                    className={`inspect-thumb ${inspectedItem.item.imageFit === 'contain' ? 'is-fit-contain' : ''}`}
                    referrerPolicy="no-referrer"
                  />
                )}
                <div className="dialog-title-wrap">
                  <span className="dialog-eyebrow">
                    ITEM VOTE BREAKDOWN · {inspectedItem.voteCount}{' '}
                    {inspectedItem.voteCount === 1 ? 'VOTE' : 'VOTES'}
                  </span>
                  <h2 id="inspect-dialog-title">
                    {inspectedItem.item.name.trim() || 'Image Contender'}
                  </h2>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={() => setInspectItemId(null)}
                aria-label="Close item breakdown"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="dialog-body">
              <div className="inspect-summary-bar">
                <div>
                  <span className="mono-dim">CONSENSUS</span>
                  <strong>
                    {inspectedItem.consensusTier
                      ? `${tierByKey.get(inspectedItem.consensusTier)?.label ?? inspectedItem.consensusTier}-Tier`
                      : 'Unranked'}{' '}
                    ({inspectedItem.mean !== null ? `${inspectedItem.mean.toFixed(1)}/5` : '-'})
                  </strong>
                </div>
                <div>
                  <span className="mono-dim">HEAT CHECK</span>
                  <strong>
                    {inspectedItem.badge === 'WARZONE'
                      ? `War Zone (${inspectedItem.spread}-tier split)`
                      : inspectedItem.badge === 'UNANIMOUS'
                        ? 'Unanimous Lock'
                        : inspectedItem.badge === 'SPLIT'
                          ? `Split (${inspectedItem.spread}-tier gap)`
                          : 'Locked In'}
                  </strong>
                </div>
                <div>
                  <span className="mono-dim">SPREAD</span>
                  <strong>
                    {inspectedItem.spread === 0
                      ? '0 tiers'
                      : `${inspectedItem.spread} ${inspectedItem.spread === 1 ? 'tier' : 'tiers'} apart`}
                  </strong>
                </div>
              </div>

              <div
                className="inspect-histogram"
                style={
                  room.tiers.length !== 6
                    ? { gridTemplateColumns: `repeat(${room.tiers.length}, minmax(0, 1fr))` }
                    : undefined
                }
              >
                {room.tiers.map((cfg) => {
                  const count = inspectedItem.histogram[cfg.key] ?? 0;
                  const pct =
                    inspectedItem.voteCount > 0
                      ? Math.round((count / inspectedItem.voteCount) * 100)
                      : 0;
                  return (
                    <div key={cfg.key} className="hist-col">
                      <span className="hist-count">{count}</span>
                      <div className="hist-track">
                        <div
                          className="hist-bar"
                          style={{
                            height: `${pct}%`,
                            backgroundColor: cfg.color,
                          }}
                        />
                      </div>
                      <span className="hist-label">{cfg.label}</span>
                    </div>
                  );
                })}
              </div>

              {(inspectedItem.passCount ?? 0) > 0 && (
                <p className="pass-count-note" data-pass-count-note>
                  {inspectedItem.passCount}{' '}
                  {inspectedItem.passCount === 1
                    ? 'player passed / never tried'
                    : 'players passed / never tried'}{' '}
                  (excluded from consensus average)
                </p>
              )}

              <div className="inspect-votes-list">
                {inspectedItem.votes.map((v) => {
                  const cfg = tierByKey.get(v.tier);
                  const isTargeted = inspectTargetParticipantId === v.participantId;
                  return (
                    <div key={v.participantId} className="inspect-vote-row">
                      <button
                        type="button"
                        className={`text-link-btn inspect-voter ${isTargeted ? 'is-active' : ''}`}
                        aria-pressed={isTargeted}
                        onClick={() =>
                          setInspectTargetParticipantId((prev) =>
                            prev === v.participantId ? null : v.participantId
                          )
                        }
                        title={`Target ${v.displayName} when chirping`}
                      >
                        {isTargeted ? `@${v.displayName} ✓` : v.displayName}
                      </button>
                      <div className="inspect-vote-right">
                        <span className="mono-dim">
                          {Math.abs(v.deltaFromMean) < 0.05
                            ? 'Right on avg'
                            : v.deltaFromMean > 0
                              ? `+${v.deltaFromMean.toFixed(1)} vs avg`
                              : `${v.deltaFromMean.toFixed(1)} vs avg`}
                        </span>
                        <span
                          className="mini-tier-pill"
                          style={{
                            backgroundColor: cfg?.color ?? '#64748B',
                            color: cfg?.textColor ?? '#FFF',
                          }}
                        >
                          {cfg?.label ?? v.tier}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="inspect-chirp-bar">
                <span className="mono-dim">
                  {inspectTargetParticipantId
                    ? `CHIRP @${
                        inspectedItem.votes.find(
                          (v) => v.participantId === inspectTargetParticipantId
                        )?.displayName ?? 'PLAYER'
                      }:`
                    : 'CHIRP THIS PICK:'}
                </span>
                <div className="inspect-chirp-btns">
                  {REACTION_KINDS.map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      className={`btn btn-xs ${REACTION_META[kind].tone}`}
                      disabled={busyReaction !== null}
                      onClick={() =>
                        void triggerReaction(
                          kind,
                          inspectedItem.item.id,
                          inspectTargetParticipantId,
                          true
                        )
                      }
                    >
                      {kind}
                    </button>
                  ))}
                </div>
                {inspectChirpSent && (
                  <span className="reveal-chirp-sent" role="status" aria-live="polite">
                    <Check size={12} aria-hidden="true" />
                    <span>{inspectChirpSent}</span>
                  </span>
                )}
                {cooldownNote && (
                  <span className="field-hint" role="status" aria-live="polite">
                    {cooldownNote}
                  </span>
                )}
              </div>
            </div>
          </>
        )}
      </dialog>

      {/* Next Round / Rematch Picker Dialog */}
      <dialog
        ref={nextRoundDialogRef}
        className="native-dialog confirm-dialog"
        aria-labelledby="next-round-dialog-title"
        {...({ closedby: 'any' } as Record<string, string>)}
      >
        <div className="dialog-header">
          <div className="dialog-title-wrap">
            <span className="dialog-eyebrow">
              ROUND {nextRoundNum} · KEEP THE SQUAD TOGETHER
            </span>
            <h2 id="next-round-dialog-title">Launch Next Round</h2>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={() => setNextRoundOpen(false)}
            aria-label="Close next round dialog"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="dialog-body">
          <p className="confirm-copy">
            Everyone watching this room gets a live <strong>Jump In</strong> banner for Round{' '}
            {nextRoundNum} automatically.
          </p>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={nextRoundQuickBrawl}
              onChange={(e) => setNextRoundQuickBrawl(e.target.checked)}
              data-next-round-quick-brawl
            />
            <span>
              <strong>Quick Brawl (12 items)</strong> — fast blitz sample for large packs
            </span>
          </label>

          <button
            type="button"
            className="btn btn-primary btn-full"
            disabled={rematchBusy}
            data-next-round-random
            onClick={() => {
              const pick = pickRandomPack(STARTER_PACKS, room.packId);
              setNextRoundOpen(false);
              onRematch(
                pick
                  ? { packId: pick.id, ...(nextRoundQuickBrawl ? { quickBrawl: true } : {}) }
                  : nextRoundQuickBrawl
                    ? { quickBrawl: true }
                    : undefined
              );
            }}
          >
            <Shuffle size={15} aria-hidden="true" />
            <span>{rematchBusy ? 'Launching…' : 'Random New Pack'}</span>
          </button>

          <div className="field">
            <label htmlFor={`${idPrefix}-next-pack-select`}>Or pick a starter pack</label>
            <div className="inline-url-row">
              <select
                id={`${idPrefix}-next-pack-select`}
                value={selectedNextPackId}
                onChange={(e) => setSelectedNextPackId(e.target.value)}
              >
                {packsByCategory.map((group) => (
                  <optgroup key={group.category} label={group.category}>
                    {group.packs.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title} ({p.items.length})
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={rematchBusy || !selectedNextPackId}
                data-next-round-pick
                onClick={() => {
                  setNextRoundOpen(false);
                  onRematch({
                    packId: selectedNextPackId,
                    ...(nextRoundQuickBrawl ? { quickBrawl: true } : {}),
                  });
                }}
              >
                Launch
              </button>
            </div>
          </div>

          <button
            type="button"
            className="btn btn-ghost btn-full"
            disabled={rematchBusy}
            data-next-round-replay
            onClick={() => {
              setNextRoundOpen(false);
              onRematch(nextRoundQuickBrawl && room.packId ? { quickBrawl: true } : undefined);
            }}
          >
            <RotateCcw size={14} aria-hidden="true" />
            <span>Replay Same Board</span>
          </button>
        </div>
      </dialog>
      {/* Non-occlusive Floating Chirp Burst Layer */}
      {bursts.length > 0 && (
        <div className="chirp-burst-layer" aria-hidden="true">
          {bursts.map((b) => (
            <span
              key={b.id}
              className={`chirp-burst-pill ${REACTION_META[b.kind].tone}`}
              style={{ '--burst-x': `${b.offsetPct}%` } as React.CSSProperties}
            >
              {b.label}
            </span>
          ))}
        </div>
      )}

      {/* Report Room Moderation Dialog */}
      {onReportRoom && (
        <dialog
          ref={reportDialogRef}
          className="native-dialog report-dialog"
          aria-labelledby="report-dialog-title"
          {...({ closedby: 'any' } as Record<string, string>)}
        >
          <div className="dialog-header">
            <div className="dialog-title-wrap">
              <span className="dialog-eyebrow">
                <Flag size={13} aria-hidden="true" /> TRUST &amp; SAFETY
              </span>
              <h2 id="report-dialog-title">Report Room</h2>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={() => setReportOpen(false)}
              aria-label="Close report dialog"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>

          <div className="dialog-body">
            {reportResult ? (
              <>
                <p className="confirm-copy" role="status">
                  Thanks — your report has been logged.
                  {reportResult.delisted
                    ? ' This room has been automatically removed from public listings.'
                    : ''}
                </p>
                <div className="confirm-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => setReportOpen(false)}
                  >
                    Done
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="confirm-copy">
                  Flag abusive names, graphic images, or spam in room <strong>#{room.code}</strong>.
                  Rooms flagged multiple times are automatically delisted.
                </p>
                <fieldset className="report-reasons">
                  <legend className="sr-only">Select a reason</legend>
                  {REPORT_REASONS.map((reason) => (
                    <label key={reason} className="checkbox-row">
                      <input
                        type="radio"
                        name="report-reason"
                        value={reason}
                        checked={reportReason === reason}
                        onChange={() => setReportReason(reason)}
                      />
                      <span>{reason}</span>
                    </label>
                  ))}
                </fieldset>
                {reportError && (
                  <p className="form-error" role="alert">
                    {reportError}
                  </p>
                )}
                <div className="confirm-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setReportOpen(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={reportBusy}
                    onClick={() => void handleSubmitReport()}
                    data-submit-report-btn
                  >
                    {reportBusy ? 'Submitting…' : 'Submit Report'}
                  </button>
                </div>
              </>
            )}
          </div>
        </dialog>
      )}
    </div>
  );
}
