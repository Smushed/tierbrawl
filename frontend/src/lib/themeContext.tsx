import React, { createContext, useCallback, useContext, useEffect, useMemo } from 'react';

export type ThemeMode = 'dark';

function applyDarkArcadeTheme(): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = 'dark';
  const colorSchemeMeta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (colorSchemeMeta) {
    colorSchemeMeta.content = 'dark';
  }
  const themeColorMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (themeColorMeta) {
    themeColorMeta.content = '#101012';
  }
}

interface ThemeContextValue {
  theme: ThemeMode;
  setTheme: (next: ThemeMode) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: 'dark',
  setTheme: () => {},
  toggleTheme: () => {},
});

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const noop = useCallback(() => {
    applyDarkArcadeTheme();
  }, []);

  useEffect(() => {
    applyDarkArcadeTheme();
    try {
      window.localStorage.removeItem('tb-theme');
    } catch {
      // Ignore private-mode storage errors
    }
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({ theme: 'dark', setTheme: noop, toggleTheme: noop }),
    [noop]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
