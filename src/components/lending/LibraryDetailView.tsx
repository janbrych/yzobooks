'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  BookPlus,
  CheckCircle2,
  Clock,
  Landmark,
  MapPin,
  Minus,
  Plus,
  RotateCw,
  Search,
  Settings2,
  Trash2,
  UserCheck,
  UserX,
  Users,
  BookCopy,
  LogIn,
  ScanBarcode,
  Wallet,
} from 'lucide-react';
import { BookCover } from '@/components/BookImages';
import { DueChip } from '@/components/lending/LoanCountdown';
import { LibraryFormModal } from '@/components/lending/LibraryFormModal';
import { CatalogBookModal, type ShelfBook } from '@/components/lending/CatalogBookModal';
import { ScanBookCodeModal } from '@/components/lending/ScanBookCodeModal';
import { BookLocationModal } from '@/components/lending/BookLocationModal';
import { LibraryLayoutEditor } from '@/components/lending/LibraryLayoutEditor';
import { ShelfSelect } from '@/components/ShelfSelect';
import { RuleChips, SectionCard, Spinner, useAction } from '@/components/lending/ui';
import { useNow } from '@/lib/useNow';
import {
  bookLocation,
  countdown,
  czPlural,
  daysWord,
  formatDate,
  formatFee,
  formatShortDate,
  matchesQuery,
  membershipState,
  needsApproval,
  renewalState,
  type CatalogBook,
  type LibraryDetail,
  type LibraryInput,
  type LibraryLayout,
} from '@/lib/lending';
import type { LendingBackend } from '@/lib/lendingClient';
import { toast } from '@/lib/toast';

type Tab = 'catalog' | 'shelves' | 'loans' | 'members';

interface LibraryDetailViewProps {
  lending: LendingBackend;
  libraryId: string;
  shelfBooks: ShelfBook[];
  onBack: () => void;
  onLoansChanged: () => Promise<void> | void;
  onDeleted: () => void;
}

