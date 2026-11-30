import { LendingError } from '@/lib/lending';
import { asString, lendingResponse, readJson } from '@/lib/lendingRoute';
import {
  addCatalogBook,
  approveMember,
  borrowBook,
  deleteLibrary,
  getLibraryDetail,
  joinLibrary,
  leaveLibrary,
  removeCatalogBook,
  removeMember,
  requestRenewal,
  setBookShelf,
  setCopies,
  setLayout,
  settleFines,
  updateLibrary,
} from '@/lib/lendingServer';

type Context = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Context) {
  const { id } = await params;
  return lendingResponse(async (userId) => ({ library: await getLibraryDetail(userId, id) }));
}

// Librarian: change the name, address or lending rules.
export async function PUT(req: Request, { params }: Context) {
  const { id } = await params;
  return lendingResponse(async (userId) => {
    await updateLibrary(userId, id, await readJson(req));
    return { ok: true };
  });
}

export async function DELETE(_req: Request, { params }: Context) {
  const { id } = await params;
  return lendingResponse(async (userId) => {
    await deleteLibrary(userId, id);
    return { ok: true };
  });
}

// Everything else that happens in one library, picked by `action`.
export async function POST(req: Request, { params }: Context) {
  const { id } = await params;
  return lendingResponse(async (userId) => {
    const body = await readJson(req);
    switch (body.action) {
      case 'join':
        return { membership: await joinLibrary(userId, id) };
      case 'leave':
        await leaveLibrary(userId, id);
        break;
      case 'requestRenewal':
        return { membership: await requestRenewal(userId, id) };
      case 'settleFines':
        await settleFines(userId, id, asString(body.membershipId));
        break;
      case 'approve':
        await approveMember(userId, id, asString(body.membershipId));
        break;
      case 'removeMember':
        await removeMember(userId, id, asString(body.membershipId));
        break;
      case 'addBook':
        await addCatalogBook(userId, id, (body.book ?? {}) as Record<string, unknown>);
        break;
      case 'setCopies':
        await setCopies(userId, id, asString(body.bookId), body.copies);
        break;
      case 'removeBook':
        await removeCatalogBook(userId, id, asString(body.bookId));
        break;
      case 'setLayout':
        await setLayout(userId, id, body.layout);
        break;
      case 'setShelf':
        await setBookShelf(userId, id, asString(body.bookId), body.shelfId);
        break;
      case 'borrow':
        return { loan: await borrowBook(userId, id, asString(body.bookId), body.code) };
      default:
        throw new LendingError('Neznámá akce.');
    }
    return { ok: true };
  });
}
