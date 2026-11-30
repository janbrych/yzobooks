// On-device lending for GitHub Pages / offline use. Same rules as the server
// (src/lib/lending.ts), kept in localStorage. Comes with two demo libraries so
// the reader side can be tried without an account; libraries you found here
// make you their librarian, but nobody else can see them.

import {
  LendingError,
  availableCopies,
  borrowCodeProblem,
  clampCopies,
  compareLibraries,
  compareMembers,
  findShelfIn,
  isSameTitle,
  borrowBlocker,
  isMembershipActive,
  isOverdue,
  lateFee,
  loanDueDate,
  loanFine,
  matchesQuery,
  membershipExpiry,
  membershipState,
  needsApproval,
  renewBlocker,
  renewalState,
  renewedDueDate,
  sanitizeCatalogBook,
  sanitizeLayout,
  sanitizeLibraryInput,
  sortLoans,
  unpaidFines,
  DAY_MS,
  DEFAULT_RULES,
  EMPTY_LAYOUT,
  type CatalogBook,
  type CatalogBookInput,
  type LibraryDetail,
  type LibraryInput,
  type LibraryLayout,
  type LibrarySummary,
  type LoanInfo,
  type MemberRow,
  type MembershipInfo,
  type MembershipStatus,
  type MyLibrary,
} from '@/lib/lending';
import type { LendingBackend } from '@/lib/lendingClient';

export const LOCAL_USER_ID = 'local-user';
const STORAGE_KEY = 'yzobooks_lending_v1';
const STATE_VERSION = 1;
// Demo libraries "approve" a membership request after this long.
export const DEMO_APPROVAL_MS = 6000;
// Returned loans stay in the history this long.
const HISTORY_MS = 90 * DAY_MS;

interface StoredLibrary extends LibraryInput {
  id: string;
  ownerId: string;
  ownerName: string;
  createdAt: string;
  isDemo?: boolean;
  layout?: LibraryLayout;
}

interface StoredBook {
  id: string;
  libraryId: string;
  title: string;
  author: string | null;
  isbn: string | null;
  coverUrl: string | null;
  copies: number;
  shelfId?: string | null;
  createdAt: string;
}

interface StoredMembership {
  id: string;
  libraryId: string;
  userId: string;
  userName: string;
  status: MembershipStatus;
  validUntil: string | null;
  createdAt: string;
  autoApproveAt?: string | null;
  renewalRequestedAt?: string | null;
}

interface StoredLoan {
  id: string;
  libraryId: string;
  bookId: string;
  userId: string;
  userName: string;
  borrowedAt: string;
  dueAt: string;
  renewals: number;
  returnedAt: string | null;
  fine?: number;
  finePaidAt?: string | null;
}

export interface LocalLendingState {
  version: number;
  libraries: StoredLibrary[];
  books: StoredBook[];
  memberships: StoredMembership[];
  loans: StoredLoan[];
}

export interface LendingStorage {
  load(): LocalLendingState | null;
  save(state: LocalLendingState): void;
}

export const browserStorage: LendingStorage = {
  load() {
    if (typeof window === 'undefined') return null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? (JSON.parse(raw) as LocalLendingState) : null;
    } catch {
      return null;
    }
  },
  save(state) {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (err) {
      console.error('Failed to save lending data:', err);
    }
  },
};

export function memoryStorage(initial: LocalLendingState | null = null): LendingStorage & { state: LocalLendingState | null } {
  return {
    state: initial,
    load() {
      return this.state ? structuredClone(this.state) : null;
    },
    save(state) {
      this.state = structuredClone(state);
    },
  };
}

let idCounter = 0;
const uid = (prefix: string) => `${prefix}_${Date.now().toString(36)}${(idCounter++).toString(36)}${Math.random().toString(36).slice(2, 7)}`;

const DEMO_SCHOOL = 'demo_lib_school';
const DEMO_CITY = 'demo_lib_city';

