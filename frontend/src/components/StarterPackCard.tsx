import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import type { StarterPack } from '../../../shared/types';
import { pickContrastInk } from '../lib/color';
import { getPackHintItems, getPackMosaicItems } from '../lib/packHints';

interface StarterPackCardProps {
  pack: StarterPack;
  query?: string;
}

export function StarterPackCard({ pack, query = '' }: StarterPackCardProps) {
  const avgNameLen =
    pack.items.length > 0
      ? pack.items.reduce((sum, it) => sum + it.name.length, 0) / pack.items.length
      : 0;
  const maxChips = avgNameLen > 20 ? 3 : 4;

  const { visible, remainingCount } = getPackHintItems(pack, query, maxChips);
  const mosaicHints = maxChips < 4 ? getPackHintItems(pack, query, 4).visible : visible;
  const mosaicItems = getPackMosaicItems(pack, mosaicHints);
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
      {/* 4-Tile Visual Mosaic Banner (100% first-party WebP, 0ms CDN load) or 4:1 Accent Fallback */}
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

      <div className="pack-sleeve-body">
        <div className="pack-sleeve-meta">
          <span className="pack-sleeve-cat">
            <span className="pack-cat-dot" aria-hidden="true" />
            <span>{pack.category}</span>
          </span>
          <span className="pack-sleeve-count">{pack.items.length} items</span>
        </div>

        <h3 className="pack-sleeve-title">
          <Link to={`/solo/${pack.slug}`} className="pack-title-link">
            {pack.title}
          </Link>
        </h3>

        <div className="pack-hint-chips" aria-label={`Sample contenders in ${pack.title}`}>
          {visible.map((item) => (
            <span key={item.id} className="pack-hint-chip">
              {item.name}
            </span>
          ))}
          {remainingCount > 0 && <span className="pack-hint-more">+{remainingCount} more</span>}
        </div>
      </div>

      <footer className="pack-sleeve-foot">
        <Link
          to={`/create?pack=${encodeURIComponent(pack.id)}`}
          className="pack-foot-action is-primary"
        >
          <span>
            Host Room<span className="sr-only">: {pack.title}</span>
          </span>
          <ArrowRight size={13} aria-hidden="true" />
        </Link>
        <Link to={`/solo/${pack.slug}`} className="pack-foot-action">
          <span>
            Play Solo<span className="sr-only">: {pack.title}</span>
          </span>
        </Link>
      </footer>
    </article>
  );
}
