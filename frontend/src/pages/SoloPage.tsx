import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Crosshair,
  Flame,
  Pencil,
  Share2,
  Shuffle,
  Trophy,
  Users,
} from 'lucide-react';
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
import { ShareModal } from '../components/ShareModal';
import { TierBoardRanking } from '../components/TierBoardRanking';
import { api } from '../lib/api';
import { getCachedWikiImages, saveCachedWikiImages } from '../lib/draftStore';
import { pickRandomPack } from '../lib/packHints';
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

  return (
    <div className="container page-pad solo-ranking-page">
      <div className="page-head-row">
        <div>
          <div className="warroom-badges">
            <span className="pill pill-ink">
              <Crosshair size={12} aria-hidden="true" /> SOLO VS. CROWD
            </span>
            <span className="pill pill-stone">{pack.category}</span>
          </div>
          <h1 className="page-title">{pack.title}</h1>
        </div>

        <div className="solo-head-controls">
          <label className="sr-only" htmlFor="solo-pack-switcher">
            Switch Pack
          </label>
          <select
            id="solo-pack-switcher"
            className="pack-select-compact"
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

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleNextRandom}
            title="Play a random pack"
          >
            <Shuffle size={14} aria-hidden="true" />
            <span>Random</span>
          </button>

          {!comparison && (
            <Link
              to={`/create?pack=${encodeURIComponent(pack.id)}`}
              className="btn btn-ink btn-sm"
            >
              <Users size={14} aria-hidden="true" />
              <span>Host With Friends</span>
            </Link>
          )}
        </div>
      </div>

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
          dockCompleteTitle="Ready for the crowd verdict?"
          dockPrimaryAction={
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={submitting || placedCount < 1}
              onClick={() => void handleScore()}
            >
              <Trophy size={14} aria-hidden="true" />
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
              <Share2 size={14} aria-hidden="true" />
              <span>Export PNG</span>
            </button>
          }
          actionSlot={
            <div className="solo-ranking-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={submitting || placedCount < 1}
                onClick={() => void handleScore()}
                data-solo-submit
              >
                <Trophy size={14} aria-hidden="true" />
                <span>{submitting ? 'Scoring…' : 'Reveal Crowd Verdict'}</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={placedCount < 1}
                onClick={() => setShareOpen(true)}
                data-solo-export
              >
                <Share2 size={14} aria-hidden="true" />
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
                <div className="reveal-badges">
                  <span className="pill pill-ink">{comparison.agreementLabel}</span>
                  <span className="pill pill-signal">
                    CONTRARIAN INDEX: {comparison.contrarianScore}/100
                  </span>
                  <span className="pill pill-surface">
                    {comparison.exactTierMatchPct}% EXACT MATCH
                  </span>
                </div>
                <h2 className="reveal-title">{comparison.agreementSummary}</h2>
              </div>

              <div className="reveal-hero-actions solo-reveal-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => setShareOpen(true)}
                >
                  <Share2 size={15} aria-hidden="true" />
                  <span>Share PNG Poster</span>
                </button>
                <Link
                  to={`/create?pack=${encodeURIComponent(pack.id)}`}
                  className="btn btn-secondary btn-sm"
                >
                  <Users size={14} aria-hidden="true" />
                  <span>Host With Squad</span>
                </Link>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setComparison(null)}
                >
                  <Pencil size={14} aria-hidden="true" />
                  <span>Edit Picks</span>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={handleNextRandom}
                >
                  <Shuffle size={14} aria-hidden="true" />
                  <span>Next Random</span>
                </button>
              </div>
            </div>

            {comparison.wildestTake && (
              <div className="solo-wildest-banner">
                <Flame size={17} aria-hidden="true" />
                <span>
                  <strong>Wildest Take vs. Global Crowd:</strong> You put{' '}
                  <strong>{comparison.wildestTake.itemName}</strong> in{' '}
                  <strong>{comparison.wildestTake.playerTier}-Tier</strong> while the global crowd
                  averages <strong>{comparison.wildestTake.crowdTier}-Tier</strong> (
                  {comparison.wildestTake.crowdMean.toFixed(2)}/5 avg).
                </span>
              </div>
            )}
          </section>

          <div className="ballot-switcher-bar">
            <div className="ballot-switcher-pills" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'player'}
                className={`switcher-pill ${viewMode === 'player' ? 'is-active' : ''}`}
                onClick={() => setViewMode('player')}
              >
                My Ballot (vs. Crowd)
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'crowd'}
                className={`switcher-pill ${viewMode === 'crowd' ? 'is-active' : ''}`}
                onClick={() => setViewMode('crowd')}
              >
                Global Crowd Consensus
              </button>
            </div>
            {tierItems.some((it) => Boolean(it.imageUrl)) && (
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
          </div>

          <div
            className={`tier-board is-revealed ${
              tierItems.some((it) => Boolean(it.imageUrl)) ? 'is-visual-board' : 'is-text-board'
            }`}
          >
            {DEFAULT_TIER_CONFIGS.map((tier) => {
              const entries =
                viewMode === 'player'
                  ? comparison.playerTiers[tier.key]
                  : comparison.crowdTiers[tier.key];
              const isEmpty = entries.length === 0;
              const boardMode = tierItems.some((it) => Boolean(it.imageUrl)) ? 'visual' : 'text';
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
                            compact={pack.items.length >= 28}
                            boardMode={boardMode}
                            labelMode={labelMode}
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
    </div>
  );
}
