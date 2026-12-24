import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  Ban,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Redo2,
  RotateCcw,
  SkipForward,
  Undo2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  PASS_TIER_KEY,
  TIER_KEYS,
  type BallotPlacements,
  type PlacementValue,
  type TierConfig,
  type TierItem,
  type TierKey,
} from '../../../shared/types';
import {
  isSoundEnabled,
  playSound,
  setSoundEnabled,
  subscribeSoundEnabled,
} from '../lib/soundEffects';
import { useTileLabelMode, type TileLabelMode } from '../lib/useTileLabelMode';
import '../styles/board.css';
import { ItemTile } from './ItemTile';

export interface TierBoardRankingProps {
  items: TierItem[];
  tiers: TierConfig[];
  placements: BallotPlacements;
  locked?: boolean;
  onChangePlacements: (next: BallotPlacements) => void;
  placementOrder?: string[];
  onChangePlacementOrder?: (next: string[]) => void;
  actionSlot?: React.ReactNode;
  /** Optional mobile completion CTA rendered inside the bottom dock once all items are placed */
  dockPrimaryAction?: React.ReactNode;
  /** Optional secondary mobile completion CTA (e.g. Export PNG alongside Reveal Crowd Verdict) */
  dockSecondaryAction?: React.ReactNode;
  /** Optional custom completion headline in the mobile dock */
  dockCompleteTitle?: string;
  /** Suppresses tile nameplates for editorial packs whose artwork already prints the title */
  editorialArt?: boolean;
  /** Keeps the S-F board & unranked tray visible even when items.length === 0 */
  allowEmptyBoard?: boolean;
  /** Makes tier stamps clickable buttons for inline tier customization */
  onClickTierStamp?: (tierKey: TierKey) => void;
  /** Optional slot rendered between the tier board and the unranked tray */
  beforeUnrankedSlot?: React.ReactNode;
  /** Optional slot rendered at the top of the unranked tray */
  unrankedHeaderSlot?: React.ReactNode;
  /** Optional slot rendered at the bottom of the unranked tray */
  unrankedFooterSlot?: React.ReactNode;
  /** Enables per-tile quick-remove button (×) on board & tray tiles */
  onRemoveItem?: (itemId: string) => void;
  /** Opens contender editor when a tile is clicked/tapped (dragging still ranks tiles) */
  onEditItem?: (itemId: string) => void;
  /** Suppresses the mobile fixed quick-tier dock (e.g., on /create where the mobile action bar owns bottom: 0) */
  hideMobileDock?: boolean;
  /** Deterministic seed to shuffle unranked contender display & queue order without altering item IDs */
  shuffleSeed?: string;
  /** Enables unweighted Pass / Never Tried button & bin (defaults to true on ranking boards, false when onEditItem is set) */
  allowPass?: boolean;
}

function hashSeed(seed: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 1;
}

function shuffleItemsWithSeed<T>(list: readonly T[], seed: string): T[] {
  const out = [...list];
  let state = hashSeed(seed);
  for (let i = out.length - 1; i > 0; i -= 1) {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const rand = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    const j = Math.floor(rand * (i + 1));
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

interface HistorySnapshot {
  placements: BallotPlacements;
  order: string[];
}

interface ToastState {
  id: number;
  text: string;
  durationMs: number;
  undoSnapshot?: HistorySnapshot;
  undoSelectId?: string;
  undoLabel?: string;
}

type DropZoneKey = TierKey | typeof PASS_TIER_KEY | 'UNRANKED';

const TIER_CONTAINER_PREFIX = 'tier:';
const UNRANKED_CONTAINER_ID = 'tier:UNRANKED';
const PASS_CONTAINER_ID = 'tier:PASS';

function parseContainerTier(containerId: string): DropZoneKey | null {
  if (containerId === UNRANKED_CONTAINER_ID) return 'UNRANKED';
  if (containerId === PASS_CONTAINER_ID) return PASS_TIER_KEY;
  if (containerId.startsWith(TIER_CONTAINER_PREFIX)) {
    const k = containerId.slice(TIER_CONTAINER_PREFIX.length);
    if ((TIER_KEYS as readonly string[]).includes(k)) return k as TierKey;
  }
  return null;
}

const tierCollisionDetection: CollisionDetection = (args) => {
  const pointerHits = pointerWithin(args);
  if (pointerHits.length > 0) return pointerHits;
  const rectHits = rectIntersection(args);
  if (rectHits.length > 0) return rectHits;
  return closestCenter(args);
};

interface SortableTileProps {
  item: TierItem;
  selected: boolean;
  editable: boolean;
  disabled: boolean;
  compact: boolean;
  boardMode: 'visual' | 'text';
  labelMode: TileLabelMode;
  editorialArt: boolean;
  tileContext: 'board' | 'tray';
  onRemoveItem?: (itemId: string) => void;
  onRestoreItem?: (itemId: string) => void;
  onSelectItem: (itemId: string) => void;
}

const SortableTile = React.memo(function SortableTile({
  item,
  selected,
  editable,
  disabled,
  compact,
  boardMode,
  labelMode,
  editorialArt,
  tileContext,
  onRemoveItem,
  onRestoreItem,
  onSelectItem,
}: SortableTileProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
    disabled,
  });

  const { role: _dndRole, tabIndex: _dndTabIndex, ...safeAttributes } = attributes;

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const handleClick = useCallback(() => {
    if (!disabled) onSelectItem(item.id);
  }, [disabled, item.id, onSelectItem]);

  const handleQuickRemove = useCallback(() => {
    onRemoveItem?.(item.id);
  }, [item.id, onRemoveItem]);

  const handleQuickRestore = useCallback(() => {
    onRestoreItem?.(item.id);
  }, [item.id, onRestoreItem]);

  return (
    <ItemTile
      item={item}
      selected={editable || disabled ? undefined : selected}
      editable={editable}
      isDragging={isDragging}
      compact={compact}
      boardMode={boardMode}
      labelMode={labelMode}
      editorialArt={editorialArt}
      tileContext={tileContext}
      onQuickRemove={onRemoveItem ? handleQuickRemove : undefined}
      onQuickRestore={onRestoreItem ? handleQuickRestore : undefined}
      onClick={handleClick}
      dragRef={setNodeRef}
      dragStyle={style}
      dragProps={
        {
          ...safeAttributes,
          ...listeners,
        } as React.HTMLAttributes<HTMLButtonElement>
      }
    />
  );
});

interface DroppableTierRowProps {
  tier: TierConfig;
  rowItems: TierItem[];
  locked: boolean;
  isOver: boolean;
  selectedItemId: string | null;
  activeItemName: string | null;
  editableTiles: boolean;
  compact: boolean;
  boardMode: 'visual' | 'text';
  labelMode: TileLabelMode;
  editorialArt: boolean;
  hideMobileDock: boolean;
  showEmptyHint: boolean;
  onClickTierStamp?: (tierKey: TierKey) => void;
  onQuickAssignTier?: (tierKey: TierKey) => void;
  onRemoveItem?: (itemId: string) => void;
  onSelectItem: (id: string) => void;
}

