import React, { useEffect, useState } from 'react';
import type { ConsensusBadge, TierItem } from '../../../shared/types';

const MONOGRAM_COLORS = [
  '#1F2937',
  '#27272A',
  '#1E293B',
  '#292524',
  '#172554',
  '#14532D',
  '#450A0A',
  '#422006',
];

function hashColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i += 1) {
    h = (h * 31 + name.charCodeAt(i)) | 0;
  }
  return MONOGRAM_COLORS[Math.abs(h) % MONOGRAM_COLORS.length]!;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase();
}

interface ItemTileProps {
  item: TierItem;
  selected?: boolean;
  draggable?: boolean;
  compact?: boolean;
  scoreLabel?: string | null;
  badge?: ConsensusBadge | null;
  diffLabel?: string | null;
  diffKind?: 'hot' | 'match' | 'neutral';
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

  return (
    <button
      type="button"
      className={`item-tile ${selected ? 'is-selected' : ''} ${compact ? 'is-compact' : ''} ${
        badge === 'WARZONE' ? 'is-warzone' : badge === 'UNANIMOUS' ? 'is-unanimous' : ''
      }`}
      draggable={draggable}
      onClick={onClick}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      aria-pressed={selected}
      aria-label={ariaLabel ?? item.name}
      data-item-id={item.id}
    >
      <div
        className="item-tile-thumb"
        style={!showImage ? { backgroundColor: hashColor(item.name) } : undefined}
      >
        {showImage ? (
          <img
            src={item.imageUrl}
            alt=""
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
          />
        ) : (
          <span className="item-tile-monogram" aria-hidden="true">
            {initials(item.name)}
          </span>
        )}
      </div>

      <div className="item-tile-meta">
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
