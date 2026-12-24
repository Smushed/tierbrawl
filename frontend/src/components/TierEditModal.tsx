import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import {
  OPTIONAL_TIER_PRESETS,
  TIER_COLOR_SWATCHES,
  type TierConfig,
  type TierKey,
} from '../../../shared/types';
import { pickContrastInk } from '../lib/color';
import { useNativeDialog } from '../lib/useNativeDialog';

export interface TierEditModalProps {
  open: boolean;
  tier: TierConfig | null;
  tierIndex: number;
  tierCount: number;
  existingTierKeys?: TierKey[];
  onSave: (
    tierKey: TierKey,
    updates: Pick<TierConfig, 'label' | 'subtitle' | 'color' | 'textColor'>
  ) => void;
  onAddTier?: (tier: TierConfig, position: 'top' | 'bottom') => void;
  onRemoveTier?: (tierKey: TierKey) => void;
  onResetAll: () => void;
  onNavigate?: (delta: -1 | 1) => void;
  onClose: () => void;
}

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

export function TierEditModal({
  open,
  tier,
  tierIndex,
  tierCount,
  existingTierKeys,
  onSave,
  onAddTier,
  onRemoveTier,
  onResetAll,
  onNavigate,
  onClose,
}: TierEditModalProps) {
  const isOpen = open && Boolean(tier);
  const dialogRef = useNativeDialog(isOpen, onClose);
  const labelInputRef = useRef<HTMLInputElement | null>(null);

  const [labelInput, setLabelInput] = useState(tier?.label ?? '');
  const [subtitleInput, setSubtitleInput] = useState(tier?.subtitle ?? '');
  const [color, setColor] = useState(tier?.color ?? '#EE342C');
  const [textColor, setTextColor] = useState(tier?.textColor ?? '#FFFFFF');

  const canStep = Boolean(onNavigate && tierCount > 1 && tierIndex >= 0);

  // Sync modal fields when opening or stepping between tiers
  useEffect(() => {
    if (!isOpen || !tier) return;
    setLabelInput(tier.label);
    setSubtitleInput(tier.subtitle);
    setColor(tier.color);
    setTextColor(tier.textColor);
  }, [isOpen, tier?.key]);

  // Focus the Label field right after useNativeDialog opens the <dialog> (desktop/fine pointer only)
  useEffect(() => {
    if (!isOpen) return;
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function' ||
      !window.matchMedia('(pointer: fine)').matches
    ) {
      return;
    }
    const input = labelInputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, [isOpen]);

  const applyColor = (hex: string) => {
    const normalized = hex.toUpperCase();
    setColor(normalized);
    setTextColor(pickContrastInk(normalized));
  };

  const commitSave = () => {
    if (!tier) return;
    const cleanLabel = labelInput.replace(/[\r\n]+/g, ' ').trim() || tier.key;
    const cleanSubtitle = subtitleInput.replace(/[\r\n]+/g, ' ').trim();
    const normalizedColor = HEX_COLOR_RE.test(color) ? color.toUpperCase() : tier.color;
    const nextTextColor = pickContrastInk(normalizedColor);
    const changed =
      cleanLabel !== tier.label ||
      cleanSubtitle !== tier.subtitle ||
      normalizedColor.toUpperCase() !== tier.color.toUpperCase() ||
      nextTextColor.toUpperCase() !== tier.textColor.toUpperCase();
    if (changed) {
      onSave(tier.key, {
        label: cleanLabel,
        subtitle: cleanSubtitle,
        color: normalizedColor,
        textColor: nextTextColor,
      });
    }
  };

  const handleSave = () => {
    commitSave();
    onClose();
  };

  const handleStep = (delta: -1 | 1) => {
    if (!onNavigate) return;
    commitSave();
    onNavigate(delta);
    window.requestAnimationFrame(() => {
      if (
        typeof window === 'undefined' ||
        typeof window.matchMedia !== 'function' ||
        !window.matchMedia('(pointer: fine)').matches
      ) {
        return;
      }
      const input = labelInputRef.current;
      if (input) {
        input.focus();
        input.select();
      }
    });
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      handleSave();
    }
  };

  const previewLabel = labelInput.trim() || tier?.key || '';
  const previewSubtitle = subtitleInput.trim();
  const previewSizeClass =
    previewLabel.length >= 6
      ? 'is-long-label'
      : previewLabel.length >= 3
        ? 'is-med-label'
        : '';

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog tier-dialog"
      aria-labelledby="tier-dialog-title"
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      {tier && (
        <>
          <div className="dialog-header crop-dialog-header">
            <div className="crop-header-left">
              <h2 id="tier-dialog-title">Edit {tier.key}-Tier</h2>
              {canStep && (
                <div className="modal-stepper" role="group" aria-label="Step between tiers">
                  <button
                    type="button"
                    className="modal-stepper-btn"
                    onClick={() => handleStep(-1)}
                    aria-label="Save and edit previous tier"
                  >
                    <ChevronLeft size={14} aria-hidden="true" />
                  </button>
                  <span className="modal-stepper-count" aria-live="polite">
                    {tierIndex + 1} / {tierCount}
                  </span>
                  <button
                    type="button"
                    className="modal-stepper-btn"
                    onClick={() => handleStep(1)}
                    aria-label="Save and edit next tier"
                  >
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={onClose}
              aria-label="Close tier editor"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>

          <div className="dialog-body crop-dialog-body">
            <div className="tier-modal-preview-row">
              <div
                className={`tier-modal-preview ${previewSizeClass}`}
                style={{ backgroundColor: color, color: textColor }}
                aria-hidden="true"
              >
                <span className="tier-letter">{previewLabel}</span>
                {previewSubtitle && <span className="tier-sub">{previewSubtitle}</span>}
              </div>

              <div className="tier-modal-fields">
                <label className="field modal-contender-name-field" htmlFor="modal-tier-label">
                  <span>Label</span>
                  <input
                    ref={labelInputRef}
                    id="modal-tier-label"
                    type="text"
                    autoFocus={
                      typeof window !== 'undefined' &&
                      typeof window.matchMedia === 'function' &&
                      window.matchMedia('(pointer: fine)').matches
                    }
                    maxLength={12}
                    value={labelInput}
                    placeholder={tier.key}
                    enterKeyHint="done"
                    onChange={(e) => setLabelInput(e.target.value)}
                    onKeyDown={handleInputKeyDown}
                  />
                </label>

                <label className="field modal-contender-name-field" htmlFor="modal-tier-subtitle">
                  <span>Subtitle</span>
                  <input
                    id="modal-tier-subtitle"
                    type="text"
                    maxLength={18}
                    value={subtitleInput}
                    placeholder="e.g. TOP"
                    enterKeyHint="done"
                    onChange={(e) => setSubtitleInput(e.target.value)}
                    onKeyDown={handleInputKeyDown}
                  />
                </label>
              </div>
            </div>

            <fieldset className="tier-modal-colors">
              <legend className="tier-modal-colors-legend">
                <span className="tier-modal-colors-label">
                  <span>Color</span>
                  <span className="mono-dim">{color.toUpperCase()}</span>
                </span>
              </legend>
              <div className="color-swatches-mini">
                {TIER_COLOR_SWATCHES.map((hex) => {
                  const selected = color.toUpperCase() === hex.toUpperCase();
                  return (
                    <button
                      key={hex}
                      type="button"
                      className={`swatch-dot ${selected ? 'is-selected' : ''}`}
                      style={{ backgroundColor: hex, color: pickContrastInk(hex) }}
                      aria-pressed={selected}
                      aria-label={`Set ${tier.key} tier color to ${hex}`}
                      onClick={() => applyColor(hex)}
                    >
                      {selected && <Check size={12} strokeWidth={3} aria-hidden="true" />}
                    </button>
                  );
                })}
                <input
                  type="color"
                  value={HEX_COLOR_RE.test(color) ? color : tier.color}
                  aria-label={`Custom color for ${tier.key} tier`}
                  onChange={(e) => applyColor(e.target.value)}
                />
              </div>
            </fieldset>

            {(onAddTier || onRemoveTier) && (
              <div className="tier-modal-manage">
                {onAddTier && tierCount < 8 && (
                  <div className="tier-modal-add-group">
                    {!(existingTierKeys ?? []).includes('SP') && tier.key !== 'SP' && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() => {
                          commitSave();
                          onAddTier(OPTIONAL_TIER_PRESETS.SP, 'top');
                        }}
                      >
                        <Plus size={13} aria-hidden="true" />
                        <span>Add S+ (GOAT)</span>
                      </button>
                    )}
                    {!(existingTierKeys ?? []).includes('E') && tier.key !== 'E' && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() => {
                          commitSave();
                          onAddTier(OPTIONAL_TIER_PRESETS.E, 'bottom');
                        }}
                      >
                        <Plus size={13} aria-hidden="true" />
                        <span>Add E (Meh)</span>
                      </button>
                    )}
                  </div>
                )}
                {onRemoveTier && tierCount > 3 && (
                  <button
                    type="button"
                    className="btn btn-danger btn-xs"
                    onClick={() => {
                      onRemoveTier(tier.key);
                      onClose();
                    }}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    <span>Remove {tier.label}</span>
                  </button>
                )}
              </div>
            )}

            <div className="crop-footer">
              <button
                type="button"
                className="btn btn-ghost btn-sm crop-footer-delete"
                onClick={onResetAll}
                title="Reset all tiers to default S–F"
              >
                <RotateCcw size={14} aria-hidden="true" />
                <span>Reset Tiers</span>
              </button>
              <div className="crop-footer-actions">
                <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
                  Cancel
                </button>
                <button type="button" className="btn btn-primary btn-sm" onClick={handleSave}>
                  Done
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </dialog>
  );
}
