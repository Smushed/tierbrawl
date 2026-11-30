import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Crosshair,
  EyeOff,
  Flame,
  Lock,
  Plus,
  Shuffle,
  Trophy,
  Users,
  Zap,
} from 'lucide-react';
import { STARTER_PACKS } from '../../../shared/packs';
import {
  getDailySpotlight,
  GROUP_SUGGESTIONS,
  SUGGESTION_CATEGORIES,
} from '../../../shared/suggestions';
import type { RoomListItem, SuggestionCategory } from '../../../shared/types';
import { AdSlot } from '../components/AdSlot';
import { api, sendTelemetry } from '../lib/api';

export function HomePage() {
  const navigate = useNavigate();
  const [joinCode, setJoinCode] = useState('');
  const [activeCategory, setActiveCategory] = useState<SuggestionCategory | 'All'>('All');
  const [publicRooms, setPublicRooms] = useState<RoomListItem[]>([]);

  const spotlight = useMemo(() => getDailySpotlight(), []);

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

  const handleCodeJoin = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = joinCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (clean.length < 4) return;
    navigate(`/r/${clean}`);
  };

  const handleSurpriseMe = () => {
    const allChoices = [
      ...STARTER_PACKS.map((p) => `/create?pack=${encodeURIComponent(p.id)}`),
      ...GROUP_SUGGESTIONS.map((s) => `/create?suggestion=${encodeURIComponent(s.id)}`),
    ];
    const pick = allChoices[Math.floor(Math.random() * allChoices.length)] ?? '/create';
    sendTelemetry('home.surprise_us');
    navigate(pick);
  };

  return (
    <div className="page-stack">
      {/* Broadcast War Room Hero */}
      <section className="hero-band">
        <div className="container hero-grid">
          <div className="hero-copy">
            <div className="hero-kicker-row">
              <span className="pill pill-lime">LIVE BLIND RANKING</span>
              <span className="pill pill-dark">ZERO SIGNUP FOR GUESTS</span>
            </div>
            <h1 className="hero-title">
              LOCK YOUR TIERS IN SECRET.{' '}
              <span className="hero-accent">EXPOSE THE WORST TAKES.</span>
            </h1>
            <p className="hero-lead">
              Drop a 6-character link in Discord or the group chat. Everyone ranks 15–30 items S–F
              simultaneously with zero peeking, then Tier Brawl reveals the averaged consensus board,
              Wildest Hot Take, Biggest Hater, and Ballot Comparison Matrix.
            </p>

            <div className="hero-actions">
              <Link to="/create" className="btn btn-primary btn-lg">
                <Plus size={18} strokeWidth={2.7} aria-hidden="true" />
                <span>Start a War Room</span>
              </Link>
              <Link to={`/solo/${spotlight.pack.slug}`} className="btn btn-secondary btn-lg">
                <Crosshair size={18} aria-hidden="true" />
                <span>Play Solo vs. Crowd</span>
              </Link>
              <button type="button" className="btn btn-ghost btn-lg" onClick={handleSurpriseMe}>
                <Shuffle size={17} aria-hidden="true" />
                <span>Surprise Us</span>
              </button>
            </div>

            <form className="hero-join-bar" onSubmit={handleCodeJoin}>
              <label htmlFor="hero-code-input" className="hero-join-label">
                GOT AN INVITE CODE?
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
                  className="btn btn-accent"
                  disabled={joinCode.trim().length < 4}
                >
                  <span>Join Room</span>
                  <ArrowRight size={15} aria-hidden="true" />
                </button>
              </div>
            </form>
          </div>

          {/* Broadcast Preview Graphic */}
          <div className="hero-scoreboard" aria-label="Sample consensus reveal preview">
            <div className="scoreboard-chrome">
              <span className="live-dot" aria-hidden="true" />
              <span>BROADCAST PREVIEW // ROOM #FAST99</span>
              <span className="mono-lime">6/6 LOCKED</span>
            </div>

            <div className="mini-tier-stack">
              <div className="mini-tier-row">
                <span className="mini-stamp" style={{ background: '#FF3B5C', color: '#FFF' }}>
                  S
                </span>
                <div className="mini-pills">
                  <span className="mini-item">
                    In-N-Out <em>4.83</em>
                  </span>
                  <span className="mini-item is-lock">
                    Chick-fil-A <em>UNANIMOUS</em>
                  </span>
                </div>
              </div>
              <div className="mini-tier-row">
                <span className="mini-stamp" style={{ background: '#FF8A2B', color: '#090B10' }}>
                  A
                </span>
                <div className="mini-pills">
                  <span className="mini-item">
                    Culver&apos;s <em>4.33</em>
                  </span>
                  <span className="mini-item">
                    Popeyes <em>3.83</em>
                  </span>
                </div>
              </div>
              <div className="mini-tier-row">
                <span className="mini-stamp" style={{ background: '#FACC15', color: '#090B10' }}>
                  B
                </span>
                <div className="mini-pills">
                  <span className="mini-item is-hot">
                    Taco Bell <em>WAR ZONE</em>
                  </span>
                  <span className="mini-item">
                    Wendy&apos;s <em>3.00</em>
                  </span>
                </div>
              </div>
              <div className="mini-tier-row">
                <span className="mini-stamp" style={{ background: '#64748B', color: '#FFF' }}>
                  F
                </span>
                <div className="mini-pills">
                  <span className="mini-item">
                    Subway <em>0.67</em>
                  </span>
                </div>
              </div>
            </div>

            <div className="scoreboard-callout">
              <div className="scoreboard-callout-head">
                <Flame size={14} aria-hidden="true" />
                <span>WILDEST HOT TAKE • Δ 4.83 TIERS</span>
              </div>
              <p>
                <strong>@Jordan</strong> put <strong>In-N-Out</strong> in F-Tier while the room
                averaged S-Tier (4.83).
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 3-Step Flow Strip */}
      <section className="container flow-strip" aria-label="How Tier Brawl works">
        <div className="flow-card">
          <div className="flow-num">01</div>
          <div>
            <h3>Launch in 30 Seconds</h3>
            <p>
              Pick a curated pack or paste 15–30 custom items. Get a 6-character invite link with
              optional countdown clock.
            </p>
          </div>
        </div>
        <div className="flow-card">
          <div className="flow-num">02</div>
          <div>
            <h3>
              <EyeOff size={15} aria-hidden="true" /> 100% Blind Ranking
            </h3>
            <p>
              Friends join with just a nickname — zero signup. Opponent picks are redacted on the
              server until reveal.
            </p>
          </div>
        </div>
        <div className="flow-card">
          <div className="flow-num">03</div>
          <div>
            <h3>
              <Trophy size={15} aria-hidden="true" /> Consensus &amp; Superlatives
            </h3>
            <p>
              Averaged S–F board, Biggest Hater, Wildest Hot Take, comparison matrix, fan poll, and
              1200px PNG poster export.
            </p>
          </div>
        </div>
      </section>

      {/* Today's Debate Spotlight */}
      <section className="container">
        <div className="spotlight-card">
          <div className="spotlight-left">
            <div className="spotlight-eyebrow">
              <Zap size={14} aria-hidden="true" />
              <span>TODAY&apos;S DEBATE SPOTLIGHT • {spotlight.dateKey}</span>
            </div>
            <h2>{spotlight.pack.title}</h2>
            <p>{spotlight.promptHook}</p>
            <div className="spotlight-sample-items">
              {spotlight.pack.items.slice(0, 8).map((it) => (
                <span key={it.id} className="sample-chip">
                  {it.name}
                </span>
              ))}
              <span className="sample-chip is-more">
                +{spotlight.pack.items.length - 8} more
              </span>
            </div>
          </div>
          <div className="spotlight-actions">
            <Link
              to={`/create?pack=${encodeURIComponent(spotlight.pack.id)}`}
              className="btn btn-primary"
            >
              <Lock size={15} aria-hidden="true" />
              <span>Host Multiplayer Room</span>
            </Link>
            <Link to={`/solo/${spotlight.pack.slug}`} className="btn btn-secondary">
              <Crosshair size={15} aria-hidden="true" />
              <span>Rank Solo vs. Global Crowd</span>
            </Link>
          </div>
        </div>
      </section>

      {/* Curated Starter Packs */}
      <section className="container">
        <div className="section-head-row">
          <div>
            <span className="eyebrow-tag">CURATED STARTER PACKS</span>
            <h2 className="section-title">25–28 Contenders • Live Global Crowd Averages</h2>
          </div>
          <Link to="/packs" className="btn btn-ghost btn-sm">
            <span>View All {STARTER_PACKS.length} Packs</span>
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </div>

        <div className="packs-grid">
          {STARTER_PACKS.slice(0, 8).map((pack) => (
            <article key={pack.id} className="pack-card">
              <div className="pack-card-stripe" style={{ backgroundColor: pack.accentColor }} />
              <div className="pack-card-body">
                <div className="pack-card-meta">
                  <span className="pack-cat">{pack.category}</span>
                  <span className="mono-dim">{pack.items.length} items</span>
                </div>
                <h3>{pack.title}</h3>
                <p>{pack.tagline}</p>
                <div className="pack-card-actions">
                  <Link
                    to={`/create?pack=${encodeURIComponent(pack.id)}`}
                    className="btn btn-primary btn-xs"
                  >
                    Host Room
                  </Link>
                  <Link to={`/solo/${pack.slug}`} className="btn btn-secondary btn-xs">
                    Solo vs. Crowd
                  </Link>
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* Zero-CLS Ad / House Sponsor Slot */}
      <section className="container">
        <AdSlot variant="leaderboard" placement="home-mid" />
      </section>

      {/* Ready-to-Rank Group Chat Suggestions */}
      <section className="container">
        <div className="section-head-row">
          <div>
            <span className="eyebrow-tag">READY-TO-RANK TOPICS</span>
            <h2 className="section-title">18 Group Chat Debate Starters</h2>
          </div>
          <div className="category-filter-row" role="tablist" aria-label="Filter topics by category">
            {(['All', ...SUGGESTION_CATEGORIES] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={activeCategory === cat}
                className={`filter-pill ${activeCategory === cat ? 'is-active' : ''}`}
                onClick={() => setActiveCategory(cat)}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        <div className="suggestions-grid">
          {filteredSuggestions.map((sug) => (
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
                Load in Room Builder <ArrowRight size={13} aria-hidden="true" />
              </span>
            </Link>
          ))}
        </div>
      </section>

      {/* Public Revealed Boards (when available) */}
      {publicRooms.length > 0 && (
        <section className="container">
          <div className="section-head-row">
            <div>
              <span className="eyebrow-tag">PUBLIC CONSENSUS ARCHIVE</span>
              <h2 className="section-title">Recent Revealed War Rooms</h2>
            </div>
          </div>
          <div className="public-rooms-grid">
            {publicRooms.slice(0, 6).map((room) => (
              <Link key={room.code} to={`/r/${room.code}`} className="board-summary-card">
                <div className="board-summary-top">
                  <span className="pill pill-lime">REVEALED</span>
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
        </section>
      )}
    </div>
  );
}
