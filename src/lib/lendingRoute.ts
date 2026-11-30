import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { LendingError } from '@/lib/lending';

// Runs a lending API call for the signed-in user and turns rule violations
// (LendingError) into JSON errors the UI shows as they are.
export async function lendingResponse(run: (userId: string) => Promise<unknown>): Promise<NextResponse> {
  const session = await getCurrentUser();
  // A token can outlive its account (e.g. after a database reset).
  const user = session && (await prisma.user.findUnique({ where: { id: session.userId }, select: { id: true } }));
  if (!user) return NextResponse.json({ error: 'Pro sdílené knihovny se přihlas.' }, { status: 401 });
  try {
    return NextResponse.json(await run(user.id));
  } catch (err) {
    if (err instanceof LendingError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error('Lending API error:', err);
    return NextResponse.json({ error: 'Něco se pokazilo, zkus to znovu.' }, { status: 500 });
  }
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new LendingError('Neplatný požadavek.');
  return body as Record<string, unknown>;
}

export const asString = (value: unknown) => (typeof value === 'string' ? value : '');
