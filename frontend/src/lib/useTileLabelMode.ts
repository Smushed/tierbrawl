import { useCallback, useState } from 'react';

export type TileLabelMode = 'scrim' | 'hover' | 'off';

const STORAGE_KEY = 'tb-tile-labels';
const ORDER: TileLabelMode[] = ['scrim', 'hover', 'off'];

function readInitialMode(): TileLabelMode {
  if (typeof window === 'undefined') return 'scrim';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'scrim' || raw === 'hover' || raw === 'off') return raw;
  } catch {
    // Ignore storage errors
  }
  return 'scrim';
}

export function useTileLabelMode() {
  const [labelMode, setLabelModeState] = useState<TileLabelMode>(readInitialMode);

  const setLabelMode = useCallback((next: TileLabelMode) => {
    setLabelModeState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const cycleLabelMode = useCallback(() => {
    setLabelModeState((cur) => {
      const next = ORDER[(ORDER.indexOf(cur) + 1) % ORDER.length]!;
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  return { labelMode, setLabelMode, cycleLabelMode };
}
