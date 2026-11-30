import { LendingError } from '@/lib/lending';
import { lendingResponse, readJson } from '@/lib/lendingRoute';
import { renewLoan, returnLoan } from '@/lib/lendingServer';

type Context = { params: Promise<{ id: string }> };

// The borrower or the library's librarian: { action: 'renew' | 'return' }.
export async function POST(req: Request, { params }: Context) {
  const { id } = await params;
  return lendingResponse(async (userId) => {
    const { action } = await readJson(req);
    if (action === 'renew') return { loan: await renewLoan(userId, id) };
    if (action === 'return') {
      await returnLoan(userId, id);
      return { ok: true };
    }
    throw new LendingError('Neznámá akce.');
  });
}
