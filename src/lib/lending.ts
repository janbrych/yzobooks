// Lending rules shared by the API routes and the offline (localStorage) store,
// so a loan behaves the same on a server and on GitHub Pages.

import type { Bookcase, Shelf } from '@/lib/locations';
import type { LibraryMapData, MapItem, Spot } from '@/lib/libraryMap';

export const DAY_MS = 24 * 60 * 60 * 1000;

export interface LibraryRules {
  loanDays: number; // how long one loan lasts
  maxRenewals: number; // how many times a reader may extend a loan
  maxLoans: number; // books one reader may hold at once in this library
  membershipFee: number; // CZK per membership period, 0 = free
  membershipMonths: number; // how long a membership lasts, 0 = no expiry
  requiresApproval: boolean; // the librarian confirms every new member
  lateFeePerDay: number; // CZK for each day a book is late, 0 = no fines
  lateFeeCap: number; // most one late book can cost, 0 = no limit
}

export const DEFAULT_RULES: LibraryRules = {
  loanDays: 30,
  maxRenewals: 1,
  maxLoans: 5,
  membershipFee: 0,
  membershipMonths: 12,
  requiresApproval: true,
  lateFeePerDay: 0,
  lateFeeCap: 0,
};

const RULE_LIMITS: Record<Exclude<keyof LibraryRules, 'requiresApproval'>, [number, number]> = {
  loanDays: [1, 365],
  maxRenewals: [0, 10],
  maxLoans: [1, 50],
  membershipFee: [0, 100000],
  membershipMonths: [0, 60],
  lateFeePerDay: [0, 100],
  lateFeeCap: [0, 5000],
};

export type MembershipStatus = 'PENDING' | 'ACTIVE';

export interface MembershipInfo {
  id: string;
  status: MembershipStatus;
  validUntil: string | null;
  createdAt: string;
  // The reader asked to extend it (and pays at the desk); the librarian confirms.
  renewalRequestedAt: string | null;
}

export interface LibraryInfo {
  name: string;
  city: string | null;
  address: string | null;
  description: string | null;
}

export interface LibrarySummary extends LibraryInfo, LibraryRules {
  id: string;
  ownerName: string;
  isOwner: boolean;
  isDemo?: boolean;
  membership: MembershipInfo | null;
  bookCount: number;
  memberCount: number;
}

export interface CatalogBook {
  id: string;
  title: string;
  author: string | null;
  isbn: string | null;
  coverUrl: string | null;
  // Where the book stands: a shelf of the library's layout.
  shelfId: string | null;
  copies: number;
  available: number;
  // When every copy is out: the earliest date one is due back.
  nextFreeAt: string | null;
  myLoanId: string | null;
}

export interface MemberRow {
  id: string;
  userName: string;
  status: MembershipStatus;
  validUntil: string | null;
  createdAt: string;
  activeLoans: number;
  // CZK of late fees not paid yet, books still out included.
  unpaidFines: number;
  renewalRequested: boolean;
}

export interface LoanInfo {
  id: string;
  libraryId: string;
  libraryName: string;
  bookId: string;
  title: string;
  author: string | null;
  coverUrl: string | null;
  borrowedAt: string;
  dueAt: string;
  renewals: number;
  maxRenewals: number;
  loanDays: number;
  returnedAt: string | null;
  borrowerName?: string;
  // Late fee so far (still out) or as it stood on return, and whether the
  // library got it.
  fine: number;
  finePaid: boolean;
  lateFeePerDay: number;
}

// A library the reader belongs to (or runs), with what they owe it.
export interface MyLibrary extends LibrarySummary {
  activeLoans: number;
  overdueLoans: number;
  unpaidFines: number;
}

// Where the books stand: bookcases (regály) with their shelves (police), and
// the floor plan the librarian drew. Readers see it too, so they can find a
// book on their own.
export interface LibraryLayout {
  bookcases: Bookcase[];
  map: LibraryMapData | null;
}

export const EMPTY_LAYOUT: LibraryLayout = { bookcases: [], map: null };

export interface LibraryDetail extends LibrarySummary {
  books: CatalogBook[];
  layout: LibraryLayout;
  myActiveLoans: number;
  // Librarian only.
  members?: MemberRow[];
  loans?: LoanInfo[];
}

