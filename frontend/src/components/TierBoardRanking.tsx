import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MeasuringStrategy,
  MouseSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Activators,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type SensorInstance,
  type SensorProps,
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
  ArrowLeft,
  ArrowRight,
  Ban,
  Check,
  ChevronDown,
  ChevronUp,
  MoreHorizontal,
  Redo2,
  RotateCcw,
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
const DOCK_DRAG_PREFIX = 'dock:';

function stripDragPrefix(id: string): string {
  return id.startsWith(DOCK_DRAG_PREFIX) ? id.slice(DOCK_DRAG_PREFIX.length) : id;
}

function triggerHaptic(ms: number): void {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(ms);
    } catch {
      // Ignore blocked or unsupported vibration
    }
  }
}

function isMobileOrCoarseViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(max-width: 1023px), (pointer: coarse)').matches;
}

function parseContainerTier(containerId: string): DropZoneKey | null {
  if (containerId === UNRANKED_CONTAINER_ID) return 'UNRANKED';
  if (containerId === PASS_CONTAINER_ID) return PASS_TIER_KEY;
  if (containerId.startsWith(TIER_CONTAINER_PREFIX)) {
    const k = containerId.slice(TIER_CONTAINER_PREFIX.length);
    if ((TIER_KEYS as readonly string[]).includes(k)) return k as TierKey;
  }
  return null;
}

interface DirectionalTouchSensorOptions {
  /** Vertical drag distance (px) that immediately activates drag on dock tiles (0ms delay) */
  dockVerticalDistance: number;
  /** Horizontal swipe distance (px) that aborts drag on dock tiles so carousel scrolls smoothly */
  dockHorizontalCancelDistance: number;
  /** Motionless hold delay (ms) that also activates drag on dock tiles */
  dockHoldDelay: number;
  /** Motionless hold delay (ms) on board/tray tiles so vertical page scroll works cleanly */
  boardHoldDelay: number;
  /** Movement tolerance (px) while holding a board/tray tile before cancelling for page scroll */
  boardHoldTolerance: number;
}

function getTrackedTouchCoordinates(
  event: Event,
  trackedIdentifier: number | null
): { x: number; y: number; identifier: number | null } | null {
  if (!('touches' in event)) return null;
  const touchEvent = event as TouchEvent;
  const findInList = (list: TouchList): Touch | null => {
    if (trackedIdentifier !== null) {
      for (let i = 0; i < list.length; i += 1) {
        const t = list.item(i);
        if (t && t.identifier === trackedIdentifier) return t;
      }
    }
    return list.length > 0 ? list.item(0) : null;
  };
  const touch = findInList(touchEvent.touches) ?? findInList(touchEvent.changedTouches);
  if (!touch) return null;
  return { x: touch.clientX, y: touch.clientY, identifier: touch.identifier };
}

function suppressPostDragClick(event: Event): void {
  event.stopPropagation();
  event.preventDefault();
}

function preventDefaultEvent(event: Event): void {
  if (event.cancelable) {
    event.preventDefault();
  }
}

/**
 * Custom mobile touch sensor for Tier Brawl:
 * - On bottom-dock tiles (`dock:*` / `[data-dock-tile]`):
 *   - Vertical drag (`|dy| >= 6px` and `|dy| >= |dx|`) activates IMMEDIATELY (0ms delay!)
 *   - Horizontal swipe (`|dx| >= 8px` and `|dx| > |dy|`) aborts so the carousel scrolls smoothly
 *   - Motionless hold (`180ms`) also lifts the tile
 *   - Short tap (`< 6px`) aborts cleanly so normal tap-to-focus works
 * - On board/tray tiles:
 *   - Short motionless hold (`150ms`, tolerance `8px`) lifts the tile while keeping vertical page scrolling natural
 */
class DirectionalTouchSensor implements SensorInstance {
  public autoScrollEnabled = true;
  private props: SensorProps<DirectionalTouchSensorOptions>;
  private doc: Document;
  private win: Window;
  private isDockTile: boolean;
  private activated = false;
  private detached = false;
  private initialCoordinates: { x: number; y: number } | null;
  private touchIdentifier: number | null;
  private timeoutId: number | null = null;
  private cleanupClickTimerId: number | null = null;

  constructor(props: SensorProps<DirectionalTouchSensorOptions>) {
    this.props = props;
    const target = props.event.target as Node | null;
    this.doc = target?.ownerDocument ?? document;
    this.win = this.doc.defaultView ?? window;
    const targetEl = target instanceof Element ? target : target?.parentElement ?? null;
    this.isDockTile =
      String(props.active).startsWith(DOCK_DRAG_PREFIX) ||
      Boolean(targetEl?.closest('[data-dock-tile], .is-dock-tile'));

    const initial = getTrackedTouchCoordinates(props.event, null);
    this.initialCoordinates = initial ? { x: initial.x, y: initial.y } : null;
    this.touchIdentifier = initial?.identifier ?? null;

    this.handleStart = this.handleStart.bind(this);
    this.handleMove = this.handleMove.bind(this);
    this.handleEnd = this.handleEnd.bind(this);
    this.handleCancel = this.handleCancel.bind(this);
    this.handleKeydown = this.handleKeydown.bind(this);
    this.removeTextSelection = this.removeTextSelection.bind(this);

    this.attach();
  }

