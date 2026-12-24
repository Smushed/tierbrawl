import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { Flame, Lock, Sparkles, Tv } from 'lucide-react';
import type { RoomPublicResponse, TierKey } from '../../../shared/types';
import { ItemTile } from '../components/ItemTile';
import { api, clearRoomEtagCache } from '../lib/api';
import { isEditorialPack } from '../lib/packHints';
import '../styles/board.css';
import '../styles/reveal.css';
import '../styles/overlay.css';

export function OverlayPage() {
  const { code = '' } = useParams<{ code: string }>();
  const upperCode = code.trim().toUpperCase();
  const [searchParams] = useSearchParams();
  const bgMode = searchParams.get('bg') === 'carbon' ? 'carbon' : 'transparent';

  const [room, setRoom] = useState<RoomPublicResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const versionRef = useRef<number>(-1);

  useEffect(() => {
    const prevTitle = document.title;
    document.title = room
      ? `${room.title} — OBS Overlay | Tier Brawl`
      : `OBS Broadcast Overlay #${upperCode} | Tier Brawl`;
    return () => {
      document.title = prevTitle;
    };
  }, [room, upperCode]);

  // Enforce true transparent canvas on html & body for OBS Browser Source (?bg=transparent)
  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const prevHtmlBg = html.style.background;
    const prevBodyBg = body.style.background;
    if (bgMode === 'transparent') {
      html.style.background = 'transparent';
      body.style.background = 'transparent';
    } else {
      html.style.background = '';
      body.style.background = '';
    }
    return () => {
      html.style.background = prevHtmlBg;
      body.style.background = prevBodyBg;
    };
  }, [bgMode]);

  const fetchSnapshot = useCallback(async () => {
    if (!upperCode) return;
    try {
      const res = await api.getRoom(upperCode, { useEtag: false, peek: true });
      if (versionRef.current >= 0 && res.room.version < versionRef.current) {
        return;
      }
      versionRef.current = res.room.version;
      setRoom(res.room);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach room.');
    }
  }, [upperCode]);

  useEffect(() => {
    versionRef.current = -1;
    setRoom(null);
    setError(null);
    clearRoomEtagCache(upperCode);
    void fetchSnapshot();
  }, [fetchSnapshot, upperCode]);

  const isShowtimeActive = Boolean(
    room?.phase === 'revealed' &&
      room.showtimeStage !== null &&
      room.showtimeStage !== undefined
  );

  useEffect(() => {
    if (!upperCode) return;
    const intervalMs = isShowtimeActive ? 1200 : 4000;
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        void fetchSnapshot();
      }
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [fetchSnapshot, isShowtimeActive, upperCode]);

  const showtimeOrder = useMemo<TierKey[]>(
    () => (room ? [...room.tiers].reverse().map((t) => t.key) : []),
    [room]
  );

  const isTierRevealed = (key: TierKey): boolean => {
    if (!room || room.showtimeStage === null || room.showtimeStage === undefined) return true;
    const idx = showtimeOrder.indexOf(key);
    return idx < room.showtimeStage;
  };

  const rootClass = `obs-overlay-root ${bgMode === 'carbon' ? 'is-carbon' : ''}`;

  if (error && !room) {
    return (
      <div className={rootClass} data-obs-overlay data-obs-bg={bgMode}>
        <div className="obs-overlay-ticker" role="status">
          <span className="obs-ticker-badge">
            <Tv size={13} aria-hidden="true" /> OBS OVERLAY
          </span>
          <span className="obs-ticker-title">Room #{upperCode} unavailable</span>
        </div>
      </div>
    );
  }

  if (!room) {
    return (
      <div className={rootClass} data-obs-overlay data-obs-bg={bgMode}>
        <div className="obs-overlay-ticker" role="status">
          <span className="obs-ticker-badge">
            <Tv size={13} aria-hidden="true" /> CONNECTING
          </span>
          <span className="obs-ticker-title">Tier Brawl Overlay</span>
        </div>
      </div>
    );
  }

  // ---- RANKING PHASE: Sleek Compact Live Lock-In Ticker ----
  if (room.phase === 'ranking' || !room.consensus) {
    return (
      <div className={rootClass} data-obs-overlay data-obs-bg={bgMode} data-obs-phase="ranking">
        <div className="obs-overlay-ticker" role="status" aria-live="polite" data-obs-ticker>
          <span className="obs-ticker-badge">BLIND RANKING</span>
          <span className="obs-ticker-title">{room.title}</span>
          <span className="obs-ticker-count" data-obs-lock-count>
            {room.progress.lockedCount}/{room.progress.joinedCount} LOCKED
          </span>
          {!room.streamerMode && (
            <span className="obs-overlay-brand" data-obs-room-code>
              #{room.code}
            </span>
          )}
        </div>
      </div>
    );
  }

  // ---- REVEALED PHASE: Full-Stage Broadcast Board Synced to Host Showtime ----
  const consensus = room.consensus;
  const isEditorial = isEditorialPack(room.packId);
  const hasAnyImages = room.items.some((it) => Boolean(it.imageUrl));
  const boardMode = hasAnyImages ? 'visual' : 'text';
  const isDenseBoard = room.items.length >= 28;
  const allShowtimeUnveiled =
    room.showtimeStage === null ||
    room.showtimeStage === undefined ||
    room.showtimeStage >= showtimeOrder.length;
  const wildestAward =
    consensus.superlatives.find((a) => a.id === 'wildestHotTake') ??
    consensus.superlatives[0] ??
    null;

  return (
    <div className={rootClass} data-obs-overlay data-obs-bg={bgMode} data-obs-phase="revealed">
      <section className="obs-overlay-board-wrap" aria-label="Broadcast consensus board">
        <div className="obs-overlay-head">
          <h1>{room.title}</h1>
          <span className="obs-overlay-brand">
            {isShowtimeActive && !allShowtimeUnveiled ? (
              <>
                <Sparkles size={13} aria-hidden="true" /> LIVE SHOWTIME ·{' '}
              </>
            ) : null}
            {consensus.activeBallotCount}{' '}
            {consensus.activeBallotCount === 1 ? 'BALLOT' : 'BALLOTS'} ·{' '}
            {consensus.averageAgreementPct}% SYNC
            {!room.streamerMode ? ` · #${room.code}` : ''}
          </span>
        </div>

        <div
          className={`tier-board is-revealed ${boardMode === 'text' ? 'is-text-board' : 'is-visual-board'} ${
            isDenseBoard ? 'is-compact-board' : ''
          }`}
        >
          {room.tiers.map((tier) => {
            const rowEntries = consensus.tiers[tier.key] ?? [];
            const masked = !isTierRevealed(tier.key);
            const isEmpty = rowEntries.length === 0;
            return (
              <div
                key={tier.key}
                className={`tier-row ${isEmpty && !masked ? 'is-empty-row' : ''} ${
                  masked ? 'is-showtime-sealed' : ''
                }`}
                data-obs-tier={tier.key}
                data-obs-sealed={masked ? 'true' : 'false'}
              >
                <div
                  className="tier-stamp"
                  style={{ backgroundColor: tier.color, color: tier.textColor }}
                >
                  <span className="tier-letter">{tier.label}</span>
                  {tier.subtitle && <span className="tier-sub">{tier.subtitle}</span>}
                </div>
                <div className="tier-dropzone">
                  {masked ? (
                    <span className="showtime-sealed-hint">
                      <Lock size={13} aria-hidden="true" /> Sealed ({rowEntries.length}{' '}
                      {rowEntries.length === 1 ? 'contender' : 'contenders'})
                    </span>
                  ) : isEmpty ? (
                    <span className="tier-empty-hint">-</span>
                  ) : (
                    rowEntries.map((entry) => (
                      <ItemTile
                        key={entry.item.id}
                        item={entry.item}
                        compact={isDenseBoard}
                        boardMode={boardMode}
                        labelMode="scrim"
                        editorialArt={isEditorial}
                        scoreLabel={entry.mean !== null ? `${entry.mean.toFixed(1)}/5` : null}
                        badge={entry.badge}
                      />
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {allShowtimeUnveiled && wildestAward && (
        <div className="obs-drama-callout" role="status" data-obs-drama-callout>
          <Flame size={18} aria-hidden="true" />
          <strong>{wildestAward.title.toUpperCase()}:</strong>
          <span>
            {wildestAward.subjectName} — {wildestAward.callout}
          </span>
        </div>
      )}
    </div>
  );
}
