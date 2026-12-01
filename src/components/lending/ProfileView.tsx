'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlarmClock, CalendarClock, ChevronRight, Landmark, Pencil, Plus, RotateCw, Search, Trash2, UserRound, Wallet, X } from 'lucide-react';
import { Modal } from '@/components/Modal';
import { SectionCard, Spinner, useAction } from '@/components/lending/ui';
import { useNow } from '@/lib/useNow';
import {
  czPlural,
  daysWord,
  formatFee,
  formatShortDate,
  membershipState,
  needsApproval,
  renewalState,
  DAY_MS,
  type MyLibrary,
} from '@/lib/lending';
import { accountProfile, type AccountProfile, type LendingBackend } from '@/lib/lendingClient';
import {
  MAX_PROFILES,
  PROFILE_COLORS,
  activeProfile,
  createProfile,
  initials,
  profileLabel,
  removeProfile,
  switchProfile,
  updateProfile,
  type ProfilesState,
} from '@/lib/profiles';
import { toast } from '@/lib/toast';

interface ProfileViewProps {
  lending: LendingBackend;
  // Signed in to the server: the account is the profile.
  serverSignedIn: boolean;
  profiles: ProfilesState;
  onProfilesChange: (next: ProfilesState) => void;
  onOpenLibrary: (libraryId: string) => void;
  onFindLibraries: () => void;
}

type Editing = { mode: 'edit' | 'new' } | null;

function Avatar({ name, color, size = 'md' }: { name: string; color: string; size?: 'sm' | 'md' | 'lg' }) {
  const dims = size === 'lg' ? 'size-14 text-lg' : size === 'sm' ? 'size-8 text-[11px]' : 'size-10 text-sm';
  return (
    <span aria-hidden className={`${dims} shrink-0 rounded-full flex items-center justify-center font-bold text-white shadow-md`} style={{ background: color }}>
      {initials(name)}
    </span>
  );
}

// A colour for an account, from its e-mail, so it stays the same.
function accountColor(email: string): string {
  let h = 0;
  for (const ch of email) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PROFILE_COLORS[h % PROFILE_COLORS.length];
}

const daysLeft = (iso: string, now: Date) => Math.ceil((new Date(iso).getTime() - now.getTime()) / DAY_MS);

function inDays(n: number): string {
  if (n <= 0) return 'dnes';
  if (n === 1) return 'zítra';
  return `za ${n} ${daysWord(n)}`;
}