// The demo books with real ISBNs (scanning a copy of that edition borrows it)
// and where they stand.
const DEMO_CATALOG: [string, string, string, number, string, string][] = [
  [DEMO_SCHOOL, 'Babička', 'Božena Němcová', 3, '9788020721266', 'demo_shelf_a1'],
  [DEMO_SCHOOL, 'Krysař', 'Viktor Dyk', 2, '9788027419470', 'demo_shelf_a1'],
  [DEMO_SCHOOL, 'R.U.R.', 'Karel Čapek', 2, '9788027713684', 'demo_shelf_a2'],
  [DEMO_SCHOOL, 'Válka s mloky', 'Karel Čapek', 1, '9788072872909', 'demo_shelf_a2'],
  [DEMO_SCHOOL, 'Saturnin', 'Zdeněk Jirotka', 2, '9788024654676', 'demo_shelf_a3'],
  [DEMO_SCHOOL, 'Malý princ', 'Antoine de Saint-Exupéry', 2, '9788074514265', 'demo_shelf_b2'],
  [DEMO_SCHOOL, 'Farma zvířat', 'George Orwell', 1, '9788075463692', 'demo_shelf_c1'],
  [DEMO_SCHOOL, 'Bylo nás pět', 'Karel Poláček', 2, '9788000061825', 'demo_shelf_b1'],
  [DEMO_CITY, 'Hobit aneb Cesta tam a zase zpátky', 'J. R. R. Tolkien', 2, '9788025719497', 'demo_shelf_f1'],
  [DEMO_CITY, '1984', 'George Orwell', 1, '9788025713259', 'demo_shelf_l2'],
  [DEMO_CITY, 'Harry Potter a Kámen mudrců', 'J. K. Rowling', 3, '9788000027562', 'demo_shelf_f1'],
  [DEMO_CITY, 'Stopařův průvodce po Galaxii', 'Douglas Adams', 1, '9788025715130', 'demo_shelf_f1'],
  [DEMO_CITY, 'Spalovač mrtvol', 'Ladislav Fuks', 1, '9788020015167', 'demo_shelf_l1'],
];

// The school library has a floor plan with the way to each bookcase; the town
// library only names its bookcases and shelves.
const DEMO_LAYOUTS: Record<string, LibraryLayout> = {
  [DEMO_SCHOOL]: {
    bookcases: [
      { id: 'demo_case_a', name: 'Regál A – povinná četba', shelves: [1, 2, 3].map((n) => ({ id: `demo_shelf_a${n}`, name: `Police ${n}` })) },
      { id: 'demo_case_b', name: 'Regál B – pro mladší', shelves: [1, 2].map((n) => ({ id: `demo_shelf_b${n}`, name: `Police ${n}` })) },
      { id: 'demo_case_c', name: 'Regál C – světová literatura', shelves: [{ id: 'demo_shelf_c1', name: 'Police 1' }] },
    ],
    map: {
      room: { w: 900, h: 600 },
      door: { x: 450, y: 600 },
      spots: {
        demo_case_a: { x: 50, y: 50, w: 400, h: 50 },
        demo_case_b: { x: 550, y: 50, w: 300, h: 50 },
        demo_case_c: { x: 50, y: 250, w: 50, h: 250 },
      },
      items: [
        { id: 'demo_desk', type: 'desk', x: 625, y: 425, w: 200, h: 75, label: 'Pult knihovnice' },
        { id: 'demo_table', type: 'table', x: 350, y: 275, w: 150, h: 75 },
      ],
    },
  },
  [DEMO_CITY]: {
    bookcases: [
      { id: 'demo_case_l', name: 'Beletrie', shelves: [{ id: 'demo_shelf_l1', name: 'Autoři A–K' }, { id: 'demo_shelf_l2', name: 'Autoři L–Ž' }] },
      { id: 'demo_case_f', name: 'Fantasy a sci-fi', shelves: [{ id: 'demo_shelf_f1', name: 'Police 1' }] },
    ],
    map: null,
  },
};

