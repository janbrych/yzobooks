// Server builds only (".server.ts", see next.config.ts): the static export for
// GitHub Pages has no API, and the app falls back to on-device lending there.
import { lendingResponse, readJson } from '@/lib/lendingRoute';
import { createLibrary, listLibraries } from '@/lib/lendingServer';

export async function GET(req: Request) {
  const query = new URL(req.url).searchParams.get('q') ?? '';
  return lendingResponse(async (userId) => ({ libraries: await listLibraries(userId, query) }));
}

export async function POST(req: Request) {
  return lendingResponse(async (userId) => ({ library: await createLibrary(userId, await readJson(req)) }));
}
