import { useEffect, useState } from 'react';
import type { TimeEntry } from './api';

/** Current time in ms, re-rendering every second while `active`. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/** Total tracked time: finished entries plus the running timer's elapsed time. */
export function liveSeconds(finishedSeconds: number, runningSince: string | null, now: number): number {
  const running = runningSince ? Math.max(0, (now - new Date(runningSince).getTime()) / 1000) : 0;
  return finishedSeconds + running;
}

export function entrySeconds(entry: TimeEntry, now: number): number {
  const end = entry.ended_at ? new Date(entry.ended_at).getTime() : now;
  return Math.max(0, (end - new Date(entry.started_at).getTime()) / 1000);
}

export function totalFromEntries(entries: TimeEntry[]): { finishedSeconds: number; runningSince: string | null } {
  let finishedSeconds = 0;
  let runningSince: string | null = null;
  for (const e of entries) {
    if (e.ended_at) finishedSeconds += entrySeconds(e, 0);
    else runningSince = e.started_at;
  }
  return { finishedSeconds, runningSince };
}
