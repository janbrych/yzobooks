// Server side of lending: the same rules as the on-device store
// (src/lib/lending.ts), backed by Prisma. Every function takes the signed-in
// user's id and checks what that user may see or change.

import type { Library, LibraryBook, Loan, Membership, Prisma, User } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import {
  DAY_MS,
  LendingError,
  availableCopies,
  borrowBlocker,
  borrowCodeProblem,
  clampCopies,
  compareLibraries,
  compareMembers,
  findShelfIn,
  isMembershipActive,
  isOverdue,
  isSameTitle,
  lateFee,
  loanDueDate,
  loanFine,
  matchesQuery,
  membershipExpiry,
  membershipState,
  needsApproval,
  parseLayout,
  renewBlocker,
  renewalState,
  renewedDueDate,
  sanitizeCatalogBook,
  sanitizeLayout,
  sanitizeLibraryInput,
  sortLoans,
  unpaidFines,
  type CatalogBook,
  type LibraryDetail,
  type LibrarySummary,
  type LoanInfo,
  type MemberRow,
  type MembershipInfo,
  type MembershipStatus,
  type MyLibrary,
} from '@/lib/lending';

const HISTORY_MS = 90 * DAY_MS;
// A layout is a few bookcases and a floor plan; anything bigger is a mistake.
const LAYOUT_MAX_CHARS = 200_000;

type Tx = Prisma.TransactionClient;
type UserName = Pick<User, 'name' | 'email'> & { className?: string | null };

export const displayName = (u: UserName) => u.name?.trim() || u.email.split('@')[0];
// Librarians tell readers apart by class too: "Jan Novák · 7.B".
const readerName = (u: UserName) => (u.className?.trim() ? `${displayName(u)} · ${u.className.trim()}` : displayName(u));
const readerSelect = { select: { name: true, email: true, className: true } } as const;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function toMembershipInfo(m: Membership): MembershipInfo {
  return {
    id: m.id,
    status: m.status as MembershipStatus,
    validUntil: iso(m.validUntil),
    createdAt: m.createdAt.toISOString(),
    renewalRequestedAt: iso(m.renewalRequestedAt),
  };
}

type LibraryWithCounts = Library & {
  owner: UserName;
  memberships: Membership[];
  _count: { books: number; memberships: number };
};

const summaryInclude = (userId: string) =>
  ({
    owner: { select: { name: true, email: true } },
    memberships: { where: { userId } },
    _count: { select: { books: true, memberships: { where: { status: 'ACTIVE' } } } },
  }) satisfies Prisma.LibraryInclude;

function toSummary(lib: LibraryWithCounts, userId: string): LibrarySummary {
  const m = lib.memberships[0];
  return {
    id: lib.id,
    name: lib.name,
    city: lib.city,
    address: lib.address,
    description: lib.description,
    loanDays: lib.loanDays,
    maxRenewals: lib.maxRenewals,
    maxLoans: lib.maxLoans,
    membershipFee: lib.membershipFee,
    membershipMonths: lib.membershipMonths,
    requiresApproval: lib.requiresApproval,
    lateFeePerDay: lib.lateFeePerDay,
    lateFeeCap: lib.lateFeeCap,
    ownerName: displayName(lib.owner),
    isOwner: lib.ownerId === userId,
    membership: m ? toMembershipInfo(m) : null,
    bookCount: lib._count.books,
    memberCount: lib._count.memberships,
  };
}

function toLoanInfo(loan: Loan & { libraryBook: LibraryBook; library: Library; user?: UserName }): LoanInfo {
  return {
    id: loan.id,
    libraryId: loan.libraryId,
    libraryName: loan.library.name,
    bookId: loan.libraryBookId,
    title: loan.libraryBook.title,
    author: loan.libraryBook.author,
    coverUrl: loan.libraryBook.coverUrl,
    borrowedAt: loan.borrowedAt.toISOString(),
    dueAt: loan.dueAt.toISOString(),
    renewals: loan.renewals,
    maxRenewals: loan.library.maxRenewals,
    loanDays: loan.library.loanDays,
    returnedAt: iso(loan.returnedAt),
    ...(loan.user ? { borrowerName: readerName(loan.user) } : {}),
    fine: loanFine(loan, loan.library),
    finePaid: loan.finePaidAt !== null,
    lateFeePerDay: loan.library.lateFeePerDay,
  };
}