// Two made-up libraries: a free school library that lets anyone join at once,
// and a town library with a fee whose librarian confirms new members.
export function createDemoState(now: Date): LocalLendingState {
  const iso = (offsetDays: number) => new Date(now.getTime() + offsetDays * DAY_MS).toISOString();
  const libraries: StoredLibrary[] = [
    {
      id: DEMO_SCHOOL,
      name: 'Školní knihovna ZŠ Pod Lipami',
      city: 'Ukázka',
      address: '2. patro, vedle sborovny',
      description: 'Půjčujeme o velké přestávce a po vyučování. Knihy z povinné četby jsou žádané, vracej je včas.',
      loanDays: 21,
      maxRenewals: 1,
      maxLoans: 3,
      membershipFee: 0,
      membershipMonths: 10,
      requiresApproval: false,
      lateFeePerDay: 1,
      lateFeeCap: 20,
      ownerId: 'demo_librarian_school',
      ownerName: 'pí uč. Nováková',
      createdAt: iso(-200),
      isDemo: true,
      layout: DEMO_LAYOUTS[DEMO_SCHOOL],
    },
    {
      id: DEMO_CITY,
      name: 'Městská knihovna Horní Lhota',
      city: 'Ukázka',
      address: 'Náměstí 1',
      description: 'Členství zaplatíš u pultu, knihovník ho pak potvrdí v aplikaci.',
      loanDays: 30,
      maxRenewals: 2,
      maxLoans: 5,
      membershipFee: 120,
      membershipMonths: 12,
      requiresApproval: true,
      lateFeePerDay: 3,
      lateFeeCap: 90,
      ownerId: 'demo_librarian_city',
      ownerName: 'Knihovna Horní Lhota',
      createdAt: iso(-400),
      isDemo: true,
      layout: DEMO_LAYOUTS[DEMO_CITY],
    },
  ];
  const books: StoredBook[] = DEMO_CATALOG.map(([libraryId, title, author, copies, isbn, shelfId], i) => ({
    id: `demo_book_${i + 1}`,
    libraryId,
    title,
    author,
    isbn,
    coverUrl: null,
    copies,
    shelfId,
    createdAt: iso(-150),
  }));
  const bookId = (title: string) => books.find((b) => b.title === title)!.id;
  const demoLoan = (title: string, libraryId: string, userName: string, borrowedDaysAgo: number, loanDays: number): StoredLoan => ({
    id: uid('demo_loan'),
    libraryId,
    bookId: bookId(title),
    userId: `demo_reader_${userName}`,
    userName,
    borrowedAt: iso(-borrowedDaysAgo),
    dueAt: iso(loanDays - borrowedDaysAgo),
    renewals: 0,
    returnedAt: null,
  });
  return {
    version: STATE_VERSION,
    libraries,
    books,
    memberships: [],
    // Other readers' loans, so some titles are out and show when they come back.
    loans: [
      demoLoan('Válka s mloky', DEMO_SCHOOL, 'Tereza N.', 12, 21),
      demoLoan('Farma zvířat', DEMO_SCHOOL, 'Ondra K.', 3, 21),
      demoLoan('Krysař', DEMO_SCHOOL, 'Ema P.', 18, 21),
      demoLoan('1984', DEMO_CITY, 'Jan V.', 9, 30),
      demoLoan('Stopařův průvodce po Galaxii', DEMO_CITY, 'Klára D.', 25, 30),
    ],
  };
}

const DEMO_LATE_FEES: Record<string, [number, number]> = { [DEMO_SCHOOL]: [1, 20], [DEMO_CITY]: [3, 90] };

// Demo libraries saved before they had ISBNs, bookcases and late fees get
// them, without touching anything the user did there. Libraries founded
// before late fees existed charge none.
function upgradeDemo(state: LocalLendingState): boolean {
  let changed = false;
  for (const lib of state.libraries) {
    if (lib.lateFeePerDay === undefined) {
      const demo = DEMO_LATE_FEES[lib.id];
      lib.lateFeePerDay = demo?.[0] ?? DEFAULT_RULES.lateFeePerDay;
      lib.lateFeeCap = demo?.[1] ?? DEFAULT_RULES.lateFeeCap;
      changed = true;
    }
    if (lib.isDemo && !lib.layout && DEMO_LAYOUTS[lib.id]) {
      lib.layout = DEMO_LAYOUTS[lib.id];
      changed = true;
    }
  }
  DEMO_CATALOG.forEach(([, , , , isbn, shelfId], i) => {
    const book = state.books.find((b) => b.id === `demo_book_${i + 1}`);
    if (book && !book.isbn && book.shelfId === undefined) {
      book.isbn = isbn;
      book.shelfId = shelfId;
      changed = true;
    }
  });
  return changed;
}