  static activators: Activators<DirectionalTouchSensorOptions> = [
    {
      eventName: 'onTouchStart',
      handler: ({ nativeEvent: event }: React.TouchEvent) => {
        return event.touches.length <= 1;
      },
    },
  ];

  static setup(): () => void {
    // Non-passive window touchmove listener forces preventDefault() to work on iOS Safari
    const noop = () => {};
    window.addEventListener('touchmove', noop, { capture: false, passive: false });
    return () => {
      window.removeEventListener('touchmove', noop);
    };
  }

  private attach(): void {
    if (!this.initialCoordinates) {
      this.handleCancel();
      return;
    }

    this.doc.addEventListener('touchmove', this.handleMove, { passive: false });
    this.doc.addEventListener('touchend', this.handleEnd);
    this.doc.addEventListener('touchcancel', this.handleCancel);
    this.doc.addEventListener('keydown', this.handleKeydown);
    this.win.addEventListener('resize', this.handleCancel);
    this.win.addEventListener('visibilitychange', this.handleCancel);
    this.win.addEventListener('dragstart', preventDefaultEvent);
    this.win.addEventListener('contextmenu', preventDefaultEvent);

    const holdDelay = this.isDockTile
      ? this.props.options.dockHoldDelay
      : this.props.options.boardHoldDelay;
    this.timeoutId = this.win.setTimeout(() => {
      this.timeoutId = null;
      this.handleStart();
    }, holdDelay);
  }

  private detach(): void {
    if (this.detached) return;
    this.detached = true;

    if (this.timeoutId !== null) {
      this.win.clearTimeout(this.timeoutId);
      this.timeoutId = null;
    }

    this.doc.removeEventListener('touchmove', this.handleMove);
    this.doc.removeEventListener('touchend', this.handleEnd);
    this.doc.removeEventListener('touchcancel', this.handleCancel);
    this.doc.removeEventListener('keydown', this.handleKeydown);
    this.win.removeEventListener('resize', this.handleCancel);
    this.win.removeEventListener('visibilitychange', this.handleCancel);
    this.win.removeEventListener('dragstart', preventDefaultEvent);
    this.win.removeEventListener('contextmenu', preventDefaultEvent);

    if (this.activated) {
      this.cleanupClickTimerId = this.win.setTimeout(() => {
        this.doc.removeEventListener('click', suppressPostDragClick, true);
        this.doc.removeEventListener('selectionchange', this.removeTextSelection);
        this.cleanupClickTimerId = null;
      }, 60);
    } else if (this.cleanupClickTimerId !== null) {
      this.win.clearTimeout(this.cleanupClickTimerId);
      this.cleanupClickTimerId = null;
    }
  }

  private handleStart(moveToCoords?: { x: number; y: number }): void {
    if (this.activated || this.detached || !this.initialCoordinates) return;
    if (this.timeoutId !== null) {
      this.win.clearTimeout(this.timeoutId);
      this.timeoutId = null;
    }
    this.activated = true;
    this.doc.addEventListener('click', suppressPostDragClick, { capture: true });
    this.removeTextSelection();
    this.doc.addEventListener('selectionchange', this.removeTextSelection);
    this.props.onStart(this.initialCoordinates);
    if (moveToCoords) {
      this.props.onMove(moveToCoords);
    }
  }

  private handleMove(event: Event): void {
    if (this.detached || !this.initialCoordinates) return;
    const coords = getTrackedTouchCoordinates(event, this.touchIdentifier);
    if (!coords) return;

    const dx = coords.x - this.initialCoordinates.x;
    const dy = coords.y - this.initialCoordinates.y;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);

    if (!this.activated) {
      if (this.isDockTile) {
        const { dockVerticalDistance, dockHorizontalCancelDistance } = this.props.options;
        // Immediate 0ms activation on upward/downward drag off the dock carousel
        if (absY >= dockVerticalDistance && absY >= absX) {
          if (event.cancelable) event.preventDefault();
          this.handleStart({ x: coords.x, y: coords.y });
          return;
        }
        // Horizontal swipe -> abort drag so the dock carousel scrolls smoothly
        if (absX >= dockHorizontalCancelDistance && absX > absY) {
          this.handleCancel();
          return;
        }
        return;
      }

      // Board/tray tile: cancel hold if finger moves past tolerance so vertical page scroll works
      if (Math.hypot(dx, dy) > this.props.options.boardHoldTolerance) {
        this.handleCancel();
      }
      return;
    }

    if (event.cancelable) {
      event.preventDefault();
    }
    this.props.onMove({ x: coords.x, y: coords.y });
  }

  private handleEnd(): void {
    const wasActivated = this.activated;
    this.detach();
    if (!wasActivated) {
      this.props.onAbort(this.props.active);
    }
    this.props.onEnd();
  }

  private handleCancel(): void {
    const wasActivated = this.activated;
    this.detach();
    if (!wasActivated) {
      this.props.onAbort(this.props.active);
    }
    this.props.onCancel();
  }

  private handleKeydown(event: KeyboardEvent): void {
    if (event.code === 'Escape') {
      this.handleCancel();
    }
  }

  private removeTextSelection(): void {
    this.doc.getSelection()?.removeAllRanges();
  }
}