async function findLibrary(db: Tx, id: string): Promise<Library> {
  const lib = await db.library.findUnique({ where: { id } });
  if (!lib) throw new LendingError('Knihovna nenalezena.', 404);
  return lib;
}

async function ownedLibrary(db: Tx, userId: string, id: string): Promise<Library> {
  const lib = await findLibrary(db, id);
  if (lib.ownerId !== userId) throw new LendingError('Tohle může jen knihovník této knihovny.', 403);
  return lib;
}

export async function listLibraries(userId: string, query: string): Promise<LibrarySummary[]> {
  // School-sized data: filter in JS, so the search ignores case and diacritics
  // (SQLite LIKE only folds ASCII).
  const libraries = await prisma.library.findMany({ include: summaryInclude(userId) });
  return libraries
    .filter((l) => matchesQuery([l.name, l.city, l.address, l.description, displayName(l.owner)], query))
    .map((l) => toSummary(l, userId))
    .sort(compareLibraries)
    .slice(0, 200);
}

export async function getLibraryDetail(userId: string, id: string): Promise<LibraryDetail> {
  const lib = await prisma.library.findUnique({
    where: { id },
    include: {
      ...summaryInclude(userId),
      books: { include: { loans: { where: { returnedAt: null }, select: { id: true, userId: true, dueAt: true } } } },
    },
  });
  if (!lib) throw new LendingError('Knihovna nenalezena.', 404);
  const summary = toSummary(lib, userId);
  const books: CatalogBook[] = lib.books
    .sort((a, b) => a.title.localeCompare(b.title, 'cs'))
    .map((b) => {
      const available = availableCopies(b.copies, b.loans.length);
      const firstBack = b.loans.map((l) => l.dueAt.getTime()).sort((x, y) => x - y)[0];
      return {
        id: b.id,
        title: b.title,
        author: b.author,
        isbn: b.isbn,
        coverUrl: b.coverUrl,
        shelfId: b.shelfId,
        copies: b.copies,
        available,
        nextFreeAt: available === 0 && firstBack ? new Date(firstBack).toISOString() : null,
        myLoanId: b.loans.find((l) => l.userId === userId)?.id ?? null,
      };
    });
  const detail: LibraryDetail = {
    ...summary,
    books,
    layout: parseLayout(lib.layout),
    myActiveLoans: lib.books.reduce((n, b) => n + b.loans.filter((l) => l.userId === userId).length, 0),
  };
  if (summary.isOwner) {
    const [memberships, loans, owing] = await Promise.all([
      prisma.membership.findMany({ where: { libraryId: id }, include: { user: readerSelect } }),
      prisma.loan.findMany({
        where: { libraryId: id, returnedAt: null },
        include: { libraryBook: true, library: true, user: readerSelect },
      }),
      // Late fees on books already back, not paid yet.
      prisma.loan.findMany({ where: { libraryId: id, returnedAt: { not: null }, fine: { gt: 0 }, finePaidAt: null } }),
    ]);
    detail.members = memberships
      .map(
        (m): MemberRow => ({
          id: m.id,
          userName: m.userId === userId ? `${readerName(m.user)} (ty)` : readerName(m.user),
          status: m.status as MembershipStatus,
          validUntil: iso(m.validUntil),
          createdAt: m.createdAt.toISOString(),
          activeLoans: loans.filter((l) => l.userId === m.userId).length,
          unpaidFines: unpaidFines([...loans, ...owing].filter((l) => l.userId === m.userId), lib),
          renewalRequested: m.renewalRequestedAt !== null,
        })
      )
      .sort(compareMembers);
    detail.loans = sortLoans(loans.map((l) => toLoanInfo(l)));
  }
  return detail;
}

export async function createLibrary(userId: string, input: Record<string, unknown>): Promise<LibrarySummary> {
  const data = sanitizeLibraryInput(input);
  const lib = await prisma.library.create({ data: { ...data, ownerId: userId }, include: summaryInclude(userId) });
  return toSummary(lib, userId);
}

export async function updateLibrary(userId: string, id: string, input: Record<string, unknown>): Promise<void> {
  const lib = await ownedLibrary(prisma, userId, id);
  const data = sanitizeLibraryInput(input, lib);
  await prisma.library.update({ where: { id }, data });
}

export async function deleteLibrary(userId: string, id: string): Promise<void> {
  await ownedLibrary(prisma, userId, id);
  await prisma.library.delete({ where: { id } });
}

