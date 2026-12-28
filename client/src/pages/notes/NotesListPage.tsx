import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Card,
  CardContent,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
} from '@databricks/appkit-ui/react';
import { CheckCircle2, Plus, RotateCcw, Search, Trash2 } from 'lucide-react';
import { PriorityBadge } from '@/components/PriorityBadge';
import { TimeTotal } from '@/components/TimeTotal';
import {
  api,
  errorMessage,
  PRIORITIES,
  SORTS,
  type NoteSort,
  type NoteStatus,
  type NoteSummary,
  type Priority,
  type TagCount,
} from '@/lib/api';
import { formatDateTime, PRIORITY_LABEL } from '@/lib/format';
import { liveSeconds, useNow } from '@/lib/time';
import { cn } from '@/lib/utils';

const SORT_LABEL: Record<NoteSort, string> = {
  updated: 'Recently updated',
  created: 'Recently created',
  title: 'Title (A–Z)',
  priority: 'Priority (highest first)',
  completed: 'Recently completed',
};
const ALL = 'all';

type View = 'active' | 'archive';
const VIEW: Record<View, { status: NoteStatus; defaultSort: NoteSort; sorts: readonly NoteSort[] }> = {
  active: { status: 'active', defaultSort: 'updated', sorts: SORTS.filter((s) => s !== 'completed') },
  archive: { status: 'completed', defaultSort: 'completed', sorts: SORTS },
};

const isPriority = (v: string | null): v is Priority => PRIORITIES.some((p) => p === v);

interface Notice {
  text: string;
  link?: { to: string; label: string };
}

