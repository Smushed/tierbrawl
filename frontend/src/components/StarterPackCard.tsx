import React from 'react';
import { Link } from 'react-router-dom';
import { Play, Users } from 'lucide-react';
import type { StarterPack } from '../../../shared/types';
import { pickContrastInk } from '../lib/color';
import { getPackHintItems, getPackMosaicItems } from '../lib/packHints';

export interface StarterPackCardProps {
  pack: StarterPack;
  query?: string;
  mode?: 'browse' | 'host' | 'solo';
  onHostPack?: (pack: StarterPack) => void;
}

export function StarterPackCard({
  pack,
  query = '',
  mode = 'browse',
  onHostPack,
}: StarterPackCardProps) {
  const { visible } = getPackHintItems(pack, query, 4);
  const mosaicItems = getPackMosaicItems(pack, visible);
  const mosaicRemaining = Math.max(0, pack.items.length - mosaicItems.length);
  const accentInk = pickContrastInk(pack.accentColor);
  const isEditorial = pack.artStyle === 'editorial';
  const editorialChips = pack.items.slice(0, 3).map((item) => item.name);
  const isHostMode = mode === 'host' && Boolean(onHostPack);

  const bannerInner = isEditorial ? (
    <div className="pack-editorial-banner">
      <span className="pack-editorial-rail" aria-hidden="true" />
      <div className="pack-editorial-top">
        <span className="pack-editorial-cat">{pack.category}</span>
        <span className="pack-editorial-count">{pack.items.length}</span>
      </div>
      <div className="pack-editorial-title">{pack.shortTitle}</div>
      <div className="pack-editorial-chips">
        {editorialChips.map((name) => (
          <span key={name} className="pack-editorial-chip">
            {name}
          </span>
        ))}
      </div>
    </div>
  ) : mosaicItems.length >= 2 ? (
    <div className="pack-mosaic-banner">
      {mosaicItems.map((item, idx) => (
        <div
          key={item.id}
          className={`pack-mosaic-cell ${item.imageFit === 'contain' ? 'is-fit-contain' : ''}`}
        >
          <img
            src={item.imageUrl}
            alt=""
            width={96}
            height={96}
            loading="lazy"
            decoding="async"
            onError={(e) => {
              e.currentTarget.style.display = 'none';
            }}
          />
          {idx === mosaicItems.length - 1 && mosaicRemaining > 0 && (
            <span className="pack-mosaic-more">+{mosaicRemaining}</span>
          )}
        </div>
      ))}
    </div>
  ) : (
    <div className="pack-fallback-banner">
      <span className="pack-fallback-rail" />
      <div className="pack-fallback-copy">
        <span className="pack-fallback-kicker">{pack.category}</span>
        <span className="pack-fallback-wordmark">{pack.shortTitle}</span>
      </div>
      <span className="pack-mosaic-more">{pack.items.length}</span>
    </div>
  );

  return (
    <article
      className={`pack-sleeve ${isHostMode ? 'is-host-mode' : ''}`}
      style={
        {
          '--pack-accent': pack.accentColor,
          '--pack-accent-ink': accentInk,
        } as React.CSSProperties
      }
    >
      {/* Visual Banner: Editorial sleeve for poster packs, 4-tile photo mosaic otherwise */}
      {isHostMode ? (
        <button
          type="button"
          className="pack-mosaic-link pack-mosaic-btn"
          tabIndex={-1}
          aria-hidden="true"
          onClick={() => onHostPack?.(pack)}
        >
          {bannerInner}
        </button>
      ) : (
        <Link
          to={`/solo/${pack.slug}`}
          className="pack-mosaic-link"
          tabIndex={-1}
          aria-hidden="true"
        >
          {bannerInner}
        </Link>
      )}

      <div className="pack-sleeve-body">
        <div className="pack-sleeve-meta">
          <span className="pack-sleeve-cat">{pack.category}</span>
          <span className="pack-sleeve-sep" aria-hidden="true">
            ·
          </span>
          <span className="pack-sleeve-count">{pack.items.length}</span>
        </div>

        <h3 className="pack-sleeve-title">
          {isHostMode ? (
            <button
              type="button"
              className="pack-title-link pack-title-btn"
              onClick={() => onHostPack?.(pack)}
            >
              {pack.title}
            </button>
          ) : (
            <Link to={`/solo/${pack.slug}`} className="pack-title-link">
              {pack.title}
            </Link>
          )}
        </h3>
      </div>

      <footer className="pack-sleeve-foot">
        {isHostMode ? (
          <>
            <button
              type="button"
              className="pack-foot-action is-primary"
              onClick={() => onHostPack?.(pack)}
            >
              <Users size={13} strokeWidth={2.2} aria-hidden="true" />
              <span>
                Host Room<span className="sr-only">: {pack.title}</span>
              </span>
            </button>
            <Link to={`/solo/${pack.slug}`} className="pack-foot-action">
              <Play size={13} strokeWidth={2.3} aria-hidden="true" />
              <span>
                Play Solo<span className="sr-only">: {pack.title}</span>
              </span>
            </Link>
          </>
        ) : (
          <>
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
          </>
        )}
      </footer>
    </article>
  );
}