// The reader's profile and everything they have going on with libraries:
// where they are members, until when, what the next payment is and when, and
// late fees they owe.
export function ProfileView({ lending, serverSignedIn, profiles, onProfilesChange, onOpenLibrary, onFindLibraries }: ProfileViewProps) {
  const [libraries, setLibraries] = useState<MyLibrary[] | null>(null);
  const [account, setAccount] = useState<AccountProfile | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  // Kept while the dialog animates out, so its title doesn't flip.
  const [formMode, setFormMode] = useState<'edit' | 'new'>('edit');
  const openForm = (mode: 'edit' | 'new') => {
    setFormMode(mode);
    setEditing({ mode });
  };
  const { busy, run } = useAction();
  const now = useNow(60_000);
  const profile = activeProfile(profiles);

  const load = useCallback(async () => {
    try {
      setLibraries(await lending.myLibraries());
    } catch (err) {
      console.warn('My libraries unavailable:', err);
      setLibraries([]);
    }
  }, [lending]);

  useEffect(() => {
    setLibraries(null);
    load();
  }, [load]);

  useEffect(() => {
    if (!serverSignedIn) return;
    accountProfile.get().then(setAccount).catch(() => setAccount(null));
  }, [serverSignedIn]);

  const name = serverSignedIn ? account?.name ?? '' : profile.name;
  const className = serverSignedIn ? account?.className ?? null : profile.className;
  const color = serverSignedIn ? accountColor(account?.email ?? '') : profile.color;

  const memberOf = useMemo(() => (libraries ?? []).filter((l) => l.membership), [libraries]);
  const managed = useMemo(() => (libraries ?? []).filter((l) => l.isOwner), [libraries]);

  // The next membership fee due: the paid membership that runs out first.
  const nextPayment = useMemo(
    () =>
      memberOf
        .filter((l) => l.membershipFee > 0 && l.membership?.status === 'ACTIVE' && l.membership.validUntil && !l.isOwner)
        .sort((a, b) => new Date(a.membership!.validUntil!).getTime() - new Date(b.membership!.validUntil!).getTime())[0] ?? null,
    [memberOf]
  );
  const fines = memberOf.reduce((sum, l) => sum + l.unpaidFines, 0);
  const yearly = memberOf.reduce((sum, l) => (l.isOwner || !l.membershipFee ? sum : sum + (l.membershipMonths > 0 ? Math.round((l.membershipFee * 12) / l.membershipMonths) : 0)), 0);

  const renew = (lib: MyLibrary) =>
    run(`renew:${lib.id}`, () => lending.requestRenewal(lib.id), needsApproval(lib) ? 'Žádost o prodloužení odeslána' : 'Členství prodlouženo').then(load);
  const rejoin = (lib: MyLibrary) =>
    run(`join:${lib.id}`, () => lending.join(lib.id), needsApproval(lib) ? 'Žádost odeslána knihovníkovi' : 'Členství obnoveno').then(load);

  return (
    <div className="flex flex-col gap-4 animate-rise">
      {/* Who is reading */}
      <SectionCard className="p-5 flex flex-col gap-4">
        <div className="flex items-center gap-4">
          <Avatar name={name || '?'} color={color} size="lg" />
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-bold text-slate-50 leading-tight truncate">{name || 'Načítám…'}</h2>
            <p className="text-xs text-slate-400 truncate">
              {className ? `${className} · ` : ''}
              {serverSignedIn ? account?.email ?? '' : 'Profil v tomto zařízení'}
            </p>
          </div>
          <button
            onClick={() => openForm('edit')}
            disabled={serverSignedIn && !account}
            className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 disabled:opacity-50"
          >
            <Pencil size={13} /> Upravit
          </button>
        </div>

        {!serverSignedIn && (
          <div className="flex flex-col gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Kdo čte?</p>
            <div className="flex flex-wrap gap-2">
              {profiles.profiles.map((p) => {
                const active = p.id === profiles.activeId;
                return (
                  <button
                    key={p.id}
                    onClick={() => {
                      if (active) return;
                      onProfilesChange(switchProfile(profiles, p.id));
                      toast(`Teď čte ${p.name}`, { tone: 'info' });
                    }}
                    aria-pressed={active}
                    className={`inline-flex items-center gap-2 rounded-2xl border pl-1 pr-3 py-1 text-xs transition-colors ${
                      active ? 'border-indigo-500/60 bg-indigo-500/15 text-slate-50' : 'border-slate-800 bg-slate-950/50 text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    <Avatar name={p.name} color={p.color} size="sm" />
                    {profileLabel(p)}
                  </button>
                );
              })}
              {profiles.profiles.length < MAX_PROFILES && (
                <button
                  onClick={() => openForm('new')}
                  className="inline-flex items-center gap-1.5 rounded-2xl border border-dashed border-slate-700 px-3 py-2 text-xs font-medium text-slate-300 hover:border-slate-500 hover:text-slate-50"
                >
                  <Plus size={13} /> Nový profil
                </button>
              )}
            </div>
            <p className="text-[11px] text-slate-500">Každý profil má svoje členství a výpůjčky. Knihovník vidí jméno a třídu.</p>
          </div>
        )}
      </SectionCard>

      {/* Money: the next membership fee and late fees owed */}
      <SectionCard className="p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Wallet size={17} className="text-emerald-300" />
          <h3 className="text-sm font-semibold text-slate-50">Platby</h3>
        </div>
        {libraries === null ? (
          <div className="h-12 rounded-xl skeleton animate-shimmer" />
        ) : !nextPayment && fines === 0 ? (
          <p className="text-xs text-slate-400">Nic teď neplatíš. {memberOf.length ? 'Všechna tvá členství jsou zdarma nebo zaplacená.' : ''}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {nextPayment && (
              <li className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-950/50 px-3 py-2.5">
                <CalendarClock size={18} className="shrink-0 text-indigo-300" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-slate-100">
                    Další členský poplatek <strong>{nextPayment.membershipFee} Kč</strong>
                  </p>
                  <p className="text-[11px] text-slate-400 truncate">
                    {nextPayment.name} · do {formatShortDate(nextPayment.membership!.validUntil!)} ({inDays(daysLeft(nextPayment.membership!.validUntil!, now))})
                  </p>
                </div>
              </li>
            )}
            {fines > 0 && (
              <li className="flex items-center gap-3 rounded-xl border border-red-500/30 bg-red-950/30 px-3 py-2.5">
                <AlarmClock size={18} className="shrink-0 text-red-300" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-red-100">
                    Pokuty za pozdní vrácení <strong>{fines} Kč</strong>
                  </p>
                  <p className="text-[11px] text-red-200/70">Zaplať je v knihovně. Dokud je nezaplatíš, další knihu si tam nepůjčíš.</p>
                </div>
              </li>
            )}
          </ul>
        )}
        {yearly > 0 && <p className="text-[11px] text-slate-500">Za členství dáváš zhruba {yearly} Kč ročně.</p>}
      </SectionCard>

      {/* Libraries the reader belongs to */}
      <SectionCard className="p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Landmark size={17} className="text-indigo-300" />
          <h3 className="flex-1 text-sm font-semibold text-slate-50">Moje knihovny</h3>
          <button onClick={onFindLibraries} className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-300 hover:text-indigo-200">
            <Search size={12} /> Najít další
          </button>
        </div>
        {libraries === null ? (
          <div className="flex flex-col gap-2">
            <div className="h-20 rounded-xl skeleton animate-shimmer" />
            <div className="h-20 rounded-xl skeleton animate-shimmer" />
          </div>
        ) : memberOf.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-6 text-center">
            <UserRound size={22} className="text-slate-600" />
            <p className="text-xs text-slate-400 max-w-xs">Zatím nejsi členem žádné knihovny. Najdi tu svou školní nebo městskou a požádej o členství.</p>
            <button onClick={onFindLibraries} className="mt-1 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white">
              Najít knihovnu
            </button>
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {memberOf.map((lib) => (
              <MyLibraryRow key={lib.id} lib={lib} now={now} busy={busy} onOpen={() => onOpenLibrary(lib.id)} onRenew={() => renew(lib)} onRejoin={() => rejoin(lib)} />
            ))}
          </ul>
        )}
        {managed.length > 0 && (
          <p className="text-[11px] text-slate-500">
            Spravuješ: {managed.map((l) => l.name).join(', ')}.
          </p>
        )}
      </SectionCard>

      <ProfileFormModal
        open={editing !== null}
        mode={formMode}
        serverSignedIn={serverSignedIn}
        initial={formMode === 'new' ? { name: '', className: null, color: PROFILE_COLORS[profiles.profiles.length % PROFILE_COLORS.length] } : { name, className, color }}
        canDelete={!serverSignedIn && formMode === 'edit' && profiles.profiles.length > 1}
        onClose={() => setEditing(null)}
        onSave={async (input) => {
          try {
            if (serverSignedIn) {
              setAccount(await accountProfile.update({ name: input.name, className: input.className }));
            } else if (formMode === 'new') {
              onProfilesChange(createProfile(profiles, input));
              toast(`Profil ${input.name.trim()} je připravený`, { tone: 'success' });
            } else {
              onProfilesChange(updateProfile(profiles, profile.id, input));
            }
            return true;
          } catch (err) {
            toast(err instanceof Error ? err.message : 'Profil se nepodařilo uložit.', { tone: 'error' });
            return false;
          }
        }}
        onDelete={() => {
          if (!window.confirm(`Smazat profil ${profile.name}? Jeho členství a výpůjčky v tomhle zařízení zůstanou bez majitele.`)) return;
          onProfilesChange(removeProfile(profiles, profile.id));
          setEditing(null);
        }}
      />
    </div>
  );
}

function MyLibraryRow({
  lib,
  now,
  busy,
  onOpen,
  onRenew,
  onRejoin,
}: {
  lib: MyLibrary;
  now: Date;
  busy: string | null;
  onOpen: () => void;
  onRenew: () => void;
  onRejoin: () => void;
}) {
  const m = lib.membership!;
  const state = membershipState(m, now);
  const renewal = renewalState(m, now);
  const paid = lib.membershipFee > 0 && !lib.isOwner;
  const left = m.validUntil ? daysLeft(m.validUntil, now) : null;
  return (
    <li className="rounded-2xl border border-slate-800 bg-slate-950/50 p-3 flex flex-col gap-2">
      <button onClick={onOpen} className="flex items-center gap-2 text-left group">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-slate-100 truncate group-hover:text-slate-50">{lib.name}</span>
          <span className="block text-[11px] text-slate-500 truncate">
            {lib.isOwner ? 'Knihovník' : 'Člen'} · {formatFee(lib)} · půjčuje na {lib.loanDays} {daysWord(lib.loanDays)}
            {lib.lateFeePerDay > 0 ? ` · pokuta ${lib.lateFeePerDay} Kč/den` : ''}
          </span>
        </span>
        <ChevronRight size={16} className="shrink-0 text-slate-600 group-hover:text-slate-300" />
      </button>

      <div className="flex flex-wrap gap-1.5 text-[11px]">
        {state === 'pending' ? (
          <span className="rounded-lg bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 text-amber-200">
            Čeká na potvrzení{paid ? ` · zaplať ${lib.membershipFee} Kč` : ''}
          </span>
        ) : state === 'expired' ? (
          <span className="rounded-lg bg-red-500/15 border border-red-500/30 px-2 py-0.5 text-red-200">Vypršelo {formatShortDate(m.validUntil!)}</span>
        ) : m.validUntil ? (
          <span className={`rounded-lg border px-2 py-0.5 ${left !== null && left <= 30 ? 'bg-amber-500/10 border-amber-500/30 text-amber-200' : 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'}`}>
            Členem do {formatShortDate(m.validUntil)} ({inDays(left ?? 0)})
          </span>
        ) : (
          <span className="rounded-lg bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 text-emerald-200">Členem bez omezení</span>
        )}
        {state !== 'pending' && (
          <span className="rounded-lg bg-slate-800/80 border border-slate-700/60 px-2 py-0.5 text-slate-300">
            Půjčeno {lib.activeLoans} z {lib.maxLoans}
          </span>
        )}
        {lib.overdueLoans > 0 && (
          <span className="rounded-lg bg-red-500/15 border border-red-500/30 px-2 py-0.5 text-red-200">
            {lib.overdueLoans} {czPlural(lib.overdueLoans, 'kniha', 'knihy', 'knih')} po lhůtě
          </span>
        )}
        {lib.unpaidFines > 0 && (
          <span className="rounded-lg bg-red-500/15 border border-red-500/30 px-2 py-0.5 font-medium text-red-200">Dlužíš {lib.unpaidFines} Kč</span>
        )}
      </div>

      {paid && state === 'active' && m.validUntil && renewal !== 'requested' && (
        <p className="text-[11px] text-slate-400">
          Další platba {lib.membershipFee} Kč do {formatShortDate(m.validUntil)}. Platí se v knihovně, ne v aplikaci.
        </p>
      )}
      {renewal === 'requested' && (
        <p className="text-[11px] text-amber-200">
          Žádáš o prodloužení{paid ? `: zaplať ${lib.membershipFee} Kč v knihovně` : ''}, knihovník ho pak potvrdí.
        </p>
      )}

      {!lib.isOwner && (renewal === 'open' || state === 'expired') && (
        <button
          onClick={state === 'expired' ? onRejoin : onRenew}
          disabled={busy === `renew:${lib.id}` || busy === `join:${lib.id}`}
          className="self-start inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600/90 hover:bg-emerald-500 text-white text-[11px] font-semibold disabled:opacity-60"
        >
          {busy === `renew:${lib.id}` || busy === `join:${lib.id}` ? <Spinner size={12} /> : <RotateCw size={13} />}
          {needsApproval(lib) ? 'Požádat o prodloužení' : 'Prodloužit členství'}
        </button>
      )}
    </li>
  );
}

function ProfileFormModal({
  open,
  mode,
  serverSignedIn,
  initial,
  canDelete,
  onClose,
  onSave,
  onDelete,
}: {
  open: boolean;
  mode: 'edit' | 'new';
  serverSignedIn: boolean;
  initial: { name: string; className: string | null; color: string };
  canDelete: boolean;
  onClose: () => void;
  onSave: (input: { name: string; className: string | null; color: string }) => Promise<boolean>;
  onDelete: () => void;
}) {
  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [wasOpen, setWasOpen] = useState(false);
  // Fill the form when it opens, not on every render behind it.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setForm(initial);
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    setSaving(true);
    const ok = await onSave(form);
    setSaving(false);
    if (ok) onClose();
  };

  const input =
    'w-full bg-slate-950/70 border border-slate-800 rounded-xl px-3 py-2.5 text-sm text-slate-100 placeholder-slate-600 focus:outline-none focus:border-indigo-500/80 focus:ring-4 focus:ring-indigo-500/10';

  return (
    <Modal open={open} onClose={onClose} label={mode === 'new' ? 'Nový profil' : 'Upravit profil'} dismissOnBackdrop={false}>
      <form onSubmit={submit} className="flex flex-col gap-4 p-5 pt-2 sm:pt-5">
        <div className="flex items-center gap-3">
          <Avatar name={form.name || '?'} color={form.color} />
          <h2 className="flex-1 text-lg font-bold text-slate-50">{mode === 'new' ? 'Nový profil' : 'Upravit profil'}</h2>
          <button type="button" aria-label="Zavřít" onClick={onClose} className="p-2 text-slate-400 hover:text-slate-50 rounded-full hover:bg-slate-800">
            <X size={18} />
          </button>
        </div>
        <label className="flex flex-col gap-1 text-xs font-medium text-slate-300">
          Jméno *
          <input autoFocus value={form.name} maxLength={40} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="Třeba Ema Nováková" className={input} />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-slate-300">
          Třída nebo ročník
          <input
            value={form.className ?? ''}
            maxLength={30}
            onChange={(e) => setForm((f) => ({ ...f, className: e.target.value || null }))}
            placeholder="Třeba 7.B"
            className={input}
          />
          <span className="text-[11px] font-normal text-slate-500">Knihovník podle ní pozná, kdo jsi.</span>
        </label>
        {!serverSignedIn && (
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-slate-300">Barva</span>
            <div className="flex flex-wrap gap-2">
              {PROFILE_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Barva ${c}`}
                  aria-pressed={form.color === c}
                  onClick={() => setForm((f) => ({ ...f, color: c }))}
                  className={`size-8 rounded-full border-2 transition-transform ${form.color === c ? 'border-white scale-110' : 'border-transparent'}`}
                  style={{ background: c }}
                />
              ))}
            </div>
          </div>
        )}
        <div className="flex gap-2">
          {canDelete && (
            <button
              type="button"
              onClick={onDelete}
              className="inline-flex items-center gap-1.5 px-3 py-3 rounded-xl bg-slate-800 hover:bg-red-950/60 hover:text-red-300 text-xs font-medium text-slate-300"
            >
              <Trash2 size={14} /> Smazat
            </button>
          )}
          <button
            type="submit"
            disabled={saving || !form.name.trim()}
            className="flex-1 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {saving && <Spinner />} {mode === 'new' ? 'Vytvořit profil' : 'Uložit'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