function DroppableTierRow({
  tier,
  rowItems,
  locked,
  isOver,
  selectedItemId,
  activeItemName,
  editableTiles,
  compact,
  boardMode,
  labelMode,
  editorialArt,
  hideMobileDock,
  showEmptyHint,
  onClickTierStamp,
  onQuickAssignTier,
  onRemoveItem,
  onSelectItem,
}: DroppableTierRowProps) {
  const { setNodeRef } = useDroppable({
    id: `${TIER_CONTAINER_PREFIX}${tier.key}`,
    disabled: locked,
  });

  const canQuickAssign = Boolean(!onClickTierStamp && !locked && onQuickAssignTier && activeItemName);

  return (
    <div
      ref={setNodeRef}
      className={`tier-row ${rowItems.length === 0 ? 'is-empty-row' : ''} ${
        isOver ? 'is-drag-over' : ''
      }`}
      data-tier-row={tier.key}
      style={{ '--row-tier-color': tier.color } as React.CSSProperties}
    >
      {onClickTierStamp ? (
        <button
          type="button"
          className="tier-stamp is-editable"
          style={{ backgroundColor: tier.color, color: tier.textColor }}
          onClick={() => onClickTierStamp(tier.key)}
          aria-label={`Edit ${tier.label} tier`}
        >
          <span className="tier-letter">{tier.label}</span>
          {tier.subtitle && <span className="tier-sub">{tier.subtitle}</span>}
        </button>
      ) : canQuickAssign ? (
        <button
          type="button"
          className="tier-stamp"
          style={{ backgroundColor: tier.color, color: tier.textColor, cursor: 'pointer' }}
          onClick={() => onQuickAssignTier!(tier.key)}
          aria-label={`Assign ${activeItemName} to ${tier.label}-Tier`}
          title={`Place ${activeItemName} in ${tier.label}-Tier`}
        >
          <span className="tier-letter">{tier.label}</span>
          {tier.subtitle && <span className="tier-sub">{tier.subtitle}</span>}
        </button>
      ) : (
        <div
          className="tier-stamp"
          style={{ backgroundColor: tier.color, color: tier.textColor }}
        >
          <span className="tier-letter">{tier.label}</span>
          {tier.subtitle && <span className="tier-sub">{tier.subtitle}</span>}
        </div>
      )}

      <div className="tier-dropzone">
        <SortableContext
          items={rowItems.map((it) => it.id)}
          strategy={rectSortingStrategy}
        >
          {rowItems.length === 0 ? (
            showEmptyHint ? (
              hideMobileDock ? (
                <span className="tier-empty-hint">
                  <span className="hint-pointer-fine">Drop tiles here to rank</span>
                  <span className="hint-pointer-coarse">Drag tiles here to rank</span>
                </span>
              ) : (
                <span className="tier-empty-hint">
                  <span className="hint-pointer-fine">
                    Drop tiles here or press {tier.key === 'SP' ? '1' : tier.key}
                  </span>
                  <span className="hint-pointer-coarse">
                    Drag tiles here or tap {tier.label} below
                  </span>
                </span>
              )
            ) : null
          ) : (
            rowItems.map((item) => (
              <SortableTile
                key={item.id}
                item={item}
                selected={!locked && selectedItemId === item.id}
                editable={!locked && editableTiles}
                disabled={locked}
                compact={compact}
                boardMode={boardMode}
                labelMode={labelMode}
                editorialArt={editorialArt}
                tileContext="board"
                onRemoveItem={onRemoveItem}
                onSelectItem={onSelectItem}
              />
            ))
          )}
        </SortableContext>
      </div>
    </div>
  );
}

interface DroppablePassShelfProps {
  shelfRef: React.RefObject<HTMLElement | null>;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  passedItems: TierItem[];
  locked: boolean;
  isOver: boolean;
  collapsed: boolean;
  highlighted: boolean;
  selectedItemId: string | null;
  activeItemName: string | null;
  canQuickPass: boolean;
  compact: boolean;
  boardMode: 'visual' | 'text';
  labelMode: TileLabelMode;
  editorialArt: boolean;
  onToggleCollapse: () => void;
  onQuickAssignPass?: () => void;
  onRestoreItem: (itemId: string) => void;
  onSelectItem: (id: string) => void;
}

function DroppablePassShelf({
  shelfRef,
  headingRef,
  passedItems,
  locked,
  isOver,
  collapsed,
  highlighted,
  selectedItemId,
  activeItemName,
  canQuickPass,
  compact,
  boardMode,
  labelMode,
  editorialArt,
  onToggleCollapse,
  onQuickAssignPass,
  onRestoreItem,
  onSelectItem,
}: DroppablePassShelfProps) {
  const { setNodeRef } = useDroppable({
    id: PASS_CONTAINER_ID,
    disabled: locked,
  });
  const tilesRegionId = useId();

  const bindSectionRef = useCallback(
    (node: HTMLElement | null) => {
      setNodeRef(node);
      shelfRef.current = node;
    },
    [setNodeRef, shelfRef]
  );

  return (
    <section
      ref={bindSectionRef}
      className={`pass-shelf ${boardMode === 'visual' ? 'is-visual-shelf' : 'is-text-shelf'} ${
        compact ? 'is-compact-shelf' : ''
      } ${collapsed ? 'is-collapsed' : ''} ${isOver ? 'is-drag-over' : ''} ${
        highlighted ? 'is-highlighted' : ''
      }`}
      aria-labelledby={`${tilesRegionId}-heading`}
      data-pass-shelf
      data-pass-bin
    >
      {canQuickPass && onQuickAssignPass && activeItemName ? (
        <button
          type="button"
          className="pass-stamp is-interactive"
          onClick={onQuickAssignPass}
          aria-label={`Pass on ${activeItemName} (unscored)`}
          title={`Mark ${activeItemName} as Passed / Never Tried (P)`}
        >
          <Ban size={14} aria-hidden="true" />
          <span className="pass-stamp-label">PASS</span>
          <span className="pass-stamp-sub">UNSCORED</span>
        </button>
      ) : (
        <div className="pass-stamp" aria-hidden="true">
          <Ban size={14} aria-hidden="true" />
          <span className="pass-stamp-label">PASS</span>
          <span className="pass-stamp-sub">UNSCORED</span>
        </div>
      )}

      <div className="pass-shelf-body">
        <div className="pass-shelf-header">
          <div className="pass-shelf-title-group">
            <h2
              ref={headingRef}
              id={`${tilesRegionId}-heading`}
              className="pass-shelf-heading"
              tabIndex={-1}
            >
              Passed / Never Tried ({passedItems.length})
            </h2>
            <span className="pass-shelf-hint">
              {locked ? (
                'Excluded from score'
              ) : (
                <>
                  <span className="hint-pointer-fine">
                    Click to rank · Drag to any tier · ↩ to unrank
                  </span>
                  <span className="hint-pointer-coarse">Tap to rank · Drag to any tier</span>
                </>
              )}
            </span>
          </div>

          <button
            type="button"
            className="btn btn-ghost btn-xs pass-shelf-toggle"
            aria-expanded={!collapsed}
            aria-controls={tilesRegionId}
            onClick={onToggleCollapse}
            data-pass-shelf-toggle
          >
            <span>{collapsed ? 'Show' : 'Hide'}</span>
            {collapsed ? (
              <ChevronDown size={14} aria-hidden="true" />
            ) : (
              <ChevronUp size={14} aria-hidden="true" />
            )}
          </button>
        </div>

        {!collapsed && (
          <div id={tilesRegionId} className="pass-shelf-tiles">
            <SortableContext
              items={passedItems.map((it) => it.id)}
              strategy={rectSortingStrategy}
            >
              {passedItems.map((item) => (
                <SortableTile
                  key={item.id}
                  item={item}
                  selected={!locked && selectedItemId === item.id}
                  editable={false}
                  disabled={locked}
                  compact={compact}
                  boardMode={boardMode}
                  labelMode={labelMode}
                  editorialArt={editorialArt}
                  tileContext="board"
                  onRestoreItem={!locked ? onRestoreItem : undefined}
                  onSelectItem={onSelectItem}
                />
              ))}
            </SortableContext>
          </div>
        )}
      </div>
    </section>
  );
}

interface DroppableUnrankedTrayProps {
  unrankedItems: TierItem[];
  locked: boolean;
  isOver: boolean;
  selectedItemId: string | null;
  editableTiles: boolean;
  compact: boolean;
  boardMode: 'visual' | 'text';
  labelMode: TileLabelMode;
  editorialArt: boolean;
  unrankedHeaderSlot?: React.ReactNode;
  unrankedFooterSlot?: React.ReactNode;
  onRemoveItem?: (itemId: string) => void;
  onSelectItem: (id: string) => void;
}

function DroppableUnrankedTray({
  unrankedItems,
  locked,
  isOver,
  selectedItemId,
  editableTiles,
  compact,
  boardMode,
  labelMode,
  editorialArt,
  unrankedHeaderSlot,
  unrankedFooterSlot,
  onRemoveItem,
  onSelectItem,
}: DroppableUnrankedTrayProps) {
  const { setNodeRef } = useDroppable({
    id: UNRANKED_CONTAINER_ID,
    disabled: locked,
  });

  return (
    <section
      ref={setNodeRef}
      className={`unranked-tray ${unrankedItems.length > 0 ? 'has-unranked' : ''} ${
        isOver ? 'is-drag-over' : ''
      }`}
      aria-label="Unranked items"
    >
      <div className="unranked-header">
        <h2>Unranked ({unrankedItems.length})</h2>
        {!locked && editableTiles && unrankedItems.length > 0 && (
          <span className="unranked-edit-hint">
            <span className="hint-pointer-fine">Click tile to edit · Drag to rank</span>
            <span className="hint-pointer-coarse">Tap tile to edit · Drag to rank</span>
          </span>
        )}
      </div>

      {unrankedHeaderSlot && (
        <div className="unranked-header-slot">{unrankedHeaderSlot}</div>
      )}

      {unrankedItems.length > 0 && (
        <div
          className={`unranked-grid ${
            boardMode === 'visual' ? 'is-visual-grid' : 'is-text-grid'
          }`}
        >
          <SortableContext
            items={unrankedItems.map((it) => it.id)}
            strategy={rectSortingStrategy}
          >
            {unrankedItems.map((item) => (
              <SortableTile
                key={item.id}
                item={item}
                selected={!locked && selectedItemId === item.id}
                editable={!locked && editableTiles}
                disabled={locked}
                compact={compact}
                boardMode={boardMode}
                labelMode={labelMode}
                editorialArt={editorialArt}
                tileContext="tray"
                onRemoveItem={onRemoveItem}
                onSelectItem={onSelectItem}
              />
            ))}
          </SortableContext>
        </div>
      )}

      {unrankedFooterSlot && (
        <div className="unranked-footer-slot">{unrankedFooterSlot}</div>
      )}
    </section>
  );
}

