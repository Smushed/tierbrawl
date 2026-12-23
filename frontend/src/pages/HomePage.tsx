import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Play, Plus, Shuffle, Users } from 'lucide-react';
import '../styles/home.css';
import '../styles/packs.css';
import { getStarterPack, STARTER_PACKS } from '../../../shared/packs';
import { getDailySpotlight, SUGGESTION_CATEGORIES } from '../../../shared/suggestions';
import type { RoomListItem, StarterPack, SuggestionCategory } from '../../../shared/types';
import { QuickHostModal } from '../components/QuickHostModal';
import { StarterPackCard } from '../components/StarterPackCard';
import { api, sendTelemetry } from '../lib/api';
import { CATEGORY_COVER_ART, getFeaturedHomePacks, pickRandomPack } from '../lib/packHints';

const HOME_TABS: ReadonlyArray<SuggestionCategory | 'All'> = ['All', ...SUGGESTION_CATEGORIES];

const ALL_MOSAIC_ARTS = SUGGESTION_CATEGORIES.slice(0, 4).map((cat) => CATEGORY_COVER_ART[cat]);

interface HeroPreviewRow {
  tier: string;
  bg: string;
  fg: string;
  tiles: Array<{ lookupName: string; shortName: string }>;
  flag?: { label: string; tone: 'gold' | 'crimson' };
}

const HERO_PREVIEW_ROWS: readonly HeroPreviewRow[] = [
  {
    tier: 'S',
    bg: '#C9241D',
    fg: '#FFFFFF',
    tiles: [
      { lookupName: 'Chick-fil-A', shortName: 'Chick-fil-A' },
      { lookupName: 'In-N-Out Burger', shortName: 'In-N-Out' },
    ],
    flag: { label: 'CFA 6/6', tone: 'gold' },
  },
  {
    tier: 'A',
    bg: '#FF7A1A',
    fg: '#0A0A0C',
    tiles: [
      { lookupName: "Culver's", shortName: "Culver's" },
      { lookupName: 'Popeyes', shortName: 'Popeyes' },
    ],
    flag: { label: 'SPLIT', tone: 'crimson' },
  },
  {
    tier: 'F',
    bg: '#525260',
    fg: '#F5F5F0',
    tiles: [{ lookupName: 'Subway', shortName: 'Subway' }],
  },
];

