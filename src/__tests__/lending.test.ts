import { describe, it, expect } from 'vitest';
import {
  lateFee,
  loanFine,
  overdueDays,
  renewalState,
  unpaidFines,
  borrowCodeProblem,
  bookLocation,
  codeMatchesBook,
  normalizeBookCode,
  parseLayout,
  sanitizeLayout,
  DAY_MS,
  DEFAULT_RULES,
  LendingError,
  addMonths,
  availableCopies,
  borrowBlocker,
  clampCopies,
  countdown,
  countdownLabel,
  czPlural,
  formatFee,
  isSameTitle,
  matchesQuery,
  membershipExpiry,
  membershipState,
  needsApproval,
  renewBlocker,
  renewedDueDate,
  sanitizeCatalogBook,
  sanitizeLibraryInput,
  sortLoans,
} from '@/lib/lending';

const NOW = new Date('2026-11-29T12:00:00Z');
const at = (days: number) => new Date(NOW.getTime() + days * DAY_MS);

describe('lending rules', () => {
  it('declines Czech words by count', () => {
    expect([1, 2, 4, 5, 0, 11, 22].map((n) => czPlural(n, 'den', 'dny', 'dní'))).toEqual(['den', 'dny', 'dny', 'dní', 'dní', 'dní', 'dní']);
  });

  it('counts down to the due date with an urgency tone', () => {
    const borrowed = at(-10);
    expect(countdown(borrowed, at(12), NOW)).toMatchObject({ overdue: false, days: 12, hours: 0, tone: 'calm' });
    expect(countdown(borrowed, at(5), NOW).tone).toBe('soon');
    expect(countdown(borrowed, at(1.5), NOW).tone).toBe('urgent');
    const late = countdown(borrowed, at(-2.25), NOW);
    expect(late).toMatchObject({ overdue: true, days: 2, hours: 6, tone: 'overdue' });
    expect(late.elapsed).toBe(1);
    expect(countdown(at(-10), at(10), NOW).elapsed).toBeCloseTo(0.5);
  });

  it('labels the remaining time in plain Czech', () => {
    const label = (days: number) => countdownLabel(countdown(at(-1), at(days), NOW));
    expect(label(12)).toBe('za 12 dní');
    expect(label(2 + 4 / 24)).toBe('za 2 dny a 4 h');
    expect(label(1)).toBe('za 1 den');
    expect(label(5 / 24 + 20 / 1440)).toBe('za 5 h 20 min');
    expect(label(10 / 1440)).toBe('za 10 min');
    expect(label(-3)).toBe('3 dny po lhůtě');
  });

  it('blocks borrowing for the right reason, membership first', () => {
    const ok = { membership: 'active' as const, alreadyBorrowed: false, overdueLoans: 0, activeLoans: 1, maxLoans: 3, available: 1 };
    expect(borrowBlocker(ok)).toBeNull();
    expect(borrowBlocker({ ...ok, membership: 'none' })).toMatch(/členem/);
    expect(borrowBlocker({ ...ok, membership: 'pending' })).toMatch(/potvrdit knihovník/);
    expect(borrowBlocker({ ...ok, membership: 'expired' })).toMatch(/vypršelo/);
    expect(borrowBlocker({ ...ok, alreadyBorrowed: true })).toMatch(/už máš/);
    expect(borrowBlocker({ ...ok, overdueLoans: 1 })).toMatch(/vypršela lhůta/);
    expect(borrowBlocker({ ...ok, activeLoans: 3 })).toBe('Najednou můžeš mít nejvýš 3 knihy.');
    expect(borrowBlocker({ ...ok, available: 0 })).toMatch(/půjčené/);
  });

  it('renews by one loan period until the limit, never after the due date', () => {
    const loan = { dueAt: at(3), renewals: 0, returnedAt: null };
    expect(renewBlocker(loan, { maxRenewals: 1 }, NOW)).toBeNull();
    expect(renewedDueDate(loan.dueAt, { loanDays: 21 }).getTime()).toBe(at(24).getTime());
    expect(renewBlocker({ ...loan, renewals: 1 }, { maxRenewals: 1 }, NOW)).toMatch(/nejde dál/);
    expect(renewBlocker(loan, { maxRenewals: 0 }, NOW)).toMatch(/neprodlužuje/);
    expect(renewBlocker({ ...loan, dueAt: at(-1) }, { maxRenewals: 2 }, NOW)).toMatch(/Po lhůtě/);
    expect(renewBlocker({ ...loan, returnedAt: NOW }, { maxRenewals: 2 }, NOW)).toMatch(/vrácená/);
  });

  it('tracks membership state and extends without losing paid days', () => {
    expect(membershipState(null, NOW)).toBe('none');
    expect(membershipState({ status: 'PENDING', validUntil: null }, NOW)).toBe('pending');
    expect(membershipState({ status: 'ACTIVE', validUntil: null }, NOW)).toBe('active');
    expect(membershipState({ status: 'ACTIVE', validUntil: at(-1) }, NOW)).toBe('expired');
    expect(membershipExpiry({ membershipMonths: 0 }, NOW)).toBeNull();
    // Paying again a month early adds a full period on top of what's left.
    const current = at(30);
    expect(membershipExpiry({ membershipMonths: 12 }, NOW, current)?.getTime()).toBe(addMonths(current, 12).getTime());
    expect(membershipExpiry({ membershipMonths: 12 }, NOW, at(-5))?.getTime()).toBe(addMonths(NOW, 12).getTime());
  });

  it('keeps month arithmetic on the last day of short months', () => {
    expect(addMonths(new Date(2027, 0, 31), 1).getDate()).toBe(28);
  });

  it('requires the librarian for any paid membership', () => {
    expect(needsApproval({ requiresApproval: false, membershipFee: 0 })).toBe(false);
    expect(needsApproval({ requiresApproval: false, membershipFee: 50 })).toBe(true);
    expect(needsApproval({ requiresApproval: true, membershipFee: 0 })).toBe(true);
  });

  it('cleans library and catalogue input', () => {
    const lib = sanitizeLibraryInput({ name: '  Knihovna  7.B ', loanDays: '999', maxRenewals: -3, membershipFee: 'abc' });
    expect(lib).toMatchObject({ name: 'Knihovna 7.B', loanDays: 365, maxRenewals: 0, membershipFee: DEFAULT_RULES.membershipFee, city: null });
    expect(() => sanitizeLibraryInput({ name: '   ' })).toThrow(LendingError);
    // Partial updates keep the current values.
    expect(sanitizeLibraryInput({ loanDays: 14 }, lib)).toMatchObject({ name: 'Knihovna 7.B', loanDays: 14 });
    expect(sanitizeCatalogBook({ title: 'Krysař', isbn: '978-80-7390-123-x', copies: 0 })).toMatchObject({
      isbn: '978807390123X',
      copies: 1,
      author: null,
    });
  });

  it('matches searches without case or diacritics', () => {
    expect(matchesQuery(['Školní knihovna ZŠ Komenského', 'Brno'], 'komenskeho brno')).toBe(true);
    expect(matchesQuery(['Školní knihovna'], 'mestska')).toBe(false);
    expect(matchesQuery(['cokoli'], '  ')).toBe(true);
  });

  it('merges the same title and guards the copy count', () => {
    expect(isSameTitle({ title: 'Krysař', author: 'Viktor Dyk', isbn: null }, { title: 'krysar', author: 'viktor dyk', isbn: null })).toBe(true);
    expect(isSameTitle({ title: 'Krysař', author: null, isbn: '1' }, { title: 'Krysař', author: null, isbn: '2' })).toBe(false);
    expect(availableCopies(2, 3)).toBe(0);
    expect(clampCopies(4, 2)).toBe(4);
    expect(() => clampCopies(1, 2)).toThrow(/Půjčeno je 2 výtisky/);
    expect(() => clampCopies(0, 0)).toThrow(/aspoň jeden/);
  });

  it('formats the fee and sorts loans soonest first, returned last', () => {
    expect(formatFee({ membershipFee: 0, membershipMonths: 12 })).toBe('Zdarma');
    expect(formatFee({ membershipFee: 120, membershipMonths: 12 })).toBe('120 Kč / rok');
    expect(formatFee({ membershipFee: 50, membershipMonths: 10 })).toBe('50 Kč / 10 měsíců');
    expect(formatFee({ membershipFee: 50, membershipMonths: 0 })).toBe('50 Kč jednorázově');
    const loans = [
      { id: 'returned', dueAt: at(1).toISOString(), returnedAt: at(-1).toISOString() },
      { id: 'later', dueAt: at(9).toISOString(), returnedAt: null },
      { id: 'soon', dueAt: at(2).toISOString(), returnedAt: null },
    ];
    expect(sortLoans(loans).map((l) => l.id)).toEqual(['soon', 'later', 'returned']);
  });

  it('compares book codes however they are printed', () => {
    expect(normalizeBookCode('978-80-257-1949-7')).toBe('9788025719497');
    // An ISBN-10 is the same book as its ISBN-13.
    expect(normalizeBookCode('0-306-40615-2')).toBe('9780306406157');
    expect(codeMatchesBook({ isbn: '0306406152' }, '9780306406157')).toBe(true);
    expect(codeMatchesBook({ isbn: '9788025719497' }, '9788027419470')).toBe(false);
    expect(codeMatchesBook({ isbn: null }, '')).toBe(false);
    expect(borrowCodeProblem({ title: 'Hobit', isbn: null }, '9788025719497')).toMatch(/knihovník/);
    expect(borrowCodeProblem({ title: 'Hobit', isbn: '9788025719497' }, '9788027419470')).toMatch(/nepatří ke knize „Hobit“/);
    expect(borrowCodeProblem({ title: 'Hobit', isbn: '9788025719497' }, '9788025719497')).toBeNull();
  });

  it('keeps only a sound layout from the client', () => {
    const layout = sanitizeLayout({
      bookcases: [
        { id: 'a', name: '  Regál   A ', shelves: [{ id: 's1', name: 'Police 1' }, { id: 's1', name: 'twice' }, { id: 'bad id!', name: 'x' }] },
        { id: 'a', name: 'duplicate' },
        { id: 'b', name: '' },
        'junk',
      ],
      map: {
        room: { w: 100000, h: 400 },
        door: { x: 200, y: 400 },
        spots: { a: { x: 10, y: 10, w: 100, h: 50 }, ghost: { x: 0, y: 0, w: 10, h: 10 } },
        items: [{ id: 'desk', type: 'desk', x: 1, y: 2, w: 3, h: 4 }, { id: 'x', type: '<script>', x: 0, y: 0, w: 1, h: 1 }],
      },
    });
    expect(layout.bookcases).toEqual([{ id: 'a', name: 'Regál A', shelves: [{ id: 's1', name: 'Police 1' }] }]);
    expect(layout.map?.room).toEqual({ w: 5000, h: 400 });
    expect(Object.keys(layout.map!.spots)).toEqual(['a']);
    expect(layout.map?.items?.map((i) => i.id)).toEqual(['desk']);
    expect(bookLocation(layout, 's1')).toBe('Regál A → Police 1');
    expect(bookLocation(layout, 'gone')).toBeNull();
    expect(parseLayout('{not json')).toEqual({ bookcases: [], map: null });
  });

  it('counts late fees per started day, up to the cap, and freezes them on return', () => {
    const due = new Date('2026-12-01T12:00:00Z');
    const rules = { lateFeePerDay: 3, lateFeeCap: 20 };
    expect(overdueDays(due, new Date('2026-12-01T11:00:00Z'))).toBe(0);
    expect(overdueDays(due, new Date('2026-12-01T13:00:00Z'))).toBe(1);
    expect(lateFee(rules, due, new Date('2026-12-03T13:00:00Z'))).toBe(9);
    expect(lateFee(rules, due, new Date('2026-12-30T13:00:00Z'))).toBe(20);
    expect(lateFee({ lateFeePerDay: 0, lateFeeCap: 0 }, due, new Date('2027-06-01'))).toBe(0);
    // Back in the library: the fee stays what it was on return.
    expect(loanFine({ dueAt: due, returnedAt: '2026-12-02T10:00:00Z', fine: 3 }, rules, new Date('2027-01-01'))).toBe(3);
    const loans = [
      { dueAt: due, returnedAt: '2026-12-02T10:00:00Z', fine: 3, finePaidAt: null },
      { dueAt: due, returnedAt: '2026-12-05T10:00:00Z', fine: 12, finePaidAt: '2026-12-06T10:00:00Z' },
      { dueAt: due, returnedAt: null },
    ];
    // The unpaid 3 Kč, plus 2 started days of the book still out.
    expect(unpaidFines(loans, rules, new Date('2026-12-02T13:00:00Z'))).toBe(3 + 6);
  });

  it('opens a membership for renewal in its last month', () => {
    const now = new Date('2026-11-30T12:00:00Z');
    const at = (days: number) => new Date(now.getTime() + days * 86_400_000).toISOString();
    expect(renewalState(null, now)).toBe('none');
    expect(renewalState({ status: 'ACTIVE', validUntil: null }, now)).toBe('none');
    expect(renewalState({ status: 'PENDING', validUntil: at(5) }, now)).toBe('none');
    expect(renewalState({ status: 'ACTIVE', validUntil: at(60) }, now)).toBe('early');
    expect(renewalState({ status: 'ACTIVE', validUntil: at(20) }, now)).toBe('open');
    expect(renewalState({ status: 'ACTIVE', validUntil: at(-3) }, now)).toBe('open');
    expect(renewalState({ status: 'ACTIVE', validUntil: at(20), renewalRequestedAt: at(-1) }, now)).toBe('requested');
  });
});