export async function joinLibrary(userId: string, libraryId: string): Promise<MembershipInfo> {
  return prisma.$transaction(async (tx) => {
    const lib = await findLibrary(tx, libraryId);
    const now = new Date();
    const existing = await tx.membership.findUnique({ where: { libraryId_userId: { libraryId, userId } } });
    if (existing && (existing.status === 'PENDING' || isMembershipActive(existing, now))) return toMembershipInfo(existing);
    // A new request, or renewing one that ran out. The librarian joins their
    // own library without asking themselves.
    const approval = lib.ownerId !== userId && needsApproval(lib);
    const data = approval
      ? { status: 'PENDING', validUntil: existing?.validUntil ?? null }
      : { status: 'ACTIVE', validUntil: membershipExpiry(lib, now) };
    const m = existing
      ? await tx.membership.update({ where: { id: existing.id }, data })
      : await tx.membership.create({ data: { ...data, libraryId, userId } });
    return toMembershipInfo(m);
  });
}

export async function leaveLibrary(userId: string, libraryId: string): Promise<void> {
  const out = await prisma.loan.count({ where: { libraryId, userId, returnedAt: null } });
  if (out) throw new LendingError('Nejdřív vrať všechny knihy z této knihovny.', 409);
  await prisma.membership.deleteMany({ where: { libraryId, userId } });
}

async function libraryMembership(tx: Tx, libraryId: string, membershipId: string): Promise<Membership> {
  const m = await tx.membership.findUnique({ where: { id: membershipId } });
  if (!m || m.libraryId !== libraryId) throw new LendingError('Člen nenalezen.', 404);
  return m;
}

export async function approveMember(userId: string, libraryId: string, membershipId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const lib = await ownedLibrary(tx, userId, libraryId);
    const m = await libraryMembership(tx, libraryId, membershipId);
    const validUntil = membershipExpiry(lib, new Date(), m.status === 'ACTIVE' ? m.validUntil : null);
    await tx.membership.update({ where: { id: m.id }, data: { status: 'ACTIVE', validUntil, renewalRequestedAt: null } });
  });
}

export async function removeMember(userId: string, libraryId: string, membershipId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await ownedLibrary(tx, userId, libraryId);
    const m = await libraryMembership(tx, libraryId, membershipId);
    const out = await tx.loan.count({ where: { libraryId, userId: m.userId, returnedAt: null } });
    if (out) throw new LendingError('Člen má půjčené knihy, nejdřív je musí vrátit.', 409);
    await tx.membership.delete({ where: { id: m.id } });
  });
}

export async function addCatalogBook(userId: string, libraryId: string, input: Record<string, unknown>): Promise<void> {
  const book = sanitizeCatalogBook(input);
  await prisma.$transaction(async (tx) => {
    const lib = await ownedLibrary(tx, userId, libraryId);
    const shelfId = findShelfIn(parseLayout(lib.layout), book.shelfId) ? book.shelfId : null;
    const existing = await tx.libraryBook.findMany({ where: { libraryId } });
    const same = existing.find((b) => isSameTitle(b, book));
    if (same) {
      await tx.libraryBook.update({
        where: { id: same.id },
        data: {
          copies: Math.min(999, same.copies + book.copies),
          coverUrl: same.coverUrl || book.coverUrl,
          isbn: same.isbn || book.isbn,
          shelfId: same.shelfId || shelfId,
        },
      });
    } else {
      await tx.libraryBook.create({ data: { ...book, shelfId, libraryId } });
    }
  });
}

// The librarian's bookcases, shelves and floor plan. Books on a shelf that is
// gone lose their place rather than point at nothing.
export async function setLayout(userId: string, libraryId: string, input: unknown): Promise<void> {
  const layout = sanitizeLayout(input);
  const json = JSON.stringify(layout);
  if (json.length > LAYOUT_MAX_CHARS) throw new LendingError('Plán knihovny je moc velký.', 413);
  const shelfIds = layout.bookcases.flatMap((c) => c.shelves.map((s) => s.id));
  await prisma.$transaction(async (tx) => {
    await ownedLibrary(tx, userId, libraryId);
    await tx.library.update({ where: { id: libraryId }, data: { layout: json } });
    await tx.libraryBook.updateMany({ where: { libraryId, shelfId: { notIn: shelfIds } }, data: { shelfId: null } });
  });
}

