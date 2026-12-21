import React from 'react';
import { Link } from 'react-router-dom';
import { Play, Users } from 'lucide-react';
import type { StarterPack } from '../../../shared/types';
import { pickContrastInk } from '../lib/color';
import { getPackHintItems, getPackMosaicItems } from '../lib/packHints';

export interface StarterPackCardProps {
  pack: StarterPack;
  query?: string;
  onHostPack?: (pack: StarterPack) => void;
}

export function StarterPackCard({ pack, query = '', onHostPack }: StarterPackCardProps) {
  const { visible } = getPackHintItems(pack, query, 4);
  const mosaicItems = getPackMosaicItems(pack, visible);
  const mosaicRemaining = Math.max(0, pack.items.length - mosaicItems.length);
  const accentInk = pickContrastInk(pack.accentColor);

  return (
    <article
      className="pack-sleeve"
      style={
        {
          '--pack-accent': pack.accentColor,
          '--pack-accent-ink': accentInk,
        } as React.CSSProperties
      }
    >
      {/* 4-Tile Visual Mosaic Banner (100% first-party WebP, 0ms CDN load) or Editorial Accent Fallback */}
      <Link
        to={`/solo/${pack.slug}`}
        className="pack-mosaic-link"
        aria-label={`Play ${pack.title} solo`}
      >
        {mosaicItems.length >= 2 ? (
          <div className="pack-mosaic-banner" aria-hidden="true">
            {mosaicItems.map((item, idx) => (
              <div
                key={item.id}
                className={`pack-mosaic-cell ${item.imageFit === 'contain' ? 'is-fit-contain' : ''}`}
              >
                <img src={item.imageUrl} alt="" loading="lazy" decoding="async" />
                {idx === mosaicItems.length - 1 && mosaicRemaining > 0 && (
                  <span className="pack-mosaic-more">+{mosaicRemaining}</span>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="pack-fallback-banner" aria-hidden="true">
            <span className="pack-fallback-rail" />
            <div className="pack-fallback-copy">
              <span className="pack-fallback-kicker">{pack.category}</span>
              <span className="pack-fallback-wordmark">{pack.shortTitle}</span>
            </div>
            <span className="pack-mosaic-more">{pack.items.length}</span>
          </div>
        )}
      </Link>

      <div className="pack-sleeve-body">
        <div className="pack-sleeve-meta">
          <span className="pack-sleeve-cat">{pack.category}</span>
          <span className="pack-sleeve-sep" aria-hidden="true">
            ·
          </span>
          <span className="pack-sleeve-count">{pack.items.length}</span>
        </div>

        <h3 className="pack-sleeve-title">
          <Link to={`/solo/${pack.slug}`} className="pack-title-link">
            {pack.title}
          </Link>
        </h3>
      </div>

      <footer className="pack-sleeve-foot">
        <Link to={`/solo/${pack.slug}`} className="pack-foot-action">
          <Play size={13} strokeWidth={2.3} aria-hidden="true" />
          <span>
            Play Solo<span className="sr-only">: {pack.title}</span>
          </span>
        </Link>
        {onHostPack ? (
          <button
            type="button"
            className="pack-foot-action is-primary"
            onClick={() => onHostPack(pack)}
          >
            <Users size={13} strokeWidth={2.2} aria-hidden="true" />
            <span>
              Host Room<span className="sr-only">: {pack.title}</span>
            </span>
          </button>
        ) : (
          <Link
            to={`/create?pack=${encodeURIComponent(pack.id)}`}
            className="pack-foot-action is-primary"
          >
            <Users size={13} strokeWidth={2.2} aria-hidden="true" />
            <span>
              Host Room<span className="sr-only">: {pack.title}</span>
            </span>
          </Link>
        )}
      </footer>
    </article>
  );
}
