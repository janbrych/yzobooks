import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeToggle } from '@/components/ThemeToggle';
import {
  THEME_INIT_SCRIPT,
  THEME_STORAGE_KEY,
  readThemePreference,
  resolveTheme,
  toggledThemePreference,
  writeThemePreference,
} from '@/lib/theme';

function mockSystemDark(dark: boolean) {
  const listeners = new Set<() => void>();
  const mql = {
    matches: dark,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  };
  window.matchMedia = vi.fn().mockReturnValue(mql) as unknown as typeof window.matchMedia;
  return {
    set(next: boolean) {
      mql.matches = next;
      listeners.forEach((fn) => fn());
    },
  };
}

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('theme preference', () => {
  it('defaults to system and resolves it from the OS', () => {
    expect(readThemePreference()).toBe('system');
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
  });

  it('always flips light ↔ dark, and follows the device again on its theme', () => {
    // Device dark: system shows dark → light; back to dark = the device's.
    expect(toggledThemePreference('system', true)).toBe('light');
    expect(toggledThemePreference('light', true)).toBe('system');
    // Device light.
    expect(toggledThemePreference('system', false)).toBe('dark');
    expect(toggledThemePreference('dark', false)).toBe('system');
    // A choice against the device flips to the device's theme.
    expect(toggledThemePreference('dark', true)).toBe('light');
    expect(toggledThemePreference('light', false)).toBe('dark');
  });

  it('persists explicit choices and forgets system', () => {
    writeThemePreference('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    writeThemePreference('system');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it('ignores garbage and survives blocked storage', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'neon');
    expect(readThemePreference()).toBe('system');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readThemePreference()).toBe('system');
    expect(() => writeThemePreference('light')).not.toThrow();
  });

  it('init script applies the stored or system theme', () => {
    mockSystemDark(false);
    new Function(THEME_INIT_SCRIPT)();
    expect(document.documentElement.dataset.theme).toBe('light');
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    new Function(THEME_INIT_SCRIPT)();
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});

describe('ThemeToggle', () => {
  it('changes the theme on every tap and follows the device while on its theme', () => {
    const os = mockSystemDark(true);
    render(<ThemeToggle />);
    const button = screen.getByRole('button');
    const theme = () => document.documentElement.dataset.theme;
    expect(theme()).toBe('dark');
    expect(button.getAttribute('aria-label')).toBe('Vzhled: tmavý (podle zařízení). Přepnout na světlý');

    fireEvent.click(button);
    expect(theme()).toBe('light');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');

    fireEvent.click(button); // back to the device's dark: follow the device
    expect(theme()).toBe('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
    act(() => os.set(false));
    expect(theme()).toBe('light');
    expect(button.getAttribute('aria-label')).toBe('Vzhled: světlý (podle zařízení). Přepnout na tmavý');

    fireEvent.click(button); // an explicit dark stays when the device changes
    expect(theme()).toBe('dark');
    act(() => os.set(true));
    act(() => os.set(false));
    expect(theme()).toBe('dark');
    expect(button.getAttribute('aria-label')).toBe('Vzhled: tmavý. Přepnout na světlý');
  });
});
