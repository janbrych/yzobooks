'use client';

import React, { useState } from 'react';
import { Landmark, RotateCw, CheckCircle2, Library, History, TriangleAlert } from 'lucide-react';
import { BookCover } from '@/components/BookImages';
import { LoanCountdown } from '@/components/lending/LoanCountdown';
import { Spinner, TONES, useAction } from '@/components/lending/ui';
import { useNow } from '@/lib/useNow';
import {
  countdown,
  countdownLabel,
  czPlural,
  daysWord,
  formatShortDate,
  renewBlocker,
  type LoanInfo,
} from '@/lib/lending';
import type { LendingBackend } from '@/lib/lendingClient';

interface LoansViewProps {
  lending: LendingBackend;
  loans: LoanInfo[];
  loaded: boolean;
  onChanged: () => Promise<void> | void;
  onFindLibraries: () => void;
}

export function LoansView({ lending, loans, loaded, onChanged, onFindLibraries }: LoansViewProps) {
  const now = useNow(1000);
  const { busy, run } = useAction();
  const [showHistory, setShowHistory] = useState(false);
  const active = loans.filter((l) => !l.returnedAt);
  const history = loans.filter((l) => l.returnedAt);
  const overdue = active.filter((l) => countdown(l.borrowedAt, l.dueAt, now).overdue);
  const next = active[0];

  if (!loaded) {
    return (
      <div aria-label="Načítám výpůjčky" className="flex flex-col gap-3">
        {Array.from({ length: 2 }).map((_, i) => (
          <div key={i} className="h-44 rounded-3xl skeleton animate-shimmer" />
        ))}
      </div>
    );
  }

  if (!active.length && !history.length) {
    return (
      <div className="flex flex-col items-center justify-center py-14 text-center gap-4 bg-slate-900/30 border border-dashed border-slate-700/70 rounded-3xl p-8 animate-rise">
        <div className="p-4 bg-indigo-600/10 border border-indigo-500/20 rounded-2xl text-indigo-300">
          <Library size={32} />
        </div>
        <h3 className="font-semibold text-slate-200">Zatím nemáš nic půjčeného</h3>
        <p className="text-xs text-slate-400 max-w-xs">
          Najdi svou školní nebo městskou knihovnu, staň se členem a půjčuj si knihy. Tady pak uvidíš, kolik času zbývá do vrácení.
        </p>
        <button
          onClick={onFindLibraries}
          className="mt-1 flex items-center gap-2 py-2.5 px-5 bg-indigo-600 hover:bg-indigo-500 text-white font-medium text-sm rounded-xl shadow-lg shadow-indigo-500/25 transition-all active:scale-95"
        >
          <Landmark size={16} /> Najít knihovnu
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Summary: how many books are out and which one is due first */}
      {active.length > 0 && (
        <div
          className={`flex items-center gap-3 rounded-2xl border px-4 py-3 animate-rise ${
            overdue.length ? TONES.overdue.soft : 'bg-slate-900/70 border-slate-800/80 text-slate-300'
          }`}
        >
          {overdue.length ? <TriangleAlert size={18} className="shrink-0" /> : <Library size={18} className="shrink-0 text-indigo-300" />}
          <p className="text-xs leading-relaxed">
            {overdue.length ? (
              <>
                <strong className="font-semibold">
                  {overdue.length} {czPlural(overdue.length, 'kniha je', 'knihy jsou', 'knih je')} po lhůtě.
                </strong>{' '}
                Vrať {overdue.length === 1 ? 'ji' : 'je'} co nejdřív, dokud to neuděláš, další si nepůjčíš.
              </>
            ) : (
              <>
                Máš půjčené{' '}
                <strong className="font-semibold text-slate-50">
                  {active.length} {czPlural(active.length, 'knihu', 'knihy', 'knih')}
                </strong>
                {next && (
                  <>
                    {' '}
                    · nejdřív vracíš <span className="text-slate-50">„{next.title}“</span>{' '}
                    {countdownLabel(countdown(next.borrowedAt, next.dueAt, now))}
                  </>
                )}
              </>
            )}
          </p>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {active.map((loan, i) => (
          <ActiveLoanCard
            key={loan.id}
            loan={loan}
            index={i}
            now={now}
            busy={busy}
            onRenew={() =>
              run(`renew:${loan.id}`, async () => {
                await lending.renew(loan.id);
                await onChanged();
              }, `Prodlouženo o ${loan.loanDays} ${daysWord(loan.loanDays)}`)
            }
            onReturn={() =>
              run(`return:${loan.id}`, async () => {
                await lending.returnLoan(loan.id);
                await onChanged();
              }, `„${loan.title}“ vráceno`)
            }
          />
        ))}
      </div>

      {history.length > 0 && (
        <div className="flex flex-col gap-2">
          <button
            onClick={() => setShowHistory((v) => !v)}
            aria-expanded={showHistory}
            className="self-start inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-slate-200"
          >
            <History size={14} /> Vrácené knihy ({history.length})
          </button>
          {showHistory && (
            <ul className="flex flex-col divide-y divide-slate-800/80 rounded-2xl border border-slate-800/80 bg-slate-900/40 animate-rise">
              {history.map((loan) => (
                <li key={loan.id} className="flex items-center gap-3 px-3 py-2.5">
                  <BookCover src={loan.coverUrl} title={loan.title} author={loan.author} compact className="w-8 aspect-[2/3] rounded-md shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium text-slate-200 truncate">{loan.title}</p>
                    <p className="text-[11px] text-slate-500 truncate">{loan.libraryName}</p>
                  </div>
                  {loan.fine > 0 && !loan.finePaid ? (
                    <span className="shrink-0 rounded-lg bg-red-500/15 border border-red-500/30 px-2 py-0.5 text-[11px] font-medium text-red-200" title="Zaplať v knihovně">
                      Pokuta {loan.fine} Kč
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300/80 shrink-0">
                      <CheckCircle2 size={12} /> {formatShortDate(loan.returnedAt!)}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

interface ActiveLoanCardProps {
  loan: LoanInfo;
  index: number;
  now: Date;
  busy: string | null;
  onRenew: () => void;
  onReturn: () => void;
}

function ActiveLoanCard({ loan, index, now, busy, onRenew, onReturn }: ActiveLoanCardProps) {
  const [confirmReturn, setConfirmReturn] = useState(false);
  const c = countdown(loan.borrowedAt, loan.dueAt, now);
  const renewProblem = renewBlocker(loan, { maxRenewals: loan.maxRenewals }, now);
  const renewsLeft = Math.max(0, loan.maxRenewals - loan.renewals);
  return (
    <article
      className={`relative flex flex-col gap-4 rounded-3xl border p-4 bg-slate-900/80 animate-card-in ${
        c.tone === 'overdue' ? 'border-red-500/40' : c.tone === 'urgent' ? 'border-orange-500/35' : 'border-slate-800/80'
      }`}
      style={{ animationDelay: `${Math.min(index, 8) * 60}ms` }}
    >
      <div className="flex gap-3.5">
        <BookCover
          src={loan.coverUrl}
          title={loan.title}
          author={loan.author}
          compact
          className="w-16 aspect-[2/3] rounded-xl shrink-0 shadow-lg shadow-black/40 ring-1 ring-white/5"
        />
        <div className="min-w-0 flex-1 flex flex-col gap-1">
          <h3 className="font-semibold text-sm text-slate-50 leading-snug line-clamp-2">{loan.title}</h3>
          {loan.author && <p className="text-xs text-slate-400 truncate">{loan.author}</p>}
          <p className="inline-flex items-center gap-1 text-[11px] text-slate-500 truncate">
            <Landmark size={11} className="shrink-0" /> <span className="truncate">{loan.libraryName}</span>
          </p>
          <p className={`text-[11px] font-medium ${TONES[c.tone].text}`}>{TONES[c.tone].label}</p>
          {loan.fine > 0 ? (
            <p className="text-[11px] font-semibold text-red-300">Pokuta zatím {loan.fine} Kč a každý den roste o {loan.lateFeePerDay} Kč</p>
          ) : loan.lateFeePerDay > 0 && c.tone !== 'calm' ? (
            <p className="text-[11px] text-slate-500">Po lhůtě pokuta {loan.lateFeePerDay} Kč za den</p>
          ) : null}
        </div>
      </div>

      <LoanCountdown loan={loan} now={now} />

      {confirmReturn ? (
        <div className="flex items-center gap-2 rounded-2xl bg-slate-950/60 border border-slate-800 p-2 pl-3 animate-rise">
          <p className="flex-1 text-xs text-slate-300">Je kniha zpátky v knihovně?</p>
          <button
            onClick={() => setConfirmReturn(false)}
            className="px-3 py-2 rounded-xl text-xs font-medium text-slate-400 hover:text-slate-50 hover:bg-slate-800"
          >
            Ne
          </button>
          <button
            onClick={onReturn}
            disabled={busy === `return:${loan.id}`}
            className="px-3 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            {busy === `return:${loan.id}` ? <Spinner size={12} /> : <CheckCircle2 size={14} />} Ano, vráceno
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <button
            onClick={onRenew}
            disabled={Boolean(renewProblem) || busy === `renew:${loan.id}`}
            title={renewProblem ?? `Prodloužit o ${loan.loanDays} ${daysWord(loan.loanDays)}`}
            className="flex-1 py-2.5 px-3 rounded-xl bg-indigo-600/90 hover:bg-indigo-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:bg-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed"
          >
            {busy === `renew:${loan.id}` ? <Spinner size={12} /> : <RotateCw size={14} />}
            {renewProblem && loan.maxRenewals > 0 && renewsLeft === 0
              ? 'Už nejde prodloužit'
              : renewProblem && c.overdue
                ? 'Po lhůtě nejde prodloužit'
                : loan.maxRenewals <= 0
                  ? 'Neprodlužuje se'
                  : `Prodloužit o ${loan.loanDays} ${daysWord(loan.loanDays)}`}
          </button>
          <button
            onClick={() => setConfirmReturn(true)}
            className="py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
          >
            <CheckCircle2 size={14} /> Vráceno
          </button>
        </div>
      )}
      {loan.maxRenewals > 0 && !confirmReturn && (
        <p className="-mt-2 text-[10px] text-slate-500">
          {renewsLeft ? `Prodloužit můžeš ještě ${renewsLeft}×` : `Prodlouženo ${loan.renewals}×, víc už nejde`} · půjčeno{' '}
          {formatShortDate(loan.borrowedAt)}
        </p>
      )}
      {loan.maxRenewals <= 0 && !confirmReturn && (
        <p className="-mt-2 text-[10px] text-slate-500">Půjčeno {formatShortDate(loan.borrowedAt)}</p>
      )}
    </article>
  );
}