export class LocalLending implements LendingBackend {
  readonly mode = 'local' as const;

  constructor(
    private storage: LendingStorage = browserStorage,
    private now: () => Date = () => new Date(),
    private userId: string = LOCAL_USER_ID,
    private userName: string = 'Já'
  ) {}

  private read(): LocalLendingState {
    let state = this.storage.load();
    if (!state || state.version !== STATE_VERSION) {
      state = createDemoState(this.now());
      this.storage.save(state);
    } else if (upgradeDemo(state)) {
      this.storage.save(state);
    }
    // Demo librarians confirm requests on their own after a moment.
    const now = this.now();
    let changed = false;
    for (const m of state.memberships) {
      if (m.status === 'PENDING' && m.autoApproveAt && new Date(m.autoApproveAt).getTime() <= now.getTime()) {
        const lib = state.libraries.find((l) => l.id === m.libraryId);
        m.status = 'ACTIVE';
        m.validUntil = lib ? membershipExpiry(lib, now)?.toISOString() ?? null : null;
        m.autoApproveAt = null;
        changed = true;
      }
      // Demo librarians also confirm that a renewal was paid.
      const lib = state.libraries.find((l) => l.id === m.libraryId);
      if (lib?.isDemo && m.renewalRequestedAt && new Date(m.renewalRequestedAt).getTime() + DEMO_APPROVAL_MS <= now.getTime()) {
        m.validUntil = membershipExpiry(lib, now, m.validUntil)?.toISOString() ?? null;
        m.renewalRequestedAt = null;
        changed = true;
      }
    }
    // A renamed profile shows under its new name in the libraries it uses.
    for (const row of [...state.memberships, ...state.loans]) {
      if (row.userId === this.userId && row.userName !== this.userName) {
        row.userName = this.userName;
        changed = true;
      }
    }
    if (changed) this.storage.save(state);
    return state;
  }

  private write(state: LocalLendingState) {
    this.storage.save(state);
  }

  private library(state: LocalLendingState, id: string): StoredLibrary {
    const lib = state.libraries.find((l) => l.id === id);
    if (!lib) throw new LendingError('Knihovna nenalezena.', 404);
    return lib;
  }

  private ownedLibrary(state: LocalLendingState, id: string): StoredLibrary {
    const lib = this.library(state, id);
    if (lib.ownerId !== this.userId) throw new LendingError('Tohle může jen knihovník této knihovny.', 403);
    return lib;
  }

  private myMembership(state: LocalLendingState, libraryId: string) {
    return state.memberships.find((m) => m.libraryId === libraryId && m.userId === this.userId) ?? null;
  }

  private activeLoans(state: LocalLendingState, filter: (loan: StoredLoan) => boolean) {
    return state.loans.filter((l) => !l.returnedAt && filter(l));
  }

  private summary(state: LocalLendingState, lib: StoredLibrary): LibrarySummary {
    const m = this.myMembership(state, lib.id);
    const { id, name, city, address, description, loanDays, maxRenewals, maxLoans, membershipFee, membershipMonths, requiresApproval, lateFeePerDay, lateFeeCap } = lib;
    return {
      id,
      name,
      city,
      address,
      description,
      loanDays,
      maxRenewals,
      maxLoans,
      membershipFee,
      membershipMonths,
      requiresApproval,
      lateFeePerDay,
      lateFeeCap,
      ownerName: lib.ownerName,
      isOwner: lib.ownerId === this.userId,
      isDemo: Boolean(lib.isDemo),
      membership: m ? toMembershipInfo(m) : null,
      bookCount: state.books.filter((b) => b.libraryId === lib.id).length,
      memberCount: state.memberships.filter((x) => x.libraryId === lib.id && x.status === 'ACTIVE').length,
    };
  }