const DND_MEASURING_CONFIG = {
  droppable: {
    strategy: MeasuringStrategy.Always,
    frequency: 80,
  },
};

function isPointInsideRect(
  point: { x: number; y: number },
  rect: { left: number; right: number; top: number; bottom: number }
): boolean {
  return (
    point.x >= rect.left &&
    point.x <= rect.right &&
    point.y >= rect.top &&
    point.y <= rect.bottom
  );
}

const tierCollisionDetection: CollisionDetection = (args) => {
  const { pointerCoordinates } = args;

  // If pointer is inside the visible fixed mobile dock, treat it as Unranked
  // (cancels accidental dock-tile drops onto tiers hidden behind the dock, and allows board-tile unrank)
  if (pointerCoordinates && typeof document !== 'undefined') {
    const dockEl = document.querySelector<HTMLElement>('.quick-tier-dock');
    if (dockEl) {
      const dockRect = dockEl.getBoundingClientRect();
      if (dockRect.width > 0 && dockRect.height > 0 && isPointInsideRect(pointerCoordinates, dockRect)) {
        const unrankedContainer = args.droppableContainers.find(
          (c) => c.id === UNRANKED_CONTAINER_ID
        );
        if (unrankedContainer) {
          return [{ id: UNRANKED_CONTAINER_ID, data: { droppableContainer: unrankedContainer, value: 0 } }];
        }
        return [];
      }
    }
  }

  // Re-read live viewport rects & filter out hidden (display: none -> 0x0) droppables
  // so hidden mobile .unranked-tray items never pollute collisions and scrolled pages stay exact.
  const liveRects = new Map(args.droppableRects);
  const visibleContainers = args.droppableContainers.filter((container) => {
    const node = container.node.current;
    if (node) {
      const r = node.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      liveRects.set(container.id, {
        top: r.top,
        left: r.left,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      });
      return true;
    }
    const cached = args.droppableRects.get(container.id);
    return Boolean(cached && cached.width > 0 && cached.height > 0);
  });

  const liveArgs = {
    ...args,
    droppableContainers: visibleContainers,
    droppableRects: liveRects,
  };

  const pointerHits = pointerWithin(liveArgs);
  if (pointerHits.length > 0) return pointerHits;
  const rectHits = rectIntersection(liveArgs);
  if (rectHits.length > 0) return rectHits;
  return closestCenter(liveArgs);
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

interface DockDraggableTileProps {
  item: TierItem;
  selected: boolean;
  disabled: boolean;
  boardMode: 'visual' | 'text';
  labelMode: TileLabelMode;
  editorialArt: boolean;
  onSelectItem: (itemId: string) => void;
}

const DockDraggableTile = React.memo(function DockDraggableTile({
  item,
  selected,
  disabled,
  boardMode,
  labelMode,
  editorialArt,
  onSelectItem,
}: DockDraggableTileProps) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `${DOCK_DRAG_PREFIX}${item.id}`,
    disabled,
  });

  const { role: _dndRole, tabIndex: _dndTabIndex, ...safeAttributes } = attributes;

  const handleClick = useCallback(() => {
    if (!disabled) onSelectItem(item.id);
  }, [disabled, item.id, onSelectItem]);

  return (
    <div className="quick-dock-strip-cell" role="listitem" data-dock-tile-id={item.id}>
      <ItemTile
        item={item}
        selected={disabled ? undefined : selected}
        editable={false}
        isDragging={isDragging}
        compact={false}
        boardMode={boardMode}
        labelMode={labelMode}
        editorialArt={editorialArt}
        tileContext="dock"
        onClick={handleClick}
        dragRef={setNodeRef}
        dragProps={
          {
            ...safeAttributes,
            ...listeners,
          } as React.HTMLAttributes<HTMLButtonElement>
        }
      />
    </div>
  );
});

interface DroppableTierRowProps {
  tier: TierConfig;
  rowItems: TierItem[];
  locked: boolean;
  isOver: boolean;
  justPlaced: boolean;
  isDraggingAny: boolean;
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
  justPlaced,
  isDraggingAny,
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

