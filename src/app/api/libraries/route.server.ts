// Server builds only (".server.ts", see next.config.ts): the static export for
// GitHub Pages has no API, and the app falls back to on-device lending there.
import { lendingResponse, readJson } from '@/lib/lendingRoute';
import { createLibrary, listLibraries, myLibraries } from '@/lib/lendingServer';

// `?mine=1`: the reader's own libraries (member or librarian) with what they owe.
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  if (params.get('mine')) return lendingResponse(async (userId) => ({ libraries: await myLibraries(userId) }));
  const query = params.get('q') ?? '';
  return lendingResponse(async (userId) => ({ libraries: await listLibraries(userId, query) }));
}

export async function POST(req: Request) {
  return lendingResponse(async (userId) => ({ library: await createLibrary(userId, await readJson(req)) }));
}
