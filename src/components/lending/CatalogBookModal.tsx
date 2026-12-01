'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, BookPlus, Search, Minus, Plus, Check } from 'lucide-react';
import { Modal } from '@/components/Modal';
import { BookCover } from '@/components/BookImages';
import { Spinner } from '@/components/lending/ui';
import { ShelfSelect } from '@/components/ShelfSelect';
import { matchesQuery, type CatalogBookInput } from '@/lib/lending';
import type { Bookcase } from '@/lib/locations';

export interface ShelfBook {
  id: string;
  title: string;
  author?: string | null;
  isbn?: string | null;
  coverUrl?: string | null;
}

interface CatalogBookModalProps {
  open: boolean;
  onClose: () => void;
  // Resolves true when the book was added; the form then clears for the next one.
  onAdd: (book: CatalogBookInput) => Promise<boolean>;
  shelfBooks: ShelfBook[];
  // The library's bookcases: added books can go straight onto a shelf.
  bookcases?: Bookcase[];
}

const inputClass =
  'w-full bg-slate-950/70 border border-slate-800 rounded-xl px-3 py-2.5 text-sm text-slate-100 placeholder-slate-600 focus:outline-none focus:border-indigo-500/80 focus:ring-4 focus:ring-indigo-500/10 transition-all';

const EMPTY = { title: '', author: '', isbn: '', coverUrl: '', copies: 1 };