export function NotesListPage({ view = 'active' }: { view?: View }) {
  const config = VIEW[view];
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const tagsParam = params.get('tags') ?? '';
  const priorityParam = params.get('priority');
  const priority = isPriority(priorityParam) ? priorityParam : undefined;
  const sortParam = params.get('sort');
  const sort = config.sorts.find((s) => s === sortParam) ?? config.defaultSort;

  const [search, setSearch] = useState(q);
  const [notes, setNotes] = useState<NoteSummary[] | null>(null);
  const [tagCounts, setTagCounts] = useState<TagCount[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<NoteSummary | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const now = useNow(Boolean(notes?.some((n) => n.running_since)));

  const update = (key: string, value: string | undefined) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      if (search !== q) update('q', search.trim() || undefined);
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- debounce only on input changes
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    const tags = tagsParam ? tagsParam.split(',') : [];
    Promise.all([api.listNotes({ q, tags, priority, sort, status: config.status }), api.listTags(config.status)])
      .then(([n, t]) => {
        if (cancelled) return;
        setNotes(n);
        setTagCounts(t);
        setError(null);
      })
      .catch((err) => !cancelled && setError(errorMessage(err)));
    return () => {
      cancelled = true;
    };
  }, [q, tagsParam, priority, sort, config.status, reloadKey]);

  /** Runs a row action, then removes the row and reloads the tag counts. */
  const rowAction = async (note: NoteSummary, fn: () => Promise<unknown>, done: Notice) => {
    setBusyId(note.id);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotes((prev) => prev?.filter((n) => n.id !== note.id) ?? null);
      setNotice(done);
      setReloadKey((k) => k + 1);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const complete = (note: NoteSummary) =>
    rowAction(note, () => api.completeNote(note.id), {
      text: `Completed “${note.title}”${note.running_since ? ' and stopped its timer' : ''}.`,
      link: { to: '/archive', label: 'View Archive' },
    });
  const reopen = (note: NoteSummary) =>
    rowAction(note, () => api.reopenNote(note.id), {
      text: `Reopened “${note.title}”.`,
      link: { to: `/notes/${note.id}`, label: 'Open note' },
    });
  const remove = (note: NoteSummary) =>
    rowAction(note, () => api.deleteNote(note.id), { text: `Deleted “${note.title}”.` });

  const selectedTags = tagsParam ? tagsParam.split(',') : [];
  const toggleTag = (tag: string) => {
    const next = selectedTags.includes(tag) ? selectedTags.filter((t) => t !== tag) : [...selectedTags, tag];
    update('tags', next.join(',') || undefined);
  };
  const filtered = Boolean(q || selectedTags.length || priority);
  const loading = notes === null && !error;
  const archive = view === 'archive';

  return (
    <div className="max-w-6xl mx-auto grid gap-6 md:grid-cols-[14rem_1fr]">
      <aside className="space-y-2">
        <h2 className="text-sm font-semibold text-muted-foreground">Tags</h2>
        {tagCounts === null && !error && <Skeleton className="h-24 w-full" />}
        {tagCounts?.length === 0 && <p className="text-sm text-muted-foreground">No tags yet.</p>}
        <div className="flex flex-wrap gap-1 md:flex-col md:items-stretch">
          {tagCounts?.map((tag) => {
            const active = selectedTags.includes(tag.name);
            return (
              <button
                key={tag.name}
                type="button"
                onClick={() => toggleTag(tag.name)}
                aria-pressed={active}
                className={cn(
                  'flex items-center justify-between gap-2 rounded-md px-2 py-1 text-sm transition-colors',
                  active ? 'bg-primary text-primary-foreground' : 'hover:bg-muted',
                )}
              >
                <span className="truncate">#{tag.name}</span>
                <span className={cn('tabular-nums text-xs', active ? '' : 'text-muted-foreground')}>{tag.note_count}</span>
              </button>
            );
          })}
        </div>
      </aside>

      <section className="space-y-4 min-w-0">
        {archive && (
          <div>
            <h2 className="text-xl font-semibold">Archive</h2>
            <p className="text-sm text-muted-foreground">Completed notes. Reopen a note to move it back to Notes.</p>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-48">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={archive ? 'Search completed notes' : 'Search titles and content'}
              className="pl-8"
              aria-label="Search notes"
            />
          </div>
          <Select value={priority ?? ALL} onValueChange={(v) => update('priority', v === ALL ? undefined : v)}>
            <SelectTrigger className="w-40" aria-label="Filter by priority">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All priorities</SelectItem>
              {PRIORITIES.map((p) => (
                <SelectItem key={p} value={p}>{PRIORITY_LABEL[p]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={sort} onValueChange={(v) => update('sort', v === config.defaultSort ? undefined : v)}>
            <SelectTrigger className="w-52" aria-label="Sort notes">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {config.sorts.map((s) => (
                <SelectItem key={s} value={s}>{SORT_LABEL[s]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          {!archive && (
            <Button asChild>
              <Link to="/notes/new"><Plus className="h-4 w-4" /> New note</Link>
            </Button>
          )}
        </div>

        {selectedTags.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            Notes with all of:
            {selectedTags.map((t) => (
              <Badge key={t} variant="secondary">#{t}</Badge>
            ))}
            <Button variant="link" size="sm" className="h-auto p-0" onClick={() => update('tags', undefined)}>Clear</Button>
          </div>
        )}

        {error && <div className="text-destructive bg-destructive/10 p-3 rounded-md">{error}</div>}
        {notice && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/50 px-3 py-2 text-sm" role="status">
            <span>{notice.text}</span>
            {notice.link && (
              <Link to={notice.link.to} className="text-primary underline underline-offset-4">{notice.link.label}</Link>
            )}
          </div>
        )}

        {loading && (
          <div className="space-y-3">
            {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-24 w-full" />)}
          </div>
        )}

        {notes?.length === 0 && (
          <Empty className="border">
            <EmptyHeader>
              <EmptyTitle>
                {filtered ? 'No notes match these filters' : archive ? 'No completed notes' : 'No active notes'}
              </EmptyTitle>
              <EmptyDescription>
                {filtered
                  ? 'Try a different search, priority or tag.'
                  : archive
                    ? 'Notes you complete appear here with their completion date and total time.'
                    : 'Create a note. Link notes together with [[Note Title]].'}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              {filtered ? (
                <Button variant="outline" onClick={() => { setSearch(''); setParams({}, { replace: true }); }}>Clear filters</Button>
              ) : archive ? (
                <Button variant="outline" asChild><Link to="/">Go to Notes</Link></Button>
              ) : (
                <Button asChild><Link to="/notes/new">New note</Link></Button>
              )}
            </EmptyContent>
          </Empty>
        )}

        {notes && notes.length > 0 && (
          <>
            <p className="text-xs text-muted-foreground">{notes.length} {notes.length === 1 ? 'note' : 'notes'}</p>
            <ul className="space-y-3">
              {notes.map((note) => (
                <li key={note.id}>
                  <Card className="hover:bg-muted/50 transition-colors">
                    <CardContent className="flex gap-4">
                      <Link to={`/notes/${note.id}`} className="block flex-1 min-w-0 space-y-2">
                        <div className="flex items-center gap-2">
                          <h3 className="font-medium truncate">{note.title}</h3>
                          <PriorityBadge priority={note.priority} />
                        </div>
                        {note.excerpt && <p className="text-sm text-muted-foreground line-clamp-2">{note.excerpt}</p>}
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                          {archive && note.completed_at ? (
                            <span className="flex items-center gap-1">
                              <CheckCircle2 className="h-3 w-3" /> Completed {formatDateTime(note.completed_at)}
                            </span>
                          ) : (
                            <span>Updated {formatDateTime(note.updated_at)}</span>
                          )}
                          {note.tags.map((t) => <span key={t}>#{t}</span>)}
                        </div>
                      </Link>
                      <div className="flex shrink-0 flex-col items-end justify-between gap-2">
                        <TimeTotal
                          seconds={liveSeconds(note.tracked_seconds, note.running_since, now)}
                          running={Boolean(note.running_since)}
                          className="text-sm"
                        />
                        {archive ? (
                          <div className="flex gap-1">
                            <Button size="sm" variant="outline" disabled={busyId === note.id} onClick={() => void reopen(note)}>
                              <RotateCcw className="h-4 w-4" /> Reopen
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="hover:text-destructive"
                              disabled={busyId === note.id}
                              onClick={() => setDeleteTarget(note)}
                              aria-label={`Delete ${note.title}`}
                            >
                              <Trash2 className="h-4 w-4" /> Delete
                            </Button>
                          </div>
                        ) : (
                          <Button size="sm" variant="outline" disabled={busyId === note.id} onClick={() => void complete(note)}>
                            <CheckCircle2 className="h-4 w-4" /> Complete
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <AlertDialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleteTarget?.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes the note and its time entries. Links to it in other notes will become unresolved.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deleteTarget) void remove(deleteTarget);
                setDeleteTarget(null);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
