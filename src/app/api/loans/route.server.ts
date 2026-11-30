import { lendingResponse } from '@/lib/lendingRoute';
import { myLoans } from '@/lib/lendingServer';

// The signed-in reader's loans: current ones plus the last 90 days of returns.
export async function GET() {
  return lendingResponse(async (userId) => ({ loans: await myLoans(userId) }));
}
