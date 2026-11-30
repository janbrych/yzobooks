'use client';

import React, { useCallback, useState } from 'react';
import { AlarmClock, CalendarClock, RotateCw, BookCopy, Wallet } from 'lucide-react';
import { toast } from '@/lib/toast';
import { czPlural, daysWord, formatFee, type CountdownTone, type LibraryRules } from '@/lib/lending';

export const TONES: Record<CountdownTone, { text: string; bar: string; tile: string; soft: string; label: string }> = {
  calm: {
    text: 'text-emerald-300',
    bar: 'bg-emerald-500',
    tile: 'bg-emerald-500/10 border-emerald-500/25',
    soft: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30',
    label: 'Času dost',
  },
  soon: {
    text: 'text-amber-300',
    bar: 'bg-amber-400',
    tile: 'bg-amber-500/10 border-amber-500/30',
    soft: 'bg-amber-500/10 text-amber-300 border-amber-500/30',
    label: 'Blíží se vrácení',
  },
  urgent: {
    text: 'text-orange-300',
    bar: 'bg-orange-500',
    tile: 'bg-orange-500/10 border-orange-500/35',
    soft: 'bg-orange-500/15 text-orange-200 border-orange-500/40',
    label: 'Vrať co nejdřív',
  },
  overdue: {
    text: 'text-red-300',
    bar: 'bg-red-500',
    tile: 'bg-red-500/10 border-red-500/40',
    soft: 'bg-red-500/15 text-red-200 border-red-500/40',
    label: 'Po lhůtě',
  },
};

// Runs one async action at a time per screen: remembers which button is busy
// and shows rule violations (e.g. "Všechny výtisky jsou půjčené") as toasts.
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(async (key: string, action: () => Promise<unknown>, success?: string): Promise<boolean> => {
    setBusy(key);
    try {
      await action();
      if (success) toast(success, { tone: 'success' });
      return true;
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Něco se pokazilo, zkus to znovu.', { tone: 'error' });
      return false;
    } finally {
      setBusy(null);
    }
  }, []);
  return { busy, run };
}

export function RuleChips({ rules, className = '' }: { rules: LibraryRules; className?: string }) {
  const chips = [
    { icon: CalendarClock, text: `${rules.loanDays} ${daysWord(rules.loanDays)}`, title: 'Na jak dlouho se půjčuje' },
    {
      icon: RotateCw,
      text: rules.maxRenewals ? `${rules.maxRenewals}× prodloužit` : 'Bez prodloužení',
      title: 'Kolikrát jde výpůjčku prodloužit',
    },
    {
      icon: BookCopy,
      text: `max ${rules.maxLoans} ${czPlural(rules.maxLoans, 'kniha', 'knihy', 'knih')}`,
      title: 'Kolik knih najednou',
    },
    { icon: Wallet, text: formatFee(rules), title: 'Členský poplatek' },
    ...(rules.lateFeePerDay > 0
      ? [
          {
            icon: AlarmClock,
            text: `pokuta ${rules.lateFeePerDay} Kč/den${rules.lateFeeCap > 0 ? ` (max ${rules.lateFeeCap} Kč)` : ''}`,
            title: 'Pokuta za každý den po lhůtě',
          },
        ]
      : []),
  ];
  return (
    <ul className={`flex flex-wrap gap-1.5 ${className}`}>
      {chips.map(({ icon: Icon, text, title }) => (
        <li
          key={title}
          title={title}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800/70 border border-slate-700/60 text-[11px] text-slate-300"
        >
          <Icon size={12} className="text-slate-500" /> {text}
        </li>
      ))}
    </ul>
  );
}

export function Spinner({ size = 14 }: { size?: number }) {
  return (
    <span
      aria-hidden
      className="inline-block rounded-full border-2 border-current border-t-transparent animate-spin"
      style={{ width: size, height: size }}
    />
  );
}

export function SectionCard({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <section className={`rounded-3xl bg-slate-900/70 border border-slate-800/80 ${className}`}>{children}</section>;
}
