'use client';

import { useEffect, useState } from 'react';

// The current time, refreshed every `intervalMs` — loan countdowns tick once a
// second without each card running its own timer logic.
export function useNow(intervalMs = 1000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