export interface CatalogBookInput {
  title: string;
  author?: string | null;
  isbn?: string | null;
  coverUrl?: string | null;
  copies?: number;
  shelfId?: string | null;
}

export type LibraryInput = LibraryInfo & LibraryRules;

export class LendingError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
    this.name = 'LendingError';
  }
}

function clampInt(value: unknown, [min, max]: [number, number], fallback: number): number {
  const n = typeof value === 'number' ? value : parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function cleanText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().replace(/\s+/g, ' ').slice(0, maxLength);
  return text || null;
}

// Validates a library form coming from a client; missing values keep `base`.
export function sanitizeLibraryInput(input: Record<string, unknown>, base: LibraryInput = { name: '', city: null, address: null, description: null, ...DEFAULT_RULES }): LibraryInput {
  const name = input.name === undefined ? base.name : cleanText(input.name, 80);
  if (!name) throw new LendingError('Knihovna musí mít název.');
  const rules = {} as LibraryRules;
  for (const key of Object.keys(RULE_LIMITS) as (keyof typeof RULE_LIMITS)[]) {
    rules[key] = clampInt(input[key] ?? base[key], RULE_LIMITS[key], base[key]);
  }
  rules.requiresApproval = input.requiresApproval === undefined ? base.requiresApproval : Boolean(input.requiresApproval);
  return {
    name,
    city: input.city === undefined ? base.city : cleanText(input.city, 80),
    address: input.address === undefined ? base.address : cleanText(input.address, 160),
    description: input.description === undefined ? base.description : cleanText(input.description, 600),
    ...rules,
  };
}

export function sanitizeCatalogBook(input: Record<string, unknown>): Required<CatalogBookInput> {
  const title = cleanText(input.title, 200);
  if (!title) throw new LendingError('Kniha musí mít název.');
  return {
    title,
    author: cleanText(input.author, 160),
    isbn: cleanText(input.isbn, 20)?.replace(/[^0-9Xx]/g, '').toUpperCase() || null,
    coverUrl: cleanText(input.coverUrl, 2000),
    copies: clampInt(input.copies, [1, 999], 1),
    shelfId: cleanText(input.shelfId, 64),
  };
}

// ---- where books stand ------------------------------------------------------

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const clampNum = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function cleanSpot(value: unknown): Spot | null {
  const s = value as Partial<Spot> | null;
  if (!s || !finite(s.x) || !finite(s.y) || !finite(s.w) || !finite(s.h)) return null;
  return { x: clampNum(s.x, -5000, 5000), y: clampNum(s.y, -5000, 5000), w: clampNum(s.w, 1, 5000), h: clampNum(s.h, 1, 5000) };
}

function cleanMap(value: unknown, caseIds: Set<string>): LibraryMapData | null {
  const m = value as Partial<LibraryMapData> | null;
  if (!m || typeof m !== 'object' || !m.room || !finite(m.room.w) || !finite(m.room.h)) return null;
  const room = { w: clampNum(m.room.w, 100, 5000), h: clampNum(m.room.h, 100, 5000) };
  const door = m.door && finite(m.door.x) && finite(m.door.y) ? { x: clampNum(m.door.x, 0, room.w), y: clampNum(m.door.y, 0, room.h) } : { x: room.w / 2, y: room.h };
  const spots: Record<string, Spot> = {};
  for (const [id, spot] of Object.entries(m.spots && typeof m.spots === 'object' ? m.spots : {})) {
    const clean = caseIds.has(id) ? cleanSpot(spot) : null;
    if (clean) spots[id] = clean;
  }
  const items: MapItem[] = [];
  for (const raw of Array.isArray(m.items) ? m.items.slice(0, 300) : []) {
    const item = raw as Partial<MapItem>;
    const spot = cleanSpot(item);
    if (!spot || typeof item.id !== 'string' || !ID.test(item.id) || typeof item.type !== 'string' || !/^[a-z]{1,20}$/.test(item.type)) continue;
    const label = cleanText(item.label, 60);
    items.push({ ...spot, id: item.id, type: item.type as MapItem['type'], ...(label ? { label } : {}) });
  }
  return { room, door, spots, items };
}

