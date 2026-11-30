import { describe, it, expect } from 'vitest';
import { DAY_MS, DEFAULT_RULES } from '@/lib/lending';
import { DEMO_APPROVAL_MS, LocalLending, memoryStorage } from '@/lib/lendingLocal';

// A clock the test can move forward.
function clock(start = new Date('2026-11-29T12:00:00Z')) {
  let t = start.getTime();
  return { now: () => new Date(t), advance: (ms: number) => (t += ms) };
}

function setup() {
  const time = clock();
  const storage = memoryStorage();
  const reader = new LocalLending(storage, time.now);
  return { time, storage, reader };
}

describe('on-device lending', () => {
  it('ships demo libraries and finds them without diacritics', async () => {
    const { reader } = setup();
    const all = await reader.listLibraries('');
    expect(all.map((l) => l.name)).toEqual(['Městská knihovna Horní Lhota', 'Školní knihovna ZŠ Pod Lipami']);
    expect((await reader.listLibraries('skolni')).map((l) => l.name)).toEqual(['Školní knihovna ZŠ Pod Lipami']);
  });

  it('runs a whole loan: join, borrow, limits, renew, return', async () => {
    const { reader, time } = setup();
    const school = (await reader.listLibraries('lipami'))[0];
    expect(school.requiresApproval).toBe(false);

    const babicka = (await reader.getLibrary(school.id)).books.find((b) => b.title === 'Babička')!;
    await expect(reader.borrow(school.id, babicka.id)).rejects.toThrow(/členem/);

    expect((await reader.join(school.id)).status).toBe('ACTIVE');
    const loan = await reader.borrow(school.id, babicka.id);
    expect(new Date(loan.dueAt).getTime() - new Date(loan.borrowedAt).getTime()).toBe(21 * DAY_MS);
    await expect(reader.borrow(school.id, babicka.id)).rejects.toThrow(/už máš/);

    // Copies out and the limit of three books at once.
    const detail = await reader.getLibrary(school.id);
    expect(detail.books.find((b) => b.id === babicka.id)).toMatchObject({ available: 2, myLoanId: loan.id });
    const free = detail.books.filter((b) => b.available > 0 && !b.myLoanId);
    await reader.borrow(school.id, free[0].id);
    await reader.borrow(school.id, free[1].id);
    await expect(reader.borrow(school.id, free[2].id)).rejects.toThrow(/nejvýš 3 knihy/);

    // One renewal adds 21 days; a second one isn't allowed.
    time.advance(10 * DAY_MS);
    const renewed = await reader.renew(loan.id);
    expect(new Date(renewed.dueAt).getTime()).toBe(new Date(loan.dueAt).getTime() + 21 * DAY_MS);
    await expect(reader.renew(loan.id)).rejects.toThrow(/nejde dál/);

    // Overdue books block new loans until they're back.
    time.advance(40 * DAY_MS);
    await expect(reader.borrow(school.id, free[2].id)).rejects.toThrow(/vypršela lhůta/);
    await expect(reader.renew(loan.id)).rejects.toThrow();
    for (const l of (await reader.myLoans()).filter((x) => !x.returnedAt)) await reader.returnLoan(l.id);
    const history = await reader.myLoans();
    expect(history.every((l) => l.returnedAt)).toBe(true);
    await expect(reader.borrow(school.id, free[2].id)).resolves.toBeTruthy();
  });

  it('shows when a fully borrowed title comes back', async () => {
    const { reader } = setup();
    const school = (await reader.listLibraries('lipami'))[0];
    const mloci = (await reader.getLibrary(school.id)).books.find((b) => b.title === 'Válka s mloky')!;
    expect(mloci.available).toBe(0);
    expect(mloci.nextFreeAt).not.toBeNull();
    await reader.join(school.id);
    await expect(reader.borrow(school.id, mloci.id)).rejects.toThrow(/půjčené/);
  });

  it('keeps a paid membership pending until the (demo) librarian confirms it', async () => {
    const { reader, time } = setup();
    const city = (await reader.listLibraries('horni lhota'))[0];
    expect(city.membershipFee).toBe(120);
    expect((await reader.join(city.id)).status).toBe('PENDING');
    const book = (await reader.getLibrary(city.id)).books[0];
    await expect(reader.borrow(city.id, book.id)).rejects.toThrow(/potvrdit knihovník/);
    time.advance(DEMO_APPROVAL_MS + 1);
    const detail = await reader.getLibrary(city.id);
    expect(detail.membership?.status).toBe('ACTIVE');
    expect(new Date(detail.membership!.validUntil!).getFullYear()).toBe(2027);
  });

  it('lets a founder run their own library as librarian', async () => {
    const { reader } = setup();
    const lib = await reader.createLibrary({
      name: 'Knihovna 7.B',
      city: 'ZŠ Test',
      address: null,
      description: null,
      ...DEFAULT_RULES,
      loanDays: 14,
      membershipFee: 30,
    });
    expect(lib.isOwner).toBe(true);
    await reader.addBook(lib.id, { title: 'Hobit', author: 'J. R. R. Tolkien', copies: 1 });
    await reader.addBook(lib.id, { title: 'hobit', author: 'j. r. r. tolkien', copies: 2 });
    let detail = await reader.getLibrary(lib.id);
    expect(detail.books).toHaveLength(1);
    expect(detail.books[0].copies).toBe(3);

    // The librarian joins at once even though the membership is paid.
    expect((await reader.join(lib.id)).status).toBe('ACTIVE');
    const loan = await reader.borrow(lib.id, detail.books[0].id);
    detail = await reader.getLibrary(lib.id);
    expect(detail.loans?.map((l) => l.id)).toEqual([loan.id]);
    expect(detail.members?.[0]).toMatchObject({ status: 'ACTIVE', activeLoans: 1 });
    await expect(reader.setCopies(lib.id, detail.books[0].id, 0)).rejects.toThrow(/aspoň jeden/);
    await expect(reader.removeBook(lib.id, detail.books[0].id)).rejects.toThrow(/půjčená/);
    await expect(reader.leave(lib.id)).rejects.toThrow(/vrať/);

    await reader.updateLibrary(lib.id, { loanDays: 30 });
    expect((await reader.getLibrary(lib.id)).loanDays).toBe(30);

    await reader.deleteLibrary(lib.id);
    expect(await reader.listLibraries('7.B')).toHaveLength(0);
    expect(await reader.myLoans()).toHaveLength(0);
  });

  it("refuses librarian actions in someone else's library", async () => {
    const { reader } = setup();
    const school = (await reader.listLibraries('lipami'))[0];
    await expect(reader.updateLibrary(school.id, { loanDays: 1 })).rejects.toThrow(/jen knihovník/);
    await expect(reader.addBook(school.id, { title: 'X' })).rejects.toThrow(/jen knihovník/);
    await expect(reader.deleteLibrary(school.id)).rejects.toThrow(/jen knihovník/);
  });

  it('persists between instances through the storage', async () => {
    const { storage, time } = setup();
    const a = new LocalLending(storage, time.now);
    const school = (await a.listLibraries('lipami'))[0];
    await a.join(school.id);
    const b = new LocalLending(storage, time.now);
    expect((await b.getLibrary(school.id)).membership?.status).toBe('ACTIVE');
  });
});
