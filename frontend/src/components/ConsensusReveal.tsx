import { useMemo, useState } from 'react';
import {
  BarChart3,
  Check,
  Copy,
  Flame,
  MessageSquare,
  RotateCcw,
  Share2,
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

  const inspectDialogRef = useNativeDialog(Boolean(inspectItemId), () => setInspectItemId(null));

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

  return (
    <div className="reveal-container">
      {/* Broadcast Reveal Scoreboard Banner */}
      <section className="reveal-hero">
        <div className="reveal-hero-top">
          <div className="reveal-badges">
            <span className="pill pill-lime">CONSENSUS REVEALED</span>
            <span className="pill pill-mono">CODE #{room.code}</span>
            <span className="pill pill-dark">
              <Users size={13} aria-hidden="true" /> {consensus.activeBallotCount} BALLOTS
            </span>
            <span className="pill pill-dark">
              {consensus.averageAgreementPct}% ROOM AGREEMENT
            </span>
          </div>

          <div className="reveal-hero-actions">
            <button type="button" className="btn btn-primary" onClick={onOpenShare}>
              <Share2 size={16} aria-hidden="true" />
              <span>Share PNG Poster</span>
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => void handleCopyLink()}>
              {copiedLink ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
              <span>{copiedLink ? 'Link Copied' : 'Copy Link'}</span>
            </button>
            <button
              type="button"
              className="btn btn-accent"
              disabled={rematchBusy}
              onClick={onRematch}
            >
              <RotateCcw size={15} aria-hidden="true" />
              <span>{rematchBusy ? 'Cloning…' : 'Rematch'}</span>
            </button>
          </div>
        </div>

        <h1 className="reveal-title">{room.title}</h1>
        {room.description && <p className="reveal-desc">{room.description}</p>}
      </section>

      {/* Broadcast Superlative Callout Awards */}
      {consensus.superlatives.length > 0 && (
        <section className="superlatives-section" aria-label="Room superlative awards">
          <div className="section-head-row">
            <h2 className="section-kicker">
              <Trophy size={16} aria-hidden="true" /> WAR ROOM SUPERLATIVES
            </h2>
            <span className="section-hint">Auto-computed from sealed ballots</span>
          </div>
          <div className="superlatives-grid">
            {consensus.superlatives.map((award) => (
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
                    Inspect Vote Breakdown →
                  </button>
                )}
              </article>
            ))}
          </div>
        </section>
      )}

      {/* Board View Switcher: Consensus vs Individual Ballots */}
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
                  {stats && <span className="switcher-mini">{stats.averageScore.toFixed(1)}</span>}
                </button>
              );
            })}
          </div>
          <span className="section-hint">Click any item to compare every player&apos;s vote</span>
        </div>

        {/* Tier Board */}
        <div className="tier-board is-revealed">
          {room.tiers.map((tier) => {
            if (viewMode === 'consensus') {
              const rowEntries = consensus.tiers[tier.key];
              return (
                <div key={tier.key} className="tier-row" data-consensus-tier={tier.key}>
                  <div
                    className="tier-stamp"
                    style={{ backgroundColor: tier.color, color: tier.textColor }}
                  >
                    <span className="tier-letter">{tier.label}</span>
                    {tier.subtitle && <span className="tier-sub">{tier.subtitle}</span>}
                  </div>
                  <div className="tier-dropzone">
                    {rowEntries.length === 0 ? (
                      <span className="tier-empty-hint">No consensus items</span>
                    ) : (
                      rowEntries.map((entry) => (
                        <ItemTile
                          key={entry.item.id}
                          item={entry.item}
                          scoreLabel={entry.mean !== null ? `${entry.mean.toFixed(2)}` : null}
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

            // Individual player ballot view
            const playerPlacements = selectedParticipant?.placements ?? {};
            const rowItems = room.items.filter((it) => playerPlacements[it.id] === tier.key);
            return (
              <div key={tier.key} className="tier-row" data-player-tier={tier.key}>
                <div
                  className="tier-stamp"
                  style={{ backgroundColor: tier.color, color: tier.textColor }}
                >
                  <span className="tier-letter">{tier.label}</span>
                  {tier.subtitle && <span className="tier-sub">{tier.subtitle}</span>}
                </div>
                <div className="tier-dropzone">
                  {rowItems.length === 0 ? (
                    <span className="tier-empty-hint">None placed in {tier.label}</span>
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
                          ? `AVG: ${roomTierLabel}`
                          : 'MATCH';
                      return (
                        <ItemTile
                          key={item.id}
                          item={item}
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
              <MessageSquare size={16} aria-hidden="true" /> LIVE CHIRPS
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
                <Flame size={16} aria-hidden="true" /> FAN POLL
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
            <h2>BALLOT COMPARISON MATRIX</h2>
            <span className="mono-dim">Sorted by highest disagreement first</span>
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
                  <th scope="col">Item</th>
                  <th scope="col">Consensus</th>
                  <th scope="col">Avg</th>
                  <th scope="col">Std Dev</th>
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
                        <td>
                          <button
                            type="button"
                            className="matrix-item-btn"
                            onClick={() => setInspectItemId(entry.item.id)}
                          >
                            {entry.item.name}
                          </button>
                        </td>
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
                        <td className="mono-cell">{entry.mean?.toFixed(2) ?? '—'}</td>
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
                                <span className="mono-dim">—</span>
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
              <div className="dialog-title-wrap">
                <span className="dialog-eyebrow">
                  ITEM VOTE BREAKDOWN • {inspectedItem.voteCount} VOTES
                </span>
                <h1 id="inspect-dialog-title">{inspectedItem.item.name}</h1>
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
                    {(inspectedItem.consensusTier
                      ? tierByKey.get(inspectedItem.consensusTier)?.label ?? inspectedItem.consensusTier
                      : '—')}
                    -Tier ({inspectedItem.mean?.toFixed(2) ?? '—'})
                  </strong>
                </div>
                <div>
                  <span className="mono-dim">STD DEV</span>
                  <strong>σ {inspectedItem.stdDev.toFixed(2)}</strong>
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
                            ? `+${v.deltaFromMean.toFixed(2)}`
                            : v.deltaFromMean.toFixed(2)}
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
