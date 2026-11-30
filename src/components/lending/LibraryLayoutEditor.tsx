'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, LibraryBig, Plus, Trash2 } from 'lucide-react';
import { LibraryMap } from '@/components/LibraryMap';
import { SectionCard, Spinner } from '@/components/lending/ui';
import { bookcaseCounts } from '@/components/lending/BookLocationModal';
import { addBookcase, addShelf, removeBookcase, removeShelf, renameBookcase, renameShelf, type Bookcase } from '@/lib/locations';
import { czPlural, findShelfIn, type LibraryDetail, type LibraryLayout } from '@/lib/lending';
import type { LibraryMapData } from '@/lib/libraryMap';

interface LibraryLayoutEditorProps {
  library: LibraryDetail;
  onSave: (layout: LibraryLayout) => Promise<boolean>;
}

const SAVE_DELAY_MS = 700;

// A name that is saved when the field is left (or Enter is pressed).
function NameField({ value, onCommit, label, className = '' }: { value: string; onCommit: (name: string) => void; label: string; className?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    if (text.trim() && text.trim() !== value) onCommit(text);
    else setText(value);
  };
  return (
    <input
      aria-label={label}
      value={text}
      maxLength={60}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
      className={`min-w-0 bg-transparent border border-transparent hover:border-slate-700 focus:border-indigo-500/80 rounded-lg px-2 py-1 text-slate-100 focus:outline-none ${className}`}
    />
  );
}

