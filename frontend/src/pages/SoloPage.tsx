import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { Flame, Shuffle, Swords, X } from 'lucide-react';
import '../styles/board.css';
import '../styles/reveal.css';
import { getStarterPack, STARTER_PACKS } from '../../../shared/packs';
import { getDailySpotlight, SUGGESTION_CATEGORIES } from '../../../shared/suggestions';
import {
  DEFAULT_TIER_CONFIGS,
  PASS_TIER_KEY,
  TIER_WEIGHTS,
  type BallotPlacements,
  type SoloCrowdComparison,
  type SoloItemDiff,
  type TierItem,
  type TierKey,
} from '../../../shared/types';
import { ItemTile } from '../components/ItemTile';
import { QuickHostModal } from '../components/QuickHostModal';
import { ShareModal } from '../components/ShareModal';
import { TierBoardRanking } from '../components/TierBoardRanking';
import { api } from '../lib/api';
import { useAuth } from '../lib/authContext';
import { getCachedWikiImages, saveCachedWikiImages } from '../lib/draftStore';
import { isEditorialPack, pickRandomPack } from '../lib/packHints';
import { buildCustomSoloPosterInput } from '../lib/posterCanvas';
import { decodeSoloChallenge, encodeSoloChallenge } from '../lib/share';
import { useNativeDialog } from '../lib/useNativeDialog';
import { useTileLabelMode } from '../lib/useTileLabelMode';

const TIER_BY_KEY = new Map(DEFAULT_TIER_CONFIGS.map((t) => [t.key, t]));

function formatTierDelta(playerTier: TierKey | null, crowdTier: TierKey): string {
  if (!playerTier) return 'Unranked';
  const diff = TIER_WEIGHTS[playerTier] - TIER_WEIGHTS[crowdTier];
  if (diff === 0) return 'Exact match with crowd';
  const abs = Math.abs(diff);
  const word = abs === 1 ? 'tier' : 'tiers';
  return diff > 0 ? `${abs} ${word} higher than crowd` : `${abs} ${word} lower than crowd`;
}

