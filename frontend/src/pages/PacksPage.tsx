import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Crosshair, Lock, Search } from 'lucide-react';
import { STARTER_PACKS } from '../../../shared/packs';
import { GROUP_SUGGESTIONS, SUGGESTION_CATEGORIES } from '../../../shared/suggestions';
import type { SuggestionCategory } from '../../../shared/types';
import { AdSlot } from '../components/AdSlot';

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
      <div className="page-head-row">
        <div>
          <span className="eyebrow-tag">PACKS &amp; DEBATE DIRECTORY</span>
          <h1 className="page-title">
            {STARTER_PACKS.length} Starter Packs &amp; {GROUP_SUGGESTIONS.length} Group Topics
          </h1>
          <p className="page-sub">
            Launch any pack as a live multiplayer blind room or test your contrarian rating solo vs.
            the global crowd.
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

      <div className="category-filter-row" role="tablist" aria-label="Category filter">
        {(['All', ...SUGGESTION_CATEGORIES] as const).map((cat) => (
          <button
            key={cat}
            type="button"
            role="tab"
            aria-selected={category === cat}
            className={`filter-pill ${category === cat ? 'is-active' : ''}`}
            onClick={() => setCategory(cat)}
          >
            {cat}
          </button>
        ))}
      </div>

      <section>
        <div className="section-head-row">
          <h2 className="section-title">Curated Starter Packs ({packs.length})</h2>
        </div>
        <div className="packs-grid">
          {packs.map((pack) => (
            <article key={pack.id} className="pack-card">
              <div className="pack-card-stripe" style={{ backgroundColor: pack.accentColor }} />
              <div className="pack-card-body">
                <div className="pack-card-meta">
                  <span className="pack-cat">{pack.category}</span>
                  <span className="mono-dim">{pack.items.length} contenders</span>
                </div>
                <h3>{pack.title}</h3>
                <p>{pack.tagline}</p>
                <div className="pack-card-actions">
                  <Link
                    to={`/create?pack=${encodeURIComponent(pack.id)}`}
                    className="btn btn-primary btn-xs"
                  >
                    <Lock size={12} aria-hidden="true" />
                    <span>Host Room</span>
                  </Link>
                  <Link to={`/solo/${pack.slug}`} className="btn btn-secondary btn-xs">
                    <Crosshair size={12} aria-hidden="true" />
                    <span>Solo vs. Crowd</span>
                  </Link>
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>

      <AdSlot variant="leaderboard" placement="packs-mid" />

      <section>
        <div className="section-head-row">
          <h2 className="section-title">Ready-to-Rank Group Chat Suggestions ({suggestions.length})</h2>
        </div>
        <div className="suggestions-grid">
          {suggestions.map((sug) => (
            <Link
              key={sug.id}
              to={`/create?suggestion=${encodeURIComponent(sug.id)}`}
              className="suggestion-card"
            >
              <div className="suggestion-top">
                <span className="pack-cat">{sug.category}</span>
                <span className="mono-dim">{sug.items.length} items</span>
              </div>
              <h3>{sug.title}</h3>
              <p>{sug.tagline}</p>
              <span className="suggestion-cta">
                Launch in Builder <ArrowRight size={13} aria-hidden="true" />
              </span>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