// Validates a layout sent by a client (the librarian's editor).
export function sanitizeLayout(value: unknown): LibraryLayout {
  const input = value as Partial<LibraryLayout> | null;
  const bookcases: Bookcase[] = [];
  for (const raw of Array.isArray(input?.bookcases) ? input.bookcases.slice(0, 200) : []) {
    const c = raw as Partial<Bookcase>;
    const name = cleanText(c?.name, 60);
    if (typeof c?.id !== 'string' || !ID.test(c.id) || !name || bookcases.some((b) => b.id === c.id)) continue;
    const shelves: Shelf[] = [];
    for (const rawShelf of Array.isArray(c.shelves) ? c.shelves.slice(0, 60) : []) {
      const sh = rawShelf as Partial<Shelf>;
      const shelfName = cleanText(sh?.name, 60);
      if (typeof sh?.id === 'string' && ID.test(sh.id) && shelfName && !shelves.some((x) => x.id === sh.id)) shelves.push({ id: sh.id, name: shelfName });
    }
    bookcases.push({ id: c.id, name, shelves });
  }
  return { bookcases, map: cleanMap(input?.map, new Set(bookcases.map((c) => c.id))) };
}

// A stored layout (JSON in the database); anything unreadable is no layout.
export function parseLayout(json: string | null | undefined): LibraryLayout {
  if (!json) return EMPTY_LAYOUT;
  try {
    return sanitizeLayout(JSON.parse(json));
  } catch {
    return EMPTY_LAYOUT;
  }
}

export function findShelfIn(layout: LibraryLayout, shelfId: string | null | undefined): { bookcase: Bookcase; shelf: Shelf } | null {
  if (!shelfId) return null;
  for (const bookcase of layout.bookcases) {
    const shelf = bookcase.shelves.find((s) => s.id === shelfId);
    if (shelf) return { bookcase, shelf };
  }
  return null;
}

/** "Regál A → Police 3", or null when the book has no (existing) shelf. */
export function bookLocation(layout: LibraryLayout, shelfId: string | null | undefined): string | null {
  const loc = findShelfIn(layout, shelfId);
  return loc ? `${loc.bookcase.name} → ${loc.shelf.name}` : null;
}

// ---- scanning a book to borrow it --------------------------------------------

// A book code in one comparable form: digits only, an ISBN-10 as its ISBN-13.
export function normalizeBookCode(raw: string | null | undefined): string {
  const code = String(raw || '').toUpperCase().replace(/[^0-9X]/g, '');
  if (/^\d{9}[\dX]$/.test(code)) {
    const body = `978${code.slice(0, 9)}`;
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += Number(body[i]) * (i % 2 ? 3 : 1);
    return body + ((10 - (sum % 10)) % 10);
  }
  return code.replace(/X/g, '');
}

// The barcode on the book is its proof of being in the reader's hands.
export function codeMatchesBook(book: { isbn: string | null }, scanned: string | null | undefined): boolean {
  const want = normalizeBookCode(book.isbn);
  return want.length >= 10 && want === normalizeBookCode(scanned);
}

// Why a scanned code can't borrow this book, or null when it can.
export function borrowCodeProblem(book: { title: string; isbn: string | null }, scanned: string | null | undefined): string | null {
  if (!normalizeBookCode(book.isbn)) return 'Tahle kniha nemá v katalogu čárový kód, půjčí ti ji knihovník.';
  if (!normalizeBookCode(scanned)) return 'K půjčení naskenuj čárový kód knihy.';
  if (!codeMatchesBook(book, scanned)) return `Tenhle kód nepatří ke knize „${book.title}“. Naskenuj čárový kód na zadní straně knihy.`;
  return null;
}

