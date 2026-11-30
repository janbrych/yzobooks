import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

// Server builds only (".server.ts", see next.config.ts). It used to be
// `force-static`, which empties cookies() — so it never saw a signed-in user.
export async function GET() {
  const currentUser = await getCurrentUser();
  if (!currentUser) {
    return NextResponse.json({ user: null }, { status: 200 });
  }

  const user = await prisma.user.findUnique({
    where: { id: currentUser.userId },
    select: { id: true, email: true, name: true },
  });

  return NextResponse.json({ user });
}
