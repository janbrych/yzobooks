'use client';

import React, { useCallback, useDeferredValue, useEffect, useState } from 'react';
import { Landmark, MapPin, Plus, Search, X, Crown, Clock, CheckCircle2, Info, ChevronRight, LogIn } from 'lucide-react';
import { LibraryDetailView } from '@/components/lending/LibraryDetailView';
import { LibraryFormModal } from '@/components/lending/LibraryFormModal';
import type { ShelfBook } from '@/components/lending/CatalogBookModal';
import { RuleChips, useAction } from '@/components/lending/ui';
import { czPlural, membershipState, type LibraryInput, type LibrarySummary } from '@/lib/lending';
import type { LendingBackend } from '@/lib/lendingClient';

interface LibrariesViewProps {
  lending: LendingBackend;
  // A server is there to sign in to (not the static GitHub Pages build).
  serverAvailable: boolean;
  shelfBooks: ShelfBook[];
  onLogin: () => void;
  onLoansChanged: () => Promise<void> | void;
  // Lets the page open a library directly (e.g. from a loan card).
  openLibraryId?: string | null;
  onOpenLibrary?: (id: string | null) => void;
}

export function LibrariesView({
  lending,
  serverAvailable,
  shelfBooks,
  onLogin,
  onLoansChanged,
  openLibraryId = null,
  onOpenLibrary,
}: LibrariesViewProps) {
  const [libraries, setLibraries] = useState<LibrarySummary[] | null>(null);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query.trim());
  const [selectedId, setSelectedId] = useState<string | null>(openLibraryId);
  const [founding, setFounding] = useState(false);
  const { run } = useAction();

  useEffect(() => setSelectedId(openLibraryId), [openLibraryId]);

  const select = (id: string | null) => {
    setSelectedId(id);
    onOpenLibrary?.(id);
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const load = useCallback(async () => {
    try {
      setLibraries(await lending.listLibraries(deferredQuery));
    } catch {
      setLibraries([]);
    }
  }, [lending, deferredQuery]);

  useEffect(() => {
    if (!selectedId) load();
  }, [load, selectedId]);

  const found = async (input: LibraryInput) => {
    let created: LibrarySummary | null = null;
    const ok = await run('found', async () => {
      created = await lending.createLibrary(input);
    }, `Založeno: „${input.name}“. Teď do ní přidej knihy.`);
    if (ok && created) select((created as LibrarySummary).id);
    return ok;
  };

  if (selectedId) {
    return (
      <LibraryDetailView
        lending={lending}
        libraryId={selectedId}
        shelfBooks={shelfBooks}
        onBack={() => select(null)}
        onLoansChanged={onLoansChanged}
        onDeleted={() => select(null)}
      />
    );
  }

  const mine = libraries?.filter((l) => l.isOwner || l.membership) ?? [];
  const others = libraries?.filter((l) => !l.isOwner && !l.membership) ?? [];

  return (
    <div className="flex flex-col gap-4">
      {lending.mode === 'local' && (
        <div className="flex items-start gap-3 rounded-2xl border border-sky-500/20 bg-sky-500/[0.06] px-4 py-3 animate-rise">
          <Info size={16} className="text-sky-300 shrink-0 mt-0.5" />
          <p className="flex-1 text-xs text-sky-100/80 leading-relaxed">
            {serverAvailable
              ? 'Teď vidíš jen ukázkové knihovny v tomhle zařízení. Přihlas se a najdeš skutečné knihovny ostatních, nebo založíš svou pro celou školu.'
              : 'Tahle verze běží jen v prohlížeči, takže výpůjčky jsou ukázka uložená v tomhle zařízení. Sdílené knihovny fungují na verzi se serverem.'}
          </p>
          {serverAvailable && (
            <button
              onClick={onLogin}
              className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold"
            >
              <LogIn size={13} /> Přihlásit
            </button>
          )}
        </div>
      )}

      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Najít knihovnu: název, město, škola…"
            className="w-full bg-slate-900/80 border border-slate-800 rounded-2xl pl-10 pr-9 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500/80 focus:ring-4 focus:ring-indigo-500/10 transition-all [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              aria-label="Vymazat hledání"
              onClick={() => setQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-200 rounded-full"
            >
              <X size={14} />
            </button>
          )}
        </div>
        <button
          onClick={() => setFounding(true)}
          className="shrink-0 inline-flex items-center gap-1.5 px-4 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-lg shadow-indigo-500/20 active:scale-95 transition-all"
        >
          <Plus size={16} /> <span className="hidden sm:inline">Založit knihovnu</span>
          <span className="sm:hidden">Založit</span>
        </button>
      </div>

      {libraries === null ? (
        <div className="grid gap-3 md:grid-cols-2" aria-label="Načítám knihovny">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-36 rounded-3xl skeleton animate-shimmer" />
          ))}
        </div>
      ) : libraries.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-14 text-center gap-3 bg-slate-900/30 border border-dashed border-slate-700/70 rounded-3xl p-8 animate-rise">
          <Landmark size={30} className="text-slate-600" />
          <h3 className="font-semibold text-slate-300 text-sm">
            {deferredQuery ? `Žádná knihovna pro „${deferredQuery}“` : 'Zatím tu není žádná knihovna'}
          </h3>
          <p className="text-xs text-slate-500 max-w-xs">
            Je to vaše školní knihovna? Založ ji, nastav lhůty a přidej knihy. Čtenáři ji pak najdou tady.
          </p>
          <button onClick={() => setFounding(true)} className="text-xs font-medium text-indigo-300 hover:text-indigo-200">
            Založit knihovnu
          </button>
        </div>
      ) : (
        <>
          {mine.length > 0 && (
            <LibraryGroup title="Moje knihovny" libraries={mine} onSelect={select} />
          )}
          {others.length > 0 && (
            <LibraryGroup title={mine.length ? 'Další knihovny' : 'Knihovny'} libraries={others} onSelect={select} offset={mine.length} />
          )}
        </>
      )}

      <LibraryFormModal open={founding} onClose={() => setFounding(false)} onSave={found} />
    </div>
  );
}

