import { useState } from 'react';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Skeleton,
} from '@databricks/appkit-ui/react';
import { Pencil, Play, Square, Trash2 } from 'lucide-react';
import { TimeTotal } from '@/components/TimeTotal';
import { api, errorMessage, type TimeEntry } from '@/lib/api';
import { formatDateTime, formatDuration, toLocalInputValue } from '@/lib/format';
import { entrySeconds } from '@/lib/time';

interface TimeTrackerProps {
  noteId: number;
  /** Owned by the note page so the header total and this card always agree. */
  entries: TimeEntry[] | null;
  totalSeconds: number;
  now: number;
  loadError: string | null;
  completed: boolean;
  /** Reloads entries after any change. */
  onChanged: () => Promise<void>;
}

export function TimeTracker({ noteId, entries, totalSeconds, now, loadError, completed, onChanged }: TimeTrackerProps) {
  const [actionError, setActionError] = useState<string | null>(null);
  const error = actionError ?? loadError;
  const [busy, setBusy] = useState(false);
  const [manualStart, setManualStart] = useState(() => toLocalInputValue(new Date()));
  const [manualMinutes, setManualMinutes] = useState('30');
  const [manualComment, setManualComment] = useState('');
  const [editing, setEditing] = useState<{ id: number; start: string; end: string; comment: string } | null>(null);

  const running = entries?.find((e) => e.ended_at === null);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      return true;
    } catch (err) {
      setActionError(errorMessage(err));
      return false;
    } finally {
      // Refresh after failures too, e.g. when another tab already stopped the timer.
      await onChanged();
      setBusy(false);
    }
  };

  const addManual = async (e: React.FormEvent) => {
    e.preventDefault();
    const minutes = Number(manualMinutes);
    if (!manualStart || !(minutes > 0)) {
      setActionError('Enter a start time and a positive duration');
      return;
    }
    const ok = await act(() =>
      api.addTime(noteId, {
        started_at: new Date(manualStart).toISOString(),
        duration_minutes: minutes,
        comment: manualComment.trim(),
      }),
    );
    if (ok) setManualComment('');
  };

  const saveEdit = async () => {
    if (!editing) return;
    const ok = await act(() =>
      api.updateTime(editing.id, {
        started_at: new Date(editing.start).toISOString(),
        ...(editing.end ? { ended_at: new Date(editing.end).toISOString() } : {}),
        comment: editing.comment.trim(),
      }),
    );
    if (ok) setEditing(null);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between text-base">
          <span>Time tracked</span>
          {entries ? <TimeTotal seconds={totalSeconds} running={Boolean(running)} /> : <span>…</span>}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && <div className="text-destructive bg-destructive/10 p-2 rounded-md text-sm">{error}</div>}

        {running ? (
          <Button className="w-full" variant="destructive" disabled={busy} onClick={() => void act(() => api.stopTimer(noteId))}>
            <Square className="h-4 w-4" /> Stop timer ({formatDuration(entrySeconds(running, now))})
          </Button>
        ) : (
          <Button className="w-full" disabled={busy || !entries || completed} onClick={() => void act(() => api.startTimer(noteId))}>
            <Play className="h-4 w-4" /> Start timer
          </Button>
        )}
        {completed && <p className="text-xs text-muted-foreground">This note is completed. Reopen it to start the timer. You can still add or correct entries.</p>}

        <form onSubmit={(e) => void addManual(e)} className="space-y-2 border-t pt-4">
          <p className="text-sm font-medium">Add time manually</p>
          <div className="grid grid-cols-[1fr_5rem] gap-2">
            <div>
              <Label htmlFor="manual-start" className="text-xs text-muted-foreground">Start</Label>
              <Input id="manual-start" type="datetime-local" value={manualStart} onChange={(e) => setManualStart(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="manual-minutes" className="text-xs text-muted-foreground">Minutes</Label>
              <Input id="manual-minutes" type="number" min={1} value={manualMinutes} onChange={(e) => setManualMinutes(e.target.value)} />
            </div>
          </div>
          <Input placeholder="Comment (optional)" value={manualComment} onChange={(e) => setManualComment(e.target.value)} aria-label="Comment" />
          <Button type="submit" variant="outline" size="sm" disabled={busy} className="w-full">Add entry</Button>
        </form>

        <div className="border-t pt-4 space-y-2">
          <p className="text-sm font-medium">Entries</p>
          {!entries && !error && <Skeleton className="h-10 w-full" />}
          {entries?.length === 0 && <p className="text-sm text-muted-foreground">No time logged yet.</p>}
          {entries?.map((entry) =>
            editing?.id === entry.id ? (
              <div key={entry.id} className="space-y-2 rounded-md border p-2">
                <Input type="datetime-local" aria-label="Start" value={editing.start} onChange={(e) => setEditing({ ...editing, start: e.target.value })} />
                <Input type="datetime-local" aria-label="End" value={editing.end} disabled={!entry.ended_at} onChange={(e) => setEditing({ ...editing, end: e.target.value })} />
                <Input aria-label="Comment" value={editing.comment} onChange={(e) => setEditing({ ...editing, comment: e.target.value })} />
                <div className="flex gap-2">
                  <Button size="sm" disabled={busy} onClick={() => void saveEdit()}>Save</Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
                </div>
              </div>
            ) : (
              <div key={entry.id} className="flex items-start gap-2 text-sm">
                <div className="flex-1 min-w-0">
                  <div className="tabular-nums">
                    {formatDuration(entrySeconds(entry, now))}
                    {!entry.ended_at && <span className="ml-2 text-primary">running</span>}
                  </div>
                  <div className="text-xs text-muted-foreground">{formatDateTime(entry.started_at)}</div>
                  {entry.comment && <div className="text-xs truncate">{entry.comment}</div>}
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  aria-label="Edit entry"
                  onClick={() =>
                    setEditing({
                      id: entry.id,
                      start: toLocalInputValue(new Date(entry.started_at)),
                      end: entry.ended_at ? toLocalInputValue(new Date(entry.ended_at)) : '',
                      comment: entry.comment,
                    })
                  }
                >
                  <Pencil className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 hover:text-destructive"
                  aria-label="Delete entry"
                  disabled={busy}
                  onClick={() => void act(() => api.deleteTime(entry.id))}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ),
          )}
        </div>
      </CardContent>
    </Card>
  );
}
