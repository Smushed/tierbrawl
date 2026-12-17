import React, { useEffect, useState } from 'react';
import { Flame, Lock } from 'lucide-react';
import type { ConsensusBadge, TierItem } from '../../../shared/types';
import type { TileLabelMode } from '../lib/useTileLabelMode';

/** Rich dark-jewel typographic card palettes (ZERO 2-letter monograms!) */
const JEWEL_PALETTES = [
  { bg: '#261829', accent: '#E879F9' }, // Plum
  { bg: '#162336', accent: '#60A5FA' }, // Indigo-Cobalt
  { bg: '#142923', accent: '#34D399' }, // Emerald-Slate
  { bg: '#2B1B17', accent: '#FB923C' }, // Terracotta-Umber
  { bg: '#2B161E', accent: '#FB7185' }, // Crimson-Rose
  { bg: '#18252E', accent: '#38BDF8' }, // Deep Cyan
  { bg: '#272214', accent: '#FBBF24' }, // Amber-Ochre
  { bg: '#1E202E', accent: '#A78BFA' }, // Violet-Slate
];

export function hashTilePalette(name: string): { bg: string; accent: string } {
  let h = 0;
  for (let i = 0; i < name.length; i += 1) {
    h = (h * 31 + name.charCodeAt(i)) | 0;
  }
  return JEWEL_PALETTES[Math.abs(h) % JEWEL_PALETTES.length]!;
}

function getTextSizeClass(name: string): string {
  const len = name.trim().length;
  if (len <= 10) return 'is-text-lg';
  if (len <= 24) return 'is-text-md';
  return 'is-text-sm';
}

function compactScoreText(scoreLabel?: string | null): string | null {
  if (!scoreLabel) return null;
  // Convert "4.80/5" -> "4.8" for clean corner micro-pill
  const m = /^(\d+\.\d)\d*\/5$/.exec(scoreLabel.trim());
  if (m) return m[1]!;
  return scoreLabel;
}

export interface ItemTileProps {
  item: TierItem;
  selected?: boolean;
  draggable?: boolean;
  compact?: boolean;
  isDragging?: boolean;
  labelMode?: TileLabelMode;
  boardMode?: 'visual' | 'text';
  scoreLabel?: string | null;
  badge?: ConsensusBadge | null;
  diffLabel?: string | null;
  diffKind?: 'hot' | 'match' | 'neutral' | 'custom';
  onClick?: () => void;
  onDragStart?: (e: React.DragEvent) => void;
  onDragEnd?: () => void;
  ariaLabel?: string;
}

