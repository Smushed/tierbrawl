import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Flame } from 'lucide-react';
import '../styles/board.css';
import '../styles/reveal.css';
import {
  computeCustomSoloVsCrowd,
  matchCustomBoardToCatalog,
} from '../../../shared/consensus';
import { MAX_GUEST_ROOM_INLINE_IMAGES } from '../../../shared/imageUrl';
import { getStarterPack, STARTER_PACKS } from '../../../shared/packs';
import { SUGGESTION_CATEGORIES } from '../../../shared/suggestions';
import {
  DEFAULT_TIER_CONFIGS,
  PASS_TIER_KEY,
  type BallotPlacements,
  type PackCrowdStatsDoc,
  type SoloCrowdComparison,
  type TierConfig,
  type TierItem,
  type TierKey,
} from '../../../shared/types';
import { ItemTile } from '../components/ItemTile';
import { ShareModal } from '../components/ShareModal';
import { TierBoardRanking } from '../components/TierBoardRanking';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/authContext';
import {
  loadCustomSoloBoard,
  saveCreateDraft,
} from '../lib/draftStore';
import { isEditorialPack, pickRandomPack } from '../lib/packHints';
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
  const playerTabRef = useRef<HTMLButtonElement | null>(null);
  const crowdTabRef = useRef<HTMLButtonElement | null>(null);
  const { labelMode, setLabelMode } = useTileLabelMode();

  useEffect(() => {
    const prevTitle = document.title;
    document.title = board?.title
      ? `${board.title} — Custom Solo | Tier Brawl`
      : 'Custom Solo Tier List | Tier Brawl';
    return () => {
      document.title = prevTitle;
    };
  }, [board?.title]);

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
            saved.tiers && saved.tiers.length >= 3 && saved.tiers.length <= 8
              ? saved.tiers
              : structuredClone(DEFAULT_TIER_CONFIGS),
          items: saved.items.map((it, idx) => ({
            id: it.id || it.localId || `custom-${idx + 1}`,
            name: it.name,
            subtitle: it.subtitle,
            imageUrl: it.imageUrl,
            imageFit: it.imageFit,
            ...(it.hideLabel ? { hideLabel: true } : {}),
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
  const matchedPlacedCount = useMemo(
    () => Object.keys(scoredPlacements).filter((id) => matchedItemIds.has(id)).length,
    [matchedItemIds, scoredPlacements]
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
        ...(it.hideLabel ? { hideLabel: true } : {}),
      })),
    });
  };

  const handleEditBoard = async () => {
    if (!board) return;
    await persistDraftForStudio(board);
    navigate('/create?resume=1');
  };

  const handleHostLiveRoom = async () => {
    if (!board) return;
    setError(null);

    const inlineCount = board.items.filter((it) =>
      Boolean(it.imageUrl?.startsWith('data:image/'))
    ).length;
    if (!isAuthenticated && inlineCount > MAX_GUEST_ROOM_INLINE_IMAGES) {
      await persistDraftForStudio(board);
      navigate('/create?resume=1');
      return;
    }

    setHosting(true);
    try {
      const hasPlacements = Object.keys(placements).length > 0;
      const { room } = await api.createRoom({
        title: board.title.trim() || 'Custom Tier Brawl',
        category: board.category.trim() || 'Custom',
        packId: null,
        isPublic: false,
        timerSeconds: 180,
        tiers: board.tiers,
        ...(hasPlacements ? { hostPlacements: placements } : {}),
        ...(hasPlacements && placementOrder.length > 0
          ? { hostPlacementOrder: placementOrder }
          : {}),
        items: board.items.map((it) => ({
          ...(it.id ? { id: it.id } : {}),
          name: it.name.trim() || 'Item',
          ...(it.subtitle ? { subtitle: it.subtitle } : {}),
          ...(it.imageUrl ? { imageUrl: it.imageUrl } : {}),
          ...(it.imageFit ? { imageFit: it.imageFit } : {}),
          ...(it.hideLabel ? { hideLabel: true } : {}),
        })),
      });
      navigate(`/r/${room.code}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await persistDraftForStudio(board);
        navigate('/create?resume=1');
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
                const pick = scoredPlacements[m.item.id];
                if (m.packId === pid && pick) {
                  sourcePlacements[m.seed.id] = pick;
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
        scoredPlacements,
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

  if (loading) {
    return (
      <div className="container page-pad loading-stage">
        <span>Loading custom board…</span>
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
  const allPlaced = board.items.length > 0 && placedCount + passedCount === board.items.length;
  const isEditorial =
    isEditorialPack(board.sourcePackId) && matchedCount === board.items.length;
  const labelsVisible = labelMode !== 'off';

  const inlineCrowdStatus =
    matchedCount > 0 ? (
      <span className="custom-crowd-banner is-matched is-inline-status" role="note">
        {matchedCount === board.items.length
          ? `All ${board.items.length} crowd-matched`
          : `Comparing ${matchedCount} of ${board.items.length}`}
      </span>
    ) : (
      <span className="custom-crowd-banner is-zero-match is-inline-status" role="note">
        No global crowd data
      </span>
    );

  return (
    <div className="container page-pad solo-page solo-ranking-page">
      {!comparison && (
        <header className="solo-header-row">
          <div className="solo-title-switcher">
            <h1 className="solo-visible-heading">{board.title}</h1>
            <label className="sr-only" htmlFor="custom-solo-pack-switcher">
              Switch Pack
            </label>
            <select
              id="custom-solo-pack-switcher"
              className="pack-select-title"
              value=""
              onChange={(e) => {
                if (e.target.value) {
                  navigate(`/solo/${e.target.value}`);
                }
              }}
            >
              <option value="" disabled>
                Switch pack…
              </option>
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
              className="btn btn-ghost btn-sm"
              onClick={() => void handleEditBoard()}
            >
              Edit Board
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={hosting}
              onClick={() => void handleHostLiveRoom()}
            >
              {hosting ? 'Launching…' : 'Host Room'}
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
          tiers={board.tiers}
          items={board.items}
          placements={placements}
          shuffleSeed={`custom-${board.updatedAt}`}
          onChangePlacements={setPlacements}
          placementOrder={placementOrder}
          onChangePlacementOrder={setPlacementOrder}
          editorialArt={isEditorial}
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
                <span>{scoring ? 'Scoring…' : 'Reveal Crowd Verdict'}</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={placedCount === 0}
                onClick={() => setShareOpen(true)}
              >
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
                <span>Export PNG</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-on-ink btn-sm"
                disabled={hosting}
                onClick={() => void handleHostLiveRoom()}
              >
                <span>{hosting ? 'Launching…' : 'Host Room'}</span>
              </button>
            )
          }
          actionSlot={
            matchedCount > 0 ? (
              <div className="solo-ranking-actions">
                {inlineCrowdStatus}
                <button
                  type="button"
                  className={`btn btn-sm ${allPlaced ? 'btn-primary' : 'btn-secondary'}`}
                  disabled={scoring || matchedPlacedCount < 1}
                  onClick={() => void handleRevealCrowd()}
                  data-solo-submit
                >
                  <span>{scoring ? 'Scoring…' : 'Reveal Crowd Verdict'}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={placedCount === 0}
                  onClick={() => setShareOpen(true)}
                  data-solo-export
                >
                  <span>Export PNG</span>
                </button>
              </div>
            ) : (
              <div className="solo-ranking-actions">
                {inlineCrowdStatus}
                <button
                  type="button"
                  className={`btn btn-sm ${allPlaced ? 'btn-primary' : 'btn-secondary'}`}
                  disabled={placedCount === 0}
                  onClick={() => setShareOpen(true)}
                  data-solo-export
                >
                  <span>Export PNG</span>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={hosting}
                  onClick={() => void handleHostLiveRoom()}
                >
                  <span>{hosting ? 'Launching…' : 'Host Room'}</span>
                </button>
              </div>
            )
          }
        />
      ) : (
        <div className="reveal-container">
          <section className="reveal-hero">
            <div className="reveal-hero-grid">
              <div className="reveal-hero-main">
                <p className="reveal-pack-title">{board.title}</p>
                <h1 className="reveal-title">{comparison.agreementSummary}</h1>
                <p className="reveal-meta-line">
                  <span className="reveal-verdict-label">{comparison.agreementLabel}</span>
                  <span>Contrarian {comparison.contrarianScore}/100</span>
                  <span>{comparison.exactTierMatchPct}% exact match</span>
                  {matchedCount < board.items.length && (
                    <span>
                      {matchedCount}/{board.items.length} matched
                    </span>
                  )}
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
                  disabled={hosting}
                  onClick={() => void handleHostLiveRoom()}
                >
                  {hosting ? 'Launching…' : 'Host Room'}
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

            {comparison.wildestTake &&
              comparison.wildestTake.playerTier !== comparison.wildestTake.crowdTier && (
              <div className="solo-wildest-banner">
                <Flame size={15} aria-hidden="true" />
                <span>
                  <strong>Wildest Take:</strong> You put{' '}
                  <strong>{comparison.wildestTake.itemName}</strong> in{' '}
                  <strong>
                    {tierLabelMap.get(comparison.wildestTake.playerTier) ??
                      comparison.wildestTake.playerTier}
                    -Tier
                  </strong>{' '}
                  while the crowd averages{' '}
                  <strong>
                    {tierLabelMap.get(comparison.wildestTake.crowdTier) ??
                      comparison.wildestTake.crowdTier}
                    -Tier
                  </strong>{' '}
                  ({comparison.wildestTake.crowdMean.toFixed(1)}/5).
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
                My Ballot (vs. Crowd)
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
                Global Crowd Consensus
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
            } ${board.items.length >= 34 ? 'is-compact-board' : ''}`}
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
                            compact={board.items.length >= 34}
                            boardMode={boardMode}
                            labelMode={labelMode}
                            editorialArt={isEditorial}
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
                              compact={board.items.length >= 34}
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
                            compact={board.items.length >= 34}
                            boardMode={boardMode}
                            labelMode={labelMode}
                            editorialArt={isEditorial}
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