// A paid membership always needs the librarian: someone has to confirm the fee.
export function needsApproval(rules: Pick<LibraryRules, 'requiresApproval' | 'membershipFee'>): boolean {
  return rules.requiresApproval || rules.membershipFee > 0;
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

export function addMonths(date: Date, months: number): Date {
  const d = new Date(date.getTime());
  const day = d.getDate();
  d.setMonth(d.getMonth() + months);
  // 31 Jan + 1 month would roll over to March; stay on the month's last day.
  if (d.getDate() < day) d.setDate(0);
  return d;
}

type DateLike = Date | string | number;
const toDate = (d: DateLike) => (d instanceof Date ? d : new Date(d));

export function isMembershipActive(
  membership: { status: string; validUntil: DateLike | null } | null | undefined,
  now: Date = new Date()
): boolean {
  if (!membership || membership.status !== 'ACTIVE') return false;
  return membership.validUntil == null || toDate(membership.validUntil).getTime() > now.getTime();
}

// Expiry of a membership confirmed (or paid again) now. An extension adds a
// full period to whatever is left, so paying early never loses days.
export function membershipExpiry(
  rules: Pick<LibraryRules, 'membershipMonths'>,
  now: Date = new Date(),
  currentValidUntil?: DateLike | null
): Date | null {
  if (rules.membershipMonths <= 0) return null;
  const current = currentValidUntil ? toDate(currentValidUntil) : null;
  const start = current && current.getTime() > now.getTime() ? current : now;
  return addMonths(start, rules.membershipMonths);
}

export function loanDueDate(rules: Pick<LibraryRules, 'loanDays'>, borrowedAt: Date = new Date()): Date {
  return addDays(borrowedAt, rules.loanDays);
}

// A renewal adds one more loan period to the current due date.
export function renewedDueDate(dueAt: DateLike, rules: Pick<LibraryRules, 'loanDays'>): Date {
  return addDays(toDate(dueAt), rules.loanDays);
}

export function isOverdue(loan: { dueAt: DateLike; returnedAt?: DateLike | null }, now: Date = new Date()): boolean {
  return !loan.returnedAt && toDate(loan.dueAt).getTime() < now.getTime();
}

export type MembershipState = 'none' | 'pending' | 'expired' | 'active';

export function membershipState(
  membership: { status: string; validUntil: DateLike | null } | null | undefined,
  now: Date = new Date()
): MembershipState {
  if (!membership) return 'none';
  if (membership.status !== 'ACTIVE') return 'pending';
  return isMembershipActive(membership, now) ? 'active' : 'expired';
}

const MEMBERSHIP_BLOCKERS: Record<Exclude<MembershipState, 'active'>, string> = {
  none: 'Půjčovat si můžeš, až budeš členem knihovny.',
  pending: 'Členství ještě musí potvrdit knihovník.',
  expired: 'Členství vypršelo, požádej o prodloužení.',
};

export function borrowBlocker(args: {
  membership: MembershipState;
  alreadyBorrowed: boolean;
  overdueLoans: number;
  activeLoans: number;
  maxLoans: number;
  available: number;
  unpaidFines?: number;
}): string | null {
  if (args.membership !== 'active') return MEMBERSHIP_BLOCKERS[args.membership];
  if (args.alreadyBorrowed) return 'Tuhle knihu už máš půjčenou.';
  if (args.overdueLoans > 0) return 'Nejdřív vrať knihy, kterým vypršela lhůta.';
  if (args.unpaidFines && args.unpaidFines > 0) return `Nejdřív zaplať v knihovně pokutu ${args.unpaidFines} Kč za pozdní vrácení.`;
  if (args.activeLoans >= args.maxLoans) {
    return `Najednou můžeš mít nejvýš ${args.maxLoans} ${czPlural(args.maxLoans, 'knihu', 'knihy', 'knih')}.`;
  }
  if (args.available <= 0) return 'Všechny výtisky jsou zrovna půjčené.';
  return null;
}

export function renewBlocker(
  loan: { dueAt: DateLike; renewals: number; returnedAt?: DateLike | null },
  rules: Pick<LibraryRules, 'maxRenewals'>,
  now: Date = new Date()
): string | null {
  if (loan.returnedAt) return 'Kniha už je vrácená.';
  if (rules.maxRenewals <= 0) return 'Tahle knihovna výpůjčky neprodlužuje.';
  if (loan.renewals >= rules.maxRenewals) return 'Výpůjčku už nejde dál prodloužit.';
  if (isOverdue(loan, now)) return 'Po lhůtě už prodloužit nejde, knihu vrať.';
  return null;
}

// Copies of one title not currently out on loan.
export function availableCopies(copies: number, activeLoans: number): number {
  return Math.max(0, copies - activeLoans);
}

// Lowercase without diacritics, so "komenskeho" finds "Komenského".
export function normalizeSearch(value: string | null | undefined): string {
  return (value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

export function matchesQuery(fields: (string | null | undefined)[], query: string): boolean {
  const words = normalizeSearch(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const haystack = normalizeSearch(fields.filter(Boolean).join(' '));
  return words.every((w) => haystack.includes(w));
}

export function czPlural(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n);
  if (abs === 1) return one;
  if (abs >= 2 && abs <= 4) return few;
  return many;
}

export const daysWord = (n: number) => czPlural(n, 'den', 'dny', 'dní');

export type CountdownTone = 'calm' | 'soon' | 'urgent' | 'overdue';

export interface Countdown {
  overdue: boolean;
  totalMs: number; // signed: negative once overdue
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  tone: CountdownTone;
  // Share of the loan period already used, 0..1.
  elapsed: number;
}

export function countdown(borrowedAt: DateLike, dueAt: DateLike, now: Date = new Date()): Countdown {
  const due = toDate(dueAt).getTime();
  const start = toDate(borrowedAt).getTime();
  const totalMs = due - now.getTime();
  const abs = Math.abs(totalMs);
  const overdue = totalMs < 0;
  const span = Math.max(1, due - start);
  return {
    overdue,
    totalMs,
    days: Math.floor(abs / DAY_MS),
    hours: Math.floor((abs % DAY_MS) / 3_600_000),
    minutes: Math.floor((abs % 3_600_000) / 60_000),
    seconds: Math.floor((abs % 60_000) / 1000),
    tone: overdue ? 'overdue' : totalMs < 2 * DAY_MS ? 'urgent' : totalMs < 7 * DAY_MS ? 'soon' : 'calm',
    elapsed: Math.min(1, Math.max(0, (now.getTime() - start) / span)),
  };
}

// "za 12 dní", "za 3 dny a 4 h", "za 5 h 20 min", "2 dny po lhůtě".
export function countdownLabel(c: Countdown): string {
  let amount: string;
  if (c.days >= 3) amount = `${c.days} ${daysWord(c.days)}`;
  else if (c.days >= 1) amount = c.hours ? `${c.days} ${daysWord(c.days)} a ${c.hours} h` : `${c.days} ${daysWord(c.days)}`;
  else if (c.hours >= 1) amount = c.minutes ? `${c.hours} h ${c.minutes} min` : `${c.hours} h`;
  else amount = `${Math.max(1, c.minutes)} min`;
  return c.overdue ? `${amount} po lhůtě` : `za ${amount}`;
}

const dateFormat = new Intl.DateTimeFormat('cs-CZ', { weekday: 'short', day: 'numeric', month: 'numeric', year: 'numeric' });
const shortDateFormat = new Intl.DateTimeFormat('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('cs-CZ', { hour: '2-digit', minute: '2-digit' });

export const formatDate = (d: DateLike) => dateFormat.format(toDate(d));
export const formatShortDate = (d: DateLike) => shortDateFormat.format(toDate(d));
export const formatTime = (d: DateLike) => timeFormat.format(toDate(d));

// ---- late fees and paying for membership -------------------------------------

// Days a book is late (a started day counts).
export function overdueDays(dueAt: DateLike, until: Date = new Date()): number {
  return Math.max(0, Math.ceil((until.getTime() - toDate(dueAt).getTime()) / DAY_MS));
}

export function lateFee(rules: Pick<LibraryRules, 'lateFeePerDay' | 'lateFeeCap'>, dueAt: DateLike, until: Date = new Date()): number {
  if (!rules.lateFeePerDay) return 0;
  const fee = overdueDays(dueAt, until) * rules.lateFeePerDay;
  return rules.lateFeeCap > 0 ? Math.min(rules.lateFeeCap, fee) : fee;
}

// What a loan costs in late fees: growing while the book is out, fixed once
// it is back.
export function loanFine(
  loan: { dueAt: DateLike; returnedAt?: DateLike | null; fine?: number | null },
  rules: Pick<LibraryRules, 'lateFeePerDay' | 'lateFeeCap'>,
  now: Date = new Date()
): number {
  return loan.returnedAt ? loan.fine ?? 0 : lateFee(rules, loan.dueAt, now);
}

// Unpaid late fees of a reader's loans in one library.
export function unpaidFines(
  loans: Array<{ dueAt: DateLike; returnedAt?: DateLike | null; fine?: number | null; finePaidAt?: DateLike | null }>,
  rules: Pick<LibraryRules, 'lateFeePerDay' | 'lateFeeCap'>,
  now: Date = new Date()
): number {
  return loans.filter((l) => !l.finePaidAt).reduce((sum, l) => sum + loanFine(l, rules, now), 0);
}

// A membership can be extended in the last month of its period, or after it ran out.
export const RENEWAL_WINDOW_DAYS = 30;

export type RenewalState = 'none' | 'early' | 'open' | 'requested';

export function renewalState(
  membership: { status: string; validUntil: DateLike | null; renewalRequestedAt?: DateLike | null } | null | undefined,
  now: Date = new Date()
): RenewalState {
  if (!membership || membership.status !== 'ACTIVE' || !membership.validUntil) return 'none';
  if (membership.renewalRequestedAt) return 'requested';
  const left = toDate(membership.validUntil).getTime() - now.getTime();
  return left > RENEWAL_WINDOW_DAYS * DAY_MS ? 'early' : 'open';
}

export function formatFee(rules: Pick<LibraryRules, 'membershipFee' | 'membershipMonths'>): string {
  if (rules.membershipFee <= 0) return 'Zdarma';
  const period =
    rules.membershipMonths === 12
      ? 'rok'
      : rules.membershipMonths <= 0
        ? 'jednorázově'
        : `${rules.membershipMonths} ${czPlural(rules.membershipMonths, 'měsíc', 'měsíce', 'měsíců')}`;
  return rules.membershipMonths <= 0 ? `${rules.membershipFee} Kč ${period}` : `${rules.membershipFee} Kč / ${period}`;
}

// Active loans first (soonest due on top), then the returned ones, newest first.
export function sortLoans<T extends Pick<LoanInfo, 'dueAt' | 'returnedAt'>>(loans: T[]): T[] {
  return [...loans].sort((a, b) => {
    if (!a.returnedAt !== !b.returnedAt) return a.returnedAt ? 1 : -1;
    if (a.returnedAt && b.returnedAt) return toDate(b.returnedAt).getTime() - toDate(a.returnedAt).getTime();
    return toDate(a.dueAt).getTime() - toDate(b.dueAt).getTime();
  });
}

// Libraries you run or belong to first, then alphabetically.
export function compareLibraries(a: LibrarySummary, b: LibrarySummary): number {
  const rank = (l: LibrarySummary) => (l.isOwner ? 0 : l.membership ? 1 : 2);
  return rank(a) - rank(b) || a.name.localeCompare(b.name, 'cs');
}

// Requests waiting for the librarian first, then by name.
export function compareMembers(a: MemberRow, b: MemberRow): number {
  if (a.status !== b.status) return a.status === 'PENDING' ? -1 : 1;
  return a.userName.localeCompare(b.userName, 'cs');
}

export function isSameTitle(a: { title: string; author: string | null; isbn: string | null }, b: { title: string; author: string | null; isbn: string | null }): boolean {
  if (a.isbn && b.isbn) return a.isbn === b.isbn;
  return normalizeSearch(a.title) === normalizeSearch(b.title) && normalizeSearch(a.author) === normalizeSearch(b.author);
}

export function clampCopies(copies: number, onLoan: number): number {
  const n = Math.round(Number(copies));
  if (!Number.isFinite(n) || n < 1) throw new LendingError('Knihovna musí mít aspoň jeden výtisk.');
  if (n < onLoan) throw new LendingError(`Půjčeno je ${onLoan} ${czPlural(onLoan, 'výtisk', 'výtisky', 'výtisků')}, míň jich nastavit nejde.`, 409);
  return Math.min(999, n);
}