  private loanInfo(state: LocalLendingState, loan: StoredLoan, withBorrower = false): LoanInfo {
    const lib = state.libraries.find((l) => l.id === loan.libraryId);
    const book = state.books.find((b) => b.id === loan.bookId);
    return {
      id: loan.id,
      libraryId: loan.libraryId,
      libraryName: lib?.name ?? 'Smazaná knihovna',
      bookId: loan.bookId,
      title: book?.title ?? 'Neznámá kniha',
      author: book?.author ?? null,
      coverUrl: book?.coverUrl ?? null,
      borrowedAt: loan.borrowedAt,
      dueAt: loan.dueAt,
      renewals: loan.renewals,
      maxRenewals: lib?.maxRenewals ?? 0,
      loanDays: lib?.loanDays ?? 0,
      returnedAt: loan.returnedAt,
      ...(withBorrower ? { borrowerName: loan.userName } : {}),
      fine: lib ? loanFine(loan, lib, this.now()) : 0,
      finePaid: Boolean(loan.finePaidAt),
      lateFeePerDay: lib?.lateFeePerDay ?? 0,
    };
  }

  // Late fees a reader owes one library: books back but unpaid, and books still out.
  private owed(state: LocalLendingState, lib: StoredLibrary, userId: string): number {
    return unpaidFines(state.loans.filter((l) => l.libraryId === lib.id && l.userId === userId), lib, this.now());
  }

  async listLibraries(query: string): Promise<LibrarySummary[]> {
    const state = this.read();
    return state.libraries
      .filter((l) => matchesQuery([l.name, l.city, l.address, l.description, l.ownerName], query))
      .map((l) => this.summary(state, l))
      .sort(compareLibraries);
  }

  async getLibrary(id: string): Promise<LibraryDetail> {
    const state = this.read();
    const lib = this.library(state, id);
    const summary = this.summary(state, lib);
    const libraryLoans = this.activeLoans(state, (l) => l.libraryId === id);
    const books: CatalogBook[] = state.books
      .filter((b) => b.libraryId === id)
      .sort((a, b) => a.title.localeCompare(b.title, 'cs'))
      .map((b) => {
        const out = libraryLoans.filter((l) => l.bookId === b.id);
        const available = availableCopies(b.copies, out.length);
        return {
          id: b.id,
          title: b.title,
          author: b.author,
          isbn: b.isbn,
          coverUrl: b.coverUrl,
          shelfId: b.shelfId ?? null,
          copies: b.copies,
          available,
          nextFreeAt: available === 0 && out.length ? out.map((l) => l.dueAt).sort()[0] : null,
          myLoanId: out.find((l) => l.userId === this.userId)?.id ?? null,
        };
      });
    const detail: LibraryDetail = {
      ...summary,
      books,
      layout: lib.layout ?? EMPTY_LAYOUT,
      myActiveLoans: libraryLoans.filter((l) => l.userId === this.userId).length,
    };
    if (summary.isOwner) {
      detail.members = state.memberships
        .filter((m) => m.libraryId === id)
        .map(
          (m): MemberRow => ({
            id: m.id,
            userName: m.userId === this.userId ? `${m.userName} (ty)` : m.userName,
            status: m.status,
            validUntil: m.validUntil,
            createdAt: m.createdAt,
            activeLoans: libraryLoans.filter((l) => l.userId === m.userId).length,
            unpaidFines: this.owed(state, lib, m.userId),
            renewalRequested: Boolean(m.renewalRequestedAt),
          })
        )
        .sort(compareMembers);
      detail.loans = sortLoans(libraryLoans.map((l) => this.loanInfo(state, l, true)));
    }
    return detail;
  }

  async createLibrary(input: LibraryInput): Promise<LibrarySummary> {
    const state = this.read();
    const clean = sanitizeLibraryInput(input as unknown as Record<string, unknown>);
    const lib: StoredLibrary = {
      ...clean,
      id: uid('lib'),
      ownerId: this.userId,
      ownerName: this.userName,
      createdAt: this.now().toISOString(),
    };
    state.libraries.push(lib);
    this.write(state);
    return this.summary(state, lib);
  }

