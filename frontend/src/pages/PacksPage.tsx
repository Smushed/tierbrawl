import React, { useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Plus, Search, Shuffle, X } from 'lucide-react';
import { STARTER_PACKS } from '../../../shared/packs';
import { SUGGESTION_CATEGORIES } from '../../../shared/suggestions';
import type { StarterPack, SuggestionCategory } from '../../../shared/types';
import { AdSlot } from '../components/AdSlot';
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
  const [category, setCategory] = useState<SuggestionCategory | 'All'>('All');
  const [query, setQuery] = useState('');
  const [hostPack, setHostPack] = useState<StarterPack | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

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
    if (category === 'All') return queryMatchedPacks;
    return queryMatchedPacks.filter((p) => p.category === category);
  }, [category, queryMatchedPacks]);

  const handlePlayRandom = () => {
    const pick = pickRandomPack(filtered.length > 0 ? filtered : STARTER_PACKS);
    if (!pick) return;
    navigate(`/solo/${pick.slug}`);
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
        <StarterPackCard key={pack.id} pack={pack} query={query} onHostPack={setHostPack} />
      ))}
    </div>
  );

  const trimmedQuery = query.trim();
  const customBuilderHref =
    trimmedQuery.length >= 2
      ? `/create?custom=1&title=${encodeURIComponent(trimmedQuery.slice(0, 90))}`
      : '/create?custom=1';

  return (
    <div className="container page-pad page-stack">
      <div className="packs-toolbar">
        <div className="page-head-row packs-head-compact">
          <div className="packs-title-group">
            <h1 className="page-title">Packs</h1>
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
              <span>Play Random</span>
            </button>

            <Link to="/create?custom=1" className="btn btn-secondary btn-sm">
              <Plus size={14} strokeWidth={2.4} aria-hidden="true" />
              <span>Custom Board</span>
            </Link>
          </div>
        </div>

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
                      <img key={art.url} src={art.url} alt="" loading="eager" decoding="async" />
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
                      loading="eager"
                      decoding="async"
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
        <>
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
          <AdSlot variant="leaderboard" placement="packs-mid" />
        </>
      ) : filtered.length > 6 ? (
        <>
          <section>{renderPackGrid(filtered.slice(0, 6))}</section>
          <AdSlot variant="leaderboard" placement="packs-mid" />
          <section>{renderPackGrid(filtered.slice(6))}</section>
        </>
      ) : (
        <>
          <section>{renderPackGrid(filtered)}</section>
          <AdSlot variant="leaderboard" placement="packs-mid" />
        </>
      )}

      <QuickHostModal
        open={Boolean(hostPack)}
        pack={hostPack}
        onClose={() => setHostPack(null)}
      />
    </div>
  );
}