function LibraryGroup({
  title,
  libraries,
  onSelect,
  offset = 0,
}: {
  title: string;
  libraries: LibrarySummary[];
  onSelect: (id: string) => void;
  offset?: number;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 px-1">{title}</h3>
      <div className="grid gap-3 md:grid-cols-2">
        {libraries.map((lib, i) => (
          <LibraryCard key={lib.id} library={lib} index={i + offset} onSelect={() => onSelect(lib.id)} />
        ))}
      </div>
    </section>
  );
}

function StatusBadge({ library }: { library: LibrarySummary }) {
  if (library.isOwner) {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-fuchsia-500/15 border border-fuchsia-500/30 text-[10px] font-semibold text-fuchsia-200">
        <Crown size={10} /> Knihovník
      </span>
    );
  }
  const state = membershipState(library.membership);
  if (state === 'active') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-semibold text-emerald-200">
        <CheckCircle2 size={10} /> Člen
      </span>
    );
  }
  if (state === 'pending') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-[10px] font-semibold text-amber-200">
        <Clock size={10} /> Čeká na potvrzení
      </span>
    );
  }
  if (state === 'expired') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-500/15 border border-red-500/30 text-[10px] font-semibold text-red-200">
        Členství vypršelo
      </span>
    );
  }
  return null;
}

function LibraryCard({ library, index, onSelect }: { library: LibrarySummary; index: number; onSelect: () => void }) {
  return (
    <button
      onClick={onSelect}
      className="group text-left flex flex-col gap-3 rounded-3xl border border-slate-800/80 bg-slate-900/80 p-4 hover:border-slate-600 hover:-translate-y-0.5 hover:shadow-xl hover:shadow-indigo-500/10 transition-all duration-300 animate-card-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
      style={{ animationDelay: `${Math.min(index, 10) * 50}ms` }}
    >
      <div className="flex items-start gap-3">
        <div className="p-2 bg-indigo-500/10 border border-indigo-500/20 rounded-xl text-indigo-300 shrink-0">
          <Landmark size={18} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h4 className="font-semibold text-sm text-slate-50 leading-snug group-hover:text-indigo-200 transition-colors">{library.name}</h4>
            <StatusBadge library={library} />
          </div>
          {(library.city || library.address) && (
            <p className="inline-flex items-center gap-1 text-[11px] text-slate-500 mt-0.5">
              <MapPin size={11} /> {[library.city, library.address].filter(Boolean).join(' · ')}
            </p>
          )}
        </div>
        <ChevronRight size={16} className="text-slate-600 group-hover:text-slate-300 group-hover:translate-x-0.5 transition-all shrink-0 mt-1" />
      </div>
      <RuleChips rules={library} />
      <p className="text-[11px] text-slate-500">
        {library.bookCount} {czPlural(library.bookCount, 'titul', 'tituly', 'titulů')} · {library.memberCount}{' '}
        {czPlural(library.memberCount, 'člen', 'členové', 'členů')} · {library.isOwner ? 'spravuješ ty' : `knihovník ${library.ownerName}`}
        {library.isDemo ? ' · ukázka' : ''}
      </p>
    </button>
  );
}
