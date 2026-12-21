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
  ChevronLeft,
  ChevronRight,
  Redo2,
  RotateCcw,
  SkipForward,
  Undo2,
} from 'lucide-react';
import {
  TIER_KEYS,
  type BallotPlacements,
  type TierConfig,
  type TierItem,
  type TierKey,
} from '../../../shared/types';
import { useTileLabelMode, type TileLabelMode } from '../lib/useTileLabelMode';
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
  /** Optional slot rendered at the top of the unranked tray */
  unrankedHeaderSlot?: React.ReactNode;
  /** Optional slot rendered at the bottom of the unranked tray */
  unrankedFooterSlot?: React.ReactNode;
  /** Enables per-tile quick-remove button (×) on board & tray tiles */
  onRemoveItem?: (itemId: string) => void;
  /** Optional contextual action bar rendered inside the tray for the selected item */
  selectedItemActions?: (item: TierItem) => React.ReactNode;
  /** Suppresses the mobile fixed quick-tier dock (e.g., on /create where the mobile action bar owns bottom: 0) */
  hideMobileDock?: boolean;
}

interface HistorySnapshot {
  placements: BallotPlacements;
  order: string[];
}

const DIGIT_TO_TIER: Record<string, TierKey> = {
  '1': 'S',
  '2': 'A',
  '3': 'B',
  '4': 'C',
  '5': 'D',
  '6': 'F',
};

const TIER_CONTAINER_PREFIX = 'tier:';
const UNRANKED_CONTAINER_ID = 'tier:UNRANKED';

function parseContainerTier(containerId: string): TierKey | 'UNRANKED' | null {
  if (containerId === UNRANKED_CONTAINER_ID) return 'UNRANKED';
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
  disabled: boolean;
  compact: boolean;
  boardMode: 'visual' | 'text';
  labelMode: TileLabelMode;
  editorialArt: boolean;
  tileContext: 'board' | 'tray';
  onQuickRemove?: () => void;
  onSelect: () => void;
}

function SortableTile({
  item,
  selected,
  disabled,
  compact,
  boardMode,
  labelMode,
  editorialArt,
  tileContext,
  onQuickRemove,
  onSelect,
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

  return (
    <ItemTile
      item={item}
      selected={selected}
      isDragging={isDragging}
      compact={compact}
      boardMode={boardMode}
      labelMode={labelMode}
      editorialArt={editorialArt}
      tileContext={tileContext}
      onQuickRemove={onQuickRemove}
      onClick={onSelect}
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
}

interface DroppableTierRowProps {
  tier: TierConfig;
  rowItems: TierItem[];
  locked: boolean;
  isOver: boolean;
  selectedItemId: string | null;
  compact: boolean;
  boardMode: 'visual' | 'text';
  labelMode: TileLabelMode;
  editorialArt: boolean;
  showEmptyHint: boolean;
  onClickTierStamp?: (tierKey: TierKey) => void;
  onRemoveItem?: (itemId: string) => void;
  onSelectItem: (id: string) => void;
}

function DroppableTierRow({
  tier,
  rowItems,
  locked,
  isOver,
  selectedItemId,
  compact,
  boardMode,
  labelMode,
  editorialArt,
  showEmptyHint,
  onClickTierStamp,
  onRemoveItem,
  onSelectItem,
}: DroppableTierRowProps) {
  const { setNodeRef } = useDroppable({
    id: `${TIER_CONTAINER_PREFIX}${tier.key}`,
    disabled: locked,
  });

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
              <span className="tier-empty-hint">
                <span className="hint-pointer-fine">Drop tiles here or press {tier.key}</span>
                <span className="hint-pointer-coarse">Drag tiles here or tap {tier.label} below</span>
              </span>
            ) : null
          ) : (
            rowItems.map((item) => (
              <SortableTile
                key={item.id}
                item={item}
                selected={!locked && selectedItemId === item.id}
                disabled={locked}
                compact={compact}
                boardMode={boardMode}
                labelMode={labelMode}
                editorialArt={editorialArt}
                tileContext="board"
                onQuickRemove={onRemoveItem ? () => onRemoveItem(item.id) : undefined}
                onSelect={() => {
                  if (!locked) onSelectItem(item.id);
                }}
              />
            ))
          )}
        </SortableContext>
      </div>
    </div>
  );
}

