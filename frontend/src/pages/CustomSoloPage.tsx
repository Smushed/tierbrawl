import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Pencil, Share2, Users } from 'lucide-react';
import { getSuggestionById } from '../../../shared/suggestions';
import {
  DEFAULT_TIER_CONFIGS,
  type BallotPlacements,
  type TierConfig,
  type TierItem,
} from '../../../shared/types';
import { ShareModal } from '../components/ShareModal';
import { TierBoardRanking } from '../components/TierBoardRanking';
import { api } from '../lib/api';
import {
  getCachedWikiImages,
  loadCustomSoloBoard,
  saveCachedWikiImages,
  saveCreateDraft,
} from '../lib/draftStore';
import { buildCustomSoloPosterInput } from '../lib/posterCanvas';

interface CustomSoloState {
  title: string;
  category: string;
  tiers: TierConfig[];
  items: TierItem[];
}

export function CustomSoloPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const suggestionId = searchParams.get('suggestion');

  const [board, setBoard] = useState<CustomSoloState | null>(null);
  const [loading, setLoading] = useState(true);
  const [placements, setPlacements] = useState<BallotPlacements>({});
  const [placementOrder, setPlacementOrder] = useState<string[]>([]);
  const [shareOpen, setShareOpen] = useState(false);

  // Hydrate either from ?suggestion=<id> OR saved custom IndexedDB draft
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setPlacements({});
    setPlacementOrder([]);

    async function load() {
      if (suggestionId) {
        const sug = getSuggestionById(suggestionId);
        if (sug) {
          const cached = getCachedWikiImages(sug.items);
          const seedItems: TierItem[] = sug.items.map((name, idx) => ({
            id: `sug-${sug.id}-${idx + 1}`,
            name,
            ...(cached[name] ? { imageUrl: cached[name] } : {}),
          }));
          if (!cancelled) {
            setBoard({
              title: sug.title,
              category: sug.category,
              tiers: structuredClone(DEFAULT_TIER_CONFIGS),
              items: seedItems,
            });
            setLoading(false);
          }

          const missing = seedItems.filter((it) => !it.imageUrl).map((it) => it.name);
          if (missing.length > 0) {
            void api
              .resolveImages(missing.slice(0, 40))
              .then((res) => {
                saveCachedWikiImages(res.images);
                if (cancelled) return;
                setBoard((prev) =>
                  prev
                    ? {
                        ...prev,
                        items: prev.items.map((it) =>
                          it.imageUrl
                            ? it
                            : res.images[it.name]
                              ? { ...it, imageUrl: res.images[it.name]! }
                              : it
                        ),
                      }
                    : prev
                );
              })
              .catch(() => {});
          }
          return;
        }
      }

      const saved = await loadCustomSoloBoard();
      if (cancelled) return;
      if (saved && saved.items.length >= 4) {
        setBoard({
          title: saved.title || 'Custom Tier List',
          category: saved.category || 'Custom',
          tiers: saved.tiers?.length === 6 ? saved.tiers : structuredClone(DEFAULT_TIER_CONFIGS),
          items: saved.items.map((it, idx) => ({
            id: it.id || it.localId || `custom-${idx + 1}`,
            name: it.name,
            subtitle: it.subtitle,
            imageUrl: it.imageUrl,
            imageFit: it.imageFit,
          })),
        });
      } else {
        setBoard(null);
      }
      setLoading(false);
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [suggestionId]);

  const placedCount = Object.keys(placements).length;

  const customPosterInput = useMemo(() => {
    if (!board || placedCount === 0) return null;
    return buildCustomSoloPosterInput({
      title: board.title,
      tiers: board.tiers,
      items: board.items,
      placements,
      placementOrder,
    });
  }, [board, placedCount, placementOrder, placements]);

  const handleHostWithFriends = async () => {
    if (!board) return;
    await saveCreateDraft({
      title: board.title,
      description: '',
      category: board.category,
      packId: null,
      clonedFromCode: null,
      timerSeconds: 180,
      startTimerImmediately: false,
      autoRevealWhenAllLocked: false,
      autoRevealMinPlayers: 2,
      isPublic: false,
      tiers: board.tiers,
      items: board.items.map((it, idx) => ({
        localId: `solo-${idx}-${it.id}`,
        id: it.id,
        name: it.name,
        subtitle: it.subtitle,
        imageUrl: it.imageUrl,
        imageFit: it.imageFit,
      })),
    });
    navigate('/create');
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
          Drop your own images or pick a debate starter in the studio, then rank solo or host a
          live room.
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

  return (
    <div className="container page-pad solo-page">
      <div className="page-head-row">
        <div>
          <span className="eyebrow-tag">SOLO MODE · {board.category.toUpperCase()}</span>
          <h1 className="page-title">{board.title}</h1>
        </div>

        <div className="solo-head-controls">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void handleHostWithFriends()}
          >
            <Pencil size={14} aria-hidden="true" />
            <span>Edit Board</span>
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void handleHostWithFriends()}
          >
            <Users size={15} aria-hidden="true" />
            <span>Host With Friends</span>
          </button>
        </div>
      </div>

      <TierBoardRanking
        tiers={board.tiers}
        items={board.items}
        placements={placements}
        onChangePlacements={setPlacements}
        placementOrder={placementOrder}
        onChangePlacementOrder={setPlacementOrder}
        dockPrimaryAction={
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={placedCount === 0}
            onClick={() => setShareOpen(true)}
          >
            <Share2 size={15} aria-hidden="true" />
            <span>Export PNG</span>
          </button>
        }
        actionSlot={
          <button
            type="button"
            className="btn btn-primary"
            disabled={placedCount === 0}
            onClick={() => setShareOpen(true)}
          >
            <Share2 size={16} aria-hidden="true" />
            <span>Export PNG Poster</span>
          </button>
        }
      />

      <ShareModal
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        customPosterInput={customPosterInput}
      />
    </div>
  );
}
