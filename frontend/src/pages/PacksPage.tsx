import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Play, Plus, Search, Shuffle, Users, X } from 'lucide-react';
import '../styles/packs.css';
import { STARTER_PACKS } from '../../../shared/packs';
import { getDailySpotlight, SUGGESTION_CATEGORIES } from '../../../shared/suggestions';
import type { StarterPack, SuggestionCategory } from '../../../shared/types';
import { QuickHostModal } from '../components/QuickHostModal';
import { StarterPackCard } from '../components/StarterPackCard';
import { CATEGORY_COVER_ART, pickRandomPack } from '../lib/packHints';

const PACK_TABS: ReadonlyArray<SuggestionCategory | 'All'> = ['All', ...SUGGESTION_CATEGORIES];

const ALL_MOSAIC_ARTS = SUGGESTION_CATEGORIES.slice(0, 4).map((cat) => CATEGORY_COVER_ART[cat]);

function packMatchesQuery(pack: StarterPack, q: string): boolean {
  if (!q) return true;
  return (
    pack.title.toLowerCase().includes(q) ||
    pack.shortTitle.toLowerCase().includes(q) ||
    pack.category.toLowerCase().includes(q) ||
    pack.tagline.toLowerCase().includes(q) ||
    pack.items.some((i) => i.name.toLowerCase().includes(q))
  );
}

