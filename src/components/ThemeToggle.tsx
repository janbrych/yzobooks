'use client';

import React, { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import {
  applyTheme,
  readThemePreference,
  resolveTheme,
  subscribeToSystemTheme,
  systemPrefersDark,
  toggledThemePreference,
  writeThemePreference,
  type ThemePreference,
} from '@/lib/theme';

const NAMES = { light: 'světlý', dark: 'tmavý' } as const;

/**
 * One small header button: the sun or moon shows the theme on screen, a tap
 * switches to the other one. Until the user picks, and whenever they come
 * back to the device's theme, it follows the device.
 */
export function ThemeToggle({ className = '' }: { className?: string }) {
  // null until mounted: the server can't know the stored choice.
  const [pref, setPref] = useState<ThemePreference | null>(null);
  const [systemDark, setSystemDark] = useState(true);

  useEffect(() => {
    // Sync with the value the inline head script already applied.
    setPref(readThemePreference());
    setSystemDark(systemPrefersDark());
  }, []);

  useEffect(() => {
    if (pref === null) return;
    applyTheme(pref);
    return subscribeToSystemTheme(() => {
      setSystemDark(systemPrefersDark());
      if (pref === 'system') applyTheme('system');
    });
  }, [pref]);

  const current = pref ?? 'system';
  const shown = resolveTheme(current, systemDark);
  const next = toggledThemePreference(current, systemDark);
  const Icon = shown === 'dark' ? Moon : Sun;
  const label = `Vzhled: ${NAMES[shown]}${current === 'system' ? ' (podle zařízení)' : ''}. Přepnout na ${NAMES[resolveTheme(next, systemDark)]}`;

  return (
    <button
      type="button"
      onClick={() => {
        writeThemePreference(next);
        setPref(next);
      }}
      title={label}
      aria-label={label}
      className={className}
    >
      {/* Hidden until the stored choice is read, so the icon doesn't jump. */}
      <Icon size={18} className={pref === null ? 'opacity-0' : undefined} />
    </button>
  );
}