export function TierBoardRanking({
  items,
  tiers,
  placements,
  locked = false,
  onChangePlacements,
  placementOrder,
  onChangePlacementOrder,
  actionSlot,
  dockPrimaryAction,
  dockSecondaryAction,
  dockCompleteTitle = 'Ready to lock in your board?',
  editorialArt = false,
  allowEmptyBoard = false,
  onClickTierStamp,
  beforeUnrankedSlot,
  unrankedHeaderSlot,
  unrankedFooterSlot,
  onRemoveItem,
  onEditItem,
  hideMobileDock = false,
  shuffleSeed,
  allowPass: allowPassProp,
}: TierBoardRankingProps) {
  const allowPass = allowPassProp ?? !onEditItem;
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [selectionDismissed, setSelectionDismissed] = useState(false);
  const [editingInDock, setEditingInDock] = useState(false);
  const [skippedIds, setSkippedIds] = useState<Set<string>>(() => new Set());
  const [internalOrder, setInternalOrder] = useState<string[]>([]);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [overZone, setOverZone] = useState<DropZoneKey | null>(null);
  const [history, setHistory] = useState<HistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<HistorySnapshot[]>([]);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [passShelfCollapsed, setPassShelfCollapsed] = useState(false);
  const [passShelfPulse, setPassShelfPulse] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [sfxEnabled, setSfxEnabled] = useState(() => isSoundEnabled());
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const passShelfRef = useRef<HTMLElement | null>(null);
  const passHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const passPulseTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const toastIdRef = useRef(0);
  const toastRemainingRef = useRef(0);
  const toastStartedAtRef = useRef(0);
  const toastPausedRef = useRef(false);
  const lastDraggedIdRef = useRef<string | null>(null);
  const clearDraggedTimerRef = useRef<number | null>(null);
  const helpWrapRef = useRef<HTMLDivElement | null>(null);
  const helpBtnRef = useRef<HTMLButtonElement | null>(null);
  const shortcutsPopoverId = useId();
  const { labelMode, setLabelMode } = useTileLabelMode();

  useEffect(() => subscribeSoundEnabled(setSfxEnabled), []);

  const announce = useCallback((message: string) => {
    setLiveAnnouncement('');
    window.requestAnimationFrame(() => setLiveAnnouncement(message));
  }, []);

  const effectiveOrder = placementOrder ?? internalOrder;
  const updateOrder = useCallback(
    (next: string[]) => {
      if (onChangePlacementOrder) {
        onChangePlacementOrder(next);
      } else {
        setInternalOrder(next);
      }
    },
    [onChangePlacementOrder]
  );

  const clearToastTimer = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
  }, []);

  const dismissToast = useCallback(() => {
    clearToastTimer();
    toastPausedRef.current = false;
    setToast(null);
  }, [clearToastTimer]);

  const scheduleToastDismiss = useCallback(
    (delayMs: number) => {
      clearToastTimer();
      toastRemainingRef.current = delayMs;
      toastStartedAtRef.current = Date.now();
      toastTimerRef.current = window.setTimeout(() => {
        toastTimerRef.current = null;
        toastPausedRef.current = false;
        setToast(null);
      }, delayMs);
    },
    [clearToastTimer]
  );

  const pauseToastTimer = useCallback(() => {
    if (toastPausedRef.current || toastTimerRef.current === null) return;
    toastPausedRef.current = true;
    const elapsed = Date.now() - toastStartedAtRef.current;
    toastRemainingRef.current = Math.max(1500, toastRemainingRef.current - elapsed);
    clearToastTimer();
  }, [clearToastTimer]);

  const resumeToastTimer = useCallback(() => {
    if (!toastPausedRef.current) return;
    toastPausedRef.current = false;
    scheduleToastDismiss(Math.max(1500, toastRemainingRef.current));
  }, [scheduleToastDismiss]);

  const showToast = useCallback(
    (
      text: string,
      durationMs = 1400,
      options?: { undoSnapshot?: HistorySnapshot; undoSelectId?: string; undoLabel?: string }
    ) => {
      if (document.querySelector('dialog[open]')) return;
      toastPausedRef.current = false;
      toastIdRef.current += 1;
      setToast({
        id: toastIdRef.current,
        text,
        durationMs,
        undoSnapshot: options?.undoSnapshot,
        undoSelectId: options?.undoSelectId,
        undoLabel: options?.undoLabel,
      });
      scheduleToastDismiss(durationMs);
    },
    [scheduleToastDismiss]
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (clearDraggedTimerRef.current !== null) window.clearTimeout(clearDraggedTimerRef.current);
      if (passPulseTimerRef.current !== null) window.clearTimeout(passPulseTimerRef.current);
    };
  }, []);

  // Dismiss keyboard-shortcuts popover on outside click or Escape
  useEffect(() => {
    if (!shortcutsOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (helpWrapRef.current && !helpWrapRef.current.contains(e.target as Node)) {
        setShortcutsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setShortcutsOpen(false);
        helpBtnRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [shortcutsOpen]);

  const hasAnyImages = useMemo(() => items.some((it) => Boolean(it.imageUrl)), [items]);
  const boardMode: 'visual' | 'text' = hasAnyImages || items.length === 0 ? 'visual' : 'text';
  const compact = items.length >= 34;

  const itemById = useMemo(() => new Map(items.map((it) => [it.id, it])), [items]);
  const tierByKey = useMemo(() => new Map(tiers.map((t) => [t.key, t])), [tiers]);
  const activeTierKeySet = useMemo(() => new Set<string>(tiers.map((t) => t.key)), [tiers]);
  const digitToTier = useMemo(() => {
    const map: Record<string, TierKey> = {};
    tiers.forEach((tier, idx) => {
      if (idx < 9) map[String(idx + 1)] = tier.key;
    });
    return map;
  }, [tiers]);

  const orderedPoolItems = useMemo(
    () => (shuffleSeed && items.length > 1 ? shuffleItemsWithSeed(items, shuffleSeed) : items),
    [items, shuffleSeed]
  );

  const passedItems = useMemo(
    () => orderedPoolItems.filter((item) => placements[item.id] === PASS_TIER_KEY),
    [orderedPoolItems, placements]
  );

  // Reset collapse state when Pass shelf empties so future passes always appear open
  useEffect(() => {
    if (passedItems.length === 0) {
      setPassShelfCollapsed(false);
    }
  }, [passedItems.length]);

  const triggerPassShelfHighlight = useCallback(() => {
    if (passPulseTimerRef.current !== null) {
      window.clearTimeout(passPulseTimerRef.current);
    }
    setPassShelfPulse(true);
    passPulseTimerRef.current = window.setTimeout(() => {
      setPassShelfPulse(false);
      passPulseTimerRef.current = null;
    }, 1100);
  }, []);

  const scrollPassShelfIntoView = useCallback((focusHeading = false) => {
    window.requestAnimationFrame(() => {
      const node = passShelfRef.current;
      if (!node) return;
      const prefersReduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      node.scrollIntoView({
        behavior: prefersReduced ? 'auto' : 'smooth',
        block: 'center',
      });
      if (focusHeading) {
        passHeadingRef.current?.focus({ preventScroll: true });
      }
    });
  }, []);

  const handleJumpToPassShelf = useCallback(() => {
    if (passedItems.length === 0) return;
    dismissToast();
    setPassShelfCollapsed(false);
    triggerPassShelfHighlight();
    scrollPassShelfIntoView(true);
  }, [dismissToast, passedItems.length, scrollPassShelfIntoView, triggerPassShelfHighlight]);

  const unrankedItems = useMemo(
    () => orderedPoolItems.filter((item) => !placements[item.id]),
    [orderedPoolItems, placements]
  );

  const itemsByTier = useMemo(() => {
    const grouped = {} as Record<TierKey, TierItem[]>;
    for (const k of TIER_KEYS) grouped[k] = [];
    const orderRank = new Map<string, number>();
    effectiveOrder.forEach((id, idx) => orderRank.set(id, idx));

    items.forEach((item, poolIdx) => {
      const t = placements[item.id];
      if (t && t !== PASS_TIER_KEY && grouped[t]) {
        grouped[t].push(item);
      }
      if (!orderRank.has(item.id)) {
        orderRank.set(item.id, 10_000 + poolIdx);
      }
    });

    for (const k of TIER_KEYS) {
      grouped[k].sort((a, b) => (orderRank.get(a.id) ?? 0) - (orderRank.get(b.id) ?? 0));
    }
    return grouped;
  }, [effectiveOrder, items, placements]);

  const pickNextUnranked = useCallback(
    (nextPlacements: BallotPlacements, nextSkipped: Set<string>, afterId?: string): string | null => {
      const remaining = orderedPoolItems.filter((it) => !nextPlacements[it.id]);
      if (remaining.length === 0) return null;

      // Prefer unskipped items starting after current item
      const startIdx = afterId ? remaining.findIndex((it) => it.id === afterId) : -1;
      const rotated =
        startIdx >= 0
          ? [...remaining.slice(startIdx + 1), ...remaining.slice(0, startIdx + 1)]
          : remaining;

      const firstUnskipped = rotated.find((it) => !nextSkipped.has(it.id) && it.id !== afterId);
      if (firstUnskipped) return firstUnskipped.id;

      // All remaining items have been skipped -> cycle cleanly to next remaining item
      const nextAny = rotated.find((it) => it.id !== afterId);
      return nextAny?.id ?? remaining[0]?.id ?? null;
    },
    [orderedPoolItems]
  );

  // Clear dock edit mode whenever `allPlaced` transitions false->true (or becomes false)
  const allPlacedNow = items.length > 0 && unrankedItems.length === 0;
  const prevAllPlacedRef = useRef(allPlacedNow);
  useEffect(() => {
    if ((allPlacedNow && !prevAllPlacedRef.current) || !allPlacedNow) {
      setEditingInDock(false);
    }
    prevAllPlacedRef.current = allPlacedNow;
  }, [allPlacedNow]);

  // Keep a valid active item selected for instant 1-tap mobile & keyboard flow (unless user explicitly pressed Escape)
  useEffect(() => {
    if (locked) {
      setSelectedItemId(null);
      setSelectionDismissed(false);
      setEditingInDock(false);
      return;
    }
    if (selectionDismissed) return;
    if (selectedItemId && itemById.has(selectedItemId)) return;
    const nextId = pickNextUnranked(placements, skippedIds);
    setSelectedItemId(nextId);
  }, [itemById, locked, pickNextUnranked, placements, selectedItemId, selectionDismissed, skippedIds]);

  const activeItem = useMemo(() => {
    if (selectionDismissed) return null;
    if (selectedItemId && itemById.has(selectedItemId)) {
      return itemById.get(selectedItemId) ?? null;
    }
    return unrankedItems[0] ?? null;
  }, [itemById, selectedItemId, selectionDismissed, unrankedItems]);

  const pushHistory = useCallback(
    (snapshot?: HistorySnapshot): HistorySnapshot => {
      const entry = snapshot ?? { placements, order: effectiveOrder };
      setHistory((prev) => [...prev.slice(-59), entry]);
      setRedoStack([]);
      return entry;
    },
    [effectiveOrder, placements]
  );

  const assignTier = useCallback(
    (
      itemId: string,
      targetTier: PlacementValue | null,
      options?: { autoAdvance?: boolean; showFeedback?: boolean; insertBeforeId?: string }
    ) => {
      if (locked) return;
      const preSnapshot = pushHistory();

      const nextPlacements: BallotPlacements = { ...placements };
      if (targetTier === null) {
        delete nextPlacements[itemId];
      } else {
        nextPlacements[itemId] = targetTier;
      }

      // Maintain clean deterministic left-to-right within-tier ordering for scored tiers only
      const isScoredTarget = targetTier !== null && targetTier !== PASS_TIER_KEY;
      const scoredPlacedIds = Object.entries(nextPlacements)
        .filter(([, val]) => val && val !== PASS_TIER_KEY)
        .map(([id]) => id);
      const baseOrder = effectiveOrder.filter(
        (id) => Boolean(nextPlacements[id]) && nextPlacements[id] !== PASS_TIER_KEY && id !== itemId
      );
      // Include any previously placed scored IDs not yet in effectiveOrder
      for (const pid of scoredPlacedIds) {
        if (pid !== itemId && !baseOrder.includes(pid)) {
          baseOrder.push(pid);
        }
      }

      let nextOrder = baseOrder;
      if (isScoredTarget) {
        if (options?.insertBeforeId && baseOrder.includes(options.insertBeforeId)) {
          const idx = baseOrder.indexOf(options.insertBeforeId);
          nextOrder = [...baseOrder.slice(0, idx), itemId, ...baseOrder.slice(idx)];
        } else {
          nextOrder = [...baseOrder, itemId];
        }
      }

      onChangePlacements(nextPlacements);
      updateOrder(nextOrder);

      // Clear item from skipped set once placed or passed
      let nextSkipped = skippedIds;
      if (targetTier !== null && skippedIds.has(itemId)) {
        nextSkipped = new Set(skippedIds);
        nextSkipped.delete(itemId);
        setSkippedIds(nextSkipped);
      }

      const itemObj = itemById.get(itemId);
      const itemIdx = items.findIndex((it) => it.id === itemId);
      const hideItemLabel = Boolean(itemObj && 'hideLabel' in itemObj && itemObj.hideLabel);
      const itemName = hideItemLabel
        ? itemIdx >= 0
          ? `Photo #${itemIdx + 1}`
          : 'Photo'
        : (itemObj?.name ?? 'Item');
      if (targetTier === PASS_TIER_KEY) {
        playSound('place');
        announce(
          options?.showFeedback
            ? `${itemName} marked as Passed (Never Tried). Undo available.`
            : `${itemName} marked as Passed (Never Tried)`
        );
        if (options?.showFeedback) {
          showToast(`${itemName} → Passed`, 4200, {
            undoSnapshot: preSnapshot,
            undoSelectId: itemId,
            undoLabel: itemName,
          });
        } else {
          dismissToast();
        }
      } else if (targetTier !== null) {
        const tierLabel = tierByKey.get(targetTier)?.label ?? targetTier;
        playSound('place');
        announce(`${itemName} placed in ${tierLabel}-Tier`);
        if (options?.showFeedback) {
          showToast(`${itemName} → ${tierLabel}-Tier`, 1400);
        } else {
          dismissToast();
        }
      } else {
        dismissToast();
        announce(`${itemName} moved back to Unranked`);
      }

      if (options?.autoAdvance) {
        const nextId = pickNextUnranked(nextPlacements, nextSkipped, itemId);
        setSelectedItemId(nextId);
        if (nextId === null) {
          setEditingInDock(false);
        }
      }
    },
    [
      announce,
      dismissToast,
      effectiveOrder,
      itemById,
      items,
      locked,
      onChangePlacements,
      pickNextUnranked,
      placements,
      pushHistory,
      showToast,
      skippedIds,
      tierByKey,
      updateOrder,
    ]
  );

  const handleRestorePassedItem = useCallback(
    (itemId: string) => {
      if (locked) return;
      assignTier(itemId, null, { autoAdvance: false });
      setSelectionDismissed(false);
      setSelectedItemId(itemId);
    },
    [assignTier, locked]
  );

  const handleReviewPassedInDock = useCallback(() => {
    if (passedItems.length === 0) return;
    dismissToast();
    setPassShelfCollapsed(false);
    triggerPassShelfHighlight();
    scrollPassShelfIntoView(false);
    if (!locked) {
      setSelectionDismissed(false);
      setSelectedItemId(passedItems[0]!.id);
      setEditingInDock(true);
    }
  }, [dismissToast, locked, passedItems, scrollPassShelfIntoView, triggerPassShelfHighlight]);

  const handleStepPassed = useCallback(
    (delta: -1 | 1) => {
      if (locked || passedItems.length <= 1) return;
      setSelectionDismissed(false);
      const curIdx = activeItem ? passedItems.findIndex((it) => it.id === activeItem.id) : -1;
      if (curIdx < 0) {
        setSelectedItemId(passedItems[0]?.id ?? null);
        return;
      }
      const nextIdx = (curIdx + delta + passedItems.length) % passedItems.length;
      setSelectedItemId(passedItems[nextIdx]?.id ?? null);
    },
    [activeItem, locked, passedItems]
  );

  const handleToastUndo = useCallback(() => {
    if (!toast?.undoSnapshot || locked) return;
    const snap = toast.undoSnapshot;
    const restoreId = toast.undoSelectId;
    const restoreLabel = toast.undoLabel;
    dismissToast();
    setSelectionDismissed(false);
    setHistory((h) => {
      const last = h[h.length - 1];
      return last === snap ? h.slice(0, -1) : h;
    });
    setRedoStack((r) => [...r.slice(-59), { placements, order: effectiveOrder }]);
    onChangePlacements(snap.placements);
    updateOrder(snap.order);
    if (restoreId) {
      setSelectedItemId(restoreId);
    }
    announce(restoreLabel ? `Restored ${restoreLabel}` : 'Undid last change');
  }, [
    announce,
    dismissToast,
    effectiveOrder,
    locked,
    onChangePlacements,
    placements,
    toast,
    updateOrder,
  ]);

  const handleSkipCurrent = useCallback(() => {
    if (locked) return;
    setSelectionDismissed(false);
    if (!activeItem) {
      setSelectedItemId(pickNextUnranked(placements, skippedIds));
      return;
    }
    if (placements[activeItem.id]) {
      // Currently inspecting a placed item -> jump to next unranked
      setSelectedItemId(pickNextUnranked(placements, skippedIds));
      return;
    }
    const nextSkipped = new Set(skippedIds);
    nextSkipped.add(activeItem.id);
    // If every remaining unranked item is now skipped, reset skipped set so user can cycle cleanly
    if (unrankedItems.every((it) => nextSkipped.has(it.id))) {
      nextSkipped.clear();
    }
    setSkippedIds(nextSkipped);
    const nextId = pickNextUnranked(placements, nextSkipped, activeItem.id);
    setSelectedItemId(nextId);
  }, [activeItem, locked, pickNextUnranked, placements, skippedIds, unrankedItems]);

  const handleStepQueue = useCallback(
    (delta: -1 | 1) => {
      if (locked || unrankedItems.length === 0) return;
      setSelectionDismissed(false);
      const curIdx = activeItem ? unrankedItems.findIndex((it) => it.id === activeItem.id) : -1;
      if (curIdx < 0) {
        setSelectedItemId(unrankedItems[0]?.id ?? null);
        return;
      }
      const nextIdx = (curIdx + delta + unrankedItems.length) % unrankedItems.length;
      setSelectedItemId(unrankedItems[nextIdx]?.id ?? null);
    },
    [activeItem, locked, unrankedItems]
  );

  const handleUndo = useCallback(() => {
    if (locked || history.length === 0) return;
    const prev = history[history.length - 1]!;
    dismissToast();
    setSelectionDismissed(false);
    setHistory((h) => h.slice(0, -1));
    setRedoStack((r) => [...r.slice(-59), { placements, order: effectiveOrder }]);
    onChangePlacements(prev.placements);
    updateOrder(prev.order);
    announce('Undid last change');
  }, [
    announce,
    dismissToast,
    effectiveOrder,
    history,
    locked,
    onChangePlacements,
    placements,
    updateOrder,
  ]);

  const handleRedo = useCallback(() => {
    if (locked || redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1]!;
    dismissToast();
    setSelectionDismissed(false);
    setRedoStack((r) => r.slice(0, -1));
    setHistory((h) => [...h.slice(-59), { placements, order: effectiveOrder }]);
    onChangePlacements(next.placements);
    updateOrder(next.order);
    announce('Redid change');
  }, [
    announce,
    dismissToast,
    effectiveOrder,
    locked,
    onChangePlacements,
    placements,
    redoStack,
    updateOrder,
  ]);

  const handleReset = useCallback(() => {
    if (locked || Object.keys(placements).length === 0) return;
    const snapshot = pushHistory();
    setSelectionDismissed(false);
    setEditingInDock(false);
    setSkippedIds(new Set());
    onChangePlacements({});
    updateOrder([]);
    showToast('Board cleared', 5000, { undoSnapshot: snapshot });
    announce('Board cleared. Undo available.');
  }, [announce, locked, onChangePlacements, placements, pushHistory, showToast, updateOrder]);

  // Desktop keyboard shortcuts (S–F, 1–6, Arrows, Backspace, L labels, E edit, Cmd+Z / Cmd+Shift+Z, Escape)
  useEffect(() => {
    if (locked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || activeDragId !== null || shortcutsOpen) return;
      if (document.querySelector('dialog[open], [role="menu"]')) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      // WCAG 2.1.4 guard: never hijack single-key shortcuts when focus is on controls outside .ranking-workspace
      // (while still allowing focus on neutral wrapping ancestors like <main tabIndex={-1}> or <body>)
      const isBodyOrDoc =
        !target || target === document.body || target === document.documentElement;
      const isInsideWorkspace = Boolean(
        target && workspaceRef.current && workspaceRef.current.contains(target)
      );
      const isWrappingAncestor = Boolean(
        target && workspaceRef.current && target.contains(workspaceRef.current)
      );
      if (!isBodyOrDoc && !isInsideWorkspace && !isWrappingAncestor) {
        return;
      }

      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        const low = e.key.toLowerCase();
        if (low === 'z' && e.shiftKey) {
          e.preventDefault();
          handleRedo();
          return;
        }
        if (low === 'y') {
          e.preventDefault();
          handleRedo();
          return;
        }
        if (low === 'z') {
          e.preventDefault();
          handleUndo();
          return;
        }
        return;
      }

      if (e.altKey) return;

      if (e.key === 'Escape') {
        setSelectionDismissed(true);
        setSelectedItemId(null);
        setEditingInDock(false);
        return;
      }

      const upper = e.key.toUpperCase();
      if (upper === 'L' && hasAnyImages && !editorialArt) {
        e.preventDefault();
        setLabelMode(labelMode === 'off' ? 'scrim' : 'off');
        return;
      }

      if (upper === 'E' && onEditItem && activeItem) {
        e.preventDefault();
        onEditItem(activeItem.id);
        return;
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleSkipCurrent();
        return;
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleStepQueue(-1);
        return;
      }

      if (!activeItem) return;

      const mappedDigit = digitToTier[e.key];
      if (mappedDigit) {
        e.preventDefault();
        assignTier(activeItem.id, mappedDigit, { autoAdvance: true, showFeedback: false });
        return;
      }

      if (e.key === '+' && activeTierKeySet.has('SP')) {
        e.preventDefault();
        assignTier(activeItem.id, 'SP', { autoAdvance: true, showFeedback: false });
        return;
      }

      if (upper === 'P' && allowPass && placements[activeItem.id] !== PASS_TIER_KEY) {
        e.preventDefault();
        assignTier(activeItem.id, PASS_TIER_KEY, { autoAdvance: true, showFeedback: true });
        return;
      }

      if (activeTierKeySet.has(upper)) {
        e.preventDefault();
        assignTier(activeItem.id, upper as TierKey, { autoAdvance: true, showFeedback: false });
      } else if (e.key === 'Backspace' || e.key === 'Delete') {
        if (placements[activeItem.id]) {
          e.preventDefault();
          assignTier(activeItem.id, null, { autoAdvance: false });
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeDragId,
    activeItem,
    activeTierKeySet,
    allowPass,
    assignTier,
    digitToTier,
    editorialArt,
    handleRedo,
    handleSkipCurrent,
    handleStepQueue,
    handleUndo,
    hasAnyImages,
    labelMode,
    locked,
    onEditItem,
    placements,
    setLabelMode,
    shortcutsOpen,
  ]);

  // @dnd-kit pointer, touch, and keyboard sensors
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 },
    }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 140, tolerance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const resolveOverZone = useCallback(
    (overId: string | null | undefined): DropZoneKey | null => {
      if (!overId) return null;
      const direct = parseContainerTier(overId);
      if (direct) return direct;
      const placed = placements[overId];
      if (!placed) return 'UNRANKED';
      if (placed === PASS_TIER_KEY) return PASS_TIER_KEY;
      return placed;
    },
    [placements]
  );

  const handleTileSelect = useCallback(
    (itemId: string) => {
      if (locked) return;
      if (lastDraggedIdRef.current === itemId) {
        lastDraggedIdRef.current = null;
        return;
      }
      setSelectionDismissed(false);
      setSelectedItemId(itemId);
      if (allPlacedNow && !onEditItem && placements[itemId]) {
        setEditingInDock(true);
      }
      onEditItem?.(itemId);
    },
    [allPlacedNow, locked, onEditItem, placements]
  );

  const handleQuickAssignTier = useCallback(
    (tierKey: TierKey) => {
      if (locked || !activeItem) return;
      assignTier(activeItem.id, tierKey, { autoAdvance: true, showFeedback: false });
    },
    [activeItem, assignTier, locked]
  );

  const dndAnnouncements = useMemo<Announcements>(() => {
    const labelForItem = (id: string | number) => itemById.get(String(id))?.name ?? 'Contender';
    const labelForZone = (overId: string | number | undefined) => {
      const zone = resolveOverZone(overId !== undefined ? String(overId) : null);
      if (!zone) return null;
      if (zone === 'UNRANKED') return 'Unranked';
      if (zone === PASS_TIER_KEY) return 'Passed (Unscored)';
      const tierLabel = tierByKey.get(zone)?.label ?? zone;
      return `${tierLabel}-Tier`;
    };
    return {
      onDragStart({ active }) {
        return `Picked up ${labelForItem(active.id)}. Use arrow keys to move to a tier.`;
      },
      onDragOver({ active, over }) {
        const zone = labelForZone(over?.id);
        return zone
          ? `${labelForItem(active.id)} is over ${zone}.`
          : `${labelForItem(active.id)} is no longer over a tier.`;
      },
      onDragEnd({ active, over }) {
        const zone = labelForZone(over?.id);
        return zone
          ? `${labelForItem(active.id)} dropped into ${zone}.`
          : `${labelForItem(active.id)} was dropped.`;
      },
      onDragCancel({ active }) {
        return `Dragging ${labelForItem(active.id)} was cancelled.`;
      },
    };
  }, [itemById, resolveOverZone, tierByKey]);

  const inlineDockLockAction = useMemo(() => {
    if (!dockPrimaryAction) return null;
    if (
      React.isValidElement<{
        className?: string;
        children?: React.ReactNode;
        'aria-label'?: string;
      }>(dockPrimaryAction)
    ) {
      const extractText = (node: React.ReactNode): string => {
        if (typeof node === 'string' || typeof node === 'number') return String(node);
        if (Array.isArray(node)) return node.map(extractText).join('');
        if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
          return extractText(node.props.children);
        }
        return '';
      };
      const fullLabel = extractText(dockPrimaryAction.props.children).trim();
      const existing = (dockPrimaryAction.props.className ?? '').replace(/\bbtn-sm\b/g, 'btn-xs');
      const nextClass = `${existing} ${existing.includes('btn-xs') ? '' : 'btn-xs'} dock-lock-btn`.trim();
      const compactLabel =
        fullLabel.length > 9
          ? /export/i.test(fullLabel)
            ? 'Export'
            : /lock/i.test(fullLabel)
              ? 'Lock In'
              : 'Finish'
          : null;
      return React.cloneElement(dockPrimaryAction, {
        className: nextClass,
        ...(compactLabel
          ? {
              'aria-label': dockPrimaryAction.props['aria-label'] ?? fullLabel,
              children: <span>{compactLabel}</span>,
            }
          : {}),
      });
    }
    return <span className="dock-lock-btn">{dockPrimaryAction}</span>;
  }, [dockPrimaryAction]);

  const scheduleClearLastDragged = useCallback(() => {
    if (clearDraggedTimerRef.current !== null) {
      window.clearTimeout(clearDraggedTimerRef.current);
    }
    clearDraggedTimerRef.current = window.setTimeout(() => {
      lastDraggedIdRef.current = null;
      clearDraggedTimerRef.current = null;
    }, 0);
  }, []);

  const handleDragStart = (event: DragStartEvent) => {
    const id = String(event.active.id);
    if (clearDraggedTimerRef.current !== null) {
      window.clearTimeout(clearDraggedTimerRef.current);
      clearDraggedTimerRef.current = null;
    }
    lastDraggedIdRef.current = id;
    setSelectionDismissed(false);
    setActiveDragId(id);
    setSelectedItemId(id);
  };

  const handleDragOver = (event: DragOverEvent) => {
    const overId = event.over ? String(event.over.id) : null;
    setOverZone(resolveOverZone(overId));
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const activeId = String(event.active.id);
    const overId = event.over ? String(event.over.id) : null;
    scheduleClearLastDragged();
    setActiveDragId(null);
    setOverZone(null);

    if (!overId || locked) return;

    const directZone = parseContainerTier(overId);
    if (directZone === 'UNRANKED') {
      if (placements[activeId]) {
        assignTier(activeId, null, { autoAdvance: false });
      }
      return;
    }

    if (directZone === PASS_TIER_KEY) {
      if (allowPass && placements[activeId] !== PASS_TIER_KEY) {
        setPassShelfCollapsed(false);
        assignTier(activeId, PASS_TIER_KEY, { autoAdvance: false, showFeedback: true });
      }
      return;
    }

    if (directZone) {
      // Dropped onto a tier row container
      assignTier(activeId, directZone, { autoAdvance: false });
      return;
    }

    // Dropped onto another item tile
    if (activeId === overId) return;
    const rawSource = placements[activeId] ?? null;
    const rawTarget = placements[overId] ?? null;

    if (rawTarget === PASS_TIER_KEY) {
      if (allowPass && rawSource !== PASS_TIER_KEY) {
        setPassShelfCollapsed(false);
        assignTier(activeId, PASS_TIER_KEY, { autoAdvance: false, showFeedback: true });
      }
      return;
    }

    const sourceTier = rawSource && rawSource !== PASS_TIER_KEY ? rawSource : null;
    const targetTier: TierKey | null = rawTarget;

    if (targetTier === null) {
      if (rawSource !== null) {
        assignTier(activeId, null, { autoAdvance: false });
      }
      return;
    }

    if (sourceTier === targetTier) {
      // Reorder left-to-right within the same tier!
      const tierIds = itemsByTier[targetTier].map((it) => it.id);
      const oldIdx = tierIds.indexOf(activeId);
      const newIdx = tierIds.indexOf(overId);
      if (oldIdx >= 0 && newIdx >= 0 && oldIdx !== newIdx) {
        pushHistory();
        dismissToast();
        const reorderedTier = arrayMove(tierIds, oldIdx, newIdx);
        // Rebuild full placementOrder preserving other tiers' order
        const nextOrder: string[] = [];
        for (const t of tiers) {
          if (t.key === targetTier) {
            nextOrder.push(...reorderedTier);
          } else {
            nextOrder.push(...itemsByTier[t.key].map((it) => it.id));
          }
        }
        updateOrder(nextOrder);
      }
      return;
    }

    // Cross-tier drop directly onto target item -> place in targetTier at overId's position
    assignTier(activeId, targetTier, { autoAdvance: false, insertBeforeId: overId });
  };

  const handleDragCancel = () => {
    scheduleClearLastDragged();
    setActiveDragId(null);
    setOverZone(null);
  };

  const scoredCount = useMemo(
    () => Object.values(placements).filter((v) => v && v !== PASS_TIER_KEY).length,
    [placements]
  );
  const passedCount = passedItems.length;
  const handledCount = scoredCount + passedCount;
  const pct = items.length > 0 ? Math.round((handledCount / items.length) * 100) : 0;
  const draggedItem = activeDragId ? itemById.get(activeDragId) ?? null : null;
  const allPlaced = allPlacedNow;
  const labelsVisible = labelMode !== 'off';
  const editableTiles = Boolean(onEditItem && !locked);
  const showUnrankedTray = Boolean(
    unrankedHeaderSlot ||
      unrankedFooterSlot ||
      unrankedItems.length > 0 ||
      allowEmptyBoard ||
      activeDragId
  );
  const activeItemIndex = activeItem ? items.findIndex((it) => it.id === activeItem.id) : -1;
  const activeHideLabel = Boolean(
    activeItem && 'hideLabel' in activeItem && activeItem.hideLabel
  );
  const tierShortcutSpan = `${tiers[0]?.label ?? 'S'}–${tiers[tiers.length - 1]?.label ?? 'F'} / 1–${tiers.length}`;
  const activePlacementVal = activeItem ? placements[activeItem.id] : undefined;
  const activePlacementLabel =
    activePlacementVal && activePlacementVal !== PASS_TIER_KEY
      ? (tierByKey.get(activePlacementVal)?.label ?? activePlacementVal)
      : null;
  const activePassedIndex =
    activeItem && activePlacementVal === PASS_TIER_KEY
      ? passedItems.findIndex((it) => it.id === activeItem.id)
      : -1;
  const showMobileDockPassBar = Boolean(
    !locked &&
      !hideMobileDock &&
      passedCount > 0 &&
      activeItem &&
      !(allPlaced && dockPrimaryAction && !editingInDock) &&
      activePlacementVal !== PASS_TIER_KEY
  );

  return (
    <div
      ref={workspaceRef}
      className={`ranking-workspace ${showMobileDockPassBar ? 'has-dock-pass-bar' : ''}`}
    >
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>
      {items.length > 0 && (
        <div className="ranking-toolbar">
          <div className="ranking-progress-group">
            <div className="ranking-progress-text">
              <span className="mono-metric">
                {handledCount}/{items.length}
              </span>
              <span>{passedCount > 0 ? 'RANKED' : `RANKED (${pct}%)`}</span>
              {passedCount > 0 && (
                <button
                  type="button"
                  className="pass-count-pill"
                  onClick={handleJumpToPassShelf}
                  data-toolbar-pass-badge
                  aria-label={`${passedCount} Passed — jump to Passed shelf`}
                  title="Jump to Passed shelf"
                >
                  <Ban size={11} aria-hidden="true" />
                  <span>{passedCount} Passed</span>
                </button>
              )}
            </div>
            <div className="progress-track" aria-hidden="true">
              <div
                className={`progress-fill ${pct >= 100 ? 'is-complete' : ''}`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>

          {!locked &&
            activeItem &&
            (!placements[activeItem.id] || activePlacementVal === PASS_TIER_KEY) && (
              <div
                className={`toolbar-next-up ${
                  activePlacementVal === PASS_TIER_KEY ? 'is-passed-preview' : ''
                }`}
                aria-live="polite"
              >
                {activeItem.imageUrl && (
                  <span
                    className={`toolbar-next-thumb ${
                      activeItem.imageFit === 'contain' ? 'is-fit-contain' : ''
                    }`}
                    aria-hidden="true"
                  >
                    <img src={activeItem.imageUrl} alt="" referrerPolicy="no-referrer" />
                  </span>
                )}
                <span className="toolbar-next-label">
                  <span className="toolbar-next-kicker">
                    {activePlacementVal === PASS_TIER_KEY ? 'PASSED' : 'NEXT'}
                  </span>
                  <strong className="toolbar-next-name">
                    {activeHideLabel
                      ? activeItemIndex >= 0
                        ? `#${activeItemIndex + 1}`
                        : 'Photo'
                      : activeItem.name}
                  </strong>
                </span>
              </div>
            )}

          <div className="ranking-toolbar-actions">
          {!locked && allowPass && activeItem && placements[activeItem.id] !== PASS_TIER_KEY && (
            <button
              type="button"
              className="pass-btn"
              onClick={() =>
                assignTier(activeItem.id, PASS_TIER_KEY, {
                  autoAdvance: true,
                  showFeedback: true,
                })
              }
              title={`Mark ${activeItem.name} as Passed / Never Tried (P)`}
              aria-label={`Pass on ${activeItem.name} (never tried)`}
              data-pass-btn
            >
              <Ban size={13} aria-hidden="true" />
              <span>Pass</span>
            </button>
          )}
          {!locked && activeItem && activePlacementVal === PASS_TIER_KEY && (
            <button
              type="button"
              className="pass-btn"
              onClick={() => handleRestorePassedItem(activeItem.id)}
              title={`Restore ${activeItem.name} to Unranked (Backspace)`}
              aria-label={`Unrank ${activeItem.name}`}
              data-toolbar-unrank-pass
            >
              <RotateCcw size={13} aria-hidden="true" />
              <span>Unrank</span>
            </button>
          )}
          <div className="toolbar-help-wrap" ref={helpWrapRef}>
            <button
              ref={helpBtnRef}
              type="button"
              className={`btn btn-ghost btn-icon toolbar-help-btn ${
                shortcutsOpen ? 'is-active' : ''
              }`}
              aria-label="Keyboard shortcuts"
              aria-expanded={shortcutsOpen}
              aria-haspopup="true"
              aria-controls={shortcutsPopoverId}
              title="Keyboard shortcuts"
              onClick={() => setShortcutsOpen((open) => !open)}
            >
              <span aria-hidden="true">?</span>
            </button>
            {shortcutsOpen && (
              <div
                id={shortcutsPopoverId}
                className="toolbar-help-popover"
                role="region"
                aria-label="Keyboard shortcuts"
              >
                <span className="toolbar-help-copy">
                  {editableTiles
                    ? `Click tile to edit · ${tierShortcutSpan} to place · Space + arrows on focused tile to reorder · ←/→ switch · E edit · Cmd+Z undo`
                    : `${tierShortcutSpan} to place · P pass · Space + arrows on focused tile to reorder · ←/→ switch · Backspace unrank · Cmd+Z undo`}
                </span>
              </div>
            )}
          </div>

          <button
            type="button"
            className={`btn btn-ghost btn-icon sfx-toggle-btn ${sfxEnabled ? 'is-active' : ''}`}
            aria-pressed={sfxEnabled}
            aria-label={sfxEnabled ? 'Mute sound effects' : 'Enable sound effects'}
            title={sfxEnabled ? 'Sound effects on' : 'Sound effects muted'}
            onClick={() => {
              const next = !sfxEnabled;
              setSoundEnabled(next);
              if (next) playSound('place');
            }}
            data-sfx-toggle
          >
            {sfxEnabled ? <Volume2 size={14} aria-hidden="true" /> : <VolumeX size={14} aria-hidden="true" />}
          </button>

          {hasAnyImages && !editorialArt && (
            <button
              type="button"
              className={`btn btn-secondary btn-xs label-toggle-btn ${
                labelsVisible ? 'is-active' : ''
              }`}
              aria-pressed={labelsVisible}
              aria-label={labelsVisible ? 'Hide tile labels' : 'Show tile labels'}
              title={labelsVisible ? 'Hide tile labels (L)' : 'Show tile labels (L)'}
              onClick={() => setLabelMode(labelsVisible ? 'off' : 'scrim')}
            >
              Aa
            </button>
          )}

          {!locked && (
            <div className="ranking-history-btns">
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                disabled={history.length === 0}
                onClick={handleUndo}
                aria-label="Undo"
                title="Undo (Cmd+Z)"
              >
                <Undo2 size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                disabled={redoStack.length === 0}
                onClick={handleRedo}
                aria-label="Redo"
                title="Redo (Cmd+Shift+Z)"
              >
                <Redo2 size={14} aria-hidden="true" />
              </button>
              {handledCount > 0 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  onClick={handleReset}
                  aria-label="Reset board"
                  title="Reset board"
                >
                  <RotateCcw size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
          {actionSlot}
        </div>
      </div>
      )}

      {/* S / A / B / C / D / F Tier Board + Non-Sticky Unranked Pool inside @dnd-kit */}
      <DndContext
        sensors={sensors}
        collisionDetection={tierCollisionDetection}
        accessibility={{ announcements: dndAnnouncements }}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
      >
        <div
          className={`tier-board ${boardMode === 'visual' ? 'is-visual-board' : 'is-text-board'} ${
            compact ? 'is-compact-board' : ''
          } ${items.length === 0 ? 'is-empty-board' : ''}`}
          aria-label="Tier board"
        >
          {tiers.map((tier, tierIdx) => (
            <DroppableTierRow
              key={tier.key}
              tier={tier}
              rowItems={itemsByTier[tier.key]}
              locked={locked}
              isOver={overZone === tier.key}
              selectedItemId={activeItem?.id ?? null}
              activeItemName={activeItem?.name ?? null}
              editableTiles={editableTiles}
              compact={compact}
              boardMode={boardMode}
              labelMode={labelMode}
              editorialArt={editorialArt}
              hideMobileDock={hideMobileDock}
              showEmptyHint={
                tierIdx === 0 && scoredCount === 0 && items.length > 0 && !locked
              }
              onClickTierStamp={onClickTierStamp}
              onQuickAssignTier={onClickTierStamp ? undefined : handleQuickAssignTier}
              onRemoveItem={onRemoveItem}
              onSelectItem={handleTileSelect}
            />
          ))}
        </div>

        {/* Dedicated Unscored PASS Shelf directly below F-Tier (above Unranked Tray, inside @dnd-kit) */}
        {passedItems.length > 0 && (
          <DroppablePassShelf
            shelfRef={passShelfRef}
            headingRef={passHeadingRef}
            passedItems={passedItems}
            locked={locked}
            isOver={overZone === PASS_TIER_KEY}
            collapsed={passShelfCollapsed}
            highlighted={passShelfPulse}
            selectedItemId={activeItem?.id ?? null}
            activeItemName={activeItem?.name ?? null}
            canQuickPass={Boolean(
              allowPass && !locked && activeItem && activePlacementVal !== PASS_TIER_KEY
            )}
            compact={compact}
            boardMode={boardMode}
            labelMode={labelMode}
            editorialArt={editorialArt}
            onToggleCollapse={() => setPassShelfCollapsed((prev) => !prev)}
            onQuickAssignPass={
              allowPass && !locked && activeItem && activePlacementVal !== PASS_TIER_KEY
                ? () =>
                    assignTier(activeItem.id, PASS_TIER_KEY, {
                      autoAdvance: true,
                      showFeedback: true,
                    })
                : undefined
            }
            onRestoreItem={handleRestorePassedItem}
            onSelectItem={handleTileSelect}
          />
        )}

        {beforeUnrankedSlot}

        {showUnrankedTray && (
          <DroppableUnrankedTray
            unrankedItems={unrankedItems}
            locked={locked}
            isOver={overZone === 'UNRANKED'}
            selectedItemId={activeItem?.id ?? null}
            editableTiles={editableTiles}
            compact={compact}
            boardMode={boardMode}
            labelMode={labelMode}
            editorialArt={editorialArt}
            unrankedHeaderSlot={unrankedHeaderSlot}
            unrankedFooterSlot={unrankedFooterSlot}
            onRemoveItem={onRemoveItem}
            onSelectItem={handleTileSelect}
          />
        )}

        <DragOverlay dropAnimation={null}>
          {draggedItem ? (
            <div className="drag-overlay-card">
              <ItemTile
                item={draggedItem}
                compact={compact}
                boardMode={boardMode}
                labelMode={labelMode}
                editorialArt={editorialArt}
              />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      {/* Lightweight placement / Pass-Undo / Reset-Undo toast (pauses auto-dismiss on hover/focus) */}
      {toast && (
        <div
          key={toast.id}
          className="ranking-toast"
          role="region"
          aria-label="Status notification"
          data-ranking-toast
          onMouseEnter={pauseToastTimer}
          onMouseLeave={resumeToastTimer}
          onFocus={pauseToastTimer}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              resumeToastTimer();
            }
          }}
        >
          <span className="ranking-toast-text">{toast.text}</span>
          {toast.undoSnapshot && (
            <button
              type="button"
              className="btn btn-primary btn-xs ranking-toast-undo"
              onClick={handleToastUndo}
              data-toast-undo
            >
              Undo
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-xs ranking-toast-close"
            onClick={dismissToast}
            aria-label="Dismiss notification"
            data-toast-dismiss
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Mobile & Tablet Ergonomic Rapid 1-Tap Dock (hidden on >=1024px desktop or when hideMobileDock is set) */}
      {!locked && !hideMobileDock && (activeItem || (allPlaced && dockPrimaryAction)) && (
        <div className="quick-tier-dock" role="region" aria-label="Quick 1-tap tier assignment bar">
          <div className="quick-dock-inner">
            {allPlaced && dockPrimaryAction && !editingInDock ? (
              <div
                className={`quick-dock-complete ${dockSecondaryAction ? 'has-dual-actions' : ''}`}
              >
                <div className="quick-dock-meta">
                  <div className="quick-dock-complete-eyebrow">
                    <span className="quick-dock-eyebrow">
                      {passedCount > 0
                        ? `${scoredCount} RANKED`
                        : `ALL ${items.length} CONTENDERS RANKED`}
                    </span>
                    {passedCount > 0 && (
                      <button
                        type="button"
                        className="dock-pass-badge"
                        onClick={handleReviewPassedInDock}
                        data-dock-pass-badge
                        aria-label={`${passedCount} Passed — review passed items`}
                      >
                        <Ban size={11} aria-hidden="true" />
                        <span>{passedCount} Passed</span>
                      </button>
                    )}
                  </div>
                  <strong className="quick-dock-title">
                    {scoredCount === 0 ? 'Rank at least 1 contender to lock in' : dockCompleteTitle}
                  </strong>
                </div>
                {dockSecondaryAction ? (
                  <div className="quick-dock-complete-actions">
                    {dockPrimaryAction}
                    {dockSecondaryAction}
                  </div>
                ) : (
                  <div className="quick-dock-complete-cta">{dockPrimaryAction}</div>
                )}
              </div>
            ) : activeItem ? (
              <>
                {showMobileDockPassBar && (
                  <button
                    type="button"
                    className="dock-pass-bar"
                    onClick={handleReviewPassedInDock}
                    data-dock-pass-badge
                    aria-label={`${passedCount} Passed — jump to Passed shelf`}
                  >
                    <span className="dock-pass-bar-left">
                      <Ban size={12} aria-hidden="true" />
                      <span>{passedCount} Passed</span>
                    </span>
                    <span className="dock-pass-bar-cta">Review</span>
                  </button>
                )}

                <div className="quick-dock-item">
                  <div className="quick-dock-identity">
                    {activeItem.imageUrl && (
                      <div
                        className={`quick-dock-thumb ${
                          activeItem.imageFit === 'contain' ? 'is-fit-contain' : ''
                        } ${activeHideLabel ? 'is-photo-only' : ''}`}
                      >
                        <img
                          src={activeItem.imageUrl}
                          alt=""
                          referrerPolicy="no-referrer"
                        />
                      </div>
                    )}
                    <div className="quick-dock-meta">
                      <span className="quick-dock-eyebrow">
                        {activePlacementLabel
                          ? `IN ${activePlacementLabel}-TIER`
                          : activePlacementVal === PASS_TIER_KEY
                            ? passedCount > 1 && activePassedIndex >= 0
                              ? `PASSED · ${activePassedIndex + 1} OF ${passedCount}`
                              : 'PASSED / NEVER TRIED'
                            : `NEXT UP · ${unrankedItems.length} LEFT`}
                      </span>
                      {activeHideLabel ? (
                        activeItemIndex >= 0 ? (
                          <span className="quick-dock-title is-subtle">
                            #{activeItemIndex + 1}
                          </span>
                        ) : null
                      ) : (
                        <strong className="quick-dock-title">{activeItem.name}</strong>
                      )}
                    </div>
                  </div>

                  <div className="quick-dock-nav">
                    {placements[activeItem.id] ? (
                      <>
                        {activePlacementVal === PASS_TIER_KEY && passedCount > 1 && (
                          <>
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs quick-nav-icon-btn"
                              onClick={() => handleStepPassed(-1)}
                              aria-label="Previous passed item"
                            >
                              <ChevronLeft size={16} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs quick-nav-icon-btn"
                              onClick={() => handleStepPassed(1)}
                              aria-label="Next passed item"
                            >
                              <ChevronRight size={16} aria-hidden="true" />
                            </button>
                          </>
                        )}
                        {allowPass && placements[activeItem.id] !== PASS_TIER_KEY && (
                          <button
                            type="button"
                            className="pass-btn"
                            onClick={() =>
                              assignTier(activeItem.id, PASS_TIER_KEY, {
                                autoAdvance: true,
                                showFeedback: true,
                              })
                            }
                            aria-label={`Pass on ${activeItem.name}`}
                            data-quick-pass
                          >
                            Pass
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          onClick={() => assignTier(activeItem.id, null, { autoAdvance: false })}
                        >
                          Unrank
                        </button>
                        {allPlaced && editingInDock ? (
                          <button
                            type="button"
                            className="btn btn-secondary btn-xs dock-edit-done-btn"
                            onClick={() => setEditingInDock(false)}
                          >
                            Done
                          </button>
                        ) : activePlacementVal === PASS_TIER_KEY && !allPlaced ? (
                          <button
                            type="button"
                            className="btn btn-secondary btn-xs dock-edit-done-btn"
                            onClick={() => {
                              setEditingInDock(false);
                              setSelectedItemId(pickNextUnranked(placements, skippedIds));
                            }}
                          >
                            Back
                          </button>
                        ) : null}
                      </>
                    ) : (
                      <>
                        {allowPass && (
                          <button
                            type="button"
                            className="pass-btn"
                            onClick={() =>
                              assignTier(activeItem.id, PASS_TIER_KEY, {
                                autoAdvance: true,
                                showFeedback: true,
                              })
                            }
                            aria-label={`Pass on ${activeItem.name} (never tried)`}
                            data-quick-pass
                          >
                            Pass
                          </button>
                        )}
                        {unrankedItems.length > 1 && (
                          <>
                            {scoredCount === 0 && (
                              <button
                                type="button"
                                className="btn btn-ghost btn-xs quick-nav-icon-btn"
                                onClick={() => handleStepQueue(-1)}
                                aria-label="Previous unranked item"
                              >
                                <ChevronLeft size={16} aria-hidden="true" />
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs"
                              onClick={handleSkipCurrent}
                              data-quick-skip
                            >
                              <SkipForward size={13} aria-hidden="true" />
                              <span>Skip</span>
                            </button>
                            {scoredCount === 0 && (
                              <button
                                type="button"
                                className="btn btn-ghost btn-xs quick-nav-icon-btn"
                                onClick={() => handleStepQueue(1)}
                                aria-label="Next unranked item"
                              >
                                <ChevronRight size={16} aria-hidden="true" />
                              </button>
                            )}
                          </>
                        )}
                      </>
                    )}
                    {!allPlaced &&
                      scoredCount >= 1 &&
                      activePlacementVal !== PASS_TIER_KEY &&
                      inlineDockLockAction}
                  </div>
                </div>

                <div
                  className="quick-dock-buttons"
                  style={
                    tiers.length !== 6
                      ? {
                          gridTemplateColumns:
                            tiers.length > 6
                              ? 'repeat(4, minmax(0, 1fr))'
                              : `repeat(${tiers.length}, minmax(0, 1fr))`,
                        }
                      : undefined
                  }
                >
                  {tiers.map((tier) => {
                    const isCurrent = placements[activeItem.id] === tier.key;
                    return (
                      <button
                        key={tier.key}
                        type="button"
                        className={`quick-tier-btn ${isCurrent ? 'is-current' : ''}`}
                        style={{
                          backgroundColor: tier.color,
                          color: tier.textColor,
                        }}
                        aria-label={`Assign ${activeItem.name} to ${tier.label}-Tier`}
                        data-quick-tier={tier.key}
                        onClick={() =>
                          assignTier(activeItem.id, tier.key, {
                            autoAdvance: true,
                            showFeedback: false,
                          })
                        }
                      >
                        {tier.label}
                      </button>
                    );
                  })}
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
