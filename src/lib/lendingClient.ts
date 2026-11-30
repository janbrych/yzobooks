// What the lending UI talks to. With a signed-in account it is the server API
// (shared libraries everyone can find); without one — GitHub Pages, offline,
// or signed out — it is the on-device store with a few demo libraries.

import {
  LendingError,
  type CatalogBookInput,
  type LibraryDetail,
  type LibraryInput,
  type LibraryLayout,
  type LibrarySummary,
  type LoanInfo,
  type MembershipInfo,
} from '@/lib/lending';
import { LocalLending } from '@/lib/lendingLocal';

export interface LendingBackend {
  readonly mode: 'server' | 'local';
  listLibraries(query: string): Promise<LibrarySummary[]>;
  getLibrary(id: string): Promise<LibraryDetail>;
  createLibrary(input: LibraryInput): Promise<LibrarySummary>;
  updateLibrary(id: string, input: Partial<LibraryInput>): Promise<void>;
  deleteLibrary(id: string): Promise<void>;
  join(libraryId: string): Promise<MembershipInfo>;
  leave(libraryId: string): Promise<void>;
  // Confirms a pending member, or extends an active membership by one period.
  approveMember(libraryId: string, membershipId: string): Promise<void>;
  removeMember(libraryId: string, membershipId: string): Promise<void>;
  addBook(libraryId: string, book: CatalogBookInput): Promise<void>;
  setCopies(libraryId: string, bookId: string, copies: number): Promise<void>;
  removeBook(libraryId: string, bookId: string): Promise<void>;
  // Librarian: the bookcases, shelves and floor plan, and where a title stands.
  setLayout(libraryId: string, layout: LibraryLayout): Promise<void>;
  setBookShelf(libraryId: string, bookId: string, shelfId: string | null): Promise<void>;
  // `code`: the barcode the reader scanned on the book (lending.ts borrowCodeProblem).
  borrow(libraryId: string, bookId: string, code: string): Promise<LoanInfo>;
  myLoans(): Promise<LoanInfo[]>;
  renew(loanId: string): Promise<LoanInfo>;
  returnLoan(loanId: string): Promise<void>;
}

async function call<T>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(url, {
    method: init?.method ?? 'GET',
    headers: init?.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
  }).catch(() => null);
  if (!res) throw new LendingError('Server neodpovídá. Zkontroluj připojení.', 503);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new LendingError(data.error || 'Něco se pokazilo, zkus to znovu.', res.status);
  return data as T;
}

const libraryAction = <T = unknown>(libraryId: string, body: Record<string, unknown>) =>
  call<T>(`/api/libraries/${encodeURIComponent(libraryId)}`, { method: 'POST', body });

export const serverLending: LendingBackend = {
  mode: 'server',
  listLibraries: async (query) =>
    (await call<{ libraries: LibrarySummary[] }>(`/api/libraries?q=${encodeURIComponent(query)}`)).libraries,
  getLibrary: async (id) => (await call<{ library: LibraryDetail }>(`/api/libraries/${encodeURIComponent(id)}`)).library,
  createLibrary: async (input) => (await call<{ library: LibrarySummary }>('/api/libraries', { method: 'POST', body: input })).library,
  updateLibrary: async (id, input) => {
    await call(`/api/libraries/${encodeURIComponent(id)}`, { method: 'PUT', body: input });
  },
  deleteLibrary: async (id) => {
    await call(`/api/libraries/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  join: async (libraryId) => (await libraryAction<{ membership: MembershipInfo }>(libraryId, { action: 'join' })).membership,
  leave: async (libraryId) => {
    await libraryAction(libraryId, { action: 'leave' });
  },
  approveMember: async (libraryId, membershipId) => {
    await libraryAction(libraryId, { action: 'approve', membershipId });
  },
  removeMember: async (libraryId, membershipId) => {
    await libraryAction(libraryId, { action: 'removeMember', membershipId });
  },
  addBook: async (libraryId, book) => {
    await libraryAction(libraryId, { action: 'addBook', book });
  },
  setCopies: async (libraryId, bookId, copies) => {
    await libraryAction(libraryId, { action: 'setCopies', bookId, copies });
  },
  removeBook: async (libraryId, bookId) => {
    await libraryAction(libraryId, { action: 'removeBook', bookId });
  },
  setLayout: async (libraryId, layout) => {
    await libraryAction(libraryId, { action: 'setLayout', layout });
  },
  setBookShelf: async (libraryId, bookId, shelfId) => {
    await libraryAction(libraryId, { action: 'setShelf', bookId, shelfId });
  },
  borrow: async (libraryId, bookId, code) => (await libraryAction<{ loan: LoanInfo }>(libraryId, { action: 'borrow', bookId, code })).loan,
  myLoans: async () => (await call<{ loans: LoanInfo[] }>('/api/loans')).loans,
  renew: async (loanId) =>
    (await call<{ loan: LoanInfo }>(`/api/loans/${encodeURIComponent(loanId)}`, { method: 'POST', body: { action: 'renew' } })).loan,
  returnLoan: async (loanId) => {
    await call(`/api/loans/${encodeURIComponent(loanId)}`, { method: 'POST', body: { action: 'return' } });
  },
};

let localLending: LocalLending | null = null;

export function getLendingBackend(signedIn: boolean): LendingBackend {
  if (signedIn) return serverLending;
  localLending ??= new LocalLending();
  return localLending;
}