export function PacksPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const rawMode = searchParams.get('mode');
  const mode: 'browse' | 'host' | 'solo' =
    rawMode === 'host' ? 'host' : rawMode === 'solo' ? 'solo' : 'browse';

  const [category, setCategory] = useState<SuggestionCategory | 'All'>('All');
  const [query, setQuery] = useState('');
  const [hostPack, setHostPack] = useState<StarterPack | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const spotlight = useMemo(() => getDailySpotlight(), []);

  useEffect(() => {
    const prevTitle = document.title;
    document.title =
      mode === 'host'
        ? 'Pick a Pack to Host | Tier Brawl'
        : mode === 'solo'
          ? 'Play Solo — Pick a Tier List | Tier Brawl'
          : 'Packs — Curated Tier List Templates | Tier Brawl';
    return () => {
      document.title = prevTitle;
    };
  }, [mode]);

  const q = query.trim().toLowerCase();
  const isFiltering = Boolean(q) || category !== 'All';

  // Compute query-matched packs first so category tab counts stay live while searching
  const queryMatchedPacks = useMemo(
    () => STARTER_PACKS.filter((p) => packMatchesQuery(p, q)),
    [q]
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { All: queryMatchedPacks.length };
    for (const cat of SUGGESTION_CATEGORIES) counts[cat] = 0;
    for (const p of queryMatchedPacks) {
      counts[p.category] = (counts[p.category] ?? 0) + 1;
    }
    return counts;
  }, [queryMatchedPacks]);

  const filtered = useMemo(() => {
    const base =
      category === 'All'
        ? queryMatchedPacks
        : queryMatchedPacks.filter((p) => p.category === category);
    // In Solo picker mode with no active filter, float Today's Spotlight first
    if (mode === 'solo' && category === 'All' && !q) {
      return [spotlight.pack, ...base.filter((p) => p.id !== spotlight.pack.id)];
    }
    return base;
  }, [category, mode, q, queryMatchedPacks, spotlight.pack]);

  const handlePlayRandom = () => {
    const pick = pickRandomPack(filtered.length > 0 ? filtered : STARTER_PACKS);
    if (!pick) return;
    if (mode === 'host') {
      setHostPack(pick);
    } else {
      navigate(`/solo/${pick.slug}`);
    }
  };

  const resetFilters = () => {
    setQuery('');
    setCategory('All');
  };

  const selectCategoryTab = (cat: SuggestionCategory | 'All', idx: number, focus = false) => {
    setCategory(cat);
    const btn = tabRefs.current[idx];
    if (btn) {
      if (focus) btn.focus();
      btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % PACK_TABS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + PACK_TABS.length) % PACK_TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = PACK_TABS.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      selectCategoryTab(PACK_TABS[nextIdx]!, nextIdx, true);
    }
  };

  const renderPackGrid = (list: StarterPack[]) => (
    <div className="packs-grid">
      {list.map((pack) => (
        <StarterPackCard
          key={pack.id}
          pack={pack}
          query={query}
          mode={mode}
          onHostPack={setHostPack}
        />
      ))}
    </div>
  );

  const trimmedQuery = query.trim();
  const customBuilderHref =
    trimmedQuery.length >= 2
      ? `/create?custom=1&title=${encodeURIComponent(trimmedQuery.slice(0, 90))}`
      : '/create?custom=1';

  const heading =
    mode === 'host'
      ? 'Pick a Pack to Host'
      : mode === 'solo'
        ? 'Pick a Pack to Rank Solo'
        : 'Packs';

  return (
    <div className="container page-pad page-stack">
      <div className="packs-toolbar">
        <div className="page-head-row packs-head-compact">
          <div className="packs-title-group">
            <h1 className="page-title">{heading}</h1>
            {isFiltering && (
              <p className="mono-dim packs-count-summary" aria-live="polite">
                {filtered.length} of {STARTER_PACKS.length}
              </p>
            )}
          </div>

          <div className="packs-toolbar-controls">
            <div className="search-box-inline">
              <Search size={15} aria-hidden="true" />
              <label htmlFor="packs-filter-search" className="sr-only">
                Search packs or contenders
              </label>
              <input
                id="packs-filter-search"
                type="search"
                placeholder="Search packs…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query.length > 0 && (
                <button
                  type="button"
                  className="search-clear-btn"
                  aria-label="Clear search"
                  onClick={() => setQuery('')}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </div>

            <button type="button" className="btn btn-secondary btn-sm" onClick={handlePlayRandom}>
              <Shuffle size={14} aria-hidden="true" />
              <span>{mode === 'host' ? 'Random Room' : 'Play Random'}</span>
            </button>

            <Link to="/templates" className="btn btn-ghost btn-sm">
              <span>Community Templates</span>
            </Link>

            <Link to="/create?custom=1" className="btn btn-secondary btn-sm">
              <Plus size={14} strokeWidth={2.4} aria-hidden="true" />
              <span>Custom Board</span>
            </Link>
          </div>
        </div>

        {mode === 'host' && (
          <div className="packs-mode-banner is-host" role="note">
            <Users size={16} aria-hidden="true" />
            <span>
              <strong>Host mode:</strong> tap any pack below to launch a live blind war room in one
              click.
            </span>
          </div>
        )}

        {mode === 'solo' && (
          <div className="packs-mode-banner is-solo" role="note">
            <Play size={16} aria-hidden="true" />
            <span>
              <strong>Today&apos;s Spotlight:</strong>{' '}
              <Link to={`/solo/${spotlight.pack.slug}`}>{spotlight.pack.title}</Link> — rank blind
              vs. the global crowd, then share a 1v1 challenge link.
            </span>
          </div>
        )}

        <div className="cat-card-tabs" role="tablist" aria-label="Category filter">
          {PACK_TABS.map((cat, idx) => {
            const count = categoryCounts[cat] ?? 0;
            const isSelected = category === cat;
            return (
              <button
                key={cat}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                type="button"
                role="tab"
                tabIndex={isSelected ? 0 : -1}
                aria-selected={isSelected}
                className={`cat-card-tab ${isSelected ? 'is-active' : ''} ${
                  count === 0 && !isSelected ? 'is-empty-cat' : ''
                }`}
                onClick={() => selectCategoryTab(cat, idx)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
              >
                {cat === 'All' ? (
                  <span className="cat-card-mosaic" aria-hidden="true">
                    {ALL_MOSAIC_ARTS.map((art) => (
                      <img
                        key={art.url}
                        src={art.url}
                        alt=""
                        width={22}
                        height={22}
                        loading="eager"
                        decoding="async"
                        onError={(e) => {
                          e.currentTarget.style.display = 'none';
                        }}
                      />
                    ))}
                  </span>
                ) : (
                  <span
                    className={`cat-card-thumb ${CATEGORY_COVER_ART[cat].fit === 'contain' ? 'is-fit-contain' : ''}`}
                    aria-hidden="true"
                  >
                    <img
                      src={CATEGORY_COVER_ART[cat].url}
                      alt=""
                      width={44}
                      height={44}
                      loading="eager"
                      decoding="async"
                      onError={(e) => {
                        e.currentTarget.style.display = 'none';
                      }}
                    />
                  </span>
                )}
                <span className="cat-card-text">
                  <span className="cat-card-label">{cat}</span>
                  <span className="cat-card-count" aria-hidden="true">
                    {count}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {filtered.length === 0 ? (
        <section className="panel-card empty-state-card packs-empty-state" aria-live="polite">
          <h2 className="page-title">
            {trimmedQuery
              ? `No packs match “${trimmedQuery}”${category !== 'All' ? ` in ${category}` : ''}`
              : `No packs in ${category}`}
          </h2>
          <div className="empty-state-actions">
            <Link to={customBuilderHref} className="btn btn-primary">
              {trimmedQuery ? `Build “${trimmedQuery}”` : 'Build Custom Board'}
            </Link>
            <button type="button" className="btn btn-secondary" onClick={resetFilters}>
              Reset Filters
            </button>
          </div>
        </section>
      ) : (
        <section>{renderPackGrid(filtered)}</section>
      )}

      <QuickHostModal
        open={Boolean(hostPack)}
        pack={hostPack}
        onClose={() => setHostPack(null)}
      />
    </div>
  );
}
