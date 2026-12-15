import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Flame, Shuffle, Users } from 'lucide-react';
import { getStarterPack, STARTER_PACKS } from '../../../shared/packs';
import {
  getDailySpotlight,
  GROUP_SUGGESTIONS,
  SUGGESTION_CATEGORIES,
} from '../../../shared/suggestions';
import type { RoomListItem, SuggestionCategory } from '../../../shared/types';
import { AdSlot } from '../components/AdSlot';
import { StarterPackCard } from '../components/StarterPackCard';
import { api, sendTelemetry } from '../lib/api';

export function HomePage() {
  const navigate = useNavigate();
  const [joinCode, setJoinCode] = useState('');
  const [activeCategory, setActiveCategory] = useState<SuggestionCategory | 'All'>('All');
  const [showAllSuggestions, setShowAllSuggestions] = useState(false);
  const [publicRooms, setPublicRooms] = useState<RoomListItem[]>([]);

  const spotlight = useMemo(() => getDailySpotlight(), []);

  // Resolve bundled first-party thumbnails for the Fast Food hero preview board
  const heroArt = useMemo(() => {
    const ff = getStarterPack('fast-food-chains');
    const byName = new Map<string, { url: string; fit?: 'cover' | 'contain' }>();
    for (const it of ff?.items ?? []) {
      if (it.imageUrl) byName.set(it.name, { url: it.imageUrl, fit: it.imageFit });
    }
    return byName;
  }, []);

  // Show 6 distinct starter packs (2x3 grid) without duplicating today's Daily Debate spotlight
  const featuredPacks = useMemo(
    () => STARTER_PACKS.filter((p) => p.id !== spotlight.pack.id).slice(0, 6),
    [spotlight.pack.id]
  );

  useEffect(() => {
    void api
      .getPublicRooms()
      .then((res) => setPublicRooms(res.rooms))
      .catch(() => {});
  }, []);

  const filteredSuggestions = useMemo(() => {
    if (activeCategory === 'All') return GROUP_SUGGESTIONS;
    return GROUP_SUGGESTIONS.filter((s) => s.category === activeCategory);
  }, [activeCategory]);

  const visibleSuggestions = useMemo(() => {
    if (activeCategory !== 'All' || showAllSuggestions) return filteredSuggestions;
    return filteredSuggestions.slice(0, 10);
  }, [activeCategory, filteredSuggestions, showAllSuggestions]);

  const handleCodeJoin = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = joinCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (clean.length < 4) return;
    navigate(`/r/${clean}`);
  };

  const handleRandomDebate = () => {
    const allChoices = [
      ...STARTER_PACKS.map((p) => `/create?pack=${encodeURIComponent(p.id)}`),
      ...GROUP_SUGGESTIONS.map((s) => `/create?suggestion=${encodeURIComponent(s.id)}`),
    ];
    const pick = allChoices[Math.floor(Math.random() * allChoices.length)] ?? '/create';
    sendTelemetry('home.surprise_us');
    navigate(pick);
  };

  return (
    <div className="home-flow">
      {/* Hero: Punchy War-Room Headline + Clean Highlighted Preview Board */}
      <section className="hero-band">
        <div className="container hero-grid">
          <div className="hero-copy">
            <h1 className="hero-title">
              Lock your tiers in secret.
              <br />
              Expose the worst takes.
            </h1>

            <div className="hero-cta-row">
              <Link to="/create" className="btn btn-primary btn-lg">
                <span>Start a Room</span>
                <ArrowRight size={18} strokeWidth={2.4} aria-hidden="true" />
              </Link>
              <Link to={`/solo/${spotlight.pack.slug}`} className="hero-alt-link">
                <span>or play solo</span>
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
            </div>

            <form className="hero-join-strip" onSubmit={handleCodeJoin}>
              <label htmlFor="hero-code-input" className="hero-join-label">
                Join code
              </label>
              <div className="hero-join-controls">
                <input
                  id="hero-code-input"
                  type="text"
                  maxLength={8}
                  placeholder="K7M9P2"
                  value={joinCode}
                  onChange={(e) =>
                    setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
                  }
                />
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={joinCode.trim().length < 4}
                >
                  <span>Join</span>
                  <ArrowRight size={14} aria-hidden="true" />
                </button>
              </div>
            </form>
          </div>

          {/* Highlighted Revealed Board Preview */}
          <div className="hero-verdict" aria-label="Example revealed tier list">
            <div className="verdict-chrome">
              <span className="verdict-room-id">Fast Food Chains</span>
              <span className="verdict-status">6/6 players locked</span>
            </div>

            <div className="mini-tier-stack">
              <div className="mini-tier-row">
                <span className="mini-stamp" style={{ background: '#D92D42', color: '#FFFFFF' }}>
                  S
                </span>
                <div className="mini-pills">
                  <span className="mini-item is-lock">
                    {heroArt.get('Chick-fil-A') && (
                      <span
                        className={`mini-thumb ${
                          heroArt.get('Chick-fil-A')?.fit === 'contain' ? 'is-fit-contain' : ''
                        }`}
                      >
                        <img src={heroArt.get('Chick-fil-A')!.url} alt="" />
                      </span>
                    )}
                    <span>Chick-fil-A</span> <strong>UNANIMOUS</strong>
                  </span>
                  <span className="mini-item">
                    {heroArt.get('In-N-Out Burger') && (
                      <span
                        className={`mini-thumb ${
                          heroArt.get('In-N-Out Burger')?.fit === 'contain' ? 'is-fit-contain' : ''
                        }`}
                      >
                        <img src={heroArt.get('In-N-Out Burger')!.url} alt="" />
                      </span>
                    )}
                    <span>In-N-Out</span> <em>4.8/5</em>
                  </span>
                </div>
              </div>
              <div className="mini-tier-row">
                <span className="mini-stamp" style={{ background: '#F97316', color: '#0B0D12' }}>
                  A
                </span>
                <div className="mini-pills">
                  <span className="mini-item">
                    {heroArt.get("Culver's") && (
                      <span
                        className={`mini-thumb ${
                          heroArt.get("Culver's")?.fit === 'contain' ? 'is-fit-contain' : ''
                        }`}
                      >
                        <img src={heroArt.get("Culver's")!.url} alt="" />
                      </span>
                    )}
                    <span>Culver&apos;s</span> <em>4.3/5</em>
                  </span>
                  <span className="mini-item">
                    {heroArt.get('Popeyes') && (
                      <span
                        className={`mini-thumb ${
                          heroArt.get('Popeyes')?.fit === 'contain' ? 'is-fit-contain' : ''
                        }`}
                      >
                        <img src={heroArt.get('Popeyes')!.url} alt="" />
                      </span>
                    )}
                    <span>Popeyes</span> <em>3.8/5</em>
                  </span>
                </div>
              </div>
              <div className="mini-tier-row">
                <span className="mini-stamp" style={{ background: '#F5C518', color: '#0B0D12' }}>
                  B
                </span>
                <div className="mini-pills">
                  <span className="mini-item is-warzone">
                    {heroArt.get('Taco Bell') && (
                      <span
                        className={`mini-thumb ${
                          heroArt.get('Taco Bell')?.fit === 'contain' ? 'is-fit-contain' : ''
                        }`}
                      >
                        <img src={heroArt.get('Taco Bell')!.url} alt="" />
                      </span>
                    )}
                    <span>Taco Bell</span> <strong>WAR ZONE</strong>
                  </span>
                  <span className="mini-item">
                    {heroArt.get("Wendy's") && (
                      <span
                        className={`mini-thumb ${
                          heroArt.get("Wendy's")?.fit === 'contain' ? 'is-fit-contain' : ''
                        }`}
                      >
                        <img src={heroArt.get("Wendy's")!.url} alt="" />
                      </span>
                    )}
                    <span>Wendy&apos;s</span> <em>3.0/5</em>
                  </span>
                </div>
              </div>
              <div className="mini-tier-row">
                <span className="mini-stamp" style={{ background: '#475063', color: '#F5F7FB' }}>
                  F
                </span>
                <div className="mini-pills">
                  <span className="mini-item is-lock">
                    {heroArt.get('Subway') && (
                      <span
                        className={`mini-thumb ${
                          heroArt.get('Subway')?.fit === 'contain' ? 'is-fit-contain' : ''
                        }`}
                      >
                        <img src={heroArt.get('Subway')!.url} alt="" />
                      </span>
                    )}
                    <span>Subway</span> <em>0.4/5</em>
                  </span>
                </div>
              </div>
            </div>

            <div className="verdict-callout">
              <span className="verdict-callout-label">
                <Flame size={13} aria-hidden="true" /> WILDEST TAKE · F VS S-TIER
              </span>
              <p>
                <strong>@Jordan</strong> put <strong>In-N-Out</strong> in F. The room went S.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Full-Bleed Obsidian Band: Daily Debate */}
      <section className="spotlight-band" aria-label="Daily debate spotlight">
        <div className="container spotlight-inner">
          <div className="spotlight-left">
            <span className="spotlight-kicker">
              DAILY DEBATE · {spotlight.dateKey} · {spotlight.pack.items.length} ITEMS
            </span>
            <h2 className="spotlight-title">{spotlight.pack.title}</h2>
            <div className="spotlight-sample-items">
              {spotlight.pack.items.slice(0, 6).map((it) => (
                <span key={it.id} className="sample-chip has-thumb">
                  {it.imageUrl && (
                    <span
                      className={`sample-chip-thumb ${it.imageFit === 'contain' ? 'is-fit-contain' : ''}`}
                    >
                      <img src={it.imageUrl} alt="" loading="lazy" />
                    </span>
                  )}
                  <span>{it.name}</span>
                </span>
              ))}
              <span className="sample-chip is-more">
                +{spotlight.pack.items.length - 6} more
              </span>
            </div>
          </div>
          <div className="spotlight-actions">
            <Link
              to={`/create?pack=${encodeURIComponent(spotlight.pack.id)}`}
              className="btn btn-primary btn-lg"
            >
              <span>Host This Board</span>
              <ArrowRight size={16} aria-hidden="true" />
            </Link>
            <Link to={`/solo/${spotlight.pack.slug}`} className="spotlight-solo-link">
              <span>Play solo vs. crowd</span>
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </div>
        </div>
      </section>

      {/* Starter Packs (3-Col High-Signal Contender Hint Cards) */}
      <section className="home-section">
        <div className="container">
          <div className="section-head-row">
            <h2 className="section-title">Starter Packs</h2>
            <Link to="/packs" className="section-text-link">
              <span>All {STARTER_PACKS.length} packs</span>
              <ArrowRight size={15} aria-hidden="true" />
            </Link>
          </div>

          <div className="packs-grid">
            {featuredPacks.map((pack) => (
              <StarterPackCard key={pack.id} pack={pack} />
            ))}
          </div>
        </div>
      </section>

      {/* Zero-CLS Ad / Custom Board Break */}
      <section className="home-section home-section-tight">
        <div className="container">
          <AdSlot variant="leaderboard" placement="home-mid" />
        </div>
      </section>

      {/* Borderless 2-Line Fight-Card Ledger: Debate Starters */}
      <section className="home-section">
        <div className="container">
          <div className="section-head-row">
            <div className="section-title-group">
              <h2 className="section-title">Debate Starters</h2>
              <button type="button" className="inline-shuffle-btn" onClick={handleRandomDebate}>
                <Shuffle size={13} aria-hidden="true" />
                <span>Random</span>
              </button>
            </div>
            <div className="category-tabs" role="tablist" aria-label="Filter topics by category">
              {(['All', ...SUGGESTION_CATEGORIES] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={activeCategory === cat}
                  className={`cat-tab ${activeCategory === cat ? 'is-active' : ''}`}
                  onClick={() => setActiveCategory(cat)}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          <div className="ledger-grid">
            {visibleSuggestions.map((sug, idx) => (
              <div key={sug.id} className="ledger-row ledger-row-split">
                <Link
                  to={`/create?suggestion=${encodeURIComponent(sug.id)}`}
                  className="ledger-row-link"
                >
                  <span className="ledger-num">{String(idx + 1).padStart(2, '0')}</span>
                  <div className="ledger-main">
                    <span className="ledger-title">{sug.title}</span>
                    <span className="ledger-preview">{sug.items.slice(0, 4).join(' · ')}</span>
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

          {activeCategory === 'All' && filteredSuggestions.length > 10 && (
            <div className="section-more-row">
              <button
                type="button"
                className="section-text-link"
                onClick={() => setShowAllSuggestions((v) => !v)}
              >
                <span>
                  {showAllSuggestions
                    ? 'Show fewer'
                    : `Show all ${filteredSuggestions.length} topics`}
                </span>
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Public Revealed Boards (when available) */}
      {publicRooms.length > 0 && (
        <section className="home-section">
          <div className="container">
            <div className="section-head-row">
              <h2 className="section-title">Recent Verdicts</h2>
            </div>
            <div className="public-rooms-grid">
              {publicRooms.slice(0, 6).map((room) => (
                <Link key={room.code} to={`/r/${room.code}`} className="board-summary-card">
                  <div className="board-summary-top">
                    <span className="pill pill-ink">REVEALED</span>
                    <span className="mono-dim">#{room.code}</span>
                  </div>
                  <h3>{room.title}</h3>
                  <div className="board-summary-foot">
                    <span>
                      <Users size={13} aria-hidden="true" /> {room.participantCount} ballots
                    </span>
                    <span>{room.itemCount} items</span>
                  </div>
                </Link>
              ))}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