// The librarian's bookcases (regály), their shelves (police) and the floor
// plan with the way from the door. Readers see all of it next to each book.
// Edits apply at once and are stored a moment later.
export function LibraryLayoutEditor({ library, onSave }: LibraryLayoutEditorProps) {
  const [layout, setLayout] = useState<LibraryLayout>(library.layout);
  const [status, setStatus] = useState<'saved' | 'pending' | 'saving'>('saved');
  const [selected, setSelected] = useState<string | null>(null);
  const loadedFor = useRef(library.id);
  const onSaveRef = useRef(onSave);
  useEffect(() => {
    onSaveRef.current = onSave;
  });

  // Another library opened: start from its layout. (Reloads of the same one
  // don't overwrite edits still waiting to be stored.)
  useEffect(() => {
    if (loadedFor.current === library.id) return;
    loadedFor.current = library.id;
    setLayout(library.layout);
    setStatus('saved');
  }, [library.id, library.layout]);

  useEffect(() => {
    if (status !== 'pending') return;
    const timer = setTimeout(async () => {
      setStatus('saving');
      const ok = await onSaveRef.current(layout);
      setStatus((s) => (s === 'saving' ? (ok ? 'saved' : 'pending') : s));
    }, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [layout, status]);

  // Always from the latest state: the map editor may add a bookcase and place
  // it in one go.
  const update = (fn: (prev: LibraryLayout) => LibraryLayout) => {
    setLayout(fn);
    setStatus('pending');
  };
  const updateBookcases = (fn: (cases: Bookcase[]) => Bookcase[]) => update((prev) => ({ ...prev, bookcases: fn(prev.bookcases) }));
  const newBookcase = (): string => {
    const created = addBookcase(layout.bookcases, '').at(-1)!;
    updateBookcases((cases) => (cases.some((c) => c.id === created.id) ? cases : [...cases, created]));
    return created.id;
  };

  const counts = useMemo(() => bookcaseCounts({ ...library, layout }), [library, layout]);
  const shelfCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const b of library.books) if (b.shelfId && findShelfIn(layout, b.shelfId)) m.set(b.shelfId, (m.get(b.shelfId) ?? 0) + 1);
    return m;
  }, [library.books, layout]);

  const deleteBookcase = (c: Bookcase) => {
    const n = counts.get(c.id) ?? 0;
    if (n && !window.confirm(`V regálu „${c.name}“ ${czPlural(n, 'stojí', 'stojí', 'stojí')} ${n} ${czPlural(n, 'titul', 'tituly', 'titulů')}. Smazat ho? Knihy pak budou bez umístění.`)) return;
    updateBookcases((cases) => removeBookcase(cases, c.id));
  };
  const deleteShelf = (shelfId: string, name: string) => {
    const n = shelfCounts.get(shelfId) ?? 0;
    if (n && !window.confirm(`Na polici „${name}“ ${czPlural(n, 'je', 'jsou', 'je')} ${n} ${czPlural(n, 'titul', 'tituly', 'titulů')}. Smazat ji?`)) return;
    updateBookcases((cases) => removeShelf(cases, shelfId));
  };

  return (
    <div className="flex flex-col gap-4">
      <SectionCard className="p-4 flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <LibraryBig size={18} className="text-amber-300" />
          <h3 className="flex-1 text-sm font-semibold text-slate-50">Regály a police</h3>
          <span className="inline-flex items-center gap-1 text-[11px] text-slate-500" aria-live="polite">
            {status === 'saved' ? (
              <>
                <Check size={12} /> Uloženo
              </>
            ) : (
              <>
                <Spinner size={11} /> Ukládám…
              </>
            )}
          </span>
        </div>
        <p className="text-xs text-slate-400">
          Čtenáři u každé knihy uvidí regál a polici, a když nakreslíš mapu, i cestu ke knize od vchodu. Knihy na police rozdělíš v katalogu.
        </p>

        {layout.bookcases.length === 0 ? (
          <p className="text-xs text-slate-500 text-center py-4">Zatím tu není žádný regál.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {layout.bookcases.map((c) => (
              <li key={c.id} className="rounded-2xl border border-slate-800 bg-slate-950/50 p-3 flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <NameField value={c.name} label="Název regálu" onCommit={(name) => updateBookcases((cases) => renameBookcase(cases, c.id, name))} className="flex-1 text-sm font-semibold" />
                  <span className="shrink-0 text-[11px] text-slate-500 tabular-nums">
                    {counts.get(c.id) ?? 0} {czPlural(counts.get(c.id) ?? 0, 'titul', 'tituly', 'titulů')}
                  </span>
                  <button
                    aria-label={`Smazat regál ${c.name}`}
                    onClick={() => deleteBookcase(c)}
                    className="shrink-0 p-1.5 rounded-lg text-slate-500 hover:text-red-300 hover:bg-red-950/40"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {c.shelves.map((sh) => (
                    <span key={sh.id} className="inline-flex items-center rounded-xl border border-slate-800 bg-slate-900 pl-1 pr-0.5 text-xs">
                      <NameField value={sh.name} label={`Název police v ${c.name}`} onCommit={(name) => updateBookcases((cases) => renameShelf(cases, sh.id, name))} className="w-24 text-xs" />
                      <span className="text-[10px] tabular-nums text-slate-500 pr-1">{shelfCounts.get(sh.id) ?? 0}</span>
                      <button aria-label={`Smazat polici ${sh.name}`} onClick={() => deleteShelf(sh.id, sh.name)} className="p-1 text-slate-500 hover:text-red-300">
                        <Trash2 size={11} />
                      </button>
                    </span>
                  ))}
                  <button
                    onClick={() => updateBookcases((cases) => addShelf(cases, c.id, ''))}
                    className="inline-flex items-center gap-1 rounded-xl border border-dashed border-slate-700 px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:border-slate-500 hover:text-slate-50"
                  >
                    <Plus size={12} /> Police
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        <button
          onClick={newBookcase}
          className="self-start inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
        >
          <Plus size={14} /> Přidat regál
        </button>
      </SectionCard>

      {layout.bookcases.length > 0 && (
        <LibraryMap
          bookcases={layout.bookcases}
          map={layout.map}
          onMapChange={(map: LibraryMapData) => update((prev) => ({ ...prev, map }))}
          counts={counts}
          shelfCounts={shelfCounts}
          selectedId={selected}
          onSelect={setSelected}
          onAddBookcase={newBookcase}
          onRenameBookcase={(id, name) => updateBookcases((cases) => renameBookcase(cases, id, name))}
          onDeleteBookcase={(id) => {
            const c = layout.bookcases.find((x) => x.id === id);
            if (c) deleteBookcase(c);
          }}
          onAddShelf={(id) => updateBookcases((cases) => addShelf(cases, id, ''))}
        />
      )}
    </div>
  );
}