export function ItemTile({
  item,
  selected = false,
  draggable = false,
  compact = false,
  isDragging = false,
  labelMode = 'scrim',
  boardMode = 'visual',
  scoreLabel,
  badge,
  diffLabel,
  diffKind = 'neutral',
  onClick,
  onDragStart,
  onDragEnd,
  ariaLabel,
}: ItemTileProps) {
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => {
    setImgFailed(false);
  }, [item.imageUrl]);

  const showImage = Boolean(item.imageUrl && !imgFailed);
  const useCorsAnonymous = Boolean(
    item.imageUrl &&
      (item.imageUrl.startsWith('/') ||
        item.imageUrl.startsWith('https://upload.wikimedia.org/') ||
        item.imageUrl.startsWith('https://thumb.wikimedia.org/'))
  );

  const palette = hashTilePalette(item.name);
  const isPureTextLandscape = !showImage && boardMode === 'text';
  const fitMode = item.imageFit ?? 'cover';
  const cornerMetric = diffLabel ?? compactScoreText(scoreLabel);

  const tooltipTitle = [
    item.name,
    item.subtitle ? `· ${item.subtitle}` : null,
    scoreLabel ? `(${scoreLabel})` : null,
    diffLabel ? (diffKind === 'custom' ? '[Custom: no crowd baseline]' : `[${diffLabel}]`) : null,
    badge === 'WARZONE' ? 'WAR ZONE' : badge === 'UNANIMOUS' ? 'UNANIMOUS' : null,
  ]
    .filter(Boolean)
    .join(' ');

  const statusClasses = [
    'item-tile',
    showImage ? 'is-visual-tile' : isPureTextLandscape ? 'is-text-card' : 'is-poster-card',
    selected ? 'is-selected' : '',
    compact ? 'is-compact' : '',
    isDragging ? 'is-dragging' : '',
    labelMode === 'hover' ? 'labels-hover' : labelMode === 'off' ? 'labels-off' : 'labels-scrim',
    badge === 'WARZONE'
      ? 'is-warzone'
      : badge === 'UNANIMOUS'
        ? 'is-unanimous'
        : badge === 'SPLIT'
          ? 'is-split'
          : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (showImage) {
    return (
      <button
        type="button"
        className={statusClasses}
        draggable={draggable}
        onClick={onClick}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        aria-pressed={selected}
        aria-label={ariaLabel ?? tooltipTitle}
        title={tooltipTitle}
        data-item-id={item.id}
      >
        <div className={`tile-art-frame is-fit-${fitMode}`}>
          <img
            src={item.imageUrl}
            alt=""
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            crossOrigin={useCorsAnonymous ? 'anonymous' : undefined}
            onError={() => setImgFailed(true)}
          />
        </div>

        {/* Strict 2-Corner Micro-Badge Zoning */}
        {badge === 'WARZONE' && (
          <span className="tile-corner-tl is-warzone" title="War Zone: polarized votes">
            <Flame size={10} aria-hidden="true" />
            <span>WAR</span>
          </span>
        )}
        {badge === 'UNANIMOUS' && (
          <span className="tile-corner-tl is-unanimous" title="Unanimous lock">
            <Lock size={10} aria-hidden="true" />
          </span>
        )}

        {cornerMetric && (
          <span
            className={`tile-corner-tr ${
              diffLabel ? `is-diff-${diffKind}` : 'is-score'
            }`}
          >
            {cornerMetric}
          </span>
        )}

        {/* Caption Overlay (Scrim by default; hover-reveal or hidden in Hover/Off modes, zero CLS) */}
        <span className="tile-caption-scrim">
          <span className="tile-caption-text">{item.name}</span>
        </span>
      </button>
    );
  }

  // MODE A: Mixed board square typographic poster card (exact grid alignment with image tiles, zero monograms!)
  if (!isPureTextLandscape) {
    return (
      <button
        type="button"
        className={`${statusClasses} ${getTextSizeClass(item.name)}`}
        style={
          {
            '--tile-jewel-bg': palette.bg,
            '--tile-jewel-accent': palette.accent,
          } as React.CSSProperties
        }
        draggable={draggable}
        onClick={onClick}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        aria-pressed={selected}
        aria-label={ariaLabel ?? tooltipTitle}
        title={tooltipTitle}
        data-item-id={item.id}
      >
        <span className="tile-jewel-rail" aria-hidden="true" />
        {badge === 'WARZONE' && (
          <span className="tile-corner-tl is-warzone" title="War Zone: polarized votes">
            <Flame size={10} aria-hidden="true" />
            <span>WAR</span>
          </span>
        )}
        {badge === 'UNANIMOUS' && (
          <span className="tile-corner-tl is-unanimous" title="Unanimous lock">
            <Lock size={10} aria-hidden="true" />
          </span>
        )}
        {cornerMetric && (
          <span
            className={`tile-corner-tr ${
              diffLabel ? `is-diff-${diffKind}` : 'is-score'
            }`}
          >
            {cornerMetric}
          </span>
        )}
        <span className="tile-poster-name">{item.name}</span>
      </button>
    );
  }

  // MODE B: 100% Text Board: Clean landscape editorial card with top accent strip (no 2-letter monograms!)
  return (
    <button
      type="button"
      className={statusClasses}
      style={{ '--tile-jewel-accent': palette.accent } as React.CSSProperties}
      draggable={draggable}
      onClick={onClick}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      aria-pressed={selected}
      aria-label={ariaLabel ?? tooltipTitle}
      title={tooltipTitle}
      data-item-id={item.id}
    >
      <span className="tile-text-accent" aria-hidden="true" />
      <div className="tile-text-body">
        <span className="item-tile-name">{item.name}</span>
        {(scoreLabel || diffLabel || badge) && (
          <div className="item-tile-chips">
            {scoreLabel && <span className="chip-score">{scoreLabel}</span>}
            {diffLabel && <span className={`chip-diff chip-diff-${diffKind}`}>{diffLabel}</span>}
            {badge === 'WARZONE' && <span className="chip-badge chip-warzone">WAR ZONE</span>}
            {badge === 'SPLIT' && <span className="chip-badge chip-split">SPLIT</span>}
            {badge === 'UNANIMOUS' && <span className="chip-badge chip-lock">UNANIMOUS</span>}
          </div>
        )}
      </div>
    </button>
  );
}
