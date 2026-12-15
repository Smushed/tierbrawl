import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BarChart3,
  Check,
  Copy,
  Flame,
  Lock,
  MessageSquare,
  Pencil,
  Play,
  RotateCcw,
  Share2,
  SkipForward,
  Sparkles,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import {
  REACTION_KINDS,
  TIER_KEYS,
  TIER_WEIGHTS,
  type FanPollCategory,
  type ItemConsensus,
  type ReactionKind,
  type RoomPublicResponse,
  type TierKey,
} from '../../../shared/types';
import { copyTextToClipboard } from '../lib/share';
import { useNativeDialog } from '../lib/useNativeDialog';
import { useTileLabelMode } from '../lib/useTileLabelMode';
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
  onRematch: () => void;
  rematchBusy: boolean;
}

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
  onRematch,
  rematchBusy,
}: ConsensusRevealProps) {
  const consensus = room.consensus;
  const [viewMode, setViewMode] = useState<'consensus' | string>('consensus');
  const [inspectItemId, setInspectItemId] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [busyReaction, setBusyReaction] = useState<ReactionKind | null>(null);
  const [busyVote, setBusyVote] = useState<string | null>(null);
  const [socialError, setSocialError] = useState<string | null>(null);
  const { labelMode, setLabelMode } = useTileLabelMode();

  // Optional skippable Showtime Reveal drama mode (F -> S tier countdown + sealed verdict envelopes)
  const SHOWTIME_ORDER: TierKey[] = ['F', 'D', 'C', 'B', 'A', 'S'];
  const [showtimeStep, setShowtimeStep] = useState<number | null>(null); // 0..6 when active, null when off
  const [unveiledAwards, setUnveiledAwards] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (showtimeStep === null || showtimeStep >= SHOWTIME_ORDER.length) return;
    const timer = window.setTimeout(() => {
      setShowtimeStep((prev) => (prev === null ? null : Math.min(SHOWTIME_ORDER.length, prev + 1)));
    }, 1250);
    return () => window.clearTimeout(timer);
  }, [showtimeStep]);

  const startShowtime = () => {
    setViewMode('consensus');
    setUnveiledAwards(new Set());
    setShowtimeStep(0);
  };

  const skipShowtime = () => {
    setShowtimeStep(null);
    setUnveiledAwards(new Set());
  };

  const isTierRevealedInShowtime = (key: TierKey): boolean => {
    if (showtimeStep === null) return true;
    const orderIdx = SHOWTIME_ORDER.indexOf(key);
    return orderIdx < showtimeStep;
  };

  const inspectDialogRef = useNativeDialog(Boolean(inspectItemId), () => setInspectItemId(null));

  const hasAnyImages = useMemo(() => room.items.some((it) => Boolean(it.imageUrl)), [room.items]);
  const boardMode = hasAnyImages ? 'visual' : 'text';
  const isDenseBoard = room.items.length >= 28;

  const tierByKey = useMemo(
    () => new Map(room.tiers.map((t) => [t.key, t])),
    [room.tiers]
  );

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

  const handleCopyLink = async () => {
    const ok = await copyTextToClipboard(`${window.location.origin}/r/${room.code}`);
    if (ok) {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    }
  };

  const triggerReaction = async (
    kind: ReactionKind,
    targetItemId?: string | null,
    targetParticipantId?: string | null
  ) => {
    setSocialError(null);
    setBusyReaction(kind);
    try {
      await onPostReaction({ kind, targetItemId, targetParticipantId });
    } catch (err) {
      setSocialError(err instanceof Error ? err.message : 'Could not post chirp.');
    } finally {
      setBusyReaction(null);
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
    (p) => p.placements && Object.keys(p.placements).length > 0
  );
  const wildestAward =
    consensus.superlatives.find((a) => a.id === 'wildestHotTake') ??
    consensus.superlatives[0] ??
    null;

  return (
    <div className="reveal-container">
      {/* Verdict Banner (Mobile-safe DOM order: Badges -> Title -> Actions) */}
      <section className="reveal-hero">
        <div className="reveal-hero-grid">
          <div className="reveal-hero-main">
            <div className="reveal-badges">
              <span className="pill pill-ink">CONSENSUS REVEALED</span>
              <span className="pill pill-surface">#{room.code}</span>
              <span className="pill pill-surface">
                <Users size={13} aria-hidden="true" /> {consensus.activeBallotCount} BALLOTS
              </span>
              <span className="pill pill-surface">
                {consensus.averageAgreementPct}% AGREEMENT
              </span>
            </div>
            <h1 className="reveal-title">{room.title}</h1>
          </div>

          <div className="reveal-hero-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={onOpenShare}>
              <Share2 size={15} aria-hidden="true" />
              <span>Share PNG Poster</span>
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void handleCopyLink()}>
              {copiedLink ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
              <span>{copiedLink ? 'Copied' : 'Copy Link'}</span>
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={rematchBusy}
              onClick={onRematch}
            >
              <RotateCcw size={14} aria-hidden="true" />
              <span>{rematchBusy ? 'Cloning…' : 'Rematch'}</span>
            </button>
            <Link
              to={`/create?clone=${encodeURIComponent(room.code)}`}
              className="btn btn-ghost btn-sm"
            >
              <Pencil size={13} aria-hidden="true" />
              <span>Edit &amp; Clone</span>
            </Link>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={showtimeStep === null ? startShowtime : skipShowtime}
              data-showtime-btn
            >
              <Sparkles size={14} aria-hidden="true" />
              <span>{showtimeStep === null ? 'Showtime' : 'Exit Showtime'}</span>
            </button>
          </div>
        </div>

        {showtimeStep !== null && (
          <div className="showtime-control-bar" role="status">
            <span className="showtime-status">
              <Sparkles size={15} aria-hidden="true" />
              {showtimeStep < SHOWTIME_ORDER.length
                ? `SHOWTIME REVEAL · NEXT UP: ${SHOWTIME_ORDER[showtimeStep]}-TIER`
                : 'ALL TIERS UNVEILED · CLICK ANY SEALED VERDICT CARD BELOW'}
            </span>
            <div className="showtime-btns">
              {showtimeStep < SHOWTIME_ORDER.length && (
                <button
                  type="button"
                  className="btn btn-primary btn-xs"
                  onClick={() =>
                    setShowtimeStep((prev) =>
                      prev === null ? null : Math.min(SHOWTIME_ORDER.length, prev + 1)
                    )
                  }
                >
                  <Play size={12} aria-hidden="true" />
                  <span>Reveal {SHOWTIME_ORDER[showtimeStep]}-Tier</span>
                </button>
              )}
              <button type="button" className="btn btn-secondary btn-xs" onClick={skipShowtime}>
                <SkipForward size={12} aria-hidden="true" />
                <span>Reveal All</span>
              </button>
            </div>
          </div>
        )}

        {wildestAward && (
          <div className="headline-drama-strip">
            <span className="headline-drama-lead">
              <Flame size={16} aria-hidden="true" />
              <span>
                <strong>{wildestAward.title}:</strong> {wildestAward.subjectName} ·{' '}
                {wildestAward.callout}
              </span>
            </span>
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
        )}
      </section>

      {/* Board View Switcher + Consensus Tier Board FIRST (immediate reveal climax on mobile & desktop!) */}
      <section className="reveal-board-section" aria-label="Tier board viewer">
        <div className="ballot-switcher-bar">
          <div className="ballot-switcher-pills" role="tablist" aria-label="Switch board view">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'consensus'}
              className={`switcher-pill ${viewMode === 'consensus' ? 'is-active' : ''}`}
              onClick={() => setViewMode('consensus')}
            >
              <BarChart3 size={14} aria-hidden="true" />
              <span>Consensus Board</span>
            </button>
            {activeParticipants.map((p) => {
              const stats = consensus.participantStats.find((s) => s.participantId === p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  role="tab"
                  aria-selected={viewMode === p.id}
                  className={`switcher-pill ${viewMode === p.id ? 'is-active' : ''}`}
                  onClick={() => setViewMode(p.id)}
                >
                  <span>
                    {p.displayName}
                    {p.isYou ? ' (You)' : ''}
                  </span>
                  {stats && <span className="switcher-mini">avg {stats.averageScore.toFixed(1)}/5</span>}
                </button>
              );
            })}
          </div>
          <div className="board-viewer-controls">
            {hasAnyImages && (
              <div className="label-mode-toggle" role="group" aria-label="Tile label visibility">
                <span className="label-mode-kicker">Labels</span>
                {(['scrim', 'hover', 'off'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`label-mode-btn ${labelMode === m ? 'is-active' : ''}`}
                    onClick={() => setLabelMode(m)}
                  >
                    {m === 'scrim' ? 'Scrim' : m === 'hover' ? 'Hover' : 'Off'}
                  </button>
                ))}
              </div>
            )}
            <span className="section-hint">Tap any tile for vote breakdown</span>
          </div>
        </div>

        {/* Tier Board */}
        <div className={`tier-board is-revealed ${boardMode === 'text' ? 'is-text-board' : 'is-visual-board'}`}>
          {room.tiers.map((tier) => {
            if (viewMode === 'consensus') {
              const rowEntries = consensus.tiers[tier.key];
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
                          scoreLabel={entry.mean !== null ? `${entry.mean.toFixed(2)}/5` : null}
                          badge={entry.badge}
                          onClick={() => setInspectItemId(entry.item.id)}
                          ariaLabel={`Inspect votes for ${entry.item.name}, consensus ${tier.label}-Tier (${entry.mean?.toFixed(2)})`}
                        />
                      ))
                    )}
                  </div>
                </div>
              );
            }

            // Individual player ballot view (honors placementOrder if present!)
            const playerPlacements = selectedParticipant?.placements ?? {};
            const orderList = (selectedParticipant as { placementOrder?: string[] } | null)?.placementOrder;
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
                      const tierDiff =
                        roomTier !== null && roomTier !== undefined
                          ? Math.abs(TIER_WEIGHTS[tier.key] - TIER_WEIGHTS[roomTier])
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

      {/* Color-Blocked Superlative Verdicts (Horizontal Snap Carousel on Mobile!) */}
      {consensus.superlatives.length > 0 && (
        <section className="superlatives-section" aria-label="Room superlative awards">
          <div className="section-head-row">
            <h2 className="section-kicker">
              <Trophy size={16} aria-hidden="true" /> The Verdict
            </h2>
            <span className="section-hint mobile-only-hint">Swipe →</span>
          </div>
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
                    onClick={() =>
                      setUnveiledAwards((prev) => new Set([...prev, award.id]))
                    }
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
                  <div className="superlative-subject">{award.subjectName}</div>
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
        </section>
      )}

      {/* Live Reaction Chirps & Public Fan Poll Grid */}
      {socialError && (
        <p className="form-error" role="alert">
          {socialError}
        </p>
      )}
      <div className="reveal-social-grid">
        {/* Live Reaction Chirps */}
        <section className="panel-card reactions-panel" aria-label="Live reaction chirps">
          <div className="panel-head">
            <h2>
              <MessageSquare size={16} aria-hidden="true" /> Live Chirps
            </h2>
            <span className="mono-dim">{room.reactions.length} chirps</span>
          </div>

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
                  const targetItem = rx.targetItemId
                    ? room.items.find((i) => i.id === rx.targetItemId)?.name
                    : null;
                  return (
                    <div key={rx.id} className="reaction-row">
                      <span className={`chirp-tag ${REACTION_META[rx.kind].tone}`}>{rx.kind}</span>
                      <span className="reaction-author">{rx.authorName}</span>
                      {targetItem && <span className="reaction-target">on {targetItem}</span>}
                    </div>
                  );
                })
            )}
          </div>
        </section>

        {/* Public Fan Poll */}
        {room.fanPoll && activeParticipants.length > 0 && (
          <section className="panel-card fanpoll-panel" aria-label="Public fan poll">
            <div className="panel-head">
              <h2>
                <Flame size={16} aria-hidden="true" /> Fan Poll
              </h2>
              <span className="mono-dim">1 vote per category</span>
            </div>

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
              ).map((poll) => (
                <div key={poll.category} className="fanpoll-block">
                  <div className="fanpoll-block-head">
                    <h3>{poll.heading}</h3>
                    <span className="mono-dim">{poll.total} vote{poll.total === 1 ? '' : 's'}</span>
                  </div>
                  <div className="fanpoll-options">
                    {activeParticipants.map((p) => {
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
                          <span className="fanpoll-bar" style={{ width: `${pct}%` }} aria-hidden="true" />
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
              ))}
            </div>
          </section>
        )}
      </div>

      {/* Ballot Comparison Matrix */}
      {activeParticipants.length > 0 && (
        <section className="panel-card matrix-panel" aria-label="Ballot comparison matrix">
          <div className="panel-head">
            <h2>Ballot Matrix</h2>
            <span className="mono-dim">
              Most contested first <span className="mobile-only-inline">· Swipe →</span>
            </span>
          </div>
          <div
            className="matrix-scroll"
            role="region"
            tabIndex={0}
            aria-label="Scrollable ballot comparison table"
          >
            <table className="matrix-table">
              <thead>
                <tr>
                  <th scope="col" className="matrix-sticky-col">Item</th>
                  <th scope="col">Consensus</th>
                  <th scope="col">Avg (/5)</th>
                  <th scope="col">Split</th>
                  {activeParticipants.map((p) => (
                    <th key={p.id} scope="col">
                      {p.displayName}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Object.values(consensus.itemsById)
                  .filter((e) => e.voteCount > 0)
                  .sort((a, b) => b.stdDev - a.stdDev || (b.mean ?? 0) - (a.mean ?? 0))
                  .map((entry) => {
                    const consCfg = entry.consensusTier ? tierByKey.get(entry.consensusTier) : null;
                    return (
                      <tr key={entry.item.id}>
                        <th scope="row" className="matrix-sticky-col">
                          <button
                            type="button"
                            className="matrix-item-btn"
                            onClick={() => setInspectItemId(entry.item.id)}
                          >
                            {entry.item.name}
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
                        <td className="mono-cell">{entry.mean?.toFixed(2) ?? '-'}</td>
                        <td className="mono-cell">{entry.stdDev.toFixed(2)}</td>
                        {activeParticipants.map((p) => {
                          const votedTier = p.placements?.[entry.item.id];
                          const cfg = votedTier ? tierByKey.get(votedTier) : null;
                          const isHot =
                            votedTier &&
                            entry.mean !== null &&
                            Math.abs(TIER_WEIGHTS[votedTier] - entry.mean) >= 1.8;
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
        </section>
      )}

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
                    className={`inspect-thumb ${inspectedItem.item.imageFit === 'contain' ? 'is-fit-contain' : ''}`}
                    referrerPolicy="no-referrer"
                  />
                )}
                <div className="dialog-title-wrap">
                  <span className="dialog-eyebrow">
                    ITEM VOTE BREAKDOWN • {inspectedItem.voteCount} VOTES
                  </span>
                  <h1 id="inspect-dialog-title">{inspectedItem.item.name}</h1>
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
                    ({inspectedItem.mean !== null ? `${inspectedItem.mean.toFixed(2)}/5` : '-'})
                  </strong>
                </div>
                <div>
                  <span className="mono-dim">CONTROVERSY</span>
                  <strong>
                    {inspectedItem.badge === 'WARZONE'
                      ? `War Zone (${inspectedItem.stdDev.toFixed(2)})`
                      : inspectedItem.badge === 'UNANIMOUS'
                        ? 'Unanimous'
                        : inspectedItem.badge === 'SPLIT'
                          ? `Split (${inspectedItem.stdDev.toFixed(2)})`
                          : `Steady (${inspectedItem.stdDev.toFixed(2)})`}
                  </strong>
                </div>
                <div>
                  <span className="mono-dim">SPREAD</span>
                  <strong>{inspectedItem.spread} tiers</strong>
                </div>
              </div>

              <div className="inspect-histogram">
                {TIER_KEYS.map((key) => {
                  const cfg = tierByKey.get(key);
                  const count = inspectedItem.histogram[key] ?? 0;
                  const pct =
                    inspectedItem.voteCount > 0
                      ? Math.round((count / inspectedItem.voteCount) * 100)
                      : 0;
                  return (
                    <div key={key} className="hist-col">
                      <span className="hist-count">{count}</span>
                      <div className="hist-track">
                        <div
                          className="hist-bar"
                          style={{
                            height: `${pct}%`,
                            backgroundColor: cfg?.color ?? '#64748B',
                          }}
                        />
                      </div>
                      <span className="hist-label">{cfg?.label ?? key}</span>
                    </div>
                  );
                })}
              </div>

              <div className="inspect-votes-list">
                {inspectedItem.votes.map((v) => {
                  const cfg = tierByKey.get(v.tier);
                  return (
                    <div key={v.participantId} className="inspect-vote-row">
                      <span className="inspect-voter">{v.displayName}</span>
                      <div className="inspect-vote-right">
                        <span className="mono-dim">
                          {v.deltaFromMean > 0
                            ? `+${v.deltaFromMean.toFixed(2)} tiers`
                            : `${v.deltaFromMean.toFixed(2)} tiers`}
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
                <span className="mono-dim">CHIRP THIS PICK:</span>
                <div className="inspect-chirp-btns">
                  {REACTION_KINDS.map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      className={`btn btn-xs ${REACTION_META[kind].tone}`}
                      onClick={() => void triggerReaction(kind, inspectedItem.item.id)}
                    >
                      {kind}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </>
        )}
      </dialog>
    </div>
  );
}