export async function setBookShelf(userId: string, libraryId: string, bookId: string, shelfId: unknown): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const lib = await ownedLibrary(tx, userId, libraryId);
    await catalogBook(tx, libraryId, bookId);
    const id = typeof shelfId === 'string' && shelfId ? shelfId : null;
    if (id && !findShelfIn(parseLayout(lib.layout), id)) throw new LendingError('Taková police v knihovně není.', 404);
    await tx.libraryBook.update({ where: { id: bookId }, data: { shelfId: id } });
  });
}

async function catalogBook(tx: Tx, libraryId: string, bookId: string): Promise<LibraryBook> {
  const book = await tx.libraryBook.findUnique({ where: { id: bookId } });
  if (!book || book.libraryId !== libraryId) throw new LendingError('Kniha nenalezena.', 404);
  return book;
}

export async function setCopies(userId: string, libraryId: string, bookId: string, copies: unknown): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await ownedLibrary(tx, userId, libraryId);
    await catalogBook(tx, libraryId, bookId);
    const out = await tx.loan.count({ where: { libraryBookId: bookId, returnedAt: null } });
    await tx.libraryBook.update({ where: { id: bookId }, data: { copies: clampCopies(Number(copies), out) } });
  });
}

export async function removeCatalogBook(userId: string, libraryId: string, bookId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await ownedLibrary(tx, userId, libraryId);
    await catalogBook(tx, libraryId, bookId);
    const out = await tx.loan.count({ where: { libraryBookId: bookId, returnedAt: null } });
    if (out) throw new LendingError('Kniha je půjčená, smazat ji půjde až po vrácení.', 409);
    await tx.libraryBook.delete({ where: { id: bookId } });
  });
}

// The reader borrows by scanning the barcode of the copy in their hands.
export async function borrowBook(userId: string, libraryId: string, bookId: string, code: unknown): Promise<LoanInfo> {
  // One transaction, so two readers can't both take the last copy.
  return prisma.$transaction(async (tx) => {
    const lib = await findLibrary(tx, libraryId);
    const book = await catalogBook(tx, libraryId, bookId);
    const codeProblem = borrowCodeProblem(book, typeof code === 'string' ? code : null);
    if (codeProblem) throw new LendingError(codeProblem, 422);
    const now = new Date();
    const [membership, bookLoans, mine, owing] = await Promise.all([
      tx.membership.findUnique({ where: { libraryId_userId: { libraryId, userId } } }),
      tx.loan.findMany({ where: { libraryBookId: bookId, returnedAt: null } }),
      tx.loan.findMany({ where: { libraryId, userId, returnedAt: null } }),
      tx.loan.findMany({ where: { libraryId, userId, returnedAt: { not: null }, fine: { gt: 0 }, finePaidAt: null } }),
    ]);
    const blocker = borrowBlocker({
      membership: membershipState(membership, now),
      alreadyBorrowed: bookLoans.some((l) => l.userId === userId),
      overdueLoans: mine.filter((l) => isOverdue(l, now)).length,
      activeLoans: mine.length,
      maxLoans: lib.maxLoans,
      available: availableCopies(book.copies, bookLoans.length),
      unpaidFines: unpaidFines(owing, lib, now),
    });
    if (blocker) throw new LendingError(blocker, 409);
    const loan = await tx.loan.create({
      data: { libraryId, libraryBookId: bookId, userId, borrowedAt: now, dueAt: loanDueDate(lib, now) },
    });
    return toLoanInfo({ ...loan, libraryBook: book, library: lib });
  });
}

export async function myLoans(userId: string): Promise<LoanInfo[]> {
  const loans = await prisma.loan.findMany({
    where: {
      userId,
      OR: [{ returnedAt: null }, { returnedAt: { gte: new Date(Date.now() - HISTORY_MS) } }],
    },
    include: { libraryBook: true, library: true },
  });
  return sortLoans(loans.map((l) => toLoanInfo(l)));
}

async function loanForUser(tx: Tx, userId: string, loanId: string) {
  const loan = await tx.loan.findUnique({ where: { id: loanId }, include: { libraryBook: true, library: true } });
  if (!loan) throw new LendingError('Výpůjčka nenalezena.', 404);
  const isOwner = loan.library.ownerId === userId;
  if (loan.userId !== userId && !isOwner) throw new LendingError('Tahle výpůjčka není tvoje.', 403);
  return { loan, isOwner };
}