// Librarian adds a title to the catalogue: typed in, or picked from their own
// scanned shelf (so the camera scanner doubles as the cataloguing tool).
export function CatalogBookModal({ open, onClose, onAdd, shelfBooks, bookcases = [] }: CatalogBookModalProps) {
  const [tab, setTab] = useState<'shelf' | 'manual'>(shelfBooks.length ? 'shelf' : 'manual');
  const [form, setForm] = useState(EMPTY);
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [added, setAdded] = useState<string[]>([]);
  // Cataloguing goes shelf by shelf: the chosen shelf stays for the next book.
  const [shelfId, setShelfId] = useState<string | null>(null);

  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      setForm(EMPTY);
      setQuery('');
      setAdded([]);
      setShelfId(null);
      setTab(shelfBooks.length ? 'shelf' : 'manual');
    }
    wasOpen.current = open;
  }, [open, shelfBooks.length]);

  const filtered = useMemo(
    () => shelfBooks.filter((b) => matchesQuery([b.title, b.author, b.isbn], query)).slice(0, 60),
    [shelfBooks, query]
  );

  const submit = async (book: CatalogBookInput, key: string) => {
    setSaving(true);
    const ok = await onAdd({ ...book, shelfId });
    setSaving(false);
    if (ok) {
      setAdded((list) => [...list, key]);
      setForm(EMPTY);
    }
  };

  return (
    <Modal open={open} onClose={onClose} label="Přidat knihu do katalogu">
      <div className="flex flex-col gap-4 p-5 pt-2 sm:pt-5">
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-indigo-600/15 border border-indigo-500/25 rounded-xl text-indigo-300">
            <BookPlus size={20} />
          </div>
          <div className="flex-1">
            <h2 className="text-lg font-bold text-slate-50 leading-tight">Přidat do katalogu</h2>
            <p className="text-xs text-slate-400">Stejný titul jen přidá další výtisk.</p>
          </div>
          <button aria-label="Zavřít" onClick={onClose} className="p-2 text-slate-400 hover:text-slate-50 rounded-full hover:bg-slate-800">
            <X size={18} />
          </button>
        </div>

        {bookcases.some((c) => c.shelves.length > 0) && (
          <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-400">
            Umístit na
            <ShelfSelect locations={bookcases} value={shelfId} onChange={setShelfId} label="Kam přidané knihy patří" />
          </label>
        )}

        <div role="tablist" className="grid grid-cols-2 gap-1 p-1 rounded-2xl bg-slate-950/70 border border-slate-800">
          {(
            [
              ['shelf', `Z mé police (${shelfBooks.length})`],
              ['manual', 'Napsat ručně'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`py-2 rounded-xl text-xs font-medium transition-all ${
                tab === id ? 'bg-indigo-600 text-white shadow-md' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'shelf' ? (
          shelfBooks.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-8">
              Na polici zatím nic nemáš. Naskenuj knihy fotoaparátem v „Moje police“, nebo je napiš ručně.
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              <div className="relative">
                <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Hledat na polici…"
                  className={`${inputClass} pl-9`}
                />
              </div>
              <ul className="flex flex-col gap-1 max-h-[45dvh] overflow-y-auto overscroll-contain -mx-1 px-1">
                {filtered.map((b) => {
                  const done = added.includes(b.id);
                  return (
                    <li key={b.id}>
                      <button
                        disabled={saving}
                        onClick={() =>
                          submit({ title: b.title, author: b.author ?? null, isbn: b.isbn ?? null, coverUrl: b.coverUrl ?? null, copies: 1 }, b.id)
                        }
                        className="w-full flex items-center gap-3 rounded-xl p-2 text-left hover:bg-slate-800/70 transition-colors disabled:opacity-60"
                      >
                        <BookCover src={b.coverUrl} title={b.title} author={b.author} compact className="w-9 aspect-[2/3] rounded-md shrink-0" />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm text-slate-100 truncate">{b.title}</span>
                          <span className="block text-[11px] text-slate-500 truncate">{b.author || 'Neznámý autor'}</span>
                        </span>
                        <span
                          className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium ${
                            done ? 'bg-emerald-600/20 text-emerald-300' : 'bg-slate-800 text-slate-300'
                          }`}
                        >
                          {done ? <Check size={12} /> : <Plus size={12} />} {done ? 'Přidáno' : 'Přidat'}
                        </span>
                      </button>
                    </li>
                  );
                })}
                {filtered.length === 0 && <li className="text-xs text-slate-500 text-center py-6">Nic takového na polici nemáš.</li>}
              </ul>
            </div>
          )
        ) : (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!form.title.trim()) return;
              submit(
                { title: form.title, author: form.author || null, isbn: form.isbn || null, coverUrl: form.coverUrl || null, copies: form.copies },
                `manual:${form.title}`
              );
            }}
          >
            <input
              autoFocus
              value={form.title}
              onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
              placeholder="Název *"
              maxLength={200}
              className={inputClass}
            />
            <input
              value={form.author}
              onChange={(e) => setForm((f) => ({ ...f, author: e.target.value }))}
              placeholder="Autor"
              maxLength={160}
              className={inputClass}
            />
            <div className="flex gap-3">
              <input
                value={form.isbn}
                onChange={(e) => setForm((f) => ({ ...f, isbn: e.target.value }))}
                placeholder="ISBN (nepovinné)"
                inputMode="numeric"
                maxLength={20}
                className={`${inputClass} flex-1 font-mono text-xs`}
              />
              <div className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-950/70 px-1" aria-label="Počet výtisků">
                <button
                  type="button"
                  aria-label="Méně výtisků"
                  onClick={() => setForm((f) => ({ ...f, copies: Math.max(1, f.copies - 1) }))}
                  className="p-2 text-slate-400 hover:text-slate-50"
                >
                  <Minus size={14} />
                </button>
                <span className="w-12 text-center text-sm tabular-nums text-slate-100">{form.copies} ks</span>
                <button
                  type="button"
                  aria-label="Více výtisků"
                  onClick={() => setForm((f) => ({ ...f, copies: Math.min(999, f.copies + 1) }))}
                  className="p-2 text-slate-400 hover:text-slate-50"
                >
                  <Plus size={14} />
                </button>
              </div>
            </div>
            <button
              type="submit"
              disabled={saving || !form.title.trim()}
              className="py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
            >
              {saving ? <Spinner /> : <BookPlus size={16} />} Přidat do katalogu
            </button>
            {added.length > 0 && (
              <p className="text-center text-xs text-emerald-300 animate-rise">
                Přidáno {added.length}× · můžeš pokračovat další knihou
              </p>
            )}
          </form>
        )}
      </div>
    </Modal>
  );
}
