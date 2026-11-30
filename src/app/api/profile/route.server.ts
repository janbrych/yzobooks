// Server builds only (".server.ts", see next.config.ts). The signed-in
// reader's profile: the name and class librarians see.
import { lendingResponse, readJson } from '@/lib/lendingRoute';
import { getProfile, updateProfile } from '@/lib/lendingServer';

export async function GET() {
  return lendingResponse(async (userId) => ({ profile: await getProfile(userId) }));
}

export async function PUT(req: Request) {
  return lendingResponse(async (userId) => ({ profile: await updateProfile(userId, await readJson(req)) }));
}