interface DroppableUnrankedTrayProps {
  unrankedItems: TierItem[];
  locked: boolean;
  isOver: boolean;
  selectedItemId: string | null;
  compact: boolean;
  boardMode: 'visual' | 'text';
  labelMode: TileLabelMode;
  editorialArt: boolean;
  unrankedHeaderSlot?: React.ReactNode;
  unrankedFooterSlot?: React.ReactNode;
  selectedActionNode?: React.ReactNode;
  onRemoveItem?: (itemId: string) => void;
  onSelectItem: (id: string) => void;
}

function DroppableUnrankedTray({
  unrankedItems,
  locked,
  isOver,
  selectedItemId,
  compact,
  boardMode,
  labelMode,
  editorialArt,
  unrankedHeaderSlot,
  unrankedFooterSlot,
  selectedActionNode,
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
      </div>

      {unrankedHeaderSlot && (
        <div className="unranked-header-slot">{unrankedHeaderSlot}</div>
      )}

      {unrankedItems.length > 0 && (
        <div className="unranked-grid">
          <SortableContext
            items={unrankedItems.map((it) => it.id)}
            strategy={rectSortingStrategy}
          >
            {unrankedItems.map((item) => (
              <SortableTile
                key={item.id}
                item={item}
                selected={!locked && selectedItemId === item.id}
                disabled={locked}
                compact={compact}
                boardMode={boardMode}
                labelMode={labelMode}
                editorialArt={editorialArt}
                tileContext="tray"
                onQuickRemove={onRemoveItem ? () => onRemoveItem(item.id) : undefined}
                onSelect={() => {
                  if (!locked) onSelectItem(item.id);
                }}
              />
            ))}
          </SortableContext>
        </div>
      )}

      {selectedActionNode && (
        <div className="unranked-selected-actions">{selectedActionNode}</div>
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
  unrankedHeaderSlot,
  unrankedFooterSlot,
  onRemoveItem,
  selectedItemActions,
  hideMobileDock = false,
}: TierBoardRankingProps) {
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [skippedIds, setSkippedIds] = useState<Set<string>>(() => new Set());
  const [internalOrder, setInternalOrder] = useState<string[]>([]);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [overZone, setOverZone] = useState<TierKey | 'UNRANKED' | null>(null);
  const [history, setHistory] = useState<HistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<HistorySnapshot[]>([]);
  const [toast, setToast] = useState<{ text: string; undoSnapshot?: HistorySnapshot } | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const toastTimerRef = useRef<number | null>(null);
  const helpWrapRef = useRef<HTMLDivElement | null>(null);
  const helpBtnRef = useRef<HTMLButtonElement | null>(null);
  const shortcutsPopoverId = useId();
  const { labelMode, setLabelMode } = useTileLabelMode();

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

  const showToast = useCallback(
    (text: string, durationMs = 1400, undoSnapshot?: HistorySnapshot) => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      setToast({ text, undoSnapshot });
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
        toastTimerRef.current = null;
      }, durationMs);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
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

  const unrankedItems = useMemo(
    () => items.filter((item) => !placements[item.id]),
    [items, placements]
  );

  const itemsByTier = useMemo(() => {
    const grouped: Record<TierKey, TierItem[]> = { S: [], A: [], B: [], C: [], D: [], F: [] };
    const orderRank = new Map<string, number>();
    effectiveOrder.forEach((id, idx) => orderRank.set(id, idx));

    items.forEach((item, poolIdx) => {
      const t = placements[item.id];
      if (t) grouped[t].push(item);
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
      const remaining = items.filter((it) => !nextPlacements[it.id]);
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
    [items]
  );

  // Keep a valid active item selected for instant 1-tap mobile & keyboard flow
  useEffect(() => {
    if (locked) {
      setSelectedItemId(null);
      return;
    }
    if (selectedItemId && itemById.has(selectedItemId)) return;
    const nextId = pickNextUnranked(placements, skippedIds);
    setSelectedItemId(nextId);
  }, [itemById, locked, pickNextUnranked, placements, selectedItemId, skippedIds]);

  const activeItem = useMemo(() => {
    if (selectedItemId && itemById.has(selectedItemId)) {
      return itemById.get(selectedItemId) ?? null;
    }
    return unrankedItems[0] ?? null;
  }, [itemById, selectedItemId, unrankedItems]);

  const pushHistory = useCallback(() => {
    setHistory((prev) => [...prev.slice(-59), { placements, order: effectiveOrder }]);
    setRedoStack([]);
  }, [effectiveOrder, placements]);

  const assignTier = useCallback(
    (
      itemId: string,
      targetTier: TierKey | null,
      options?: { autoAdvance?: boolean; showFeedback?: boolean; insertBeforeId?: string }
    ) => {
      if (locked) return;
      pushHistory();

      const nextPlacements: BallotPlacements = { ...placements };
      if (targetTier === null) {
        delete nextPlacements[itemId];
      } else {
        nextPlacements[itemId] = targetTier;
      }

      // Maintain clean deterministic left-to-right within-tier ordering
      const placedIds = Object.keys(nextPlacements);
      const baseOrder = effectiveOrder.filter((id) => Boolean(nextPlacements[id]) && id !== itemId);
      // Include any previously placed IDs not yet in effectiveOrder
      for (const pid of placedIds) {
        if (pid !== itemId && !baseOrder.includes(pid)) {
          baseOrder.push(pid);
        }
      }

      let nextOrder = baseOrder;
      if (targetTier !== null) {
        if (options?.insertBeforeId && baseOrder.includes(options.insertBeforeId)) {
          const idx = baseOrder.indexOf(options.insertBeforeId);
          nextOrder = [...baseOrder.slice(0, idx), itemId, ...baseOrder.slice(idx)];
        } else {
          nextOrder = [...baseOrder, itemId];
        }
      }

      onChangePlacements(nextPlacements);
      updateOrder(nextOrder);

      // Clear item from skipped set once placed
      let nextSkipped = skippedIds;
      if (targetTier !== null && skippedIds.has(itemId)) {
        nextSkipped = new Set(skippedIds);
        nextSkipped.delete(itemId);
        setSkippedIds(nextSkipped);
      }

      if (options?.showFeedback && targetTier !== null) {
        const itemName = itemById.get(itemId)?.name ?? 'Item';
        const tierLabel = tierByKey.get(targetTier)?.label ?? targetTier;
        showToast(`${itemName} → ${tierLabel}-Tier`, 1200);
      }

      if (options?.autoAdvance) {
        const nextId = pickNextUnranked(nextPlacements, nextSkipped, itemId);
        setSelectedItemId(nextId);
      }
    },
    [
      effectiveOrder,
      itemById,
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

  const handleSkipCurrent = useCallback(() => {
    if (locked || !activeItem) return;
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
    setHistory((h) => h.slice(0, -1));
    setRedoStack((r) => [...r.slice(-59), { placements, order: effectiveOrder }]);
    onChangePlacements(prev.placements);
    updateOrder(prev.order);
  }, [effectiveOrder, history, locked, onChangePlacements, placements, updateOrder]);

  const handleRedo = useCallback(() => {
    if (locked || redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1]!;
    setRedoStack((r) => r.slice(0, -1));
    setHistory((h) => [...h.slice(-59), { placements, order: effectiveOrder }]);
    onChangePlacements(next.placements);
    updateOrder(next.order);
  }, [effectiveOrder, locked, onChangePlacements, placements, redoStack, updateOrder]);

  const handleReset = useCallback(() => {
    if (locked || Object.keys(placements).length === 0) return;
    const snapshot: HistorySnapshot = { placements, order: effectiveOrder };
    pushHistory();
    setSkippedIds(new Set());
    onChangePlacements({});
    updateOrder([]);
    showToast('Board cleared', 5000, snapshot);
  }, [effectiveOrder, locked, onChangePlacements, placements, pushHistory, showToast, updateOrder]);

  // Desktop keyboard shortcuts (S–F, 1–6, Space/Arrows, Backspace, L labels, Cmd+Z / Cmd+Shift+Z, Escape)
  useEffect(() => {
    if (locked) return;
    const onKeyDown = (e: KeyboardEvent) => {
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
        setSelectedItemId(null);
        return;
      }

      const upper = e.key.toUpperCase();
      if (upper === 'L' && hasAnyImages && !editorialArt) {
        e.preventDefault();
        setLabelMode(labelMode === 'off' ? 'scrim' : 'off');
        return;
      }

      if (e.key === 'ArrowRight' || e.key === ' ') {
        if (target?.tagName === 'BUTTON' && e.key === ' ') return;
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

      const mappedDigit = DIGIT_TO_TIER[e.key];
      if (mappedDigit) {
        e.preventDefault();
        assignTier(activeItem.id, mappedDigit, { autoAdvance: true, showFeedback: false });
        return;
      }

      if ((TIER_KEYS as readonly string[]).includes(upper)) {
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
    activeItem,
    assignTier,
    editorialArt,
    handleRedo,
    handleSkipCurrent,
    handleStepQueue,
    handleUndo,
    hasAnyImages,
    labelMode,
    locked,
    placements,
    setLabelMode,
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
    (overId: string | null | undefined): TierKey | 'UNRANKED' | null => {
      if (!overId) return null;
      const direct = parseContainerTier(overId);
      if (direct) return direct;
      return placements[overId] ?? 'UNRANKED';
    },
    [placements]
  );

  const handleDragStart = (event: DragStartEvent) => {
    const id = String(event.active.id);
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

    if (directZone) {
      // Dropped onto a tier row container
      assignTier(activeId, directZone, { autoAdvance: false });
      return;
    }

    // Dropped onto another item tile
    if (activeId === overId) return;
    const sourceTier = placements[activeId] ?? null;
    const targetTier = placements[overId] ?? null;

    if (targetTier === null) {
      if (sourceTier !== null) {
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
        const reorderedTier = arrayMove(tierIds, oldIdx, newIdx);
        // Rebuild full placementOrder preserving other tiers' order
        const nextOrder: string[] = [];
        for (const k of TIER_KEYS) {
          if (k === targetTier) {
            nextOrder.push(...reorderedTier);
          } else {
            nextOrder.push(...itemsByTier[k].map((it) => it.id));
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
    setActiveDragId(null);
    setOverZone(null);
  };

  const placedCount = Object.keys(placements).length;
  const pct = items.length > 0 ? Math.round((placedCount / items.length) * 100) : 0;
  const draggedItem = activeDragId ? itemById.get(activeDragId) ?? null : null;
  const allPlaced = items.length > 0 && unrankedItems.length === 0;
  const labelsVisible = labelMode !== 'off';
  const selectedActionNode =
    !locked && activeItem && selectedItemActions ? selectedItemActions(activeItem) : null;
  const showUnrankedTray = Boolean(
    unrankedHeaderSlot ||
      unrankedFooterSlot ||
      unrankedItems.length > 0 ||
      allowEmptyBoard ||
      selectedActionNode ||
      activeDragId
  );
  const activeItemIndex = activeItem ? items.findIndex((it) => it.id === activeItem.id) : -1;
  const activeHideLabel = Boolean(
    activeItem && 'hideLabel' in activeItem && activeItem.hideLabel
  );

  return (
    <div className="ranking-workspace">
      {items.length > 0 && (
        <div className="ranking-toolbar">
          <div className="ranking-progress-group">
            <div className="ranking-progress-text">
              <span className="mono-metric">
                {placedCount}/{items.length}
              </span>
              <span>RANKED ({pct}%)</span>
            </div>
            <div className="progress-track" aria-hidden="true">
              <div
                className={`progress-fill ${pct >= 100 ? 'is-complete' : ''}`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>

          {!locked && activeItem && !placements[activeItem.id] && (
            <div className="toolbar-next-up" aria-live="polite">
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
                <span className="toolbar-next-kicker">NEXT</span>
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
                  S–F / 1–6 to place · ←/→ switch · Backspace unrank · Cmd+Z undo
                </span>
              </div>
            )}
          </div>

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
              {placedCount > 0 && (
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
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
      >
        <div
          className={`tier-board ${boardMode === 'visual' ? 'is-visual-board' : 'is-text-board'} ${
            items.length === 0 ? 'is-empty-board' : ''
          }`}
          aria-label="Tier board"
        >
          {tiers.map((tier) => (
            <DroppableTierRow
              key={tier.key}
              tier={tier}
              rowItems={itemsByTier[tier.key]}
              locked={locked}
              isOver={overZone === tier.key}
              selectedItemId={activeItem?.id ?? null}
              compact={compact}
              boardMode={boardMode}
              labelMode={labelMode}
              editorialArt={editorialArt}
              showEmptyHint={
                tier.key === 'S' && placedCount === 0 && items.length > 0 && !locked
              }
              onClickTierStamp={onClickTierStamp}
              onRemoveItem={onRemoveItem}
              onSelectItem={setSelectedItemId}
            />
          ))}
        </div>

        {showUnrankedTray && (
          <DroppableUnrankedTray
            unrankedItems={unrankedItems}
            locked={locked}
            isOver={overZone === 'UNRANKED'}
            selectedItemId={activeItem?.id ?? null}
            compact={compact}
            boardMode={boardMode}
            labelMode={labelMode}
            editorialArt={editorialArt}
            unrankedHeaderSlot={unrankedHeaderSlot}
            unrankedFooterSlot={unrankedFooterSlot}
            selectedActionNode={selectedActionNode}
            onRemoveItem={onRemoveItem}
            onSelectItem={setSelectedItemId}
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

      {/* Lightweight placement / Reset-Undo toast */}
      {toast && (
        <div className="ranking-toast" role="status" aria-live="polite">
          <span>{toast.text}</span>
          {toast.undoSnapshot && (
            <button
              type="button"
              className="btn btn-primary btn-xs"
              onClick={() => {
                const snap = toast.undoSnapshot!;
                setToast(null);
                onChangePlacements(snap.placements);
                updateOrder(snap.order);
              }}
            >
              Undo
            </button>
          )}
        </div>
      )}

      {/* Mobile & Tablet Ergonomic Rapid 1-Tap Dock (hidden on >=1024px desktop or when hideMobileDock is set) */}
      {!locked && !hideMobileDock && (activeItem || (allPlaced && dockPrimaryAction)) && (
        <div className="quick-tier-dock" role="region" aria-label="Quick 1-tap tier assignment bar">
          <div className="quick-dock-inner">
            {allPlaced && dockPrimaryAction && (!activeItem || placements[activeItem.id]) ? (
              <div
                className={`quick-dock-complete ${dockSecondaryAction ? 'has-dual-actions' : ''}`}
              >
                <div className="quick-dock-meta">
                  <span className="quick-dock-eyebrow">ALL {items.length} CONTENDERS RANKED</span>
                  <strong className="quick-dock-title">{dockCompleteTitle}</strong>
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
                        {placements[activeItem.id]
                          ? `IN ${placements[activeItem.id]}-TIER`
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
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        onClick={() => assignTier(activeItem.id, null, { autoAdvance: false })}
                      >
                        Unrank
                      </button>
                    ) : (
                      unrankedItems.length > 1 && (
                        <>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs quick-nav-icon-btn"
                            onClick={() => handleStepQueue(-1)}
                            aria-label="Previous unranked item"
                          >
                            <ChevronLeft size={16} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            onClick={handleSkipCurrent}
                            data-quick-skip
                          >
                            <SkipForward size={13} aria-hidden="true" />
                            <span>Skip</span>
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs quick-nav-icon-btn"
                            onClick={() => handleStepQueue(1)}
                            aria-label="Next unranked item"
                          >
                            <ChevronRight size={16} aria-hidden="true" />
                          </button>
                        </>
                      )
                    )}
                  </div>
                </div>

                <div className="quick-dock-buttons">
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
                            showFeedback: true,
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
