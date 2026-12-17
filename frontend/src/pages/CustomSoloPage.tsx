import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Crosshair,
  Flame,
  Info,
  Pencil,
  Share2,
  Shuffle,
  Trophy,
  Users,
} from 'lucide-react';
import {
  computeCustomSoloVsCrowd,
  matchCustomBoardToCatalog,
} from '../../../shared/consensus';
import { MAX_GUEST_ROOM_INLINE_IMAGES } from '../../../shared/imageUrl';
import { getStarterPack, STARTER_PACKS } from '../../../shared/packs';
import { SUGGESTION_CATEGORIES } from '../../../shared/suggestions';
import {
  DEFAULT_TIER_CONFIGS,
  type BallotPlacements,
  type PackCrowdStatsDoc,
  type SoloCrowdComparison,
  type TierConfig,
  type TierItem,
} from '../../../shared/types';
import { AdSlot } from '../components/AdSlot';
import { ItemTile } from '../components/ItemTile';
import { ShareModal } from '../components/ShareModal';
import { TierBoardRanking } from '../components/TierBoardRanking';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/authContext';
import {
  loadCustomSoloBoard,
  saveCreateDraft,
} from '../lib/draftStore';
import { pickRandomPack } from '../lib/packHints';
import { buildCustomSoloPosterInput } from '../lib/posterCanvas';
import { useTileLabelMode } from '../lib/useTileLabelMode';

interface CustomSoloState {
  title: string;
  category: string;
  sourcePackId: string | null;
  tiers: TierConfig[];
  items: TierItem[];
  updatedAt: number;
}

const CUSTOM_SOLO_PLACEMENTS_KEY = 'tb_custom_solo_placements_v1';

