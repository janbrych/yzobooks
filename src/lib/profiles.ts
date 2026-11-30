// Reader profiles on this device: several people sharing a phone or a class
// tablet each get their own library memberships and loans, without an
// account. (With a server account the account is the profile, src/app/api/profile.)

import { useCallback, useEffect, useState } from 'react';
import { LOCAL_USER_ID } from '@/lib/lendingLocal';

export interface ReaderProfile {
  id: string;
  name: string;
  className: string | null;
  color: string;
  createdAt: string;
}

export interface ProfilesState {
  activeId: string;
  profiles: ReaderProfile[];
}

export const PROFILE_COLORS = ['#6366f1', '#ec4899', '#10b981', '#f59e0b', '#0ea5e9', '#a855f7', '#ef4444', '#14b8a6'];
const STORAGE_KEY = 'yzobooks_profiles_v1';
const CHANGE_EVENT = 'yzobooks-profiles-change';
export const MAX_PROFILES = 12;

// The profile everything on this device belonged to before there were
// profiles: it keeps the id the on-device libraries already know.
export function defaultProfiles(): ProfilesState {
  return {
    activeId: LOCAL_USER_ID,
    profiles: [{ id: LOCAL_USER_ID, name: 'Já', className: null, color: PROFILE_COLORS[0], createdAt: new Date(0).toISOString() }],
  };
}

const cleanName = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, max) : '');

export interface ProfileInput {
  name: string;
  className?: string | null;
  color?: string;
}

function cleanInput(input: ProfileInput, base?: ReaderProfile): Omit<ReaderProfile, 'id' | 'createdAt'> {
  const name = cleanName(input.name, 40);
  if (!name) throw new Error('Profil musí mít jméno.');
  return {
    name,
    className: cleanName(input.className, 30) || null,
    color: input.color && PROFILE_COLORS.includes(input.color) ? input.color : base?.color ?? PROFILE_COLORS[0],
  };
}

export function createProfile(state: ProfilesState, input: ProfileInput, now = new Date()): ProfilesState {
  if (state.profiles.length >= MAX_PROFILES) throw new Error(`Víc než ${MAX_PROFILES} profilů v jednom zařízení mít nejde.`);
  const color = input.color ?? PROFILE_COLORS[state.profiles.length % PROFILE_COLORS.length];
  const profile: ReaderProfile = {
    id: `profile_${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    createdAt: now.toISOString(),
    ...cleanInput({ ...input, color }),
  };
  return { activeId: profile.id, profiles: [...state.profiles, profile] };
}

export function updateProfile(state: ProfilesState, id: string, input: ProfileInput): ProfilesState {
  return { ...state, profiles: state.profiles.map((p) => (p.id === id ? { ...p, ...cleanInput(input, p) } : p)) };
}

export function removeProfile(state: ProfilesState, id: string): ProfilesState {
  if (state.profiles.length <= 1) throw new Error('Aspoň jeden profil musí zůstat.');
  const profiles = state.profiles.filter((p) => p.id !== id);
  return { activeId: state.activeId === id ? profiles[0].id : state.activeId, profiles };
}

export function switchProfile(state: ProfilesState, id: string): ProfilesState {
  return state.profiles.some((p) => p.id === id) ? { ...state, activeId: id } : state;
}

export function activeProfile(state: ProfilesState): ReaderProfile {
  return state.profiles.find((p) => p.id === state.activeId) ?? state.profiles[0];
}

/** What librarians see: "Ema · 4.A". */
export function profileLabel(p: Pick<ReaderProfile, 'name' | 'className'>): string {
  return p.className ? `${p.name} · ${p.className}` : p.name;
}

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? '?') + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase();
}

function isState(value: unknown): value is ProfilesState {
  const s = value as ProfilesState | null;
  return (
    !!s &&
    typeof s.activeId === 'string' &&
    Array.isArray(s.profiles) &&
    s.profiles.length > 0 &&
    s.profiles.every((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
  );
}

export function loadProfiles(): ProfilesState {
  if (typeof window === 'undefined') return defaultProfiles();
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    return isState(parsed) ? parsed : defaultProfiles();
  } catch {
    return defaultProfiles();
  }
}

export function saveProfiles(state: ProfilesState): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch (err) {
    console.error('Failed to save profiles:', err);
  }
}

// The device's profiles, kept in step with other tabs.
export function useProfiles(): [ProfilesState, (next: ProfilesState) => void] {
  const [state, setState] = useState<ProfilesState>(defaultProfiles);
  useEffect(() => {
    const load = () => setState(loadProfiles());
    load();
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) load();
    };
    window.addEventListener(CHANGE_EVENT, load);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(CHANGE_EVENT, load);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  const update = useCallback((next: ProfilesState) => {
    setState(next);
    saveProfiles(next);
  }, []);
  return [state, update];
}
