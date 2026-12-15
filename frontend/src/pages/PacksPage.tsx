import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Search } from 'lucide-react';
import { STARTER_PACKS } from '../../../shared/packs';
import { GROUP_SUGGESTIONS, SUGGESTION_CATEGORIES } from '../../../shared/suggestions';
import type { SuggestionCategory } from '../../../shared/types';
import { AdSlot } from '../components/AdSlot';
import { StarterPackCard } from '../components/StarterPackCard';
import { getSuggestionPreviewItems } from '../lib/packHints';

export function PacksPage() {
  const [category, setCategory] = useState<SuggestionCategory | 'All'>('All');
  const [query, setQuery] = useState('');

  const q = query.trim().toLowerCase();

  const packs = useMemo(
    () =>
      STARTER_PACKS.filter((p) => {
        if (category !== 'All' && p.category !== category) return false;
        if (!q) return true;
        return (
          p.title.toLowerCase().includes(q) ||
          p.tagline.toLowerCase().includes(q) ||
          p.items.some((i) => i.name.toLowerCase().includes(q))
        );
      }),
    [category, q]
  );

  const suggestions = useMemo(
    () =>
      GROUP_SUGGESTIONS.filter((s) => {
        if (category !== 'All' && s.category !== category) return false;
        if (!q) return true;
        return (
          s.title.toLowerCase().includes(q) ||
          s.tagline.toLowerCase().includes(q) ||
          s.items.some((i) => i.toLowerCase().includes(q))
        );
      }),
    [category, q]
  );

  return (
    <div className="container page-pad page-stack">
      <div className="packs-toolbar">
        <div className="page-head-row packs-head-compact">
          <div>
            <h1 className="page-title">Packs &amp; Topics</h1>
            <p className="mono-dim packs-count-summary">
              {packs.length} packs · {suggestions.length} topics
            </p>
          </div>
          <div className="search-box-inline">
            <Search size={15} aria-hidden="true" />
            <label htmlFor="packs-filter-search" className="sr-only">
              Filter packs and topics
            </label>
            <input
              id="packs-filter-search"
              type="search"
              placeholder="Filter packs or items…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>

        <div className="category-tabs" role="tablist" aria-label="Category filter">
          {(['All', ...SUGGESTION_CATEGORIES] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={category === cat}
              className={`cat-tab ${category === cat ? 'is-active' : ''}`}
              onClick={() => setCategory(cat)}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      <section>
        <div className="section-head-row">
          <h2 className="section-title">Starter Packs</h2>
          <span className="mono-dim">{packs.length} packs</span>
        </div>
        <div className="packs-grid">
          {packs.map((pack) => (
            <StarterPackCard key={pack.id} pack={pack} query={query} />
          ))}
        </div>
      </section>

      <AdSlot variant="leaderboard" placement="packs-mid" />

      <section>
        <div className="section-head-row">
          <h2 className="section-title">Debate Starters</h2>
          <span className="mono-dim">{suggestions.length} topics</span>
        </div>
        <div className="ledger-grid">
          {suggestions.map((sug, idx) => (
            <div key={sug.id} className="ledger-row ledger-row-split">
              <Link
                to={`/create?suggestion=${encodeURIComponent(sug.id)}`}
                className="ledger-row-link"
              >
                <span className="ledger-num">{String(idx + 1).padStart(2, '0')}</span>
                <div className="ledger-main">
                  <span className="ledger-title">{sug.title}</span>
                  <span className="ledger-preview">
                    {getSuggestionPreviewItems(sug.items, query, 4).join(' · ')}
                  </span>
                </div>
                <span className="ledger-meta">
                  <span className="ledger-cat">{sug.category} ·</span>
                  <span className="ledger-count">{sug.items.length} items</span>
                  {sug.timerSeconds === 90 && <span className="ledger-speed">90s</span>}
                </span>
                <ArrowRight size={16} className="ledger-arrow" aria-hidden="true" />
              </Link>
              <Link
                to={`/solo/custom?suggestion=${encodeURIComponent(sug.id)}`}
                className="ledger-solo-pill"
                aria-label={`Play ${sug.title} solo`}
              >
                Solo
              </Link>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
