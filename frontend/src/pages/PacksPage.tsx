import React, { useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, LayoutGrid, List, Plus, Search, Shuffle, X } from 'lucide-react';
import { STARTER_PACKS } from '../../../shared/packs';
import { SUGGESTION_CATEGORIES } from '../../../shared/suggestions';
import type { StarterPack, SuggestionCategory } from '../../../shared/types';
import { AdSlot } from '../components/AdSlot';
import { StarterPackCard } from '../components/StarterPackCard';
import { getPackHintItems, pickRandomPack } from '../lib/packHints';

const PACK_TABS: ReadonlyArray<SuggestionCategory | 'All'> = ['All', ...SUGGESTION_CATEGORIES];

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
  const [viewMode, setViewMode] = useState<'cards' | 'list'>('cards');
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const q = query.trim().toLowerCase();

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

  const renderPackCollection = (list: StarterPack[], startIdx: number) => {
    if (viewMode === 'list') {
      return (
        <div className="ledger-grid">
          {list.map((pack, i) => {
            const { visible } = getPackHintItems(pack, query, 4);
            const leadThumb =
              visible.find((it) => Boolean(it.imageUrl)) ??
              pack.items.find((it) => Boolean(it.imageUrl));
            return (
              <div key={pack.id} className="ledger-row ledger-row-split">
                <Link
                  to={`/create?pack=${encodeURIComponent(pack.id)}`}
                  className="ledger-row-link"
                >
                  <span className="ledger-num">
                    {leadThumb?.imageUrl ? (
                      <span
                        className={`ledger-thumb ${leadThumb.imageFit === 'contain' ? 'is-fit-contain' : ''}`}
                      >
                        <img src={leadThumb.imageUrl} alt="" loading="lazy" decoding="async" />
                      </span>
                    ) : (
                      String(startIdx + i + 1).padStart(2, '0')
                    )}
                  </span>
                  <div className="ledger-main">
                    <span className="ledger-title">{pack.title}</span>
                    <span className="ledger-preview">
                      {visible.map((it) => it.name).join(' · ')}
                    </span>
                  </div>
                  <span className="ledger-meta">
                    <span className="ledger-cat">{pack.category} ·</span>
                    <span className="ledger-count">{pack.items.length} items</span>
                  </span>
                  <ArrowRight size={16} className="ledger-arrow" aria-hidden="true" />
                </Link>
                <Link
                  to={`/solo/${pack.slug}`}
                  className="ledger-solo-pill"
                  aria-label={`Play Solo: ${pack.title}`}
                >
                  Solo
                </Link>
              </div>
            );
          })}
        </div>
      );
    }

    return (
      <div className="packs-grid">
        {list.map((pack) => (
          <StarterPackCard key={pack.id} pack={pack} query={query} />
        ))}
      </div>
    );
  };

  const trimmedQuery = query.trim();
  const customBuilderHref =
    trimmedQuery.length >= 2
      ? `/create?custom=1&title=${encodeURIComponent(trimmedQuery.slice(0, 90))}`
      : '/create?custom=1';

  return (
    <div className="container page-pad page-stack">
      <div className="packs-toolbar">
        <div className="page-head-row packs-head-compact">
          <div>
            <h1 className="page-title">Packs</h1>
            <p className="mono-dim packs-count-summary" aria-live="polite">
              {filtered.length === STARTER_PACKS.length && !q && category === 'All'
                ? `${STARTER_PACKS.length} packs · rank solo vs. crowd or host live`
                : `Showing ${filtered.length} of ${STARTER_PACKS.length} packs`}
            </p>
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
                placeholder="Search packs or contenders…"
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

            <div className="packs-toolbar-actions">
              <button type="button" className="btn btn-secondary btn-sm" onClick={handlePlayRandom}>
                <Shuffle size={14} aria-hidden="true" />
                <span>Play Random</span>
              </button>

              <Link to="/create?custom=1" className="btn btn-ghost btn-sm">
                <Plus size={14} aria-hidden="true" />
                <span>Build Custom</span>
              </Link>

              <div className="mini-seg packs-view-toggle" role="group" aria-label="Layout view">
                <button
                  type="button"
                  className={`mini-seg-btn ${viewMode === 'cards' ? 'is-active' : ''}`}
                  aria-pressed={viewMode === 'cards'}
                  aria-label="Cards view"
                  title="Cards view"
                  onClick={() => setViewMode('cards')}
                >
                  <LayoutGrid size={15} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={`mini-seg-btn ${viewMode === 'list' ? 'is-active' : ''}`}
                  aria-pressed={viewMode === 'list'}
                  aria-label="Compact list view"
                  title="Compact list view"
                  onClick={() => setViewMode('list')}
                >
                  <List size={15} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="category-tabs-rail" role="tablist" aria-label="Category filter">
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
                className={`cat-tab ${isSelected ? 'is-active' : ''} ${
                  count === 0 && !isSelected ? 'is-empty-cat' : ''
                }`}
                onClick={() => selectCategoryTab(cat, idx)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
              >
                <span>{cat}</span>
                <span className="cat-tab-count">{count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {filtered.length === 0 ? (
        <>
          <section className="panel-card empty-state-card packs-empty-state" aria-live="polite">
            <span className="eyebrow-tag">NO MATCHING PACKS</span>
            <h2 className="page-title">
              {trimmedQuery
                ? `No packs match “${trimmedQuery}”${category !== 'All' ? ` in ${category}` : ''}`
                : `No packs in ${category}`}
            </h2>
            <p className="page-sub">
              Build it yourself in seconds: paste contenders or drop images, then rank solo or host
              a live room.
            </p>
            <div className="empty-state-actions">
              <Link to={customBuilderHref} className="btn btn-primary">
                <span>Build Custom Board</span>
                <ArrowRight size={15} aria-hidden="true" />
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
          <section>{renderPackCollection(filtered.slice(0, 6), 0)}</section>
          <AdSlot variant="leaderboard" placement="packs-mid" />
          <section>{renderPackCollection(filtered.slice(6), 6)}</section>
        </>
      ) : (
        <>
          <section>{renderPackCollection(filtered, 0)}</section>
          <AdSlot variant="leaderboard" placement="packs-mid" />
        </>
      )}
    </div>
  );
}