export function SoloPage() {
  const { packId } = useParams<{ packId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();

  const pack = useMemo(
    () => (packId ? getStarterPack(packId) : undefined) ?? getDailySpotlight().pack,
    [packId]
  );

  const packsByCategory = useMemo(
    () =>
      SUGGESTION_CATEGORIES.map((cat) => ({
        category: cat,
        packs: STARTER_PACKS.filter((p) => p.category === cat),
      })).filter((g) => g.packs.length > 0),
    []
  );

  const validItemIds = useMemo(() => pack.items.map((it) => it.id), [pack.items]);
  const incomingChallenge = useMemo(
    () => decodeSoloChallenge(location.search, validItemIds),
    [location.search, validItemIds]
  );

  const draftStorageKey = `tb_solo_draft_${pack.id}`;
  const [shuffleSeed, setShuffleSeed] = useState<string>(() => `${pack.id}-${Date.now()}`);
  const [placements, setPlacements] = useState<BallotPlacements>({});
  const [placementOrder, setPlacementOrder] = useState<string[]>([]);
  const [imageMap, setImageMap] = useState<Record<string, string>>({});
  const [comparison, setComparison] = useState<SoloCrowdComparison | null>(null);
  const [viewMode, setViewMode] = useState<'player' | 'crowd'>('player');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [quickHostOpen, setQuickHostOpen] = useState(false);
  const [inspectedEntry, setInspectedEntry] = useState<SoloItemDiff | null>(null);
  const playerTabRef = useRef<HTMLButtonElement | null>(null);
  const crowdTabRef = useRef<HTMLButtonElement | null>(null);
  const { labelMode, setLabelMode } = useTileLabelMode();

  const inspectDialogRef = useNativeDialog(Boolean(inspectedEntry), () => setInspectedEntry(null));

  useEffect(() => {
    const prevTitle = document.title;
    document.title = `${pack.title} — Solo Tier List | Tier Brawl`;
    return () => {
      document.title = prevTitle;
    };
  }, [pack.title]);

  // Reset on pack switch, restore localStorage draft if present, & hydrate thumbnails
  useEffect(() => {
    setShuffleSeed(`${pack.id}-${Math.floor(Math.random() * 1e9)}`);

    let restoredPlacements: BallotPlacements = {};
    let restoredOrder: string[] = [];
    // When opening a fresh 1v1 challenge link, start blind without restoring old local draft
    if (!incomingChallenge) {
      try {
        const raw = window.localStorage.getItem(draftStorageKey);
        if (raw) {
          const parsed = JSON.parse(raw) as { placements?: BallotPlacements; order?: string[] };
          if (parsed.placements && typeof parsed.placements === 'object') {
            restoredPlacements = parsed.placements;
          }
          if (Array.isArray(parsed.order)) {
            restoredOrder = parsed.order;
          }
        }
      } catch {
        // Ignore storage errors
      }
    }
    setPlacements(restoredPlacements);
    setPlacementOrder(restoredOrder);
    setComparison(null);
    setError(null);
    setViewMode('player');
    setShareOpen(false);
    setQuickHostOpen(false);
    setInspectedEntry(null);

    const initialMap: Record<string, string> = {};
    const namesToLookup: string[] = [];
    const cachedByName = getCachedWikiImages(pack.items.map((it) => it.name));
    for (const it of pack.items) {
      if (it.imageUrl) {
        initialMap[it.id] = it.imageUrl;
      } else if (cachedByName[it.name]) {
        initialMap[it.id] = cachedByName[it.name]!;
      } else {
        namesToLookup.push(it.name);
      }
    }
    setImageMap(initialMap);

    if (namesToLookup.length === 0) return;

    let cancelled = false;
    void api
      .resolveImages(namesToLookup)
      .then((res) => {
        if (cancelled) return;
        saveCachedWikiImages(res.images);
        setImageMap((prev) => {
          const next = { ...prev };
          for (const it of pack.items) {
            const url = res.images[it.name];
            if (url) next[it.id] = url;
          }
          return next;
        });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [draftStorageKey, incomingChallenge, pack]);

  // Persist solo draft cleanly on change so accidental reloads never lose progress
  useEffect(() => {
    if (incomingChallenge) return;
    try {
      if (Object.keys(placements).length === 0) {
        window.localStorage.removeItem(draftStorageKey);
      } else {
        window.localStorage.setItem(
          draftStorageKey,
          JSON.stringify({ placements, order: placementOrder })
        );
      }
    } catch {
      // Ignore quota errors
    }
  }, [draftStorageKey, incomingChallenge, placementOrder, placements]);

  const tierItems: TierItem[] = useMemo(
    () =>
      pack.items.map((seed) => ({
        id: seed.id,
        name: seed.name,
        subtitle: seed.subtitle,
        imageUrl: imageMap[seed.id],
        imageFit: seed.imageFit,
      })),
    [imageMap, pack.items]
  );

  const scoredPlacements = useMemo(() => {
    const out: Record<string, TierKey> = {};
    for (const [id, v] of Object.entries(placements)) {
      if (v !== PASS_TIER_KEY) out[id] = v;
    }
    return out;
  }, [placements]);

  const placedCount = Object.keys(scoredPlacements).length;
  const passedCount = useMemo(
    () => Object.values(placements).filter((v) => v === PASS_TIER_KEY).length,
    [placements]
  );
  const orderIndexMap = useMemo(
    () => new Map(placementOrder.map((id, i) => [id, i])),
    [placementOrder]
  );
  const allPlaced = tierItems.length > 0 && placedCount + passedCount === tierItems.length;
  const hasAnyImages = tierItems.some((it) => Boolean(it.imageUrl));
  const isEditorial =
    isEditorialPack(pack.id) || ('artStyle' in pack && pack.artStyle === 'editorial');
  const labelsVisible = labelMode !== 'off';

  const challengeShareUrl = useMemo(() => {
    if (placedCount === 0) return undefined;
    const rawName = user?.displayName?.trim();
    return encodeSoloChallenge(pack.slug, placements, rawName || undefined);
  }, [pack.slug, placedCount, placements, user?.displayName]);

  const h2hSummary = useMemo(() => {
    if (!comparison || !incomingChallenge) return null;
    const itemById = new Map(pack.items.map((it) => [it.id, it]));
    let overlap = 0;
    let exactMatches = 0;
    let totalGap = 0;
    let biggestClash: {
      itemId: string;
      itemName: string;
      playerTier: TierKey;
      challengerTier: TierKey;
      gap: number;
    } | null = null;

    for (const [itemId, challengerTier] of Object.entries(incomingChallenge.placements)) {
      const playerTier = placements[itemId];
      if (!playerTier || playerTier === PASS_TIER_KEY || challengerTier === PASS_TIER_KEY) continue;
      overlap += 1;
      const gap = Math.abs(TIER_WEIGHTS[playerTier] - TIER_WEIGHTS[challengerTier]);
      totalGap += gap;
      if (gap === 0) exactMatches += 1;
      if (!biggestClash || gap > biggestClash.gap) {
        biggestClash = {
          itemId,
          itemName: itemById.get(itemId)?.name ?? itemId,
          playerTier,
          challengerTier,
          gap,
        };
      }
    }

    if (overlap === 0) return null;
    const matchPct = Math.round((1 - totalGap / (overlap * 5)) * 100);
    return {
      challengerName: incomingChallenge.challengerName || 'Friend',
      overlap,
      exactMatches,
      matchPct,
      biggestClash: biggestClash && biggestClash.gap > 0 ? biggestClash : null,
    };
  }, [comparison, incomingChallenge, pack.items, placements]);

  const cleanPosterInput = useMemo(() => {
    if (placedCount === 0) return null;
    return buildCustomSoloPosterInput({
      title: pack.title,
      tiers: DEFAULT_TIER_CONFIGS,
      items: tierItems,
      placements,
      placementOrder,
      badgeText: 'SOLO TIER LIST',
      subtitle: `${placedCount}/${pack.items.length} Ranked Contenders`,
      codeOrSlug: pack.slug,
      sharePath: `/solo/${pack.slug}`,
      footerRight: `tierbrawl.com/solo/${pack.slug}`,
    });
  }, [pack.items.length, pack.slug, pack.title, placedCount, placementOrder, placements, tierItems]);

  const handleScore = async () => {
    setError(null);
    setSubmitting(true);
    try {
      const voteKey = `tb_solo_voted_${pack.id}`;
      let alreadyVoted = false;
      try {
        alreadyVoted = window.sessionStorage.getItem(voteKey) === '1';
      } catch {
        alreadyVoted = false;
      }

      const res = await api.scoreSoloPack(pack.id, scoredPlacements, !alreadyVoted);
      if (!alreadyVoted) {
        try {
          window.sessionStorage.setItem(voteKey, '1');
        } catch {
          // Ignore storage errors
        }
      }

      // Merge resolved thumbnails into comparison items for crisp poster export
      const hydrated: SoloCrowdComparison = {
        ...res.comparison,
        diffs: res.comparison.diffs.map((d) => ({
          ...d,
          item: { ...d.item, imageUrl: imageMap[d.item.id] ?? d.item.imageUrl },
        })),
        crowdTiers: Object.fromEntries(
          Object.entries(res.comparison.crowdTiers).map(([k, list]) => [
            k,
            list.map((d) => ({
              ...d,
              item: { ...d.item, imageUrl: imageMap[d.item.id] ?? d.item.imageUrl },
            })),
          ])
        ) as SoloCrowdComparison['crowdTiers'],
        playerTiers: Object.fromEntries(
          Object.entries(res.comparison.playerTiers).map(([k, list]) => [
            k,
            list.map((d) => ({
              ...d,
              item: { ...d.item, imageUrl: imageMap[d.item.id] ?? d.item.imageUrl },
            })),
          ])
        ) as SoloCrowdComparison['playerTiers'],
      };
      setComparison(hydrated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to score solo ballot.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleNextRandom = () => {
    const next = pickRandomPack(STARTER_PACKS, pack.id);
    if (next) navigate(`/solo/${next.slug}`);
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const nextMode = viewMode === 'player' ? 'crowd' : 'player';
      setViewMode(nextMode);
      (nextMode === 'player' ? playerTabRef : crowdTabRef).current?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      setViewMode('player');
      playerTabRef.current?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      setViewMode('crowd');
      crowdTabRef.current?.focus();
    }
  };

  const inspectedChallengerTier =
    inspectedEntry && incomingChallenge
      ? incomingChallenge.placements[inspectedEntry.item.id] ?? null
      : null;

  return (
    <div className="container page-pad solo-ranking-page">
      {!comparison && (
        <header className="solo-header-row">
          <div className="solo-title-switcher">
            <h1 className="solo-visible-heading">{pack.title}</h1>
            <label className="sr-only" htmlFor="solo-pack-switcher">
              Switch Pack
            </label>
            <select
              id="solo-pack-switcher"
              className="pack-select-title"
              value=""
              onChange={(e) => {
                if (e.target.value) navigate(`/solo/${e.target.value}`);
              }}
            >
              <option value="" disabled>
                Switch pack…
              </option>
              {packsByCategory.map((group) => (
                <optgroup key={group.category} label={group.category}>
                  {group.packs.map((p) => (
                    <option key={p.id} value={p.id} disabled={p.id === pack.id}>
                      {p.title} ({p.items.length})
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>

          <div className="solo-head-controls">
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={handleNextRandom}
              aria-label="Random pack"
              title="Play a random pack"
            >
              <Shuffle size={15} aria-hidden="true" />
            </button>

            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setQuickHostOpen(true)}
            >
              Host Room
            </button>
          </div>
        </header>
      )}

      {!comparison && incomingChallenge && (
        <div className="solo-challenge-banner" role="note">
          <Swords size={16} aria-hidden="true" />
          <span>
            <strong>Challenging {incomingChallenge.challengerName || 'a friend'}&apos;s ballot</strong>{' '}
            — rank blind to see how you clash!
          </span>
        </div>
      )}

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {!comparison ? (
        <TierBoardRanking
          items={tierItems}
          tiers={DEFAULT_TIER_CONFIGS}
          placements={placements}
          placementOrder={placementOrder}
          shuffleSeed={shuffleSeed}
          onChangePlacements={setPlacements}
          onChangePlacementOrder={setPlacementOrder}
          editorialArt={isEditorial}
          dockCompleteTitle="Ready for the crowd verdict?"
          dockPrimaryAction={
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={submitting || placedCount < 1}
              onClick={() => void handleScore()}
            >
              <span>{submitting ? 'Scoring…' : 'Reveal Crowd Verdict'}</span>
            </button>
          }
          dockSecondaryAction={
            <button
              type="button"
              className="btn btn-on-ink btn-sm"
              disabled={placedCount < 1}
              onClick={() => setShareOpen(true)}
            >
              <span>Export PNG</span>
            </button>
          }
          actionSlot={
            <div className="solo-ranking-actions">
              <button
                type="button"
                className={`btn btn-sm ${allPlaced ? 'btn-primary' : 'btn-secondary'}`}
                disabled={submitting || placedCount < 1}
                onClick={() => void handleScore()}
                data-solo-submit
              >
                <span>{submitting ? 'Scoring…' : 'Reveal Crowd Verdict'}</span>
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={placedCount < 1}
                onClick={() => setShareOpen(true)}
                data-solo-export
              >
                <span>Export PNG</span>
              </button>
            </div>
          }
        />
      ) : (
        <div className="reveal-container">
          <section className="reveal-hero">
            <div className="reveal-hero-grid">
              <div className="reveal-hero-main">
                <p className="reveal-pack-title">{pack.title}</p>
                <h1 className="reveal-title">{comparison.agreementSummary}</h1>
                <p className="reveal-meta-line">
                  <span className="reveal-verdict-label">{comparison.agreementLabel}</span>
                  <span>Contrarian {comparison.contrarianScore}/100</span>
                  <span>{comparison.exactTierMatchPct}% exact match</span>
                  {passedCount > 0 && <span>{passedCount} passed</span>}
                </p>
              </div>

              <div className="reveal-hero-actions solo-reveal-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => setShareOpen(true)}
                >
                  Share PNG
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setQuickHostOpen(true)}
                >
                  Host Room
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setComparison(null)}
                >
                  Edit Picks
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={handleNextRandom}
                >
                  Next Random
                </button>
              </div>
            </div>

            {h2hSummary && (
              <div className="solo-h2h-card" role="region" aria-label="1v1 challenge result">
                <div className="solo-h2h-head">
                  <Swords size={16} aria-hidden="true" />
                  <strong>
                    You vs. {h2hSummary.challengerName}: {h2hSummary.matchPct}% match
                  </strong>
                  <span className="mono-dim">
                    {h2hSummary.exactMatches}/{h2hSummary.overlap} exact
                  </span>
                </div>
                {h2hSummary.biggestClash && (
                  <p className="solo-h2h-clash">
                    Biggest clash: <strong>{h2hSummary.biggestClash.itemName}</strong> — You:{' '}
                    <strong>{h2hSummary.biggestClash.playerTier}-Tier</strong> vs.{' '}
                    {h2hSummary.challengerName}:{' '}
                    <strong>{h2hSummary.biggestClash.challengerTier}-Tier</strong>
                  </p>
                )}
              </div>
            )}

            {comparison.wildestTake &&
              comparison.wildestTake.playerTier !== comparison.wildestTake.crowdTier && (
                <div className="solo-wildest-banner">
                  <Flame size={15} aria-hidden="true" />
                  <span>
                    <strong>Wildest Take:</strong> You put{' '}
                    <strong>{comparison.wildestTake.itemName}</strong> in{' '}
                    <strong>{comparison.wildestTake.playerTier}-Tier</strong> while the crowd
                    averages <strong>{comparison.wildestTake.crowdTier}-Tier</strong> (
                    {comparison.wildestTake.crowdMean.toFixed(1)}/5).
                  </span>
                </div>
              )}
          </section>

          <div className="ballot-switcher-bar">
            <div
              className="arcade-tabs ballot-switcher-tabs"
              role="tablist"
              aria-label="Reveal board view"
              onKeyDown={handleTabKeyDown}
            >
              <button
                ref={playerTabRef}
                type="button"
                role="tab"
                aria-selected={viewMode === 'player'}
                tabIndex={viewMode === 'player' ? 0 : -1}
                className={`arcade-tab ${viewMode === 'player' ? 'is-active' : ''}`}
                onClick={() => setViewMode('player')}
              >
                My Ballot
              </button>
              <button
                ref={crowdTabRef}
                type="button"
                role="tab"
                aria-selected={viewMode === 'crowd'}
                tabIndex={viewMode === 'crowd' ? 0 : -1}
                className={`arcade-tab ${viewMode === 'crowd' ? 'is-active' : ''}`}
                onClick={() => setViewMode('crowd')}
              >
                Crowd Consensus
              </button>
            </div>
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

          <div
            className={`tier-board is-revealed ${
              hasAnyImages ? 'is-visual-board' : 'is-text-board'
            } ${pack.items.length >= 34 ? 'is-compact-board' : ''}`}
          >
            {DEFAULT_TIER_CONFIGS.map((tier) => {
              const entries =
                viewMode === 'player'
                  ? [...comparison.playerTiers[tier.key]].sort(
                      (a, b) =>
                        (orderIndexMap.get(a.item.id) ?? 9999) -
                        (orderIndexMap.get(b.item.id) ?? 9999)
                    )
                  : comparison.crowdTiers[tier.key];
              const isEmpty = entries.length === 0;
              const boardMode = hasAnyImages ? 'visual' : 'text';
              return (
                <div key={tier.key} className={`tier-row ${isEmpty ? 'is-empty-row' : ''}`}>
                  <div
                    className="tier-stamp"
                    style={{ backgroundColor: tier.color, color: tier.textColor }}
                  >
                    <span className="tier-letter">{tier.label}</span>
                    <span className="tier-sub">{tier.subtitle}</span>
                  </div>
                  <div className="tier-dropzone">
                    {isEmpty ? (
                      <span className="tier-empty-hint">-</span>
                    ) : (
                      entries.map((entry) => {
                        const isHot = entry.delta !== null && Math.abs(entry.delta) >= 1.8;
                        const label =
                          viewMode === 'player'
                            ? entry.crowdTier === entry.playerTier
                              ? '✓'
                              : `CRWD ${entry.crowdTier}`
                            : `${entry.crowdMean.toFixed(1)}/5`;
                        return (
                          <ItemTile
                            key={entry.item.id}
                            item={entry.item}
                            compact={pack.items.length >= 34}
                            boardMode={boardMode}
                            labelMode={labelMode}
                            editorialArt={isEditorial}
                            scoreLabel={viewMode === 'crowd' ? label : null}
                            diffLabel={viewMode === 'player' ? label : null}
                            diffKind={
                              viewMode === 'player'
                                ? isHot
                                  ? 'hot'
                                  : entry.crowdTier === entry.playerTier
                                    ? 'match'
                                    : 'neutral'
                                : 'neutral'
                            }
                            onClick={() => setInspectedEntry(entry)}
                          />
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <p className="field-hint solo-inspect-hint">
            Tap any contender tile to see crowd score and vote breakdown.
          </p>
        </div>
      )}

      <dialog
        ref={inspectDialogRef}
        className="native-dialog inspect-dialog"
        aria-labelledby="solo-inspect-title"
        {...({ closedby: 'any' } as Record<string, string>)}
      >
        {inspectedEntry && (
          <>
            <div className="dialog-header">
              <div className="inspect-header-lead">
                {inspectedEntry.item.imageUrl && (
                  <img
                    src={inspectedEntry.item.imageUrl}
                    alt=""
                    width={48}
                    height={48}
                    className={`inspect-thumb ${inspectedEntry.item.imageFit === 'contain' ? 'is-fit-contain' : ''}`}
                    decoding="async"
                  />
                )}
                <div className="dialog-title-wrap">
                  <span className="dialog-eyebrow">{pack.title}</span>
                  <h2 id="solo-inspect-title">{inspectedEntry.item.name}</h2>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={() => setInspectedEntry(null)}
                aria-label="Close crowd breakdown"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="dialog-body">
              <div className="inspect-summary-bar">
                <div>
                  <span className="mono-dim">Crowd Tier</span>
                  <strong
                    className="mini-tier-pill"
                    style={{
                      backgroundColor: TIER_BY_KEY.get(inspectedEntry.crowdTier)?.color,
                      color: TIER_BY_KEY.get(inspectedEntry.crowdTier)?.textColor,
                    }}
                  >
                    {inspectedEntry.crowdTier}
                  </strong>
                </div>
                <div>
                  <span className="mono-dim">Crowd Avg</span>
                  <strong className="mono-metric">
                    {inspectedEntry.crowdMean.toFixed(1)}/5
                  </strong>
                </div>
                <div>
                  <span className="mono-dim">Votes</span>
                  <strong className="mono-metric">
                    {inspectedEntry.crowdVotes.toLocaleString()}
                  </strong>
                </div>
              </div>

              <div className="inspect-votes-list">
                <div className="inspect-vote-row">
                  <span className="inspect-voter">Your Pick</span>
                  <div className="inspect-vote-right">
                    <span className="mono-dim">
                      {formatTierDelta(inspectedEntry.playerTier, inspectedEntry.crowdTier)}
                    </span>
                    {inspectedEntry.playerTier ? (
                      <span
                        className="mini-tier-pill"
                        style={{
                          backgroundColor: TIER_BY_KEY.get(inspectedEntry.playerTier)?.color,
                          color: TIER_BY_KEY.get(inspectedEntry.playerTier)?.textColor,
                        }}
                      >
                        {inspectedEntry.playerTier}
                      </span>
                    ) : (
                      <span className="mono-dim">—</span>
                    )}
                  </div>
                </div>

                {inspectedChallengerTier && incomingChallenge && (
                  <div className="inspect-vote-row">
                    <span className="inspect-voter">
                      {incomingChallenge.challengerName || 'Challenger'}
                    </span>
                    <div className="inspect-vote-right">
                      {inspectedChallengerTier === PASS_TIER_KEY ? (
                        <>
                          <span className="mono-dim">Skipped / never tried</span>
                          <span className="mini-tier-pill">PASS</span>
                        </>
                      ) : (
                        <>
                          <span className="mono-dim">
                            {inspectedEntry.playerTier === inspectedChallengerTier
                              ? 'Same tier'
                              : inspectedEntry.playerTier
                                ? `${Math.abs(
                                    TIER_WEIGHTS[inspectedEntry.playerTier] -
                                      TIER_WEIGHTS[inspectedChallengerTier]
                                  )} tier gap`
                                : '1v1 pick'}
                          </span>
                          <span
                            className="mini-tier-pill"
                            style={{
                              backgroundColor: TIER_BY_KEY.get(inspectedChallengerTier)?.color,
                              color: TIER_BY_KEY.get(inspectedChallengerTier)?.textColor,
                            }}
                          >
                            {inspectedChallengerTier}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </dialog>

      <ShareModal
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        soloComparison={comparison}
        soloCleanPosterInput={cleanPosterInput}
        customPosterInput={comparison ? null : cleanPosterInput}
        personalPlacementOrder={placementOrder}
        shareUrlOverride={challengeShareUrl}
      />

      <QuickHostModal
        open={quickHostOpen}
        pack={pack}
        initialPlacements={placements}
        initialPlacementOrder={placementOrder}
        onClose={() => setQuickHostOpen(false)}
      />
    </div>
  );
}
