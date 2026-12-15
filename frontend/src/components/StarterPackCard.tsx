import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import type { StarterPack } from '../../../shared/types';
import { pickContrastInk } from '../lib/color';
import { getPackHintItems } from '../lib/packHints';

interface StarterPackCardProps {
  pack: StarterPack;
  query?: string;
}

export function StarterPackCard({ pack, query = '' }: StarterPackCardProps) {
  const { visible, remainingCount } = getPackHintItems(pack, query, 4);
  const accentInk = pickContrastInk(pack.accentColor);
  const mosaicItems = visible.filter((it) => Boolean(it.imageUrl)).slice(0, 4);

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
      {/* 4-Tile Visual Mosaic Banner (100% first-party WebP, 0ms CDN load) */}
      {mosaicItems.length >= 2 && (
        <div className="pack-mosaic-banner" aria-hidden="true">
          {mosaicItems.map((item, idx) => (
            <div
              key={item.id}
              className={`pack-mosaic-cell ${item.imageFit === 'contain' ? 'is-fit-contain' : ''}`}
            >
              <img src={item.imageUrl} alt="" loading="lazy" decoding="async" />
              {idx === mosaicItems.length - 1 && remainingCount > 0 && (
                <span className="pack-mosaic-more">+{remainingCount}</span>
              )}
            </div>
          ))}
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

        <h3 className="pack-sleeve-title">{pack.title}</h3>

        <div className="pack-hint-chips" aria-label={`Sample contenders in ${pack.title}`}>
          {visible.map((item) => (
            <span key={item.id} className="pack-hint-chip">
              {item.name}
            </span>
          ))}
          {remainingCount > 0 && <span className="pack-hint-more">+{remainingCount} more</span>}
        </div>
      </div>

      <div className="pack-sleeve-foot">
        <Link
          to={`/create?pack=${encodeURIComponent(pack.id)}`}
          className="pack-foot-action is-primary"
        >
          <span>Host Room</span>
          <ArrowRight size={13} aria-hidden="true" />
        </Link>
        <Link to={`/solo/${pack.slug}`} className="pack-foot-action">
          <span>Play Solo</span>
        </Link>
      </div>
    </article>
  );
}
