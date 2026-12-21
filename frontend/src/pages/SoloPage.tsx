import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Flame, Shuffle } from 'lucide-react';
import { getStarterPack, STARTER_PACKS } from '../../../shared/packs';
import { getDailySpotlight, SUGGESTION_CATEGORIES } from '../../../shared/suggestions';
import {
  DEFAULT_TIER_CONFIGS,
  type BallotPlacements,
  type SoloCrowdComparison,
  type TierItem,
} from '../../../shared/types';
import { AdSlot } from '../components/AdSlot';
import { ItemTile } from '../components/ItemTile';
import { QuickHostModal } from '../components/QuickHostModal';
import { ShareModal } from '../components/ShareModal';
import { TierBoardRanking } from '../components/TierBoardRanking';
import { api } from '../lib/api';
import { getCachedWikiImages, saveCachedWikiImages } from '../lib/draftStore';
import { isEditorialPack, pickRandomPack } from '../lib/packHints';
import { buildCustomSoloPosterInput } from '../lib/posterCanvas';
import { useTileLabelMode } from '../lib/useTileLabelMode';

export function SoloPage() {
  const { packId } = useParams<{ packId: string }>();
  const navigate = useNavigate();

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

  const draftStorageKey = `tb_solo_draft_${pack.id}`;
  const [placements, setPlacements] = useState<BallotPlacements>({});
  const [placementOrder, setPlacementOrder] = useState<string[]>([]);
  const [imageMap, setImageMap] = useState<Record<string, string>>({});
  const [comparison, setComparison] = useState<SoloCrowdComparison | null>(null);
  const [viewMode, setViewMode] = useState<'player' | 'crowd'>('player');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [quickHostOpen, setQuickHostOpen] = useState(false);
  const playerTabRef = useRef<HTMLButtonElement | null>(null);
  const crowdTabRef = useRef<HTMLButtonElement | null>(null);
  const { labelMode, setLabelMode } = useTileLabelMode();

  // Reset on pack switch, restore localStorage draft if present, & hydrate thumbnails
  useEffect(() => {
    let restoredPlacements: BallotPlacements = {};
    let restoredOrder: string[] = [];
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
    setPlacements(restoredPlacements);
    setPlacementOrder(restoredOrder);
    setComparison(null);
    setError(null);
    setViewMode('player');
    setShareOpen(false);
    setQuickHostOpen(false);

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
  }, [draftStorageKey, pack]);

  // Persist solo draft cleanly on change so accidental reloads never lose progress
  useEffect(() => {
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
  }, [draftStorageKey, placementOrder, placements]);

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

  const placedCount = Object.keys(placements).length;
  const allPlaced = tierItems.length > 0 && placedCount === tierItems.length;
  const hasAnyImages = tierItems.some((it) => Boolean(it.imageUrl));
  const isEditorial =
    isEditorialPack(pack.id) || ('artStyle' in pack && pack.artStyle === 'editorial');
  const labelsVisible = labelMode !== 'off';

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

      const res = await api.scoreSoloPack(pack.id, placements, !alreadyVoted);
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

  return (
    <div className="container page-pad solo-ranking-page">
      {!comparison && (
        <header className="solo-header-row">
          <div className="solo-title-switcher">
            <h1 className="sr-only">{pack.title}</h1>
            <label className="sr-only" htmlFor="solo-pack-switcher">
              Switch Pack
            </label>
            <select
              id="solo-pack-switcher"
              className="pack-select-title"
              value={pack.id}
              onChange={(e) => navigate(`/solo/${e.target.value}`)}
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
                <h1 className="reveal-pack-title">{pack.title}</h1>
                <h2 className="reveal-title">{comparison.agreementSummary}</h2>
                <p className="reveal-meta-line">
                  <span className="reveal-verdict-label">{comparison.agreementLabel}</span>
                  <span>Contrarian {comparison.contrarianScore}/100</span>
                  <span>{comparison.exactTierMatchPct}% exact match</span>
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

            {comparison.wildestTake && (
              <div className="solo-wildest-banner">
                <Flame size={15} aria-hidden="true" />
                <span>
                  <strong>Wildest Take:</strong> You put{' '}
                  <strong>{comparison.wildestTake.itemName}</strong> in{' '}
                  <strong>{comparison.wildestTake.playerTier}-Tier</strong> while the crowd averages{' '}
                  <strong>{comparison.wildestTake.crowdTier}-Tier</strong> (
                  {comparison.wildestTake.crowdMean.toFixed(2)}/5).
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
            }`}
          >
            {DEFAULT_TIER_CONFIGS.map((tier) => {
              const entries =
                viewMode === 'player'
                  ? comparison.playerTiers[tier.key]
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
                          />
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="spacer-top">
            <AdSlot variant="leaderboard" placement="solo-result" />
          </div>
        </div>
      )}

      <ShareModal
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        soloComparison={comparison}
        soloCleanPosterInput={cleanPosterInput}
        customPosterInput={comparison ? null : cleanPosterInput}
        personalPlacementOrder={placementOrder}
      />

      <QuickHostModal
        open={quickHostOpen}
        pack={pack}
        onClose={() => setQuickHostOpen(false)}
      />
    </div>
  );
}