  async updateLibrary(id: string, input: Partial<LibraryInput>): Promise<void> {
    const state = this.read();
    const lib = this.ownedLibrary(state, id);
    Object.assign(lib, sanitizeLibraryInput(input as Record<string, unknown>, lib));
    this.write(state);
  }

  async deleteLibrary(id: string): Promise<void> {
    const state = this.read();
    this.ownedLibrary(state, id);
    state.libraries = state.libraries.filter((l) => l.id !== id);
    state.books = state.books.filter((b) => b.libraryId !== id);
    state.memberships = state.memberships.filter((m) => m.libraryId !== id);
    state.loans = state.loans.filter((l) => l.libraryId !== id);
    this.write(state);
  }

  async join(libraryId: string): Promise<MembershipInfo> {
    const state = this.read();
    const lib = this.library(state, libraryId);
    const now = this.now();
    const isOwner = lib.ownerId === this.userId;
    const approval = !isOwner && needsApproval(lib);
    let m = this.myMembership(state, libraryId);
    if (m && (m.status === 'PENDING' || isMembershipActive(m, now))) return toMembershipInfo(m);
    if (!m) {
      m = {
        id: uid('mem'),
        libraryId,
        userId: this.userId,
        userName: this.userName,
        status: 'PENDING',
        validUntil: null,
        createdAt: now.toISOString(),
      };
      state.memberships.push(m);
    }
    // New request, or renewing one that ran out.
    if (approval) {
      m.status = 'PENDING';
      m.autoApproveAt = lib.isDemo ? new Date(now.getTime() + DEMO_APPROVAL_MS).toISOString() : null;
    } else {
      m.status = 'ACTIVE';
      m.validUntil = membershipExpiry(lib, now)?.toISOString() ?? null;
    }
    this.write(state);
    return toMembershipInfo(m);
  }

  async leave(libraryId: string): Promise<void> {
    const state = this.read();
    if (this.activeLoans(state, (l) => l.libraryId === libraryId && l.userId === this.userId).length) {
      throw new LendingError('Nejdřív vrať všechny knihy z této knihovny.', 409);
    }
    state.memberships = state.memberships.filter((m) => !(m.libraryId === libraryId && m.userId === this.userId));
    this.write(state);
  }

  async approveMember(libraryId: string, membershipId: string): Promise<void> {
    const state = this.read();
    const lib = this.ownedLibrary(state, libraryId);
    const m = state.memberships.find((x) => x.id === membershipId && x.libraryId === libraryId);
    if (!m) throw new LendingError('Člen nenalezen.', 404);
    const now = this.now();
    m.validUntil = membershipExpiry(lib, now, m.status === 'ACTIVE' ? m.validUntil : null)?.toISOString() ?? null;
    m.status = 'ACTIVE';
    m.autoApproveAt = null;
    m.renewalRequestedAt = null;
    this.write(state);
  }

  async requestRenewal(libraryId: string): Promise<MembershipInfo> {
    const state = this.read();
    const lib = this.library(state, libraryId);
    const m = this.myMembership(state, libraryId);
    const now = this.now();
    const renewal = renewalState(m, now);
    if (!m || renewal === 'none') throw new LendingError('Tohle členství se neprodlužuje.', 409);
    if (renewal === 'early') throw new LendingError('Prodloužit půjde v posledním měsíci členství.', 409);
    if (renewal === 'open') {
      if (!needsApproval(lib) || lib.ownerId === this.userId) {
        m.validUntil = membershipExpiry(lib, now, m.validUntil)?.toISOString() ?? null;
        m.renewalRequestedAt = null;
      } else {
        m.renewalRequestedAt = now.toISOString();
      }
      this.write(state);
    }
    return toMembershipInfo(m);
  }

  async settleFines(libraryId: string, membershipId: string): Promise<void> {
    const state = this.read();
    this.ownedLibrary(state, libraryId);
    const m = state.memberships.find((x) => x.id === membershipId && x.libraryId === libraryId);
    if (!m) throw new LendingError('Člen nenalezen.', 404);
    const now = this.now().toISOString();
    for (const loan of state.loans) {
      if (loan.libraryId === libraryId && loan.userId === m.userId && loan.returnedAt && (loan.fine ?? 0) > 0 && !loan.finePaidAt) loan.finePaidAt = now;
    }
    this.write(state);
  }