export function HomePage() {
  const navigate = useNavigate();
  const [joinCode, setJoinCode] = useState('');
  const [activeCategory, setActiveCategory] = useState<SuggestionCategory | 'All'>('All');
  const [publicRooms, setPublicRooms] = useState<RoomListItem[]>([]);
  const [hostPack, setHostPack] = useState<StarterPack | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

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

  const spotlightThumbs = useMemo(
    () => spotlight.pack.items.filter((it) => Boolean(it.imageUrl)).slice(0, 3),
    [spotlight.pack.items]
  );

  // All tab: 6 balanced cross-category flagship packs (excluding today's Daily Debate).
  // Category tabs: all packs in that category so nothing is ever split or hidden.
  const visiblePacks = useMemo(() => {
    if (activeCategory === 'All') {
      return getFeaturedHomePacks(STARTER_PACKS, spotlight.pack.id);
    }
    return STARTER_PACKS.filter((p) => p.category === activeCategory);
  }, [activeCategory, spotlight.pack.id]);

  useEffect(() => {
    const prevTitle = document.title;
    document.title = 'Tier Brawl — Multiplayer Blind Tier-List & Consensus Reveal';
    return () => {
      document.title = prevTitle;
    };
  }, []);

  useEffect(() => {
    void api
      .getPublicRooms()
      .then((res) => setPublicRooms(res.rooms))
      .catch(() => {});
  }, []);

  const handleCodeJoin = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = joinCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (clean.length < 4) return;
    navigate(`/r/${clean}`);
  };

  const handlePlayRandom = () => {
    const pool =
      activeCategory === 'All'
        ? STARTER_PACKS
        : STARTER_PACKS.filter((p) => p.category === activeCategory);
    const pick = pickRandomPack(pool.length > 0 ? pool : STARTER_PACKS);
    if (!pick) return;
    sendTelemetry('home.surprise_us', { packId: pick.id });
    navigate(`/solo/${pick.slug}`);
  };

  const selectCategoryTab = (cat: SuggestionCategory | 'All', idx: number, focus = false) => {
    setActiveCategory(cat);
    const btn = tabRefs.current[idx];
    if (btn) {
      if (focus) btn.focus();
      btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % HOME_TABS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + HOME_TABS.length) % HOME_TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = HOME_TABS.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      selectCategoryTab(HOME_TABS[nextIdx]!, nextIdx, true);
    }
  };

  return (
    <div className="home-flow">
      {/* Hero: Punchy War-Room Headline + Arcade Below-Art Revealed Board Preview */}
      <section className="hero-band">
        <div className="container hero-grid">
          <div className="hero-copy">
            <h1 className="hero-title">Tier Lists With Friends.</h1>
            <p className="hero-sub">
              Rank in secret. Reveal at once. Expose the worst takes.
            </p>

            <div className="hero-cta-row">
              <Link to="/packs?mode=host" className="btn btn-primary btn-lg">
                <span>Start a Room</span>
                <ArrowRight size={16} strokeWidth={2.2} aria-hidden="true" />
              </Link>
              <Link to={`/solo/${spotlight.pack.slug}`} className="hero-alt-link">
                Play Solo
              </Link>
            </div>

            <form className="hero-join-strip" onSubmit={handleCodeJoin}>
              <label htmlFor="hero-code-input" className="hero-join-label">
                <span className="sr-only">Join </span>CODE
              </label>
              <div className="hero-join-controls">
                <input
                  id="hero-code-input"
                  type="text"
                  inputMode="text"
                  autoCapitalize="characters"
                  maxLength={8}
                  placeholder="K7M9P2"
                  value={joinCode}
                  onChange={(e) =>
                    setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
                  }
                />
                <button
                  type="submit"
                  className="btn btn-secondary btn-sm"
                  disabled={joinCode.trim().length < 4}
                >
                  Join
                </button>
              </div>
            </form>
          </div>

          {/* Compact Subordinated Revealed Board Preview */}
          <figure className="hero-verdict">
            <figcaption className="sr-only">
              Example revealed Fast Food Chains tier list
            </figcaption>
            <div className="verdict-chrome">
              <span className="verdict-room-id">Fast Food Chains</span>
              <div className="verdict-chrome-meta">
                <span className="verdict-status">6/6 locked</span>
                <Link to="/solo/fast-food-chains" className="verdict-rank-link">
                  <span>
                    Rank this<span className="sr-only">: Fast Food Chains</span>
                  </span>
                  <ArrowRight size={12} strokeWidth={2.2} aria-hidden="true" />
                </Link>
              </div>
            </div>

            <div className="mini-tier-stack">
              {HERO_PREVIEW_ROWS.map((row) => (
                <div key={row.tier} className="mini-tier-row">
                  <span className="mini-stamp" style={{ background: row.bg, color: row.fg }}>
                    {row.tier}
                  </span>
                  <div className="hero-preview-tiles">
                    {row.tiles.map(({ lookupName, shortName }) => {
                      const art = heroArt.get(lookupName);
                      return (
                        <div key={lookupName} className="hero-preview-tile">
                          {art && (
                            <span
                              className={`hero-preview-art ${art.fit === 'contain' ? 'is-fit-contain' : ''}`}
                            >
                              <img
                                src={art.url}
                                alt=""
                                width={56}
                                height={56}
                                fetchPriority="high"
                                decoding="async"
                                onError={(e) => {
                                  e.currentTarget.style.display = 'none';
                                }}
                              />
                            </span>
                          )}
                          <span className="hero-preview-name">{shortName}</span>
                        </div>
                      );
                    })}
                    {row.flag && (
                      <span className={`hero-row-flag is-${row.flag.tone}`}>{row.flag.label}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="verdict-callout">
              <p>
                <strong>@Jordan</strong> put <strong>In-N-Out</strong> in F · Room consensus S
              </p>
            </div>
          </figure>
        </div>
      </section>

      {/* Daily Debate Band */}
      <section className="spotlight-band" aria-label="Daily debate spotlight">
        <div className="container spotlight-inner">
          <div className="spotlight-lead">
            {spotlightThumbs.length > 0 && (
              <div className="spotlight-thumbs" aria-hidden="true">
                {spotlightThumbs.map((it) => (
                  <span
                    key={it.id}
                    className={`spotlight-thumb ${it.imageFit === 'contain' ? 'is-fit-contain' : ''}`}
                  >
                    <img
                      src={it.imageUrl}
                      alt=""
                      width={48}
                      height={48}
                      loading="lazy"
                      decoding="async"
                      onError={(e) => {
                        e.currentTarget.style.display = 'none';
                      }}
                    />
                  </span>
                ))}
              </div>
            )}
            <div className="spotlight-copy">
              <span className="spotlight-eyebrow">
                Today&apos;s Board · {spotlight.pack.items.length} contenders
              </span>
              <h2 className="spotlight-title">{spotlight.pack.title}</h2>
              <p className="spotlight-hook">{spotlight.promptHook}</p>
            </div>
          </div>

          <div className="spotlight-actions">
            <Link to={`/solo/${spotlight.pack.slug}`} className="btn btn-secondary">
              <Play size={14} strokeWidth={2.3} aria-hidden="true" />
              <span>Play Solo</span>
            </Link>
            <button
              type="button"
              className="btn btn-host-framed"
              onClick={() => setHostPack(spotlight.pack)}
            >
              <Users size={14} strokeWidth={2.2} aria-hidden="true" />
              <span>Host Room</span>
            </button>
          </div>
        </div>
      </section>

      {/* Unified Packs Catalog with Visual Category Cards */}
      <section className="home-section">
        <div className="container">
          <div className="section-head-row packs-home-top">
            <div className="section-title-group">
              <h2 className="section-title">Packs</h2>
              <button type="button" className="inline-shuffle-btn" onClick={handlePlayRandom}>
                <Shuffle size={13} aria-hidden="true" />
                <span>Play Random</span>
              </button>
              <Link to="/create?custom=1" className="inline-shuffle-btn">
                <Plus size={13} strokeWidth={2.4} aria-hidden="true" />
                <span>Custom Board</span>
              </Link>
            </div>
            <Link to="/packs" className="section-text-link">
              <span>All {STARTER_PACKS.length} packs</span>
              <ArrowRight size={15} aria-hidden="true" />
            </Link>
          </div>

          <div
            className="cat-card-tabs"
            role="tablist"
            aria-label="Filter packs by category"
          >
            {HOME_TABS.map((cat, idx) => {
              const isSelected = activeCategory === cat;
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
                  className={`cat-card-tab ${isSelected ? 'is-active' : ''}`}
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
                  <span className="cat-card-label">{cat}</span>
                </button>
              );
            })}
          </div>

          <div className="packs-grid" id="home-packs-grid">
            {visiblePacks.map((pack) => (
              <StarterPackCard key={pack.id} pack={pack} onHostPack={setHostPack} />
            ))}
          </div>

          {activeCategory === 'All' && (
            <div className="section-more-row">
              <Link to="/packs" className="section-text-link">
                <span>Browse all {STARTER_PACKS.length} packs</span>
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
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
                    <span className="board-status-tag">REVEALED</span>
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

      <QuickHostModal
        open={Boolean(hostPack)}
        pack={hostPack}
        onClose={() => setHostPack(null)}
      />
    </div>
  );
}