export function LibraryDetailView({ lending, libraryId, shelfBooks, onBack, onLoansChanged, onDeleted }: LibraryDetailViewProps) {
  const [library, setLibrary] = useState<LibraryDetail | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('catalog');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(false);
  const [addingBook, setAddingBook] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The book being borrowed (scanning its code) and the one being looked for.
  const [scanBook, setScanBook] = useState<CatalogBook | null>(null);
  const [locateBook, setLocateBook] = useState<CatalogBook | null>(null);
  const { busy, run } = useAction();
  const now = useNow(30_000);

  const load = useCallback(async () => {
    try {
      setLibrary(await lending.getLibrary(libraryId));
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Knihovnu se nepodařilo načíst.');
    }
  }, [lending, libraryId]);

  useEffect(() => {
    load();
  }, [load]);

  // While the librarian hasn't decided yet, check back now and then so the
  // reader sees the approval without reloading.
  const pending = library?.membership?.status === 'PENDING';
  useEffect(() => {
    if (!pending) return;
    const id = setInterval(async () => {
      const fresh = await lending.getLibrary(libraryId).catch(() => null);
      if (!fresh) return;
      setLibrary(fresh);
      if (fresh.membership?.status === 'ACTIVE') toast(`Členství potvrzené: ${fresh.name}. Můžeš si půjčovat.`, { tone: 'success' });
    }, 3000);
    return () => clearInterval(id);
  }, [pending, lending, libraryId]);

  // The place counts too: "regál a" lists what stands in Regál A.
  const books = useMemo(
    () => (library ? library.books.filter((b) => matchesQuery([b.title, b.author, b.isbn, bookLocation(library.layout, b.shelfId)], query)) : []),
    [library, query]
  );

  if (error && !library) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center">
        <p className="text-sm text-slate-300">{error}</p>
        <button onClick={onBack} className="text-xs font-medium text-indigo-300 hover:text-indigo-200">
          Zpět na knihovny
        </button>
      </div>
    );
  }

  if (!library) {
    return (
      <div className="flex flex-col gap-3" aria-label="Načítám knihovnu">
        <div className="h-40 rounded-3xl skeleton animate-shimmer" />
        <div className="h-64 rounded-3xl skeleton animate-shimmer" />
      </div>
    );
  }

  const state = membershipState(library.membership, now);
  const formValues: LibraryInput = {
    name: library.name,
    city: library.city,
    address: library.address,
    description: library.description,
    loanDays: library.loanDays,
    maxRenewals: library.maxRenewals,
    maxLoans: library.maxLoans,
    membershipFee: library.membershipFee,
    membershipMonths: library.membershipMonths,
    requiresApproval: library.requiresApproval,
    lateFeePerDay: library.lateFeePerDay,
    lateFeeCap: library.lateFeeCap,
  };
  const pendingMembers = library.members?.filter((m) => m.status === 'PENDING').length ?? 0;
  const renewalRequests = library.members?.filter((m) => m.renewalRequested).length ?? 0;

  const act = async (key: string, action: () => Promise<unknown>, success?: string, loansChanged = false) => {
    const ok = await run(key, action, success);
    await load();
    if (ok && loansChanged) await onLoansChanged();
    return ok;
  };

  const saveRules = async (input: LibraryInput) => act('rules', () => lending.updateLibrary(library.id, input), 'Pravidla uložena');

  // Borrowing starts with finding the book on its shelf and scanning its code.
  const startBorrow = (book: CatalogBook) => {
    if (!book.isbn) {
      toast('Tahle kniha nemá v katalogu čárový kód, půjčí ti ji knihovník.', { tone: 'warning' });
      return;
    }
    setLocateBook(null);
    setScanBook(book);
  };

  const borrowScanned = async (book: CatalogBook, code: string) => {
    let dueAt: string | null = null;
    const ok = await act(
      `borrow:${book.id}`,
      async () => {
        dueAt = (await lending.borrow(library.id, book.id, code)).dueAt;
      },
      undefined,
      true
    );
    if (ok && dueAt) {
      toast(`Půjčeno: ${book.title} · vrať do ${formatDate(dueAt)}`, { tone: 'success' });
      setTimeout(() => setScanBook(null), 900);
    }
    return ok;
  };

  const saveLayout = (layout: LibraryLayout) => act('layout', () => lending.setLayout(library.id, layout));

  return (
    <div className="flex flex-col gap-4 animate-rise">
      <button onClick={onBack} className="self-start inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-slate-50">
        <ArrowLeft size={14} /> Všechny knihovny
      </button>

      {/* Header: who runs it, where, and the lending rules */}
      <SectionCard className="p-5 flex flex-col gap-4 relative overflow-hidden">
        <div aria-hidden className="pointer-events-none absolute -top-16 -right-16 w-48 h-48 rounded-full bg-indigo-500/10 blur-3xl" />
        <div className="flex items-start gap-3">
          <div className="p-2.5 bg-gradient-to-br from-indigo-500/25 to-fuchsia-500/15 border border-indigo-500/30 rounded-2xl text-indigo-300 shrink-0">
            <Landmark size={22} />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-bold text-slate-50 leading-tight">{library.name}</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Knihovník: <span className="text-slate-300">{library.isOwner ? 'ty' : library.ownerName}</span>
              {library.isDemo && <span className="ml-2 px-1.5 py-0.5 rounded-md bg-slate-800 text-[10px] text-slate-400">ukázka</span>}
            </p>
            {(library.city || library.address) && (
              <p className="inline-flex items-center gap-1 text-xs text-slate-500 mt-1">
                <MapPin size={12} /> {[library.city, library.address].filter(Boolean).join(' · ')}
              </p>
            )}
          </div>
          {library.isOwner && (
            <button
              onClick={() => setEditing(true)}
              className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200"
            >
              <Settings2 size={14} /> Pravidla
            </button>
          )}
        </div>
        {library.description && <p className="text-xs text-slate-300 leading-relaxed">{library.description}</p>}
        <RuleChips rules={library} />
      </SectionCard>

      {/* Membership: the reader's status and the one thing to do next */}
      <MembershipPanel
        library={library}
        state={state}
        busy={busy}
        onJoin={() =>
          act(
            'join',
            () => lending.join(library.id),
            library.isOwner || !needsApproval(library) ? `Jsi členem: ${library.name}` : 'Žádost odeslána knihovníkovi'
          )
        }
        onLeave={() => act('leave', () => lending.leave(library.id), state === 'pending' ? 'Žádost zrušena' : 'Členství zrušeno')}
        onRenew={() =>
          act('renew', () => lending.requestRenewal(library.id), needsApproval(library) ? 'Žádost o prodloužení odeslána' : 'Členství prodlouženo')
        }
      />

      {library.isOwner && (
        <div role="tablist" aria-label="Správa knihovny" className="grid grid-cols-4 gap-1 p-1 rounded-2xl bg-slate-900/80 border border-slate-800">
          {(
            [
              ['catalog', 'Katalog', library.books.length, false],
              ['shelves', 'Regály', library.layout.bookcases.length, false],
              ['loans', 'Výpůjčky', library.loans?.length ?? 0, false],
              ['members', 'Členové', library.members?.length ?? 0, pendingMembers + renewalRequests > 0],
            ] as const
          ).map(([id, label, count, alert]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`relative py-2 rounded-xl text-xs font-medium transition-all inline-flex items-center justify-center gap-1.5 ${
                tab === id ? 'bg-indigo-600 text-white shadow-md' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {label}
              <span className={`tabular-nums text-[10px] px-1.5 rounded-full ${tab === id ? 'bg-white/20' : 'bg-slate-800 text-slate-500'}`}>{count}</span>
              {alert && <span aria-label="Čekají žádosti" className="absolute top-1.5 right-2 size-2 rounded-full bg-amber-400 animate-pulse" />}
            </button>
          ))}
        </div>
      )}

      {(!library.isOwner || tab === 'catalog') && (
        <SectionCard className="p-4 flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Hledat v katalogu (${library.books.length} ${czPlural(library.books.length, 'titul', 'tituly', 'titulů')})…`}
                className="w-full bg-slate-950/60 border border-slate-800 rounded-xl pl-9 pr-3 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500/80"
              />
            </div>
            {library.isOwner && (
              <button
                onClick={() => setAddingBook(true)}
                className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
              >
                <BookPlus size={15} /> Přidat
              </button>
            )}
          </div>

          {library.books.length === 0 ? (
            <p className="text-xs text-slate-500 text-center py-8">
              {library.isOwner ? 'Katalog je prázdný. Přidej knihy ručně nebo ze své police.' : 'Knihovna zatím nemá v aplikaci žádné knihy.'}
            </p>
          ) : books.length === 0 ? (
            <p className="text-xs text-slate-500 text-center py-6">Nic takového v katalogu není.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-slate-800/70">
              {books.map((book) => (
                <CatalogRow
                  key={book.id}
                  book={book}
                  library={library}
                  canBorrow={state === 'active'}
                  busy={busy}
                  onBorrow={() => startBorrow(book)}
                  onLocate={() => setLocateBook(book)}
                  onSetShelf={(shelfId) => act(`shelf:${book.id}`, () => lending.setBookShelf(library.id, book.id, shelfId))}
                  onSetCopies={(copies) => act(`copies:${book.id}`, () => lending.setCopies(library.id, book.id, copies))}
                  onRemove={() => act(`remove:${book.id}`, () => lending.removeBook(library.id, book.id), `Odebráno: ${book.title}`)}
                />
              ))}
            </ul>
          )}
        </SectionCard>
      )}

      {library.isOwner && tab === 'shelves' && <LibraryLayoutEditor library={library} onSave={saveLayout} />}

      {library.isOwner && tab === 'loans' && (
        <SectionCard className="p-4 flex flex-col gap-2">
          {library.loans?.length ? (
            <ul className="flex flex-col divide-y divide-slate-800/70">
              {library.loans.map((loan) => (
                <li key={loan.id} className="flex items-center gap-3 py-3">
                  <BookCover src={loan.coverUrl} title={loan.title} author={loan.author} compact className="w-9 aspect-[2/3] rounded-md shrink-0" />
                  <div className="min-w-0 flex-1 flex flex-col gap-1">
                    <p className="text-sm text-slate-100 truncate">{loan.title}</p>
                    <p className="text-[11px] text-slate-400 truncate">
                      {loan.borrowerName} · od {formatShortDate(loan.borrowedAt)}
                      {loan.renewals > 0 ? ` · prodlouženo ${loan.renewals}×` : ''}
                    </p>
                    <DueChip loan={loan} now={now} />
                    {loan.fine > 0 && <p className="text-[11px] text-red-300">Pokuta zatím {loan.fine} Kč</p>}
                  </div>
                  <div className="flex flex-col sm:flex-row gap-1.5 shrink-0">
                    <button
                      onClick={() => act(`renew:${loan.id}`, () => lending.renew(loan.id), 'Výpůjčka prodloužena', true)}
                      disabled={busy === `renew:${loan.id}` || loan.renewals >= loan.maxRenewals || countdown(loan.borrowedAt, loan.dueAt, now).overdue}
                      title="Prodloužit o jednu výpůjční dobu"
                      className="inline-flex items-center justify-center gap-1 px-2.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-[11px] font-medium text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <RotateCw size={13} /> Prodloužit
                    </button>
                    <button
                      onClick={() => act(`return:${loan.id}`, () => lending.returnLoan(loan.id), `Vráceno: ${loan.title}`, true)}
                      disabled={busy === `return:${loan.id}`}
                      className="inline-flex items-center justify-center gap-1 px-2.5 py-2 rounded-xl bg-emerald-600/90 hover:bg-emerald-500 text-[11px] font-semibold text-white disabled:opacity-60"
                    >
                      {busy === `return:${loan.id}` ? <Spinner size={12} /> : <CheckCircle2 size={13} />} Vráceno
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-slate-500 text-center py-8">Nikdo nemá nic půjčeného.</p>
          )}
        </SectionCard>
      )}

      {library.isOwner && tab === 'members' && (
        <SectionCard className="p-4 flex flex-col gap-2">
          {library.membershipFee > 0 && (pendingMembers > 0 || renewalRequests > 0) && (
            <p className="text-[11px] text-amber-200/90 bg-amber-500/10 border border-amber-500/25 rounded-xl px-3 py-2">
              Potvrď členství nebo prodloužení, až ti čtenář zaplatí {formatFee(library)}.
            </p>
          )}
          {library.members?.length ? (
            <ul className="flex flex-col divide-y divide-slate-800/70">
              {library.members.map((m) => {
                const expired = m.status === 'ACTIVE' && m.validUntil !== null && new Date(m.validUntil) <= now;
                return (
                  <li key={m.id} className="flex items-center gap-3 py-3">
                    <span
                      className={`size-9 shrink-0 rounded-full flex items-center justify-center text-xs font-semibold ${
                        m.status === 'PENDING' ? 'bg-amber-500/15 text-amber-300' : 'bg-indigo-500/15 text-indigo-300'
                      }`}
                    >
                      {m.userName.slice(0, 1).toUpperCase()}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm text-slate-100 truncate">{m.userName}</p>
                      <p className={`text-[11px] ${m.status === 'PENDING' ? 'text-amber-300' : expired ? 'text-red-300' : 'text-slate-500'}`}>
                        {m.status === 'PENDING'
                          ? 'Čeká na potvrzení'
                          : expired
                            ? `Členství vypršelo ${formatShortDate(m.validUntil!)}`
                            : m.validUntil
                              ? `Člen do ${formatShortDate(m.validUntil)}`
                              : 'Člen bez omezení'}
                        {m.activeLoans > 0 && ` · půjčeno ${m.activeLoans}`}
                      </p>
                      {m.renewalRequested && <p className="text-[11px] text-amber-300">Žádá o prodloužení členství</p>}
                      {m.unpaidFines > 0 && <p className="text-[11px] text-red-300">Dluží na pokutách {m.unpaidFines} Kč</p>}
                    </div>
                    <div className="flex flex-wrap justify-end gap-1.5 shrink-0">
                      {m.unpaidFines > 0 && (
                        <button
                          onClick={() => act(`fines:${m.id}`, () => lending.settleFines(library.id, m.id), `Pokuta od ${m.userName} zaplacena`)}
                          disabled={busy === `fines:${m.id}`}
                          title="Čtenář zaplatil pokuty za knihy, které už vrátil"
                          className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-[11px] font-semibold text-slate-200 disabled:opacity-60"
                        >
                          <Wallet size={13} /> Zaplatil
                        </button>
                      )}
                      {(m.status === 'PENDING' || (library.membershipMonths > 0 && library.membershipFee > 0) || expired || m.renewalRequested) && (
                        <button
                          onClick={() =>
                            act(`approve:${m.id}`, () => lending.approveMember(library.id, m.id), m.status === 'PENDING' ? `${m.userName} je člen` : 'Členství prodlouženo')
                          }
                          disabled={busy === `approve:${m.id}`}
                          title={
                            m.status === 'PENDING'
                              ? 'Potvrdit členství'
                              : `Čtenář zaplatil další období: prodloužit o ${library.membershipMonths} měs.`
                          }
                          className={`inline-flex items-center gap-1 px-2.5 py-2 rounded-xl text-[11px] font-semibold disabled:opacity-60 ${
                            m.status === 'PENDING' || expired || m.renewalRequested
                              ? 'bg-emerald-600/90 hover:bg-emerald-500 text-white'
                              : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                          }`}
                        >
                          <UserCheck size={13} />{' '}
                          {m.status === 'PENDING' ? 'Potvrdit' : library.membershipMonths > 0 ? `+${library.membershipMonths} měs.` : 'Obnovit'}
                        </button>
                      )}
                      <button
                        onClick={() =>
                          act(`removeMember:${m.id}`, () => lending.removeMember(library.id, m.id), m.status === 'PENDING' ? 'Žádost zamítnuta' : 'Člen odebrán')
                        }
                        disabled={busy === `removeMember:${m.id}`}
                        title={m.status === 'PENDING' ? 'Zamítnout' : 'Odebrat z knihovny'}
                        aria-label={m.status === 'PENDING' ? 'Zamítnout' : 'Odebrat z knihovny'}
                        className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-slate-800 hover:bg-red-950/60 hover:text-red-300 text-[11px] font-medium text-slate-300"
                      >
                        <UserX size={13} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="flex flex-col items-center gap-2 py-8 text-center">
              <Users size={22} className="text-slate-600" />
              <p className="text-xs text-slate-500 max-w-xs">
                Zatím žádní členové. Řekni čtenářům, ať v YzoBooks najdou „{library.name}“ a požádají o členství.
              </p>
            </div>
          )}
        </SectionCard>
      )}

      {library.isOwner && (
        <div className="flex justify-center pt-2">
          {confirmDelete ? (
            <div className="flex items-center gap-2 rounded-2xl bg-red-950/30 border border-red-900/50 p-2 pl-3 animate-rise">
              <p className="text-xs text-red-200">Smazat knihovnu i s katalogem a výpůjčkami?</p>
              <button onClick={() => setConfirmDelete(false)} className="px-3 py-1.5 rounded-xl text-xs text-slate-300 hover:bg-slate-800">
                Ne
              </button>
              <button
                onClick={async () => {
                  const ok = await run('delete', () => lending.deleteLibrary(library.id), 'Knihovna smazána');
                  if (ok) {
                    await onLoansChanged();
                    onDeleted();
                  }
                }}
                className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-red-600 hover:bg-red-500 text-white"
              >
                Smazat
              </button>
            </div>
          ) : (
            <button
              onClick={() => setConfirmDelete(true)}
              className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 hover:text-red-300"
            >
              <Trash2 size={12} /> Smazat knihovnu
            </button>
          )}
        </div>
      )}

      <LibraryFormModal open={editing} onClose={() => setEditing(false)} onSave={saveRules} initial={formValues} />
      <CatalogBookModal
        open={addingBook}
        onClose={() => setAddingBook(false)}
        shelfBooks={shelfBooks}
        bookcases={library.layout.bookcases}
        onAdd={(book) => act('addBook', () => lending.addBook(library.id, book), `Přidáno do katalogu: ${book.title}`)}
      />

      <BookLocationModal
        open={locateBook !== null}
        book={locateBook}
        library={library}
        onClose={() => setLocateBook(null)}
        onBorrow={
          locateBook && state === 'active' && locateBook.available > 0 && !locateBook.myLoanId ? () => startBorrow(locateBook) : undefined
        }
      />

      <ScanBookCodeModal
        open={scanBook !== null}
        book={scanBook}
        location={scanBook ? bookLocation(library.layout, scanBook.shelfId) : null}
        onShowMap={
          scanBook && library.layout.map && bookLocation(library.layout, scanBook.shelfId)
            ? () => {
                setLocateBook(scanBook);
                setScanBook(null);
              }
            : undefined
        }
        onClose={() => setScanBook(null)}
        onCode={(code) => (scanBook ? borrowScanned(scanBook, code) : Promise.resolve(false))}
      />
    </div>
  );
}

function MembershipPanel({
  library,
  state,
  busy,
  onJoin,
  onLeave,
  onRenew,
}: {
  library: LibraryDetail;
  state: ReturnType<typeof membershipState>;
  busy: string | null;
  onJoin: () => void;
  onLeave: () => void;
  onRenew: () => void;
}) {
  const approval = !library.isOwner && needsApproval(library);
  const joinButton = (label: string) => (
    <button
      onClick={onJoin}
      disabled={busy === 'join'}
      className="shrink-0 inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-lg shadow-indigo-500/20 disabled:opacity-60"
    >
      {busy === 'join' ? <Spinner size={12} /> : <LogIn size={14} />} {label}
    </button>
  );

  if (state === 'active') {
    const m = library.membership!;
    const renewal = renewalState(m);
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-emerald-500/25 bg-emerald-500/[0.07] px-4 py-3">
        <CheckCircle2 size={20} className="text-emerald-400 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-emerald-200">
            Jsi členem{m.validUntil ? ` do ${formatShortDate(m.validUntil)}` : ''}
          </p>
          <p className="text-[11px] text-emerald-300/70">
            Půjčeno {library.myActiveLoans} z {library.maxLoans} · každá kniha na {library.loanDays} {daysWord(library.loanDays)}
          </p>
          {renewal === 'requested' && (
            <p className="text-[11px] text-amber-200">
              Žádáš o prodloužení{library.membershipFee > 0 ? `: zaplať ${formatFee(library)} v knihovně` : ''}, knihovník ho pak potvrdí.
            </p>
          )}
        </div>
        {renewal === 'open' && !library.isOwner && (
          <button
            onClick={onRenew}
            disabled={busy === 'renew'}
            className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600/90 hover:bg-emerald-500 text-white text-[11px] font-semibold disabled:opacity-60"
          >
            {busy === 'renew' ? <Spinner size={12} /> : <RotateCw size={13} />}
            {needsApproval(library) ? 'Požádat o prodloužení' : 'Prodloužit'}
          </button>
        )}
        <button
          onClick={onLeave}
          disabled={busy === 'leave'}
          className="shrink-0 text-[11px] text-slate-500 hover:text-red-300 disabled:opacity-60"
        >
          Zrušit členství
        </button>
      </div>
    );
  }

  if (state === 'pending') {
    return (
      <div className="flex items-center gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/[0.07] px-4 py-3">
        <Clock size={20} className="text-amber-300 shrink-0 animate-pulse" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-amber-100">Žádost čeká na knihovníka</p>
          <p className="text-[11px] text-amber-200/70">
            {library.membershipFee > 0
              ? `Zaplať ${formatFee(library)} v knihovně, knihovník pak členství potvrdí.`
              : 'Jakmile ji potvrdí, můžeš si půjčovat.'}
          </p>
        </div>
        <button onClick={onLeave} disabled={busy === 'leave'} className="shrink-0 text-[11px] text-slate-400 hover:text-slate-50 disabled:opacity-60">
          Zrušit
        </button>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-3 rounded-2xl border border-indigo-500/25 bg-indigo-500/[0.07] px-4 py-3">
      <BookCopy size={20} className="text-indigo-300 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-slate-100">
          {state === 'expired'
            ? `Členství vypršelo ${formatShortDate(library.membership!.validUntil!)}`
            : library.isOwner
              ? 'Chceš si odsud půjčovat i ty?'
              : 'Chceš si odsud půjčovat?'}
        </p>
        <p className="text-[11px] text-slate-400">
          {library.isOwner
            ? 'Jako knihovník budeš členem hned.'
            : library.membershipFee > 0
              ? `Členství stojí ${formatFee(library)}. Platí se v knihovně, ne v aplikaci.`
              : approval
                ? 'Členství je zdarma, knihovník jen potvrdí žádost.'
                : 'Členství je zdarma a platí hned.'}
        </p>
      </div>
      {joinButton(state === 'expired' ? 'Prodloužit' : approval ? 'Požádat o členství' : 'Stát se členem')}
    </div>
  );
}

function CatalogRow({
  book,
  library,
  canBorrow,
  busy,
  onBorrow,
  onLocate,
  onSetShelf,
  onSetCopies,
  onRemove,
}: {
  book: CatalogBook;
  library: LibraryDetail;
  canBorrow: boolean;
  busy: string | null;
  onBorrow: () => void;
  onLocate: () => void;
  onSetShelf: (shelfId: string | null) => void;
  onSetCopies: (copies: number) => void;
  onRemove: () => void;
}) {
  const atLimit = library.myActiveLoans >= library.maxLoans;
  const onLoan = book.copies - book.available;
  const location = bookLocation(library.layout, book.shelfId);
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
      <BookCover src={book.coverUrl} title={book.title} author={book.author} compact className="w-10 aspect-[2/3] rounded-md shrink-0 ring-1 ring-white/5" />
      <div className="min-w-0 flex-1 flex flex-col gap-0.5">
        <p className="text-sm text-slate-100 leading-snug line-clamp-2">{book.title}</p>
        <p className="text-[11px] text-slate-500 truncate">{book.author || 'Neznámý autor'}</p>
        <p className={`text-[11px] ${book.available ? 'text-emerald-300/90' : 'text-slate-400'}`}>
          {book.available
            ? `Volné: ${book.available} z ${book.copies}`
            : book.nextFreeAt
              ? `Vše půjčené · první se vrací ${formatShortDate(book.nextFreeAt)}`
              : 'Vše půjčené'}
        </p>
        {location && !library.isOwner && (
          <button
            onClick={onLocate}
            className="self-start inline-flex items-center gap-1 rounded-lg bg-amber-500/10 border border-amber-500/25 px-1.5 py-0.5 text-[11px] font-medium text-amber-200 hover:bg-amber-500/20"
          >
            <MapPin size={11} /> {location}
          </button>
        )}
      </div>

      {library.isOwner && (
        <div className="flex items-center gap-1 shrink-0">
          <div className="flex items-center rounded-xl border border-slate-800 bg-slate-950/60" aria-label={`Výtisků: ${book.copies}`}>
            <button
              aria-label="Ubrat výtisk"
              disabled={book.copies <= Math.max(1, onLoan) || busy === `copies:${book.id}`}
              onClick={() => onSetCopies(book.copies - 1)}
              className="p-1.5 text-slate-400 hover:text-slate-50 disabled:opacity-30"
            >
              <Minus size={13} />
            </button>
            <span className="w-7 text-center text-xs tabular-nums text-slate-200">{book.copies}</span>
            <button
              aria-label="Přidat výtisk"
              disabled={busy === `copies:${book.id}`}
              onClick={() => onSetCopies(book.copies + 1)}
              className="p-1.5 text-slate-400 hover:text-slate-50 disabled:opacity-30"
            >
              <Plus size={13} />
            </button>
          </div>
          <button
            aria-label={`Odebrat ${book.title} z katalogu`}
            title={onLoan ? 'Půjčenou knihu nejde odebrat' : 'Odebrat z katalogu'}
            disabled={onLoan > 0 || busy === `remove:${book.id}`}
            onClick={onRemove}
            className="p-2 rounded-xl text-slate-500 hover:text-red-300 hover:bg-red-950/40 disabled:opacity-30 disabled:hover:bg-transparent"
          >
            <Trash2 size={14} />
          </button>
        </div>
      )}

      {!library.isOwner || canBorrow ? (
        book.myLoanId ? (
          <span className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-[11px] font-medium text-indigo-200">
            <CheckCircle2 size={12} /> Máš půjčeno
          </span>
        ) : (
          <button
            onClick={onBorrow}
            disabled={!canBorrow || !book.available || atLimit || busy === `borrow:${book.id}`}
            title={
              !canBorrow
                ? 'Nejdřív se staň členem'
                : !book.available
                  ? 'Všechny výtisky jsou půjčené'
                  : atLimit
                    ? `Máš půjčeno maximum (${library.maxLoans})`
                    : `Najdi knihu a naskenuj její kód · půjčíš ji na ${library.loanDays} ${daysWord(library.loanDays)}`
            }
            className="shrink-0 inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold transition-colors disabled:bg-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed"
          >
            {busy === `borrow:${book.id}` ? <Spinner size={12} /> : <ScanBarcode size={12} />} Půjčit
          </button>
        )
      ) : null}

      {library.isOwner && (
        <div className="basis-full pl-[52px]">
          {library.layout.bookcases.some((c) => c.shelves.length > 0) ? (
            <ShelfSelect
              locations={library.layout.bookcases}
              value={book.shelfId}
              onChange={onSetShelf}
              label={`Kde stojí ${book.title}`}
              className="!py-1.5 !text-xs"
            />
          ) : (
            <p className="text-[11px] text-slate-500">Kde kniha stojí, nastavíš, až přidáš regály a police.</p>
          )}
          {!book.isbn && <p className="mt-1 text-[11px] text-amber-300/80">Bez čárového kódu si ji čtenáři sami nepůjčí.</p>}
        </div>
      )}
    </li>
  );
}
