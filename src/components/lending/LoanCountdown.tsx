'use client';

import React from 'react';
import { countdown, countdownLabel, czPlural, formatDate, formatTime, type LoanInfo } from '@/lib/lending';
import { TONES } from '@/components/lending/ui';

// Big ticking countdown to the due date: days · hours · minutes · seconds,
// colored by urgency, with a bar showing how much of the loan is used up.
export function LoanCountdown({ loan, now }: { loan: Pick<LoanInfo, 'borrowedAt' | 'dueAt'>; now: Date }) {
  const c = countdown(loan.borrowedAt, loan.dueAt, now);
  const tone = TONES[c.tone];
  const units = [
    { value: c.days, label: czPlural(c.days, 'den', 'dny', 'dní') },
    { value: c.hours, label: 'hod' },
    { value: c.minutes, label: 'min' },
    { value: c.seconds, label: 's' },
  ];
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div role="timer" aria-label={`Vrátit ${countdownLabel(c)}`} className="flex items-stretch gap-1.5">
          {units.map((u, i) => (
            <div
              key={i}
              className={`flex flex-col items-center justify-center min-w-[2.9rem] rounded-xl border px-1.5 py-1.5 ${tone.tile}`}
            >
              <span className={`text-lg font-bold tabular-nums leading-none ${tone.text}`}>
                {i === 0 ? u.value : String(u.value).padStart(2, '0')}
              </span>
              <span className="text-[9px] uppercase tracking-wider text-slate-400 mt-1">{u.label}</span>
            </div>
          ))}
        </div>
        <div className="text-right">
          <p className={`text-[10px] font-semibold uppercase tracking-wider ${tone.text}`}>
            {c.overdue ? 'Po lhůtě od' : 'Vrátit do'}
          </p>
          <p className="text-xs text-slate-200 font-medium">{formatDate(loan.dueAt)}</p>
          <p className="text-[10px] text-slate-500">{formatTime(loan.dueAt)}</p>
        </div>
      </div>
      <div
        className="h-1.5 rounded-full bg-slate-800 overflow-hidden"
        role="progressbar"
        aria-label="Uplynulá část výpůjční doby"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(c.elapsed * 100)}
      >
        <div className={`h-full rounded-full transition-[width] duration-700 ${tone.bar}`} style={{ width: `${Math.max(3, c.elapsed * 100)}%` }} />
      </div>
    </div>
  );
}

// One-line version for lists: "za 12 dní" in the urgency color.
export function DueChip({ loan, now, prefix = 'vrátit' }: { loan: Pick<LoanInfo, 'borrowedAt' | 'dueAt'>; now: Date; prefix?: string }) {
  const c = countdown(loan.borrowedAt, loan.dueAt, now);
  return (
    <span
      title={`Vrátit do ${formatDate(loan.dueAt)} ${formatTime(loan.dueAt)}`}
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-medium tabular-nums ${TONES[c.tone].soft}`}
    >
      {c.overdue ? countdownLabel(c) : `${prefix} ${countdownLabel(c)}`}
    </span>
  );
}
