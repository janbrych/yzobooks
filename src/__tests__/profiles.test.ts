import { describe, it, expect } from 'vitest';
import { LOCAL_USER_ID } from '@/lib/lendingLocal';
import {
  MAX_PROFILES,
  activeProfile,
  createProfile,
  defaultProfiles,
  initials,
  profileLabel,
  removeProfile,
  switchProfile,
  updateProfile,
} from '@/lib/profiles';

describe('reader profiles on one device', () => {
  it('starts with the profile the device already used', () => {
    const state = defaultProfiles();
    expect(activeProfile(state)).toMatchObject({ id: LOCAL_USER_ID, name: 'Já' });
  });

  it('creates, switches, edits and removes profiles', () => {
    let state = createProfile(defaultProfiles(), { name: '  Ema   Nováková ', className: '4.A' });
    const ema = activeProfile(state);
    expect(ema).toMatchObject({ name: 'Ema Nováková', className: '4.A' });
    expect(profileLabel(ema)).toBe('Ema Nováková · 4.A');
    expect(initials(ema.name)).toBe('EN');

    state = switchProfile(state, LOCAL_USER_ID);
    expect(activeProfile(state).id).toBe(LOCAL_USER_ID);
    expect(switchProfile(state, 'nobody')).toBe(state);

    state = updateProfile(state, ema.id, { name: 'Ema', className: '' });
    expect(state.profiles.find((p) => p.id === ema.id)).toMatchObject({ name: 'Ema', className: null });
    expect(() => updateProfile(state, ema.id, { name: '   ' })).toThrow(/jméno/);

    state = removeProfile(switchProfile(state, ema.id), ema.id);
    expect(state.profiles.map((p) => p.id)).toEqual([LOCAL_USER_ID]);
    expect(state.activeId).toBe(LOCAL_USER_ID);
    expect(() => removeProfile(state, LOCAL_USER_ID)).toThrow(/aspoň jeden/i);
  });

  it('caps the number of profiles', () => {
    let state = defaultProfiles();
    while (state.profiles.length < MAX_PROFILES) state = createProfile(state, { name: `Čtenář ${state.profiles.length}` });
    expect(() => createProfile(state, { name: 'Jeden navíc' })).toThrow(/profilů/);
  });
});
