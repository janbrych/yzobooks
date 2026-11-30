'use client';

import React, { useMemo } from 'react';
import { MapPin, ScanBarcode, X } from 'lucide-react';
import { Modal } from '@/components/Modal';
import { LibraryMap } from '@/components/LibraryMap';
import { BookCover } from '@/components/BookImages';
import { findShelfIn, type CatalogBook, type LibraryDetail } from '@/lib/lending';

interface BookLocationModalProps {
  open: boolean;
  book: CatalogBook | null;
  library: LibraryDetail;
  onClose: () => void;
  // Shown when the reader may borrow it: on to scanning its code.
  onBorrow?: () => void;
}

// Titles per bookcase, for the map's labels.
export function bookcaseCounts(library: LibraryDetail): Map<string, number> {
  const counts = new Map<string, number>();
  for (const book of library.books) {
    const loc = findShelfIn(library.layout, book.shelfId);
    if (loc) counts.set(loc.bookcase.id, (counts.get(loc.bookcase.id) ?? 0) + 1);
  }
  return counts;
}

// Where a book stands, so a reader finds it without asking the librarian: the
// bookcase and shelf, and on the library's floor plan the way from the door.
export function BookLocationModal({ open, book, library, onClose, onBorrow }: BookLocationModalProps) {
  const loc = book ? findShelfIn(library.layout, book.shelfId) : null;
  const counts = useMemo(() => bookcaseCounts(library), [library]);
  return (
    <Modal open={open} onClose={onClose} label="Kde knihu najdu" className="sm:max-w-2xl">
      {book && (
        <div className="flex flex-col gap-4 p-5 pt-2 sm:pt-5">
          <div className="flex items-start gap-3">
            <BookCover src={book.coverUrl} title={book.title} author={book.author} compact className="w-11 aspect-[2/3] rounded-md shrink-0 ring-1 ring-white/5" />
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-bold text-slate-50 leading-tight line-clamp-2">{book.title}</h2>
              <p className="text-xs text-slate-400 truncate">{book.author || 'Neznámý autor'}</p>
            </div>
            <button aria-label="Zavřít" onClick={onClose} className="p-2 text-slate-400 hover:text-slate-50 rounded-full hover:bg-slate-800">
              <X size={18} />
            </button>
          </div>

          {loc ? (
            <div className="flex items-center gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3">
              <MapPin size={20} className="shrink-0 text-amber-300" />
              <div className="min-w-0">
                <p className="text-[11px] uppercase tracking-wide text-amber-300/80">Stojí v</p>
                <p className="text-sm font-semibold text-amber-100">
                  {loc.bookcase.name} <span className="text-amber-300">→</span> {loc.shelf.name}
                </p>
              </div>
            </div>
          ) : (
            <p className="rounded-2xl border border-slate-800 bg-slate-900/70 px-4 py-3 text-xs text-slate-400">
              Knihovník zatím nezapsal, kde tahle kniha stojí. Zeptej se ho, nebo ji hledej podle autora.
            </p>
          )}

          {loc && library.layout.map && (
            <LibraryMap
              bookcases={library.layout.bookcases}
              map={library.layout.map}
              readOnly
              counts={counts}
              selectedId={loc.bookcase.id}
              shelfName={loc.shelf.name}
              bookTitle={book.title}
              onSelect={() => undefined}
            />
          )}

          {onBorrow && (
            <button
              onClick={onBorrow}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white hover:bg-indigo-500"
            >
              <ScanBarcode size={16} /> Mám ji v ruce, půjčit
            </button>
          )}
        </div>
      )}
    </Modal>
  );
}