  async myLibraries(): Promise<MyLibrary[]> {
    const state = this.read();
    const now = this.now();
    return state.libraries
      .filter((lib) => lib.ownerId === this.userId || this.myMembership(state, lib.id))
      .map((lib): MyLibrary => {
        const out = this.activeLoans(state, (l) => l.libraryId === lib.id && l.userId === this.userId);
        return {
          ...this.summary(state, lib),
          activeLoans: out.length,
          overdueLoans: out.filter((l) => isOverdue(l, now)).length,
          unpaidFines: this.owed(state, lib, this.userId),
        };
      })
      .sort(compareLibraries);
  }

  async removeMember(libraryId: string, membershipId: string): Promise<void> {
    const state = this.read();
    this.ownedLibrary(state, libraryId);
    const m = state.memberships.find((x) => x.id === membershipId && x.libraryId === libraryId);
    if (!m) throw new LendingError('Člen nenalezen.', 404);
    if (this.activeLoans(state, (l) => l.libraryId === libraryId && l.userId === m.userId).length) {
      throw new LendingError('Člen má půjčené knihy, nejdřív je musí vrátit.', 409);
    }
    state.memberships = state.memberships.filter((x) => x.id !== membershipId);
    this.write(state);
  }

  async addBook(libraryId: string, input: CatalogBookInput): Promise<void> {
    const state = this.read();
    const lib = this.ownedLibrary(state, libraryId);
    const book = sanitizeCatalogBook(input as unknown as Record<string, unknown>);
    const shelfId = findShelfIn(lib.layout ?? EMPTY_LAYOUT, book.shelfId) ? book.shelfId : null;
    const same = state.books.find((b) => b.libraryId === libraryId && isSameTitle(b, book));
    if (same) {
      same.copies = Math.min(999, same.copies + book.copies);
      same.coverUrl ||= book.coverUrl;
      same.isbn ||= book.isbn;
      same.shelfId ||= shelfId;
    } else {
      state.books.push({ ...book, shelfId, id: uid('book'), libraryId, createdAt: this.now().toISOString() });
    }
    this.write(state);
  }

  async setLayout(libraryId: string, input: LibraryLayout): Promise<void> {
    const state = this.read();
    const lib = this.ownedLibrary(state, libraryId);
    lib.layout = sanitizeLayout(input);
    for (const book of state.books) {
      if (book.libraryId === libraryId && book.shelfId && !findShelfIn(lib.layout, book.shelfId)) book.shelfId = null;
    }
    this.write(state);
  }

  async setBookShelf(libraryId: string, bookId: string, shelfId: string | null): Promise<void> {
    const state = this.read();
    const lib = this.ownedLibrary(state, libraryId);
    const book = state.books.find((b) => b.id === bookId && b.libraryId === libraryId);
    if (!book) throw new LendingError('Kniha nenalezena.', 404);
    if (shelfId && !findShelfIn(lib.layout ?? EMPTY_LAYOUT, shelfId)) throw new LendingError('Taková police v knihovně není.', 404);
    book.shelfId = shelfId || null;
    this.write(state);
  }

  async setCopies(libraryId: string, bookId: string, copies: number): Promise<void> {
    const state = this.read();
    this.ownedLibrary(state, libraryId);
    const book = state.books.find((b) => b.id === bookId && b.libraryId === libraryId);
    if (!book) throw new LendingError('Kniha nenalezena.', 404);
    const out = this.activeLoans(state, (l) => l.bookId === bookId).length;
    book.copies = clampCopies(copies, out);
    this.write(state);
  }

  async removeBook(libraryId: string, bookId: string): Promise<void> {
    const state = this.read();
    this.ownedLibrary(state, libraryId);
    if (this.activeLoans(state, (l) => l.bookId === bookId).length) {
      throw new LendingError('Kniha je půjčená, smazat ji půjde až po vrácení.', 409);
    }
    state.books = state.books.filter((b) => !(b.id === bookId && b.libraryId === libraryId));
    state.loans = state.loans.filter((l) => l.bookId !== bookId);
    this.write(state);
  }