  const handleRowClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!canQuickAssign || isDraggingAny || !isMobileOrCoarseViewport()) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('.item-tile, .item-tile-slot, button, a')) return;
      onQuickAssignTier!(tier.key);
    },
    [canQuickAssign, isDraggingAny, onQuickAssignTier, tier.key]
  );

  return (
    <div
      ref={setNodeRef}
      className={`tier-row ${rowItems.length === 0 ? 'is-empty-row' : ''} ${
        isOver ? 'is-drag-over' : ''
      } ${justPlaced ? 'is-just-placed' : ''} ${canQuickAssign ? 'is-tappable-row' : ''}`}
      data-tier-row={tier.key}
      data-tier-row-tap={tier.key}
      style={{ '--row-tier-color': tier.color } as React.CSSProperties}
      onClick={handleRowClick}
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
          data-quick-tier={tier.key}
          onClick={(e) => {
            e.stopPropagation();
            onQuickAssignTier!(tier.key);
          }}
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
                    Tap this row to place or hold &amp; drag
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
  hideOnMobileDock: boolean;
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
  hideOnMobileDock,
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
      } ${hideOnMobileDock ? 'is-hidden-on-mobile-dock' : ''}`}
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
  dockPrimaryAction: _dockPrimaryAction,
  dockSecondaryAction: _dockSecondaryAction,
  dockCompleteTitle: _dockCompleteTitle,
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
  const [activeDragFromDock, setActiveDragFromDock] = useState(false);
  const [overZone, setOverZone] = useState<DropZoneKey | null>(null);
  const [history, setHistory] = useState<HistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<HistorySnapshot[]>([]);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [passShelfCollapsed, setPassShelfCollapsed] = useState(false);
  const [passShelfPulse, setPassShelfPulse] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [sfxEnabled, setSfxEnabled] = useState(() => isSoundEnabled());
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [justPlacedTier, setJustPlacedTier] = useState<{ key: TierKey; seq: number } | null>(null);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const passShelfRef = useRef<HTMLElement | null>(null);
  const passHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const passPulseTimerRef = useRef<number | null>(null);
  const justPlacedTimerRef = useRef<number | null>(null);
  const justPlacedSeqRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);
  const toastIdRef = useRef(0);
  const toastRemainingRef = useRef(0);
  const toastStartedAtRef = useRef(0);
  const toastPausedRef = useRef(false);
  const lastDraggedIdRef = useRef<string | null>(null);
  const lastDragEndedAtRef = useRef<number>(0);
  const clearDraggedTimerRef = useRef<number | null>(null);
  const helpWrapRef = useRef<HTMLDivElement | null>(null);
  const helpBtnRef = useRef<HTMLButtonElement | null>(null);
  const toolsWrapRef = useRef<HTMLDivElement | null>(null);
  const toolsBtnRef = useRef<HTMLButtonElement | null>(null);
  const toolsMenuRef = useRef<HTMLDivElement | null>(null);
  const dockStripRef = useRef<HTMLDivElement | null>(null);
  const shortcutsPopoverId = useId();
  const toolsMenuId = useId();
  const toolsTriggerId = useId();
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
      if (justPlacedTimerRef.current !== null) window.clearTimeout(justPlacedTimerRef.current);
    };
  }, []);

  // Dismiss compact mobile toolbar overflow menu on outside click, focus exit, Tab, or Escape
  useEffect(() => {
    if (!toolsMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (toolsWrapRef.current && !toolsWrapRef.current.contains(e.target as Node)) {
        setToolsMenuOpen(false);
      }
    };
    const onFocusIn = (e: FocusEvent) => {
      if (toolsWrapRef.current && !toolsWrapRef.current.contains(e.target as Node)) {
        setToolsMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setToolsMenuOpen(false);
        toolsBtnRef.current?.focus();
      } else if (e.key === 'Tab') {
        setToolsMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('focusin', onFocusIn);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [toolsMenuOpen]);

  // Close mobile toolbar overflow menu if viewport widens to desktop
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const desktopMq = window.matchMedia('(min-width: 1024px)');
    const onDesktopChange = (e: MediaQueryListEvent) => {
      if (e.matches) {
        setToolsMenuOpen(false);
      }
    };
    desktopMq.addEventListener('change', onDesktopChange);
    return () => {
      desktopMq.removeEventListener('change', onDesktopChange);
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
  const prevShuffleSeedRef = useRef(shuffleSeed);
  const pendingShuffleResetRef = useRef(false);
  useEffect(() => {
    if ((allPlacedNow && !prevAllPlacedRef.current) || !allPlacedNow) {
      setEditingInDock(false);
    }
    prevAllPlacedRef.current = allPlacedNow;
  }, [allPlacedNow]);

  // Keep fresh 0/N boards stationary at unrankedItems[0] (scrollLeft = 0) when shuffleSeed settles after mount
  useEffect(() => {
    if (prevShuffleSeedRef.current === shuffleSeed) return;
    prevShuffleSeedRef.current = shuffleSeed;
    if (!locked && Object.keys(placements).length === 0) {
      pendingShuffleResetRef.current = true;
      setSelectionDismissed(false);
      setEditingInDock(false);
      setSelectedItemId(orderedPoolItems[0]?.id ?? null);
      dockStripRef.current?.scrollTo({ left: 0, behavior: 'auto' });
    }
  }, [locked, orderedPoolItems, placements, shuffleSeed]);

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

  // Active unranked contender targeted by the mobile bottom dock strip when not explicitly editing a placed/passed tile
  const dockActiveItem = useMemo(() => {
    if (activeItem && !placements[activeItem.id]) return activeItem;
    return unrankedItems[0] ?? null;
  }, [activeItem, placements, unrankedItems]);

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

  // Prevent native browser scrolling from hijacking touchmove while any drag is actively underway
  useEffect(() => {
    if (!activeDragId) return;
    const blockScrollDuringDrag = (e: TouchEvent) => {
      if (e.cancelable) {
        e.preventDefault();
      }
    };
    document.addEventListener('touchmove', blockScrollDuringDrag, { passive: false });
    return () => {
      document.removeEventListener('touchmove', blockScrollDuringDrag);
    };
  }, [activeDragId]);

  // @dnd-kit mouse, directional touch, and keyboard sensors
  // (MouseSensor handles desktop + narrow non-touch windows; DirectionalTouchSensor gives 0ms upward drag from dock + smooth carousel swipe + 150ms board-tile hold)
  const sensors = useSensors(
    useSensor(MouseSensor, {
      activationConstraint: { distance: 5 },
    }),
    useSensor(DirectionalTouchSensor, {
      dockVerticalDistance: 6,
      dockHorizontalCancelDistance: 8,
      dockHoldDelay: 180,
      boardHoldDelay: 150,
      boardHoldTolerance: 8,
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const flashTierRow = useCallback((tierKey: TierKey) => {
    if (justPlacedTimerRef.current !== null) {
      window.clearTimeout(justPlacedTimerRef.current);
    }
    justPlacedSeqRef.current += 1;
    setJustPlacedTier({ key: tierKey, seq: justPlacedSeqRef.current });
    justPlacedTimerRef.current = window.setTimeout(() => {
      setJustPlacedTier(null);
      justPlacedTimerRef.current = null;
    }, 420);
  }, []);

  const resolveOverZone = useCallback(
    (overId: string | null | undefined): DropZoneKey | null => {
      if (!overId) return null;
      const direct = parseContainerTier(overId);
      if (direct) return direct;
      const cleanId = stripDragPrefix(overId);
      const placed = placements[cleanId];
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
      if (!onEditItem && placements[itemId]) {
        setEditingInDock(true);
      }
      onEditItem?.(itemId);
    },
    [locked, onEditItem, placements]
  );

  const handleDockStripSelect = useCallback(
    (itemId: string) => {
      if (locked) return;
      if (lastDraggedIdRef.current === itemId) {
        lastDraggedIdRef.current = null;
        return;
      }
      setSelectionDismissed(false);
      setEditingInDock(false);
      setSelectedItemId(itemId);
    },
    [locked]
  );

  const handleRowQuickAssignTier = useCallback(
    (tierKey: TierKey) => {
      if (locked) return;
      if (Date.now() - lastDragEndedAtRef.current < 80) return;
      const targetItem =
        isMobileOrCoarseViewport() && !editingInDock ? dockActiveItem : activeItem;
      if (!targetItem) return;
      assignTier(targetItem.id, tierKey, { autoAdvance: true, showFeedback: false });
      setEditingInDock(false);
      flashTierRow(tierKey);
      if (isMobileOrCoarseViewport()) {
        triggerHaptic(10);
      }
    },
    [activeItem, assignTier, dockActiveItem, editingInDock, flashTierRow, locked]
  );

  const handleNudgeWithinTier = useCallback(
    (itemId: string, delta: -1 | 1) => {
      if (locked) return;
      const tierKey = placements[itemId];
      if (!tierKey || tierKey === PASS_TIER_KEY) return;
      const tierIds = itemsByTier[tierKey].map((it) => it.id);
      const idx = tierIds.indexOf(itemId);
      const targetIdx = idx + delta;
      if (idx < 0 || targetIdx < 0 || targetIdx >= tierIds.length) return;
      pushHistory();
      dismissToast();
      const reorderedTier = arrayMove(tierIds, idx, targetIdx);
      const nextOrder: string[] = [];
      for (const t of tiers) {
        if (t.key === tierKey) {
          nextOrder.push(...reorderedTier);
        } else {
          nextOrder.push(...itemsByTier[t.key].map((it) => it.id));
        }
      }
      updateOrder(nextOrder);
      triggerHaptic(8);
      const itemObj = itemById.get(itemId);
      announce(
        `Moved ${itemObj?.name ?? 'item'} ${delta < 0 ? 'left' : 'right'} in ${
          tierByKey.get(tierKey)?.label ?? tierKey
        }-Tier`
      );
    },
    [
      announce,
      dismissToast,
      itemById,
      itemsByTier,
      locked,
      placements,
      pushHistory,
      tierByKey,
      tiers,
      updateOrder,
    ]
  );

  const handleToolsMenuKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const menuItems = Array.from(
      toolsMenuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []
    );
    if (menuItems.length === 0) return;
    e.preventDefault();
    const cur = menuItems.indexOf(document.activeElement as HTMLButtonElement);
    let nextIdx = 0;
    if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = menuItems.length - 1;
    } else if (e.key === 'ArrowDown') {
      nextIdx = cur < 0 ? 0 : (cur + 1) % menuItems.length;
    } else {
      nextIdx = cur <= 0 ? menuItems.length - 1 : cur - 1;
    }
    menuItems[nextIdx]?.focus();
  }, []);

  // Keep active unranked tile fully visible inside the mobile bottom carousel (aligned with scroll-snap-align: start)
  useEffect(() => {
    const strip = dockStripRef.current;
    if (!strip) return;
    if (pendingShuffleResetRef.current) {
      pendingShuffleResetRef.current = false;
      strip.scrollTo({ left: 0, behavior: 'auto' });
      return;
    }
    if (editingInDock || !dockActiveItem) return;
    const cells = Array.from(strip.querySelectorAll<HTMLElement>('[data-dock-tile-id]'));
    const activeIdx = cells.findIndex((el) => el.dataset.dockTileId === dockActiveItem.id);
    if (activeIdx < 0) return;
    const activeCell = cells[activeIdx]!;
    const padStart = 4;
    const padEnd = 20;
    let targetLeft: number;
    if (activeIdx === 0) {
      targetLeft = 0;
    } else {
      const cellLeft = Math.max(0, activeCell.offsetLeft - padStart);
      const cellRight = activeCell.offsetLeft + activeCell.offsetWidth + padEnd;
      const viewLeft = strip.scrollLeft;
      const viewRight = viewLeft + strip.clientWidth;
      if (cellLeft >= viewLeft && cellRight <= viewRight) {
        return;
      }
      const maxScroll = Math.max(0, strip.scrollWidth - strip.clientWidth);
      targetLeft = Math.min(cellLeft, maxScroll);
    }
    if (Math.abs(strip.scrollLeft - targetLeft) < 1) return;
    const prefersReduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    strip.scrollTo({ left: targetLeft, behavior: prefersReduced ? 'auto' : 'smooth' });
  }, [dockActiveItem, editingInDock, unrankedItems.length]);

  const dndAnnouncements = useMemo<Announcements>(() => {
    const labelForItem = (id: string | number) =>
      itemById.get(stripDragPrefix(String(id)))?.name ?? 'Contender';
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
    const rawId = String(event.active.id);
    const id = stripDragPrefix(rawId);
    if (clearDraggedTimerRef.current !== null) {
      window.clearTimeout(clearDraggedTimerRef.current);
      clearDraggedTimerRef.current = null;
    }
    const activatorType = event.activatorEvent?.type ?? '';
    if (
      activatorType.startsWith('touch') ||
      (isMobileOrCoarseViewport() && !activatorType.startsWith('mouse') && !activatorType.startsWith('key'))
    ) {
      triggerHaptic(15);
    }
    lastDraggedIdRef.current = id;
    setSelectionDismissed(false);
    setEditingInDock(false);
    setActiveDragId(id);
    setActiveDragFromDock(rawId.startsWith(DOCK_DRAG_PREFIX));
    setSelectedItemId(id);
  };

  const handleDragOver = (event: DragOverEvent) => {
    const overId = event.over ? String(event.over.id) : null;
    setOverZone(resolveOverZone(overId));
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const rawActiveId = String(event.active.id);
    const wasFromDock = rawActiveId.startsWith(DOCK_DRAG_PREFIX);
    const activeId = stripDragPrefix(rawActiveId);
    const overId =
      event.over != null
        ? String(event.over.id)
        : event.collisions && event.collisions.length > 0
          ? String(event.collisions[0]!.id)
          : null;
    lastDragEndedAtRef.current = Date.now();
    scheduleClearLastDragged();
    setActiveDragId(null);
    setActiveDragFromDock(false);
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
        assignTier(activeId, PASS_TIER_KEY, { autoAdvance: wasFromDock, showFeedback: true });
      }
      return;
    }

    if (directZone) {
      // Dropped onto a tier row container
      assignTier(activeId, directZone, { autoAdvance: wasFromDock });
      if (wasFromDock) {
        flashTierRow(directZone);
        triggerHaptic(10);
      }
      return;
    }

    // Dropped onto another item tile
    const cleanOverId = stripDragPrefix(overId);
    if (activeId === cleanOverId) return;
    const rawSource = placements[activeId] ?? null;
    const rawTarget = placements[cleanOverId] ?? null;

    if (rawTarget === PASS_TIER_KEY) {
      if (allowPass && rawSource !== PASS_TIER_KEY) {
        setPassShelfCollapsed(false);
        assignTier(activeId, PASS_TIER_KEY, { autoAdvance: wasFromDock, showFeedback: true });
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
      const newIdx = tierIds.indexOf(cleanOverId);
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
    assignTier(activeId, targetTier, { autoAdvance: wasFromDock, insertBeforeId: cleanOverId });
    if (wasFromDock) {
      flashTierRow(targetTier);
      triggerHaptic(10);
    }
  };

  const handleDragCancel = () => {
    lastDragEndedAtRef.current = Date.now();
    scheduleClearLastDragged();
    setActiveDragId(null);
    setActiveDragFromDock(false);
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
  const activeTierItems =
    activeItem && activePlacementVal && activePlacementVal !== PASS_TIER_KEY
      ? itemsByTier[activePlacementVal]
      : [];
  const activeTileTierIndex = activeItem
    ? activeTierItems.findIndex((it) => it.id === activeItem.id)
    : -1;
  const rowAssignItem = editingInDock ? activeItem : (dockActiveItem ?? activeItem);
  const showPlacedEditBar = Boolean(
    editingInDock && activeItem && (activePlacementLabel || activePlacementVal === PASS_TIER_KEY)
  );
  const showMobileDock = Boolean(
    !locked && !hideMobileDock && (unrankedItems.length > 0 || showPlacedEditBar)
  );
  const hideUnrankedTrayOnMobile = Boolean(
    !locked && !hideMobileDock && !unrankedHeaderSlot && !unrankedFooterSlot
  );
  const hideActionSlotOnMobileEmpty = Boolean(!hideMobileDock && !locked && scoredCount === 0);

  return (
    <div
      ref={workspaceRef}
      className={`ranking-workspace ${showMobileDock ? 'has-mobile-dock' : ''} ${
        activeDragId !== null ? 'is-dragging-active' : ''
      }`}
    >
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>
      {items.length > 0 && (
        <div className="ranking-toolbar">
          <div className="ranking-toolbar-top-row">
            <div className="ranking-progress-group">
              <div className="ranking-progress-text">
                <span className="mono-metric">
                  {handledCount}/{items.length}
                </span>
                <span className="ranking-progress-label-full">
                  {passedCount > 0 ? 'RANKED' : `RANKED (${pct}%)`}
                </span>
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

            {/* Compact mobile (<640px) inline Undo + ⋯ tools popover */}
            <div className="toolbar-mobile-controls">
              {!locked && (
                <button
                  type="button"
                  className="btn btn-ghost btn-icon toolbar-mobile-icon-btn"
                  disabled={history.length === 0}
                  onClick={handleUndo}
                  aria-label="Undo"
                  title="Undo"
                  data-mobile-undo-btn
                >
                  <Undo2 size={16} aria-hidden="true" />
                </button>
              )}

              <div className="toolbar-more-wrap" ref={toolsWrapRef}>
                <button
                  ref={toolsBtnRef}
                  id={toolsTriggerId}
                  type="button"
                  className={`btn btn-ghost btn-icon toolbar-mobile-icon-btn ${
                    toolsMenuOpen ? 'is-active' : ''
                  }`}
                  aria-haspopup="menu"
                  aria-expanded={toolsMenuOpen}
                  aria-controls={toolsMenuId}
                  aria-label="Board tools"
                  title="Board tools"
                  onClick={() => setToolsMenuOpen((open) => !open)}
                  data-toolbar-more-btn
                >
                  <MoreHorizontal size={17} aria-hidden="true" />
                </button>

                {toolsMenuOpen && (
                  <div
                    ref={toolsMenuRef}
                    id={toolsMenuId}
                    className="toolbar-more-menu"
                    role="menu"
                    aria-labelledby={toolsTriggerId}
                    onKeyDown={handleToolsMenuKeyDown}
                    data-toolbar-more-menu
                  >
                    {!locked && allowPass && dockActiveItem && (
                      <button
                        type="button"
                        role="menuitem"
                        className="toolbar-more-item"
                        title={`Pass on ${dockActiveItem.name} (never tried)`}
                        aria-label={`Pass on ${dockActiveItem.name}`}
                        onClick={() => {
                          assignTier(dockActiveItem.id, PASS_TIER_KEY, {
                            autoAdvance: true,
                            showFeedback: true,
                          });
                          setToolsMenuOpen(false);
                        }}
                        data-mobile-pass-btn
                      >
                        <Ban size={14} aria-hidden="true" />
                        <span className="toolbar-more-label">Pass active item</span>
                      </button>
                    )}
                    {!locked && (
                      <button
                        type="button"
                        role="menuitem"
                        className="toolbar-more-item"
                        disabled={redoStack.length === 0}
                        onClick={() => {
                          handleRedo();
                          setToolsMenuOpen(false);
                        }}
                        data-mobile-redo-btn
                      >
                        <Redo2 size={14} aria-hidden="true" />
                        <span className="toolbar-more-label">Redo</span>
                      </button>
                    )}
                    {!locked && (
                      <button
                        type="button"
                        role="menuitem"
                        className="toolbar-more-item"
                        disabled={handledCount === 0}
                        onClick={() => {
                          handleReset();
                          setToolsMenuOpen(false);
                        }}
                        data-mobile-reset-btn
                      >
                        <RotateCcw size={14} aria-hidden="true" />
                        <span className="toolbar-more-label">Reset board</span>
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={sfxEnabled}
                      className={`toolbar-more-item ${sfxEnabled ? 'is-checked' : ''}`}
                      onClick={() => {
                        const next = !sfxEnabled;
                        setSoundEnabled(next);
                        if (next) playSound('place');
                      }}
                      data-mobile-sfx-toggle
                    >
                      {sfxEnabled ? (
                        <Volume2 size={14} aria-hidden="true" />
                      ) : (
                        <VolumeX size={14} aria-hidden="true" />
                      )}
                      <span className="toolbar-more-label">Sound FX</span>
                      <span className="toolbar-more-check" aria-hidden="true">
                        {sfxEnabled ? <Check size={14} /> : null}
                      </span>
                    </button>
                    {hasAnyImages && !editorialArt && (
                      <button
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={labelsVisible}
                        className={`toolbar-more-item ${labelsVisible ? 'is-checked' : ''}`}
                        onClick={() => setLabelMode(labelsVisible ? 'off' : 'scrim')}
                        data-mobile-label-toggle
                      >
                        <span className="toolbar-more-aa" aria-hidden="true">
                          Aa
                        </span>
                        <span className="toolbar-more-label">Tile labels</span>
                        <span className="toolbar-more-check" aria-hidden="true">
                          {labelsVisible ? <Check size={14} /> : null}
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="ranking-toolbar-actions">
            <div className="toolbar-desktop-controls">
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
                {sfxEnabled ? (
                  <Volume2 size={14} aria-hidden="true" />
                ) : (
                  <VolumeX size={14} aria-hidden="true" />
                )}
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
            </div>

            {actionSlot && (
              <div
                className={`toolbar-action-slot ${
                  hideActionSlotOnMobileEmpty ? 'is-hidden-mobile-empty' : ''
                }`}
              >
                {actionSlot}
              </div>
            )}
          </div>
        </div>
      )}

      {/* S / A / B / C / D / F Tier Board + Non-Sticky Unranked Pool + Mobile Dock Carousel inside @dnd-kit */}
      <DndContext
        sensors={sensors}
        collisionDetection={tierCollisionDetection}
        measuring={DND_MEASURING_CONFIG}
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
              justPlaced={justPlacedTier?.key === tier.key}
              isDraggingAny={activeDragId !== null}
              selectedItemId={activeItem?.id ?? null}
              activeItemName={rowAssignItem?.name ?? null}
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
              onQuickAssignTier={onClickTierStamp ? undefined : handleRowQuickAssignTier}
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
            hideOnMobileDock={hideUnrankedTrayOnMobile}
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

        {/* Minimal Clean Mobile Bottom Contender Dock (unmounts when all items placed & not editing; hidden >=1024px) */}
        {showMobileDock && (
          <div className="quick-tier-dock" role="region" aria-label="Unranked contender tray">
            <div className="quick-dock-inner">
              {showPlacedEditBar && activeItem ? (
                /* Compact inline edit bar shown ONLY when user explicitly taps a placed/passed tile */
                <div className="quick-dock-edit-bar" data-dock-edit-state>
                  <div className="quick-dock-edit-lead">
                    <span className="quick-dock-edit-badge">
                      {activePlacementLabel ?? 'PASS'}
                    </span>
                    <strong className="quick-dock-edit-name">
                      {activeHideLabel && activeItemIndex >= 0
                        ? `Photo #${activeItemIndex + 1}`
                        : activeItem.name}
                    </strong>
                  </div>

                  <div className="quick-dock-edit-controls">
                    {activePlacementLabel && (
                      <>
                        <button
                          type="button"
                          className="dock-action-btn quick-nav-icon-btn"
                          disabled={activeTileTierIndex <= 0}
                          onClick={() => handleNudgeWithinTier(activeItem.id, -1)}
                          aria-label={`Move ${activeItem.name} left in ${activePlacementLabel}-Tier`}
                          data-dock-move-left
                        >
                          <ArrowLeft size={15} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="dock-action-btn quick-nav-icon-btn"
                          disabled={
                            activeTileTierIndex < 0 ||
                            activeTileTierIndex >= activeTierItems.length - 1
                          }
                          onClick={() => handleNudgeWithinTier(activeItem.id, 1)}
                          aria-label={`Move ${activeItem.name} right in ${activePlacementLabel}-Tier`}
                          data-dock-move-right
                        >
                          <ArrowRight size={15} aria-hidden="true" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="dock-action-btn"
                      onClick={() => {
                        setEditingInDock(false);
                        assignTier(activeItem.id, null, { autoAdvance: false });
                      }}
                      data-dock-unrank
                    >
                      Unrank
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs dock-edit-done-btn"
                      onClick={() => {
                        setEditingInDock(false);
                        if (allPlaced) {
                          setSelectedItemId(null);
                        } else {
                          setSelectedItemId(pickNextUnranked(placements, skippedIds));
                        }
                      }}
                      data-dock-edit-done
                    >
                      Done
                    </button>
                  </div>
                </div>
              ) : dockActiveItem ? (
                <>
                  <div className="quick-dock-swipe-cue" aria-hidden="true">
                    <span>‹ Swipe · Drag up or tap a tier ›</span>
                  </div>

                  <div
                    ref={dockStripRef}
                    className={`quick-dock-strip ${
                      boardMode === 'visual' ? 'is-visual-strip' : 'is-text-strip'
                    }`}
                    role="list"
                    aria-label="Unranked contenders"
                    data-dock-strip
                  >
                    {unrankedItems.map((item) => (
                      <DockDraggableTile
                        key={item.id}
                        item={item}
                        selected={dockActiveItem.id === item.id}
                        disabled={locked}
                        boardMode={boardMode}
                        labelMode={labelMode}
                        editorialArt={editorialArt}
                        onSelectItem={handleDockStripSelect}
                      />
                    ))}
                  </div>
                </>
              ) : null}
            </div>
          </div>
        )}

        <DragOverlay dropAnimation={null} zIndex={999}>
          {draggedItem ? (
            <div className="drag-overlay-card">
              <ItemTile
                item={draggedItem}
                compact={activeDragFromDock ? false : compact}
                boardMode={boardMode}
                labelMode={labelMode}
                editorialArt={editorialArt}
                tileContext={activeDragFromDock ? 'dock' : 'board'}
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
    </div>
  );
}