export async function renewLoan(userId: string, loanId: string): Promise<LoanInfo> {
  return prisma.$transaction(async (tx) => {
    const { loan, isOwner } = await loanForUser(tx, userId, loanId);
    const now = new Date();
    if (!isOwner) {
      const membership = await tx.membership.findUnique({
        where: { libraryId_userId: { libraryId: loan.libraryId, userId } },
      });
      if (membershipState(membership, now) !== 'active') {
        throw new LendingError('Členství vypršelo, výpůjčku prodloužit nejde.', 409);
      }
    }
    const blocker = renewBlocker(loan, loan.library, now);
    if (blocker) throw new LendingError(blocker, 409);
    const updated = await tx.loan.update({
      where: { id: loan.id },
      data: { dueAt: renewedDueDate(loan.dueAt, loan.library), renewals: { increment: 1 } },
    });
    return toLoanInfo({ ...updated, libraryBook: loan.libraryBook, library: loan.library });
  });
}

export async function returnLoan(userId: string, loanId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const { loan } = await loanForUser(tx, userId, loanId);
    if (loan.returnedAt) return;
    const now = new Date();
    // The late fee stops growing the moment the book is back.
    await tx.loan.update({ where: { id: loan.id }, data: { returnedAt: now, fine: lateFee(loan.library, loan.dueAt, now) } });
  });
}

// The reader asks to extend their membership. Where joining needs no
// librarian it is extended at once; otherwise the librarian confirms it once
// the fee is paid (approveMember).
export async function requestRenewal(userId: string, libraryId: string): Promise<MembershipInfo> {
  return prisma.$transaction(async (tx) => {
    const lib = await findLibrary(tx, libraryId);
    const m = await tx.membership.findUnique({ where: { libraryId_userId: { libraryId, userId } } });
    const now = new Date();
    const state = renewalState(m, now);
    if (!m || state === 'none') throw new LendingError('Tohle členství se neprodlužuje.', 409);
    if (state === 'early') throw new LendingError('Prodloužit půjde v posledním měsíci členství.', 409);
    if (state === 'requested') return toMembershipInfo(m);
    const data =
      !needsApproval(lib) || lib.ownerId === userId
        ? { validUntil: membershipExpiry(lib, now, m.validUntil), renewalRequestedAt: null }
        : { renewalRequestedAt: now };
    return toMembershipInfo(await tx.membership.update({ where: { id: m.id }, data }));
  });
}

// Librarian: the reader paid their late fees for books already back.
export async function settleFines(userId: string, libraryId: string, membershipId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await ownedLibrary(tx, userId, libraryId);
    const m = await libraryMembership(tx, libraryId, membershipId);
    await tx.loan.updateMany({
      where: { libraryId, userId: m.userId, returnedAt: { not: null }, fine: { gt: 0 }, finePaidAt: null },
      data: { finePaidAt: new Date() },
    });
  });
}

// Libraries the reader belongs to or runs, with what they owe each.
export async function myLibraries(userId: string): Promise<MyLibrary[]> {
  const now = new Date();
  const libraries = await prisma.library.findMany({
    where: { OR: [{ ownerId: userId }, { memberships: { some: { userId } } }] },
    include: summaryInclude(userId),
  });
  const loans = await prisma.loan.findMany({
    where: { userId, libraryId: { in: libraries.map((l) => l.id) }, OR: [{ returnedAt: null }, { fine: { gt: 0 }, finePaidAt: null }] },
  });
  return libraries
    .map((lib): MyLibrary => {
      const mine = loans.filter((l) => l.libraryId === lib.id);
      const out = mine.filter((l) => !l.returnedAt);
      return {
        ...toSummary(lib, userId),
        activeLoans: out.length,
        overdueLoans: out.filter((l) => isOverdue(l, now)).length,
        unpaidFines: unpaidFines(mine, lib, now),
      };
    })
    .sort(compareLibraries);
}

export interface ReaderProfile {
  name: string;
  email: string;
  className: string | null;
}

export async function getProfile(userId: string): Promise<ReaderProfile> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new LendingError('Účet nenalezen.', 404);
  return { name: displayName(user), email: user.email, className: user.className };
}

export async function updateProfile(userId: string, input: Record<string, unknown>): Promise<ReaderProfile> {
  const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
  const name = clean(input.name, 60);
  if (!name) throw new LendingError('Profil musí mít jméno.');
  const user = await prisma.user.update({ where: { id: userId }, data: { name, className: clean(input.className, 30) || null } });
  return { name: displayName(user), email: user.email, className: user.className };
}
