import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import '../styles/packs.css';
import { PASS_TIER_KEY, TIER_KEYS, TIMER_PRESETS } from '../../../shared/types';
import type {
  BallotPlacements,
  PlacementValue,
  StarterPack,
  TierKey,
  TimerPreset,
} from '../../../shared/types';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/authContext';
import { useNativeDialog } from '../lib/useNativeDialog';

const HOST_NAME_STORAGE_KEY = 'tb_host_name';
const VALID_TIER_KEY_SET = new Set<string>(TIER_KEYS);

export interface QuickHostModalProps {
  open: boolean;
  pack: StarterPack | null;
  initialPlacements?: Record<string, string>;
  initialPlacementOrder?: string[];
  onClose: () => void;
}

function readStoredHostName(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(HOST_NAME_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeStoredHostName(value: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (value) {
      window.localStorage.setItem(HOST_NAME_STORAGE_KEY, value);
    } else {
      window.localStorage.removeItem(HOST_NAME_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota or private-mode failures
  }
}

function formatTimerPreset(seconds: TimerPreset): string {
  if (seconds === 0) return 'Untimed';
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

export function QuickHostModal({
  open,
  pack,
  initialPlacements,
  initialPlacementOrder,
  onClose,
}: QuickHostModalProps) {
  const { isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const isOpen = open && Boolean(pack);
  const dialogRef = useNativeDialog(isOpen, onClose);

  const [guestName, setGuestName] = useState<string>(() => readStoredHostName());
  const [timerSeconds, setTimerSeconds] = useState<TimerPreset>(0);
  const [quickBrawl, setQuickBrawl] = useState(false);
  const [autoRevealWhenAllLocked, setAutoRevealWhenAllLocked] = useState(true);
  const [allowLateJoin, setAllowLateJoin] = useState(true);
  const [carryPicks, setCarryPicks] = useState(true);
  const [streamerMode, setStreamerMode] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const validInitialPlacements = useMemo(() => {
    if (!pack || !initialPlacements) return {} as BallotPlacements;
    const validIds = new Set(pack.items.map((it) => it.id));
    const filtered: BallotPlacements = {};
    for (const [id, tier] of Object.entries(initialPlacements)) {
      if (validIds.has(id) && (VALID_TIER_KEY_SET.has(tier) || tier === PASS_TIER_KEY)) {
        filtered[id] = tier as PlacementValue;
      }
    }
    return filtered;
  }, [initialPlacements, pack]);

  const initialPickCount = Object.keys(validInitialPlacements).length;

  useEffect(() => {
    if (!isOpen || !pack) return;
    setTimerSeconds(0);
    setQuickBrawl(false);
    setAutoRevealWhenAllLocked(true);
    setAllowLateJoin(true);
    setCarryPicks(initialPickCount > 0);
    setStreamerMode(false);
    setError(null);
    setLaunching(false);
  }, [initialPickCount, isOpen, pack]);

  const handleGuestNameChange = (value: string) => {
    const trimmedMax = value.slice(0, 32);
    setGuestName(trimmedMax);
    writeStoredHostName(trimmedMax);
  };

  const handleLaunch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pack || launching) return;

    const cleanGuestName = guestName.trim();
    if (!isAuthenticated) {
      writeStoredHostName(cleanGuestName);
    }

    setLaunching(true);
    setError(null);

    try {
      const carryActive = carryPicks && initialPickCount > 0;
      const validIds = new Set(pack.items.map((it) => it.id));
      const cleanOrder = carryActive
        ? (initialPlacementOrder ?? []).filter((id) => validIds.has(id))
        : undefined;

      const canQuickBrawl = pack.items.length >= 18;
      const useQuickBrawl = canQuickBrawl && quickBrawl;
      const payload: Parameters<typeof api.createRoom>[0] & {
        streamerMode?: boolean;
        allowLateJoin?: boolean;
        quickBrawl?: boolean;
      } = {
        title: pack.title,
        description: pack.tagline,
        category: pack.category,
        packId: pack.id,
        hostDisplayName: !isAuthenticated && cleanGuestName ? cleanGuestName : undefined,
        timerSeconds,
        startTimerImmediately: timerSeconds > 0,
        autoRevealWhenAllLocked,
        allowLateJoin,
        ...(useQuickBrawl ? { quickBrawl: true } : {}),
        ...(carryActive && !useQuickBrawl ? { hostPlacements: validInitialPlacements } : {}),
        ...(carryActive && !useQuickBrawl && cleanOrder && cleanOrder.length > 0
          ? { hostPlacementOrder: cleanOrder }
          : {}),
        ...(streamerMode ? { streamerMode: true } : {}),
        items: pack.items.map((it) => ({
          id: it.id,
          name: it.name,
          subtitle: it.subtitle,
          imageUrl: it.imageUrl,
          imageFit: it.imageFit,
        })),
      };

      const res = await api.createRoom(payload);
      onClose();
      navigate(`/r/${res.room.code}`, streamerMode ? { state: { streamerMode: true } } : undefined);
    } catch (err) {
      if (err instanceof ApiError || err instanceof Error) {
        setError(err.message);
      } else {
        setError('Could not launch room. Please try again.');
      }
      setLaunching(false);
    }
  };

  const previewItems = pack ? pack.items.filter((it) => Boolean(it.imageUrl)).slice(0, 4) : [];

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog quick-host-dialog"
      aria-labelledby="quick-host-title"
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      {pack && (
        <div className="quick-host-body">
          <header className="quick-host-head">
            <div className="quick-host-heading">
              <h2 id="quick-host-title" className="quick-host-title">
                {pack.title}
              </h2>
              <span className="quick-host-count">{pack.items.length} contenders</span>
            </div>
            <button
              type="button"
              className="quick-host-close"
              onClick={onClose}
              aria-label="Close"
            >
              ×
            </button>
          </header>

          {previewItems.length > 0 && (
            <div className="quick-host-preview" aria-hidden="true">
              {previewItems.map((item) => (
                <span
                  key={item.id}
                  className={`quick-host-thumb ${item.imageFit === 'contain' ? 'is-fit-contain' : ''}`}
                >
                  <img
                    src={item.imageUrl}
                    alt=""
                    width={96}
                    height={96}
                    loading="eager"
                    decoding="async"
                    onError={(e) => {
                      e.currentTarget.style.display = 'none';
                    }}
                  />
                </span>
              ))}
            </div>
          )}

          <form className="quick-host-form" onSubmit={handleLaunch}>
            {!isAuthenticated && (
              <div className="quick-host-field">
                <label htmlFor="quick-host-name" className="quick-host-label">
                  Host Name
                </label>
                <input
                  id="quick-host-name"
                  type="text"
                  className="quick-host-input"
                  placeholder="Your name (optional)"
                  maxLength={32}
                  autoComplete="nickname"
                  value={guestName}
                  onChange={(e) => handleGuestNameChange(e.target.value)}
                />
              </div>
            )}

            {pack.items.length >= 18 && (
              <fieldset className="quick-host-field">
                <legend className="quick-host-label">Round Length</legend>
                <div className="quick-brawl-toggle" role="group" aria-label="Round length">
                  <button
                    type="button"
                    className={`quick-brawl-pill ${!quickBrawl ? 'is-active' : ''}`}
                    aria-pressed={!quickBrawl}
                    onClick={() => setQuickBrawl(false)}
                  >
                    Full Pack ({pack.items.length})
                  </button>
                  <button
                    type="button"
                    className={`quick-brawl-pill ${quickBrawl ? 'is-active' : ''}`}
                    aria-pressed={quickBrawl}
                    onClick={() => setQuickBrawl(true)}
                  >
                    Quick Brawl (12)
                  </button>
                </div>
                {quickBrawl && (
                  <p className="field-hint quick-host-timer-hint">
                    Balanced 12-item spread across all tiers · ~60s round.
                  </p>
                )}
              </fieldset>
            )}

            <fieldset className="quick-host-field">
              <legend className="quick-host-label">Timer</legend>
              <div className="timer-pill-row" role="group" aria-label="Countdown preset">
                {TIMER_PRESETS.map((sec) => {
                  const isActive = timerSeconds === sec;
                  return (
                    <button
                      key={sec}
                      type="button"
                      className={`timer-pill ${isActive ? 'is-active' : ''}`}
                      aria-pressed={isActive}
                      onClick={() => setTimerSeconds(sec)}
                    >
                      {formatTimerPreset(sec)}
                    </button>
                  );
                })}
              </div>
              <p className="field-hint quick-host-timer-hint">
                {timerSeconds === 0
                  ? 'No clock — play at your squad’s pace.'
                  : 'Countdown starts right away when the room opens.'}
              </p>
            </fieldset>

            <div className="quick-host-options">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={autoRevealWhenAllLocked}
                  onChange={(e) => setAutoRevealWhenAllLocked(e.target.checked)}
                />
                <span>Auto-reveal once everyone locks in</span>
              </label>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={allowLateJoin}
                  onChange={(e) => setAllowLateJoin(e.target.checked)}
                />
                <span>Allow late friends to rank blind</span>
              </label>

              {initialPickCount > 0 && !(pack.items.length >= 18 && quickBrawl) && (
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={carryPicks}
                    onChange={(e) => setCarryPicks(e.target.checked)}
                  />
                  <span>
                    Bring my ranked picks ({initialPickCount}/{pack.items.length} placed)
                  </span>
                </label>
              )}

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={streamerMode}
                  onChange={(e) => setStreamerMode(e.target.checked)}
                />
                <span>Start in Streamer Mode (hide room code)</span>
              </label>
            </div>

            {error && (
              <p className="quick-host-alert" role="alert">
                {error}
              </p>
            )}

            <div className="quick-host-actions">
              <button type="submit" className="btn btn-primary btn-full" disabled={launching}>
                {launching ? 'Launching…' : 'Launch Room'}
              </button>
              <Link
                to={`/create?pack=${encodeURIComponent(pack.id)}`}
                className="quick-host-customize"
                onClick={onClose}
              >
                Customize board first →
              </Link>
            </div>
          </form>
        </div>
      )}
    </dialog>
  );
}
