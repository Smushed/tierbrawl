import React, { useEffect, useState } from 'react';
import { Flame, Lock, Pencil, RotateCcw } from 'lucide-react';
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
  editable?: boolean;
  draggable?: boolean;
  compact?: boolean;
  isDragging?: boolean;
  labelMode?: TileLabelMode;
  boardMode?: 'visual' | 'text';
  editorialArt?: boolean;
  tileContext?: 'board' | 'tray' | 'dock';
  scoreLabel?: string | null;
  badge?: ConsensusBadge | null;
  diffLabel?: string | null;
  diffKind?: 'hot' | 'match' | 'neutral' | 'custom';
  onClick?: () => void;
  onQuickRemove?: () => void;
  onQuickRestore?: () => void;
  onDragStart?: (e: React.DragEvent) => void;
  onDragEnd?: () => void;
  ariaLabel?: string;
  dragRef?: React.Ref<HTMLElement>;
  dragStyle?: React.CSSProperties;
  dragProps?: React.HTMLAttributes<HTMLButtonElement>;
}

export const ItemTile = React.memo(function ItemTile({
  item,
  selected,
  editable = false,
  draggable = false,
  compact = false,
  isDragging = false,
  labelMode = 'scrim',
  boardMode = 'visual',
  editorialArt = false,
  tileContext = 'board',
  scoreLabel,
  badge,
  diffLabel,
  diffKind = 'neutral',
  onClick,
  onQuickRemove,
  onQuickRestore,
  onDragStart,
  onDragEnd,
  ariaLabel,
  dragRef,
  dragStyle,
  dragProps,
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
        item.imageUrl.startsWith('https://thumb.wikimedia.org/') ||
        item.imageUrl.startsWith('https://api.openverse.org/'))
  );

  const palette = hashTilePalette(item.name);
  const isPureTextLandscape = !showImage && boardMode === 'text';
  const fitMode = item.imageFit ?? 'cover';
  const cornerMetric = diffLabel ?? compactScoreText(scoreLabel);
  const hasHideLabel = 'hideLabel' in item && Boolean(item.hideLabel);
  const showNameplate = labelMode !== 'off' && !hasHideLabel && !editorialArt;

  const tooltipTitle = [
    item.name,
    scoreLabel ? `(${scoreLabel})` : null,
    diffLabel ? (diffKind === 'custom' ? '[Custom: no crowd baseline]' : `[${diffLabel}]`) : null,
    badge === 'WARZONE' ? 'WAR ZONE' : badge === 'UNANIMOUS' ? 'UNANIMOUS' : null,
    editable ? '— Click to edit, drag to rank' : null,
  ]
    .filter(Boolean)
    .join(' ');

  const resolvedAriaLabel = ariaLabel ?? (editable ? `Edit ${item.name}` : tooltipTitle);

  const isSelected = Boolean(selected);
  const ariaPressed = selected !== undefined && !editable ? selected : undefined;
  const isInteractive = Boolean(onClick || draggable || dragProps || selected !== undefined);

  const statusClasses = [
    'item-tile',
    showImage ? 'is-visual-tile' : isPureTextLandscape ? 'is-text-card' : 'is-poster-card',
    showImage ? `is-fit-${fitMode}` : '',
    tileContext === 'tray' ? 'is-tray-tile' : tileContext === 'dock' ? 'is-dock-tile' : '',
    showImage ? (showNameplate ? 'has-nameplate' : 'is-art-only') : '',
    onQuickRemove || onQuickRestore ? 'has-quick-remove' : '',
    editable ? 'is-editable-tile' : '',
    isSelected ? 'is-selected' : '',
    compact ? 'is-compact' : '',
    isDragging ? 'is-dragging is-dragging-source' : '',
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

  const editBadge = editable ? (
    <span className="tile-edit-badge" aria-hidden="true">
      <Pencil size={11} strokeWidth={2.5} />
    </span>
  ) : null;

  const quickCornerButton = onQuickRemove ? (
    <button
      type="button"
      className="tile-quick-remove"
      aria-label={`Remove ${item.name}`}
      onPointerDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onQuickRemove();
      }}
    >
      ×
    </button>
  ) : onQuickRestore ? (
    <button
      type="button"
      className="tile-quick-restore"
      aria-label={`Restore ${item.name} to Unranked`}
      title={`Restore ${item.name} to Unranked`}
      data-pass-restore={item.id}
      onPointerDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onQuickRestore();
      }}
    >
      <RotateCcw size={12} aria-hidden="true" />
    </button>
  ) : null;

  const wrapWithQuickCorner = (tileButton: React.ReactElement) => {
    if (!quickCornerButton) return tileButton;
    return (
      <div
        ref={dragRef as React.Ref<HTMLDivElement>}
        className={`item-tile-slot ${
          tileContext === 'tray' ? 'is-tray-slot' : tileContext === 'dock' ? 'is-dock-slot' : ''
        } ${
          isPureTextLandscape ? 'is-text-slot' : ''
        } ${isDragging ? 'is-dragging-source' : ''}`}
        style={dragStyle}
      >
        {tileButton}
        {quickCornerButton}
      </div>
    );
  };

  const renderTileShell = (
    className: string,
    style: React.CSSProperties | undefined,
    children: React.ReactNode
  ) => {
    if (!isInteractive) {
      return (
        <div
          ref={quickCornerButton ? undefined : (dragRef as React.Ref<HTMLDivElement>)}
          className={className}
          style={quickCornerButton ? undefined : style}
          title={tooltipTitle}
          data-item-id={item.id}
        >
          {children}
        </div>
      );
    }
    return (
      <button
        ref={quickCornerButton ? undefined : (dragRef as React.Ref<HTMLButtonElement>)}
        {...dragProps}
        type="button"
        className={className}
        style={quickCornerButton ? undefined : style}
        draggable={draggable}
        onClick={onClick}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        aria-pressed={ariaPressed}
        aria-label={resolvedAriaLabel}
        title={tooltipTitle}
        data-item-id={item.id}
        data-dock-tile={tileContext === 'dock' ? item.id : undefined}
      >
        {children}
      </button>
    );
  };

  if (showImage) {
    return wrapWithQuickCorner(
      renderTileShell(
        statusClasses,
        dragStyle,
        <>
          <div className={`tile-art-frame is-fit-${fitMode}`}>
            <img
              src={item.imageUrl}
              alt=""
              draggable={false}
              loading={tileContext === 'tray' ? 'lazy' : 'eager'}
              decoding="async"
              referrerPolicy="no-referrer"
              crossOrigin={useCorsAnonymous ? 'anonymous' : undefined}
              onError={() => setImgFailed(true)}
            />

            {editBadge}

            {/* Corner micro-badges pinned inside tile-art-frame */}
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
          </div>

          {showNameplate && (
            <span className="tile-nameplate">
              <span className="tile-nameplate-text">{item.name}</span>
            </span>
          )}
        </>
      )
    );
  }

  // MODE A: Mixed board square typographic poster card (exact grid alignment with image tiles, zero monograms!)
  if (!isPureTextLandscape) {
    return wrapWithQuickCorner(
      renderTileShell(
        `${statusClasses} ${getTextSizeClass(item.name)}`,
        {
          ...(quickCornerButton ? {} : (dragStyle ?? {})),
          '--tile-jewel-bg': palette.bg,
          '--tile-jewel-accent': palette.accent,
        } as React.CSSProperties,
        <>
          <span className="tile-jewel-rail" aria-hidden="true" />
          {editBadge}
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
        </>
      )
    );
  }

  // MODE B: 100% Text Board: Clean landscape editorial card with top accent strip (no 2-letter monograms!)
  return wrapWithQuickCorner(
    renderTileShell(
      statusClasses,
      {
        ...(quickCornerButton ? {} : (dragStyle ?? {})),
        '--tile-jewel-accent': palette.accent,
      } as React.CSSProperties,
      <>
        <span className="tile-text-accent" aria-hidden="true" />
        {editBadge}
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
      </>
    )
  );
});