export function CustomSoloPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const suggestionId = searchParams.get('suggestion') || searchParams.get('pack');

  const [board, setBoard] = useState<CustomSoloState | null>(null);
  const [loading, setLoading] = useState(true);
  const [placements, setPlacements] = useState<BallotPlacements>({});
  const [placementOrder, setPlacementOrder] = useState<string[]>([]);
  const [comparison, setComparison] = useState<SoloCrowdComparison | null>(null);
  const [viewMode, setViewMode] = useState<'player' | 'crowd'>('player');
  const [scoring, setScoring] = useState(false);
  const [hosting, setHosting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const { labelMode, setLabelMode } = useTileLabelMode();

  const packsByCategory = useMemo(
    () =>
      SUGGESTION_CATEGORIES.map((cat) => ({
        category: cat,
        packs: STARTER_PACKS.filter((p) => p.category === cat),
      })).filter((g) => g.packs.length > 0),
    []
  );

  // Redirect legacy ?suggestion=<id> or ?pack=<id> straight to the unified /solo/:packId engine
  useEffect(() => {
    if (suggestionId) {
      const matchedPack = getStarterPack(suggestionId);
      if (matchedPack) {
        navigate(`/solo/${matchedPack.slug}`, { replace: true });
        return;
      }
    }

    let cancelled = false;
    setLoading(true);
    setComparison(null);
    setError(null);
    setViewMode('player');
    setShareOpen(false);

    async function load() {
      const saved = await loadCustomSoloBoard();
      if (cancelled) return;
      if (saved && saved.items.length >= 4) {
        const nextBoard: CustomSoloState = {
          title: saved.title || 'Custom Tier List',
          category: saved.category || 'Custom',
          sourcePackId: saved.sourcePackId ?? null,
          tiers:
            saved.tiers?.length === 6 ? saved.tiers : structuredClone(DEFAULT_TIER_CONFIGS),
          items: saved.items.map((it, idx) => ({
            id: it.id || it.localId || `custom-${idx + 1}`,
            name: it.name,
            subtitle: it.subtitle,
            imageUrl: it.imageUrl,
            imageFit: it.imageFit,
          })),
          updatedAt: saved.updatedAt,
        };

        let restoredPlacements: BallotPlacements = {};
        let restoredOrder: string[] = [];
        try {
          const raw = window.localStorage.getItem(CUSTOM_SOLO_PLACEMENTS_KEY);
          if (raw) {
            const parsed = JSON.parse(raw) as {
              updatedAt?: number;
              placements?: BallotPlacements;
              order?: string[];
            };
            if (parsed.updatedAt === nextBoard.updatedAt) {
              const validIds = new Set(nextBoard.items.map((it) => it.id));
              if (parsed.placements && typeof parsed.placements === 'object') {
                for (const [k, v] of Object.entries(parsed.placements)) {
                  if (validIds.has(k)) restoredPlacements[k] = v;
                }
              }
              if (Array.isArray(parsed.order)) {
                restoredOrder = parsed.order.filter((id) => validIds.has(id));
              }
            }
          }
        } catch {
          // Ignore storage errors
        }

        setBoard(nextBoard);
        setPlacements(restoredPlacements);
        setPlacementOrder(restoredOrder);
      } else {
        setBoard(null);
        setPlacements({});
        setPlacementOrder([]);
      }
      setLoading(false);
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [navigate, suggestionId]);

  // Persist custom solo placements across accidental page reloads
  useEffect(() => {
    if (!board) return;
    try {
      if (Object.keys(placements).length === 0) {
        window.localStorage.removeItem(CUSTOM_SOLO_PLACEMENTS_KEY);
      } else {
        window.localStorage.setItem(
          CUSTOM_SOLO_PLACEMENTS_KEY,
          JSON.stringify({
            updatedAt: board.updatedAt,
            placements,
            order: placementOrder,
          })
        );
      }
    } catch {
      // Ignore quota errors
    }
  }, [board, placementOrder, placements]);

  const catalogMatch = useMemo(() => {
    if (!board) return null;
    return matchCustomBoardToCatalog(board.items, STARTER_PACKS, board.sourcePackId);
  }, [board]);

  const matchedCount = catalogMatch?.matched.length ?? 0;
  const matchedItemIds = useMemo(
    () => new Set(catalogMatch?.matched.map((m) => m.item.id) ?? []),
    [catalogMatch]
  );

  const placedCount = Object.keys(placements).length;
  const matchedPlacedCount = useMemo(
    () => Object.keys(placements).filter((id) => matchedItemIds.has(id)).length,
    [matchedItemIds, placements]
  );

  const customPosterInput = useMemo(() => {
    if (!board || placedCount === 0) return null;
    return buildCustomSoloPosterInput({
      title: board.title,
      tiers: board.tiers,
      items: board.items,
      placements,
      placementOrder,
      badgeText: matchedCount > 0 ? 'SOLO TIER LIST' : 'CUSTOM TIER LIST',
      subtitle: `${placedCount}/${board.items.length} Ranked Contenders`,
      codeOrSlug: board.sourcePackId ?? 'custom',
      sharePath: '/solo/custom',
      footerRight: 'tierbrawl.com/create',
    });
  }, [board, matchedCount, placedCount, placementOrder, placements]);

  const persistDraftForStudio = async (targetBoard: CustomSoloState) => {
    await saveCreateDraft({
      title: targetBoard.title,
      description: '',
      category: targetBoard.category,
      packId: targetBoard.sourcePackId,
      clonedFromCode: null,
      timerSeconds: 180,
      startTimerImmediately: false,
      autoRevealWhenAllLocked: false,
      autoRevealMinPlayers: 2,
      isPublic: false,
      tiers: targetBoard.tiers,
      items: targetBoard.items.map((it, idx) => ({
        localId: `solo-${idx}-${it.id}`,
        id: it.id,
        name: it.name,
        subtitle: it.subtitle,
        imageUrl: it.imageUrl,
        imageFit: it.imageFit,
      })),
    });
  };

  const handleEditBoard = async () => {
    if (!board) return;
    await persistDraftForStudio(board);
    navigate('/create');
  };

  const handleHostLiveRoom = async () => {
    if (!board) return;
    setError(null);

    const inlineCount = board.items.filter((it) =>
      Boolean(it.imageUrl?.startsWith('data:image/'))
    ).length;
    if (!isAuthenticated && inlineCount > MAX_GUEST_ROOM_INLINE_IMAGES) {
      await persistDraftForStudio(board);
      navigate('/create');
      return;
    }

    setHosting(true);
    try {
      const { room } = await api.createRoom({
        title: board.title.trim() || 'Custom Tier Brawl',
        category: board.category.trim() || 'Custom',
        packId: null,
        isPublic: false,
        timerSeconds: 180,
        tiers: board.tiers,
        items: board.items.map((it) => ({
          ...(it.id ? { id: it.id } : {}),
          name: it.name.trim() || 'Item',
          ...(it.subtitle ? { subtitle: it.subtitle } : {}),
          ...(it.imageUrl ? { imageUrl: it.imageUrl } : {}),
          ...(it.imageFit ? { imageFit: it.imageFit } : {}),
        })),
      });
      navigate(`/r/${room.code}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await persistDraftForStudio(board);
        navigate('/create');
        return;
      }
      setError(err instanceof Error ? err.message : 'Could not launch live room.');
    } finally {
      setHosting(false);
    }
  };

  const handleRevealCrowd = async () => {
    if (!board || !catalogMatch || matchedCount === 0 || matchedPlacedCount < 1) return;
    setError(null);
    setScoring(true);
    try {
      const liveStatsByPackId: Record<string, PackCrowdStatsDoc | null> = {};
      const packIdsToFetch = catalogMatch.matchedPackIds.slice(0, 5);

      await Promise.all(
        packIdsToFetch.map(async (pid) => {
          try {
            // If linked to sourcePackId and user hasn't voted in this session, submit matched source-pack placements once
            if (board.sourcePackId && pid === board.sourcePackId) {
              const voteKey = `tb_solo_voted_${pid}`;
              let alreadyVoted = false;
              try {
                alreadyVoted = window.sessionStorage.getItem(voteKey) === '1';
              } catch {
                alreadyVoted = false;
              }
              const sourcePlacements: BallotPlacements = {};
              for (const m of catalogMatch.matched) {
                if (m.packId === pid && placements[m.item.id]) {
                  sourcePlacements[m.seed.id] = placements[m.item.id]!;
                }
              }
              if (!alreadyVoted && Object.keys(sourcePlacements).length > 0) {
                const scored = await api.scoreSoloPack(pid, sourcePlacements, true);
                liveStatsByPackId[pid] = scored.crowdStats;
                try {
                  window.sessionStorage.setItem(voteKey, '1');
                } catch {
                  // Ignore storage errors
                }
                return;
              }
            }
            const res = await api.getPack(pid);
            liveStatsByPackId[pid] = res.crowdStats;
          } catch {
            // Fall back gracefully to seed crowd baselines if a fetch fails
            liveStatsByPackId[pid] = null;
          }
        })
      );

      const computed = computeCustomSoloVsCrowd(
        {
          title: board.title,
          items: board.items,
          sourcePackId: board.sourcePackId,
        },
        placements,
        liveStatsByPackId,
        STARTER_PACKS
      );
      setComparison(computed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to compare against global crowd.');
    } finally {
      setScoring(false);
    }
  };

  const handleNextRandom = () => {
    const next = pickRandomPack(STARTER_PACKS, board?.sourcePackId);
    if (next) navigate(`/solo/${next.slug}`);
  };

  if (loading) {
    return (
      <div className="container page-pad loading-stage">
        <span className="pill pill-blind">LOADING CUSTOM BOARD…</span>
      </div>
    );
  }

  if (!board) {
    return (
      <div className="container page-pad empty-state-card">
        <h1 className="page-title">Build Your Custom Board</h1>
        <p className="page-sub">
          Drop your own images or pick a pack in the studio, then rank solo or host a live room.
        </p>
        <div className="empty-state-actions">
          <Link to="/create?custom=1" className="btn btn-primary">
            Open Tier Builder
          </Link>
          <Link to="/packs" className="btn btn-secondary">
            Browse Packs
          </Link>
        </div>
      </div>
    );
  }

  const tierLabelMap = new Map(board.tiers.map((t) => [t.key, t.label]));
  const hasAnyImages = board.items.some((it) => Boolean(it.imageUrl));
  const boardMode: 'visual' | 'text' = hasAnyImages ? 'visual' : 'text';
  const orderIndexMap = new Map(placementOrder.map((id, i) => [id, i]));

  return (
    <div className="container page-pad solo-page solo-ranking-page">
      <div className="page-head-row">
        <div>
          <div className="warroom-badges">
            <span className="pill pill-ink">
              <Crosshair size={12} aria-hidden="true" /> CUSTOM SOLO
            </span>
            <span className="pill pill-stone">{board.category}</span>
          </div>
          <h1 className="page-title">{board.title}</h1>
        </div>

        <div className="solo-head-controls">
          <label className="sr-only" htmlFor="custom-solo-pack-switcher">
            Switch Pack
          </label>
          <select
            id="custom-solo-pack-switcher"
            className="pack-select-compact"
            value="__custom__"
            onChange={(e) => {
              if (e.target.value && e.target.value !== '__custom__') {
                navigate(`/solo/${e.target.value}`);
              }
            }}
          >
            <option value="__custom__">Custom: {board.title}</option>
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
            className="btn btn-ghost btn-sm"
            onClick={() => void handleEditBoard()}
          >
            <Pencil size={14} aria-hidden="true" />
            <span>Edit Board</span>
          </button>
          <button
            type="button"
            className="btn btn-ink btn-sm"
            disabled={hosting}
            onClick={() => void handleHostLiveRoom()}
          >
            <Users size={15} aria-hidden="true" />
            <span>{hosting ? 'Launching…' : 'Host Live Room'}</span>
          </button>
        </div>
      </div>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {!comparison ? (
        <>
          {matchedCount > 0 ? (
            <div className="custom-crowd-banner is-matched" role="note">
              <Crosshair size={16} aria-hidden="true" />
              <span>
                {matchedCount === board.items.length ? (
                  <>
                    <strong>All {board.items.length} contenders</strong> matched Tier Brawl global
                    crowd stats. Reveal the crowd verdict anytime or export a clean PNG.
                  </>
                ) : (
                  <>
                    <strong>
                      Comparing {matchedCount} of {board.items.length} items
                    </strong>{' '}
                    against global crowd stats. Unmatched items are tagged <strong>CUSTOM</strong>{' '}
                    and excluded from your Contrarian score.
                  </>
                )}
              </span>
            </div>
          ) : (
            <div className="custom-crowd-banner is-zero-match" role="note">
              <Info size={16} aria-hidden="true" />
              <span>
                <strong>No global crowd data for original custom items.</strong> Export a PNG
                poster anytime, or host a live room to reveal your group&apos;s consensus.
              </span>
            </div>
          )}

          <TierBoardRanking
            tiers={board.tiers}
            items={board.items}
            placements={placements}
            onChangePlacements={setPlacements}
            placementOrder={placementOrder}
            onChangePlacementOrder={setPlacementOrder}
            dockCompleteTitle={
              matchedCount > 0 ? 'Ready for the crowd verdict?' : 'Ready to share your board?'
            }
            dockPrimaryAction={
              matchedCount > 0 ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={scoring || matchedPlacedCount < 1}
                  onClick={() => void handleRevealCrowd()}
                >
                  <Trophy size={14} aria-hidden="true" />
                  <span>{scoring ? 'Scoring…' : 'Reveal Crowd Verdict'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={placedCount === 0}
                  onClick={() => setShareOpen(true)}
                >
                  <Share2 size={15} aria-hidden="true" />
                  <span>Export PNG</span>
                </button>
              )
            }
            dockSecondaryAction={
              matchedCount > 0 ? (
                <button
                  type="button"
                  className="btn btn-on-ink btn-sm"
                  disabled={placedCount === 0}
                  onClick={() => setShareOpen(true)}
                >
                  <Share2 size={14} aria-hidden="true" />
                  <span>Export PNG</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-on-ink btn-sm"
                  disabled={hosting}
                  onClick={() => void handleHostLiveRoom()}
                >
                  <Users size={14} aria-hidden="true" />
                  <span>{hosting ? 'Launching…' : 'Host Live Room'}</span>
                </button>
              )
            }
            actionSlot={
              matchedCount > 0 ? (
                <div className="solo-ranking-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={scoring || matchedPlacedCount < 1}
                    onClick={() => void handleRevealCrowd()}
                    data-solo-submit
                  >
                    <Trophy size={14} aria-hidden="true" />
                    <span>{scoring ? 'Scoring…' : 'Reveal Crowd Verdict'}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={placedCount === 0}
                    onClick={() => setShareOpen(true)}
                    data-solo-export
                  >
                    <Share2 size={14} aria-hidden="true" />
                    <span>Export PNG</span>
                  </button>
                </div>
              ) : (
                <div className="solo-ranking-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={placedCount === 0}
                    onClick={() => setShareOpen(true)}
                    data-solo-export
                  >
                    <Share2 size={15} aria-hidden="true" />
                    <span>Export PNG Poster</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={hosting}
                    onClick={() => void handleHostLiveRoom()}
                  >
                    <Users size={14} aria-hidden="true" />
                    <span>{hosting ? 'Launching…' : 'Host Live Room'}</span>
                  </button>
                </div>
              )
            }
          />
        </>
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
                  {matchedCount < board.items.length && (
                    <span className="pill pill-stone">
                      {matchedCount}/{board.items.length} CROWD-MATCHED
                    </span>
                  )}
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
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={hosting}
                  onClick={() => void handleHostLiveRoom()}
                >
                  <Users size={14} aria-hidden="true" />
                  <span>{hosting ? 'Launching…' : 'Host Live Room'}</span>
                </button>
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
                  <strong>
                    {tierLabelMap.get(comparison.wildestTake.playerTier) ??
                      comparison.wildestTake.playerTier}
                    -Tier
                  </strong>{' '}
                  while the global crowd averages{' '}
                  <strong>
                    {tierLabelMap.get(comparison.wildestTake.crowdTier) ??
                      comparison.wildestTake.crowdTier}
                    -Tier
                  </strong>{' '}
                  ({comparison.wildestTake.crowdMean.toFixed(2)}/5 avg).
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
          </div>

          <div
            className={`tier-board is-revealed ${
              hasAnyImages ? 'is-visual-board' : 'is-text-board'
            }`}
          >
            {board.tiers.map((tier) => {
              if (viewMode === 'crowd') {
                const crowdEntries = comparison.crowdTiers[tier.key];
                const isEmpty = crowdEntries.length === 0;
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
                        crowdEntries.map((entry) => (
                          <ItemTile
                            key={entry.item.id}
                            item={entry.item}
                            compact={board.items.length >= 28}
                            boardMode={boardMode}
                            labelMode={labelMode}
                            scoreLabel={`${entry.crowdMean.toFixed(1)}/5`}
                          />
                        ))
                      )}
                    </div>
                  </div>
                );
              }

              // Player view merges crowd-matched items + unmatched CUSTOM items placed in this tier
              const matchedInTier = comparison.playerTiers[tier.key].map((entry) => ({
                id: entry.item.id,
                kind: 'matched' as const,
                entry,
              }));
              const customInTier = (comparison.customItems ?? [])
                .filter((c) => c.playerTier === tier.key)
                .map((c) => ({
                  id: c.item.id,
                  kind: 'custom' as const,
                  item: c.item,
                }));
              const combined = [...matchedInTier, ...customInTier].sort(
                (a, b) => (orderIndexMap.get(a.id) ?? 9999) - (orderIndexMap.get(b.id) ?? 9999)
              );
              const isEmpty = combined.length === 0;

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
                      combined.map((node) => {
                        if (node.kind === 'custom') {
                          return (
                            <ItemTile
                              key={node.item.id}
                              item={node.item}
                              compact={board.items.length >= 28}
                              boardMode={boardMode}
                              labelMode={labelMode}
                              diffLabel="CUSTOM"
                              diffKind="custom"
                            />
                          );
                        }
                        const { entry } = node;
                        const isHot = entry.delta !== null && Math.abs(entry.delta) >= 1.8;
                        const crowdLbl = tierLabelMap.get(entry.crowdTier) ?? entry.crowdTier;
                        const label =
                          entry.crowdTier === entry.playerTier ? '✓' : `CRWD ${crowdLbl}`;
                        return (
                          <ItemTile
                            key={entry.item.id}
                            item={entry.item}
                            compact={board.items.length >= 28}
                            boardMode={boardMode}
                            labelMode={labelMode}
                            diffLabel={label}
                            diffKind={
                              isHot
                                ? 'hot'
                                : entry.crowdTier === entry.playerTier
                                  ? 'match'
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
        soloCleanPosterInput={customPosterInput}
        soloTiers={board.tiers}
        customPosterInput={comparison ? null : customPosterInput}
        personalPlacementOrder={placementOrder}
      />
    </div>
  );
}
