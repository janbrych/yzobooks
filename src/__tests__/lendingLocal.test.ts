import { describe, it, expect } from 'vitest';
import { DAY_MS, DEFAULT_RULES, bookLocation } from '@/lib/lending';
import { DEMO_APPROVAL_MS, LocalLending, createDemoState, memoryStorage } from '@/lib/lendingLocal';
import { acceptBookCode } from '@/lib/fastBarcode';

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
    await expect(reader.borrow(school.id, babicka.id, babicka.isbn!)).rejects.toThrow(/členem/);

    expect((await reader.join(school.id)).status).toBe('ACTIVE');
    const loan = await reader.borrow(school.id, babicka.id, babicka.isbn!);
    expect(new Date(loan.dueAt).getTime() - new Date(loan.borrowedAt).getTime()).toBe(21 * DAY_MS);
    await expect(reader.borrow(school.id, babicka.id, babicka.isbn!)).rejects.toThrow(/už máš/);

    // Copies out and the limit of three books at once.
    const detail = await reader.getLibrary(school.id);
    expect(detail.books.find((b) => b.id === babicka.id)).toMatchObject({ available: 2, myLoanId: loan.id });
    const free = detail.books.filter((b) => b.available > 0 && !b.myLoanId);
    await reader.borrow(school.id, free[0].id, free[0].isbn!);
    await reader.borrow(school.id, free[1].id, free[1].isbn!);
    await expect(reader.borrow(school.id, free[2].id, free[2].isbn!)).rejects.toThrow(/nejvýš 3 knihy/);

    // One renewal adds 21 days; a second one isn't allowed.
    time.advance(10 * DAY_MS);
    const renewed = await reader.renew(loan.id);
    expect(new Date(renewed.dueAt).getTime()).toBe(new Date(loan.dueAt).getTime() + 21 * DAY_MS);
    await expect(reader.renew(loan.id)).rejects.toThrow(/nejde dál/);

    // Overdue books block new loans until they're back.
    time.advance(40 * DAY_MS);
    await expect(reader.borrow(school.id, free[2].id, free[2].isbn!)).rejects.toThrow(/vypršela lhůta/);
    await expect(reader.renew(loan.id)).rejects.toThrow();
    for (const l of (await reader.myLoans()).filter((x) => !x.returnedAt)) await reader.returnLoan(l.id);
    const history = await reader.myLoans();
    expect(history.every((l) => l.returnedAt)).toBe(true);
    // Back, but late: the school's late fees (1 Kč a day, at most 20 Kč a
    // book) have to be paid at the desk first.
    expect(history.every((l) => l.fine > 0 && !l.finePaid)).toBe(true);
    await expect(reader.borrow(school.id, free[2].id, free[2].isbn!)).rejects.toThrow(/pokutu/);
  });

  it('shows when a fully borrowed title comes back', async () => {
    const { reader } = setup();
    const school = (await reader.listLibraries('lipami'))[0];
    const mloci = (await reader.getLibrary(school.id)).books.find((b) => b.title === 'Válka s mloky')!;
    expect(mloci.available).toBe(0);
    expect(mloci.nextFreeAt).not.toBeNull();
    await reader.join(school.id);
    await expect(reader.borrow(school.id, mloci.id, mloci.isbn!)).rejects.toThrow(/půjčené/);
  });

  it('keeps a paid membership pending until the (demo) librarian confirms it', async () => {
    const { reader, time } = setup();
    const city = (await reader.listLibraries('horni lhota'))[0];
    expect(city.membershipFee).toBe(120);
    expect((await reader.join(city.id)).status).toBe('PENDING');
    const book = (await reader.getLibrary(city.id)).books[0];
    await expect(reader.borrow(city.id, book.id, book.isbn!)).rejects.toThrow(/potvrdit knihovník/);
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
    await reader.addBook(lib.id, { title: 'Hobit', author: 'J. R. R. Tolkien', isbn: '9788025719497', copies: 1 });
    await reader.addBook(lib.id, { title: 'hobit', author: 'j. r. r. tolkien', copies: 2 });
    let detail = await reader.getLibrary(lib.id);
    expect(detail.books).toHaveLength(1);
    expect(detail.books[0].copies).toBe(3);

    // The librarian joins at once even though the membership is paid.
    expect((await reader.join(lib.id)).status).toBe('ACTIVE');
    // Borrowing takes the scanned barcode, printed with hyphens or not.
    const loan = await reader.borrow(lib.id, detail.books[0].id, '978-80-257-1949-7');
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

  it('lends a book only for the barcode of that very book', async () => {
    const { reader } = setup();
    const school = (await reader.listLibraries('lipami'))[0];
    await reader.join(school.id);
    const books = (await reader.getLibrary(school.id)).books;
    const babicka = books.find((b) => b.title === 'Babička')!;
    const krysar = books.find((b) => b.title === 'Krysař')!;
    await expect(reader.borrow(school.id, babicka.id, '')).rejects.toThrow(/naskenuj/i);
    await expect(reader.borrow(school.id, babicka.id, krysar.isbn!)).rejects.toThrow(/nepatří ke knize „Babička“/);
    expect((await reader.getLibrary(school.id)).books.find((b) => b.id === babicka.id)?.available).toBe(3);
    await expect(reader.borrow(school.id, babicka.id, babicka.isbn!)).resolves.toMatchObject({ title: 'Babička' });
  });

  it('leaves a book without a barcode to the librarian', async () => {
    const { reader } = setup();
    const lib = await reader.createLibrary({ name: 'Třídní knihovna', city: null, address: null, description: null, ...DEFAULT_RULES });
    await reader.addBook(lib.id, { title: 'Stará kniha' });
    await reader.join(lib.id);
    const [book] = (await reader.getLibrary(lib.id)).books;
    await expect(reader.borrow(lib.id, book.id, '9788025719497')).rejects.toThrow(/knihovník/);
  });

  it('lets the librarian lay out bookcases and shelves and place every book', async () => {
    const { reader } = setup();
    const lib = await reader.createLibrary({ name: 'Knihovna 6.A', city: null, address: null, description: null, ...DEFAULT_RULES });
    const layout = {
      bookcases: [{ id: 'case_a', name: 'Regál A', shelves: [{ id: 'shelf_1', name: 'Police 1' }, { id: 'shelf_2', name: 'Police 2' }] }],
      map: { room: { w: 600, h: 400 }, door: { x: 300, y: 400 }, spots: { case_a: { x: 50, y: 50, w: 300, h: 50 } } },
    };
    await reader.setLayout(lib.id, layout);
    await reader.addBook(lib.id, { title: 'Krysař', author: 'Viktor Dyk', isbn: '9788027419470', shelfId: 'shelf_2' });
    let detail = await reader.getLibrary(lib.id);
    expect(detail.layout.map?.spots.case_a).toEqual({ x: 50, y: 50, w: 300, h: 50 });
    expect(bookLocation(detail.layout, detail.books[0].shelfId)).toBe('Regál A → Police 2');

    await reader.setBookShelf(lib.id, detail.books[0].id, 'shelf_1');
    await expect(reader.setBookShelf(lib.id, detail.books[0].id, 'nowhere')).rejects.toThrow(/police/);
    detail = await reader.getLibrary(lib.id);
    expect(bookLocation(detail.layout, detail.books[0].shelfId)).toBe('Regál A → Police 1');

    // A shelf taken out of the layout takes its books' place with it.
    await reader.setLayout(lib.id, { ...layout, bookcases: [{ ...layout.bookcases[0], shelves: [layout.bookcases[0].shelves[1]] }] });
    expect((await reader.getLibrary(lib.id)).books[0].shelfId).toBeNull();

    const school = (await reader.listLibraries('lipami'))[0];
    await expect(reader.setLayout(school.id, layout)).rejects.toThrow(/jen knihovník/);
    await expect(reader.setBookShelf(school.id, 'demo_book_1', null)).rejects.toThrow(/jen knihovník/);
  });

  it('shows readers where every demo book stands, with real barcodes', async () => {
    const { reader } = setup();
    for (const summary of await reader.listLibraries('')) {
      const detail = await reader.getLibrary(summary.id);
      for (const book of detail.books) {
        expect(bookLocation(detail.layout, book.shelfId)).toBeTruthy();
        expect(acceptBookCode(book.isbn)).toBe(book.isbn);
      }
    }
    const school = (await reader.listLibraries('lipami'))[0];
    expect((await reader.getLibrary(school.id)).layout.map).not.toBeNull();
  });

  it('adds barcodes and bookcases to demo libraries saved before they had them', async () => {
    const time = clock();
    const old = createDemoState(time.now());
    for (const lib of old.libraries) delete lib.layout;
    for (const book of old.books) {
      book.isbn = null;
      delete book.shelfId;
    }
    const reader = new LocalLending(memoryStorage(old), time.now);
    const school = (await reader.listLibraries('lipami'))[0];
    const detail = await reader.getLibrary(school.id);
    expect(detail.layout.bookcases.length).toBeGreaterThan(0);
    expect(detail.books.every((b) => b.isbn && b.shelfId)).toBe(true);
  });

  it('charges late fees: growing while out, fixed on return, settled by the librarian', async () => {
    const { reader, time } = setup();
    const lib = await reader.createLibrary({
      name: 'Knihovna s pokutami',
      city: null,
      address: null,
      description: null,
      ...DEFAULT_RULES,
      loanDays: 7,
      lateFeePerDay: 2,
      lateFeeCap: 10,
    });
    await reader.addBook(lib.id, { title: 'Krysař', author: 'Viktor Dyk', isbn: '9788027419470', copies: 2 });
    await reader.addBook(lib.id, { title: 'R.U.R.', author: 'Karel Čapek', isbn: '9788027713684' });
    await reader.join(lib.id);
    let books = (await reader.getLibrary(lib.id)).books;
    const loan = await reader.borrow(lib.id, books[0].id, books[0].isbn!);
    expect(loan.fine).toBe(0);

    time.advance(9 * DAY_MS); // two days late
    expect((await reader.myLoans())[0]).toMatchObject({ fine: 4, finePaid: false, lateFeePerDay: 2 });
    time.advance(30 * DAY_MS);
    expect((await reader.myLoans())[0].fine).toBe(10); // the cap
    await reader.returnLoan(loan.id);
    time.advance(30 * DAY_MS);
    expect((await reader.myLoans())[0].fine).toBe(10);

    const mine = (await reader.myLibraries()).find((l) => l.id === lib.id)!;
    expect(mine).toMatchObject({ unpaidFines: 10, activeLoans: 0 });
    books = (await reader.getLibrary(lib.id)).books;
    await expect(reader.borrow(lib.id, books[1].id, books[1].isbn!)).rejects.toThrow(/pokutu 10 Kč/);

    const detail = await reader.getLibrary(lib.id);
    const member = detail.members![0];
    expect(member.unpaidFines).toBe(10);
    await reader.settleFines(lib.id, member.id);
    expect((await reader.getLibrary(lib.id)).members![0].unpaidFines).toBe(0);
    expect((await reader.myLoans())[0].finePaid).toBe(true);
    await expect(reader.borrow(lib.id, books[1].id, books[1].isbn!)).resolves.toBeTruthy();
  });

  it('renews a free membership at once and a paid one after the librarian confirms', async () => {
    const { reader, time } = setup();
    const [city, school] = await reader.listLibraries('');
    await reader.join(school.id);
    const until = new Date((await reader.getLibrary(school.id)).membership!.validUntil!);
    await expect(reader.requestRenewal(school.id)).rejects.toThrow(/posledním měsíci/);

    time.advance(until.getTime() - time.now().getTime() - 10 * DAY_MS);
    const renewed = await reader.requestRenewal(school.id);
    expect(new Date(renewed.validUntil!).getTime()).toBeGreaterThan(until.getTime());
    expect(renewed.renewalRequestedAt).toBeNull();

    await reader.join(city.id);
    time.advance(DEMO_APPROVAL_MS + 1);
    const cityUntil = new Date((await reader.getLibrary(city.id)).membership!.validUntil!);
    time.advance(cityUntil.getTime() - time.now().getTime() - 5 * DAY_MS);
    const requested = await reader.requestRenewal(city.id);
    expect(requested.renewalRequestedAt).not.toBeNull();
    expect(requested.validUntil).toBe(cityUntil.toISOString());
    // The demo librarian confirms the payment a moment later.
    time.advance(DEMO_APPROVAL_MS + 1);
    const confirmed = (await reader.getLibrary(city.id)).membership!;
    expect(confirmed.renewalRequestedAt).toBeNull();
    expect(new Date(confirmed.validUntil!).getTime()).toBeGreaterThan(cityUntil.getTime());
  });

  it('keeps each profile on the device apart, under its own name', async () => {
    const { storage, time } = setup();
    const ema = new LocalLending(storage, time.now, 'profile_ema', 'Ema · 4.A');
    const ondra = new LocalLending(storage, time.now, 'profile_ondra', 'Ondra');
    const lib = await ema.createLibrary({ name: 'Rodinná knihovna', city: null, address: null, description: null, ...DEFAULT_RULES, requiresApproval: false });
    await ema.join(lib.id);
    expect((await ondra.getLibrary(lib.id)).membership).toBeNull();
    await ondra.join(lib.id);
    expect((await ondra.myLibraries()).map((l) => l.id)).toContain(lib.id);
    expect((await ema.getLibrary(lib.id)).members!.map((m) => m.userName).sort()).toEqual(['Ema · 4.A (ty)', 'Ondra']);

    // A renamed profile shows under its new name.
    const renamed = new LocalLending(storage, time.now, 'profile_ondra', 'Ondřej · 2.B');
    await renamed.getLibrary(lib.id);
    expect((await ema.getLibrary(lib.id)).members!.map((m) => m.userName).sort()).toEqual(['Ema · 4.A (ty)', 'Ondřej · 2.B']);
  });
});
