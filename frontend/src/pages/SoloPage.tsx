import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowRight,
  Crosshair,
  Flame,
  Lock,
  RotateCcw,
  Share2,
  Trophy,
} from 'lucide-react';
import { getStarterPack, STARTER_PACKS } from '../../../shared/packs';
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

export function SoloPage() {
  const { packId = 'fast-food-chains' } = useParams<{ packId: string }>();
  const navigate = useNavigate();

  const pack = useMemo(
    () => getStarterPack(packId) ?? STARTER_PACKS[0]!,
    [packId]
  );

  const [placements, setPlacements] = useState<BallotPlacements>({});
  const [imageMap, setImageMap] = useState<Record<string, string>>({});
  const [comparison, setComparison] = useState<SoloCrowdComparison | null>(null);
  const [viewMode, setViewMode] = useState<'player' | 'crowd'>('player');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);

  // Reset on pack switch & hydrate Wikimedia thumbnails
  useEffect(() => {
    setPlacements({});
    setComparison(null);
    setError(null);
    setViewMode('player');

    let cancelled = false;
    void api
      .resolveImages(pack.items.map((it) => it.name))
      .then((res) => {
        if (cancelled) return;
        const map: Record<string, string> = {};
        for (const it of pack.items) {
          const url = res.images[it.name];
          if (url) map[it.id] = url;
        }
        setImageMap(map);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [pack]);

  const tierItems: TierItem[] = useMemo(
    () =>
      pack.items.map((seed) => ({
        id: seed.id,
        name: seed.name,
        subtitle: seed.subtitle,
        imageUrl: imageMap[seed.id],
      })),
    [imageMap, pack.items]
  );

  const handleScore = async () => {
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.scoreSoloPack(pack.id, placements);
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

  const placedCount = Object.keys(placements).length;

  return (
    <div className="container page-pad">
      <div className="page-head-row">
        <div>
          <div className="warroom-badges">
            <span className="pill pill-lime">
              <Crosshair size={12} aria-hidden="true" /> SOLO VS. GLOBAL CROWD
            </span>
            <span className="pill pill-dark">{pack.category}</span>
          </div>
          <h1 className="page-title">{pack.title}</h1>
          <p className="page-sub">{pack.tagline}</p>
        </div>

        <div className="solo-head-controls">
          <label className="sr-only" htmlFor="solo-pack-switcher">
            Switch Starter Pack
          </label>
          <select
            id="solo-pack-switcher"
            className="pack-select-compact"
            value={pack.id}
            onChange={(e) => navigate(`/solo/${e.target.value}`)}
          >
            {STARTER_PACKS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>

          <Link
            to={`/create?pack=${encodeURIComponent(pack.id)}`}
            className="btn btn-secondary btn-sm"
          >
            <Lock size={14} aria-hidden="true" />
            <span>Host Live With Friends</span>
          </Link>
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
          onChangePlacements={setPlacements}
          actionSlot={
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={submitting || placedCount < 1}
              onClick={() => void handleScore()}
              data-solo-submit
            >
              <Trophy size={14} aria-hidden="true" />
              <span>
                {submitting
                  ? 'Scoring vs. Crowd…'
                  : `Reveal Crowd Verdict (${placedCount}/${pack.items.length})`}
              </span>
            </button>
          }
        />
      ) : (
        <div className="reveal-container">
          <section className="reveal-hero">
            <div className="reveal-hero-top">
              <div className="reveal-badges">
                <span className="pill pill-lime">{comparison.agreementLabel}</span>
                <span className="pill pill-crimson">
                  CONTRARIAN INDEX: {comparison.contrarianScore}/100
                </span>
                <span className="pill pill-dark">
                  {comparison.exactTierMatchPct}% EXACT CROWD MATCH
                </span>
              </div>
              <div className="reveal-hero-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setShareOpen(true)}
                >
                  <Share2 size={16} aria-hidden="true" />
                  <span>Share PNG Poster</span>
                </button>
                <Link
                  to={`/create?pack=${encodeURIComponent(pack.id)}`}
                  className="btn btn-accent"
                >
                  <span>Run With Group Chat</span>
                  <ArrowRight size={15} aria-hidden="true" />
                </Link>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    setComparison(null);
                    setPlacements({});
                  }}
                >
                  <RotateCcw size={15} aria-hidden="true" />
                  <span>Re-Rank</span>
                </button>
              </div>
            </div>

            <h2 className="reveal-title">{comparison.agreementSummary}</h2>

            {comparison.wildestTake && (
              <div className="solo-wildest-banner">
                <Flame size={17} aria-hidden="true" />
                <span>
                  <strong>Wildest Take vs. Global Crowd:</strong> You put{' '}
                  <strong>{comparison.wildestTake.itemName}</strong> in{' '}
                  <strong>{comparison.wildestTake.playerTier}-Tier</strong> while the global crowd
                  averages <strong>{comparison.wildestTake.crowdTier}-Tier</strong> (
                  {comparison.wildestTake.crowdMean.toFixed(2)}).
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
          </div>

          <div className="tier-board is-revealed">
            {DEFAULT_TIER_CONFIGS.map((tier) => {
              const entries =
                viewMode === 'player'
                  ? comparison.playerTiers[tier.key]
                  : comparison.crowdTiers[tier.key];
              return (
                <div key={tier.key} className="tier-row">
                  <div
                    className="tier-stamp"
                    style={{ backgroundColor: tier.color, color: tier.textColor }}
                  >
                    <span className="tier-letter">{tier.label}</span>
                    <span className="tier-sub">{tier.subtitle}</span>
                  </div>
                  <div className="tier-dropzone">
                    {entries.length === 0 ? (
                      <span className="tier-empty-hint">Empty</span>
                    ) : (
                      entries.map((entry) => {
                        const isHot = entry.delta !== null && Math.abs(entry.delta) >= 1.8;
                        const label =
                          viewMode === 'player'
                            ? entry.crowdTier === entry.playerTier
                              ? 'MATCH'
                              : `CROWD: ${entry.crowdTier}`
                            : `${entry.crowdMean.toFixed(2)}`;
                        return (
                          <ItemTile
                            key={entry.item.id}
                            item={entry.item}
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

          <ShareModal
            open={shareOpen}
            onClose={() => setShareOpen(false)}
            soloComparison={comparison}
          />
        </div>
      )}
    </div>
  );
}
