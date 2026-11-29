import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Keyboard, RotateCcw, Undo2 } from 'lucide-react';
import {
  TIER_KEYS,
  type BallotPlacements,
  type TierConfig,
  type TierItem,
  type TierKey,
} from '../../../shared/types';
import { ItemTile } from './ItemTile';

interface TierBoardRankingProps {
  items: TierItem[];
  tiers: TierConfig[];
  placements: BallotPlacements;
  locked?: boolean;
  onChangePlacements: (next: BallotPlacements) => void;
  actionSlot?: React.ReactNode;
}

export function TierBoardRanking({
  items,
  tiers,
  placements,
  locked = false,
  onChangePlacements,
  actionSlot,
}: TierBoardRankingProps) {
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [draggedItemId, setDraggedItemId] = useState<string | null>(null);
  const [dragOverTier, setDragOverTier] = useState<TierKey | 'UNRANKED' | null>(null);
  const [history, setHistory] = useState<BallotPlacements[]>([]);

  const unrankedItems = useMemo(
    () => items.filter((item) => !placements[item.id]),
    [items, placements]
  );

  const itemsByTier = useMemo(() => {
    const grouped: Record<TierKey, TierItem[]> = { S: [], A: [], B: [], C: [], D: [], F: [] };
    for (const item of items) {
      const t = placements[item.id];
      if (t) grouped[t].push(item);
    }
    return grouped;
  }, [items, placements]);

  // Keep a valid active item selected for instant 1-tap mobile & keyboard flow
  useEffect(() => {
    if (locked) {
      setSelectedItemId(null);
      return;
    }
    if (selectedItemId && items.some((i) => i.id === selectedItemId)) return;
    if (unrankedItems[0]) {
      setSelectedItemId(unrankedItems[0].id);
    }
  }, [items, locked, selectedItemId, unrankedItems]);

  const activeItem = useMemo(
    () => items.find((i) => i.id === selectedItemId) ?? unrankedItems[0] ?? null,
    [items, selectedItemId, unrankedItems]
  );

  const assignTier = useCallback(
    (itemId: string, targetTier: TierKey | null, autoAdvance = false) => {
      if (locked) return;
      setHistory((prev) => [...prev.slice(-19), placements]);

      const next: BallotPlacements = { ...placements };
      if (targetTier === null) {
        delete next[itemId];
      } else {
        next[itemId] = targetTier;
      }
      onChangePlacements(next);

      if (autoAdvance) {
        const remaining = items.filter((it) => it.id !== itemId && !next[it.id]);
        setSelectedItemId(remaining[0]?.id ?? null);
      }
    },
    [items, locked, onChangePlacements, placements]
  );

  const handleUndo = useCallback(() => {
    if (locked || history.length === 0) return;
    const prev = history[history.length - 1]!;
    setHistory((h) => h.slice(0, -1));
    onChangePlacements(prev);
  }, [history, locked, onChangePlacements]);

  // Desktop keyboard shortcuts (S/A/B/C/D/F + Backspace to unrank)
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
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
        return;
      }
      // Never hijack browser shortcuts (Cmd/Ctrl+C, Cmd+F, Cmd+S, Cmd+A, Alt+...)
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (!activeItem) return;

      const upper = e.key.toUpperCase();
      if ((TIER_KEYS as readonly string[]).includes(upper)) {
        e.preventDefault();
        assignTier(activeItem.id, upper as TierKey, true);
      } else if (e.key === 'Backspace' || e.key === 'Delete') {
        if (placements[activeItem.id]) {
          e.preventDefault();
          assignTier(activeItem.id, null, false);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeItem, assignTier, handleUndo, locked, placements]);

  const placedCount = Object.keys(placements).length;
  const pct = items.length > 0 ? Math.round((placedCount / items.length) * 100) : 0;

  return (
    <div className="ranking-workspace">
      <div className="ranking-toolbar">
        <div className="ranking-progress-group">
          <div className="ranking-progress-text">
            <span className="mono-metric">
              {placedCount}/{items.length}
            </span>
            <span>RANKED ({pct}%)</span>
          </div>
          <div className="progress-track" aria-hidden="true">
            <div className="progress-fill" style={{ width: `${pct}%` }} />
          </div>
        </div>

        <div className="ranking-toolbar-actions">
          <span className="hotkey-hint">
            <Keyboard size={14} aria-hidden="true" />
            <span>Drag, tap, or press S–F</span>
          </span>
          {!locked && (
            <>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={history.length === 0}
                onClick={handleUndo}
              >
                <Undo2 size={14} aria-hidden="true" />
                <span>Undo</span>
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={placedCount === 0}
                onClick={() => {
                  setHistory((prev) => [...prev.slice(-19), placements]);
                  onChangePlacements({});
                }}
              >
                <RotateCcw size={14} aria-hidden="true" />
                <span>Reset</span>
              </button>
            </>
          )}
          {actionSlot}
        </div>
      </div>

      {/* S / A / B / C / D / F Tier Board */}
      <div className="tier-board" aria-label="Tier board">
        {tiers.map((tier) => {
          const rowItems = itemsByTier[tier.key];
          const isOver = dragOverTier === tier.key;
          return (
            <div
              key={tier.key}
              className={`tier-row ${isOver ? 'is-drag-over' : ''}`}
              data-tier-row={tier.key}
              onDragOver={(e) => {
                if (locked) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                setDragOverTier(tier.key);
              }}
              onDragLeave={() => {
                setDragOverTier((cur) => (cur === tier.key ? null : cur));
              }}
              onDrop={(e) => {
                if (locked) return;
                e.preventDefault();
                const droppedId = e.dataTransfer.getData('text/plain') || draggedItemId;
                setDragOverTier(null);
                setDraggedItemId(null);
                if (droppedId) {
                  assignTier(droppedId, tier.key, false);
                }
              }}
              onClick={(e) => {
                if (locked) return;
                // Clicking empty area of a tier row places currently selected item into that tier
                if (
                  activeItem &&
                  (e.target as HTMLElement).closest('button.item-tile') === null
                ) {
                  assignTier(activeItem.id, tier.key, true);
                }
              }}
            >
              <div
                className="tier-stamp"
                style={{ backgroundColor: tier.color, color: tier.textColor }}
              >
                <span className="tier-letter">{tier.label}</span>
                {tier.subtitle && <span className="tier-sub">{tier.subtitle}</span>}
              </div>

              <div className="tier-dropzone">
                {rowItems.length === 0 ? (
                  <span className="tier-empty-hint">
                    {locked
                      ? 'Empty'
                      : activeItem
                        ? `Tap here or press [${tier.key}] to drop "${activeItem.name}"`
                        : `Drop items in ${tier.label}-Tier`}
                  </span>
                ) : (
                  rowItems.map((item) => (
                    <ItemTile
                      key={item.id}
                      item={item}
                      selected={!locked && activeItem?.id === item.id}
                      draggable={!locked}
                      onClick={() => {
                        if (!locked) setSelectedItemId(item.id);
                      }}
                      onDragStart={(e) => {
                        setDraggedItemId(item.id);
                        setSelectedItemId(item.id);
                        e.dataTransfer.setData('text/plain', item.id);
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      onDragEnd={() => {
                        setDraggedItemId(null);
                        setDragOverTier(null);
                      }}
                    />
                  ))
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Unranked Pool Tray */}
      <section
        className={`unranked-tray ${dragOverTier === 'UNRANKED' ? 'is-drag-over' : ''}`}
        aria-label="Unranked items"
        onDragOver={(e) => {
          if (locked) return;
          e.preventDefault();
          setDragOverTier('UNRANKED');
        }}
        onDragLeave={() => setDragOverTier((cur) => (cur === 'UNRANKED' ? null : cur))}
        onDrop={(e) => {
          if (locked) return;
          e.preventDefault();
          const droppedId = e.dataTransfer.getData('text/plain') || draggedItemId;
          setDragOverTier(null);
          setDraggedItemId(null);
          if (droppedId) assignTier(droppedId, null, false);
        }}
      >
        <div className="unranked-header">
          <h2>UNRANKED POOL ({unrankedItems.length})</h2>
          <span>
            {unrankedItems.length === 0
              ? 'All items placed — ready to lock in.'
              : 'Tap any item, then hit S–F below (or drag into any tier).'}
          </span>
        </div>

        {unrankedItems.length > 0 && (
          <div className="unranked-grid">
            {unrankedItems.map((item) => (
              <ItemTile
                key={item.id}
                item={item}
                selected={!locked && activeItem?.id === item.id}
                draggable={!locked}
                onClick={() => {
                  if (!locked) setSelectedItemId(item.id);
                }}
                onDragStart={(e) => {
                  setDraggedItemId(item.id);
                  setSelectedItemId(item.id);
                  e.dataTransfer.setData('text/plain', item.id);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragEnd={() => {
                  setDraggedItemId(null);
                  setDragOverTier(null);
                }}
              />
            ))}
          </div>
        )}
      </section>

      {/* Rapid 1-Tap Docked Tier Bar (Critical for fast 390px mobile ranking!) */}
      {!locked && activeItem && (
        <div className="quick-tier-dock" role="region" aria-label="Quick 1-tap tier assignment bar">
          <div className="quick-dock-inner">
            <div className="quick-dock-item">
              <div className="quick-dock-meta">
                <span className="quick-dock-eyebrow">
                  {placements[activeItem.id]
                    ? `CURRENTLY IN ${placements[activeItem.id]}-TIER`
                    : `NEXT UP • ${unrankedItems.length} LEFT`}
                </span>
                <strong className="quick-dock-title">{activeItem.name}</strong>
              </div>
              {placements[activeItem.id] && (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => assignTier(activeItem.id, null, false)}
                >
                  Unrank
                </button>
              )}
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
                    onClick={() => assignTier(activeItem.id, tier.key, true)}
                  >
                    {tier.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
