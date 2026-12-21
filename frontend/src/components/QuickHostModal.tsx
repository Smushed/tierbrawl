import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { TIMER_PRESETS } from '../../../shared/types';
import type { StarterPack, TimerPreset } from '../../../shared/types';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/authContext';
import { useNativeDialog } from '../lib/useNativeDialog';

const HOST_NAME_STORAGE_KEY = 'tb_host_name';

export interface QuickHostModalProps {
  open: boolean;
  pack: StarterPack | null;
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

export function QuickHostModal({ open, pack, onClose }: QuickHostModalProps) {
  const { isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const isOpen = open && Boolean(pack);
  const dialogRef = useNativeDialog(isOpen, onClose);

  const [guestName, setGuestName] = useState<string>(() => readStoredHostName());
  const [timerSeconds, setTimerSeconds] = useState<TimerPreset>(pack?.defaultTimerSeconds ?? 180);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !pack) return;
    setTimerSeconds(pack.defaultTimerSeconds ?? 180);
    setError(null);
    setLaunching(false);
  }, [isOpen, pack]);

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
      const res = await api.createRoom({
        title: pack.title,
        description: pack.tagline,
        category: pack.category,
        packId: pack.id,
        hostDisplayName: !isAuthenticated && cleanGuestName ? cleanGuestName : undefined,
        timerSeconds,
        items: pack.items.map((it) => ({
          id: it.id,
          name: it.name,
          subtitle: it.subtitle,
          imageUrl: it.imageUrl,
          imageFit: it.imageFit,
        })),
      });
      onClose();
      navigate(`/r/${res.room.code}`);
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
                  <img src={item.imageUrl} alt="" loading="eager" decoding="async" />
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
            </fieldset>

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