  async borrow(libraryId: string, bookId: string, code: string): Promise<LoanInfo> {
    const state = this.read();
    const lib = this.library(state, libraryId);
    const book = state.books.find((b) => b.id === bookId && b.libraryId === libraryId);
    if (!book) throw new LendingError('Kniha nenalezena.', 404);
    const codeProblem = borrowCodeProblem(book, code);
    if (codeProblem) throw new LendingError(codeProblem, 422);
    const now = this.now();
    const bookLoans = this.activeLoans(state, (l) => l.bookId === bookId);
    const mine = this.activeLoans(state, (l) => l.libraryId === libraryId && l.userId === this.userId);
    const blocker = borrowBlocker({
      membership: membershipState(this.myMembership(state, libraryId), now),
      alreadyBorrowed: bookLoans.some((l) => l.userId === this.userId),
      overdueLoans: mine.filter((l) => isOverdue(l, now)).length,
      activeLoans: mine.length,
      maxLoans: lib.maxLoans,
      available: availableCopies(book.copies, bookLoans.length),
      unpaidFines: unpaidFines(state.loans.filter((l) => l.libraryId === libraryId && l.userId === this.userId && l.returnedAt), lib, now),
    });
    if (blocker) throw new LendingError(blocker, 409);
    const loan: StoredLoan = {
      id: uid('loan'),
      libraryId,
      bookId,
      userId: this.userId,
      userName: this.userName,
      borrowedAt: now.toISOString(),
      dueAt: loanDueDate(lib, now).toISOString(),
      renewals: 0,
      returnedAt: null,
    };
    state.loans.push(loan);
    this.write(state);
    return this.loanInfo(state, loan);
  }

  async myLoans(): Promise<LoanInfo[]> {
    const state = this.read();
    const cutoff = this.now().getTime() - HISTORY_MS;
    return sortLoans(
      state.loans
        .filter((l) => l.userId === this.userId && (!l.returnedAt || new Date(l.returnedAt).getTime() >= cutoff))
        .map((l) => this.loanInfo(state, l))
    );
  }

  private loanFor(state: LocalLendingState, loanId: string) {
    const loan = state.loans.find((l) => l.id === loanId);
    if (!loan) throw new LendingError('Výpůjčka nenalezena.', 404);
    const lib = this.library(state, loan.libraryId);
    const isOwner = lib.ownerId === this.userId;
    if (loan.userId !== this.userId && !isOwner) throw new LendingError('Tahle výpůjčka není tvoje.', 403);
    return { loan, lib, isOwner };
  }

  async renew(loanId: string): Promise<LoanInfo> {
    const state = this.read();
    const { loan, lib, isOwner } = this.loanFor(state, loanId);
    const now = this.now();
    if (!isOwner && membershipState(this.myMembership(state, lib.id), now) !== 'active') {
      throw new LendingError('Členství vypršelo, výpůjčku prodloužit nejde.', 409);
    }
    const blocker = renewBlocker(loan, lib, now);
    if (blocker) throw new LendingError(blocker, 409);
    loan.dueAt = renewedDueDate(loan.dueAt, lib).toISOString();
    loan.renewals += 1;
    this.write(state);
    return this.loanInfo(state, loan);
  }

  async returnLoan(loanId: string): Promise<void> {
    const state = this.read();
    const { loan, lib } = this.loanFor(state, loanId);
    if (!loan.returnedAt) {
      const now = this.now();
      // The late fee stops growing the moment the book is back.
      loan.returnedAt = now.toISOString();
      loan.fine = lateFee(lib, loan.dueAt, now);
      this.write(state);
    }
  }
}

function toMembershipInfo(m: StoredMembership): MembershipInfo {
  return { id: m.id, status: m.status, validUntil: m.validUntil, createdAt: m.createdAt, renewalRequestedAt: m.renewalRequestedAt ?? null };
}
