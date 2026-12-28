import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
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
import { Clock, Plus, Search, Timer } from 'lucide-react';
import { PriorityBadge } from '@/components/PriorityBadge';
import { api, errorMessage, PRIORITIES, SORTS, type NoteSort, type NoteSummary, type Priority, type TagCount } from '@/lib/api';
import { formatDateTime, formatDuration, PRIORITY_LABEL } from '@/lib/format';
import { cn } from '@/lib/utils';

const SORT_LABEL: Record<NoteSort, string> = {
  updated: 'Recently updated',
  created: 'Recently created',
  title: 'Title (A–Z)',
  priority: 'Priority (highest first)',
};
const ALL = 'all';

const isPriority = (v: string | null): v is Priority => PRIORITIES.some((p) => p === v);
const isSort = (v: string | null): v is NoteSort => SORTS.some((s) => s === v);

export function NotesListPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const tagsParam = params.get('tags') ?? '';
  const priorityParam = params.get('priority');
  const priority = isPriority(priorityParam) ? priorityParam : undefined;
  const sortParam = params.get('sort');
  const sort: NoteSort = isSort(sortParam) ? sortParam : 'updated';

  const [search, setSearch] = useState(q);
  const [notes, setNotes] = useState<NoteSummary[] | null>(null);
  const [tagCounts, setTagCounts] = useState<TagCount[] | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    Promise.all([api.listNotes({ q, tags, priority, sort }), api.listTags()])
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
  }, [q, tagsParam, priority, sort]);

  const selectedTags = tagsParam ? tagsParam.split(',') : [];
  const toggleTag = (tag: string) => {
    const next = selectedTags.includes(tag) ? selectedTags.filter((t) => t !== tag) : [...selectedTags, tag];
    update('tags', next.join(',') || undefined);
  };
  const filtered = Boolean(q || selectedTags.length || priority);
  const loading = notes === null && !error;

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
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-48">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search titles and content"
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
          <Select value={sort} onValueChange={(v) => update('sort', v === 'updated' ? undefined : v)}>
            <SelectTrigger className="w-52" aria-label="Sort notes">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SORTS.map((s) => (
                <SelectItem key={s} value={s}>{SORT_LABEL[s]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button asChild>
            <Link to="/notes/new"><Plus className="h-4 w-4" /> New note</Link>
          </Button>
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

        {loading && (
          <div className="space-y-3">
            {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-24 w-full" />)}
          </div>
        )}

        {notes?.length === 0 && (
          <Empty className="border">
            <EmptyHeader>
              <EmptyTitle>{filtered ? 'No notes match these filters' : 'No notes yet'}</EmptyTitle>
              <EmptyDescription>
                {filtered
                  ? 'Try a different search, priority or tag.'
                  : 'Create your first note. Link notes together with [[Note Title]].'}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              {filtered ? (
                <Button variant="outline" onClick={() => { setSearch(''); setParams({}, { replace: true }); }}>Clear filters</Button>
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
                  <Link to={`/notes/${note.id}`} className="block">
                    <Card className="hover:bg-muted/50 transition-colors">
                      <CardContent className="space-y-2">
                        <div className="flex items-center gap-2">
                          <h3 className="font-medium truncate flex-1">{note.title}</h3>
                          <PriorityBadge priority={note.priority} />
                        </div>
                        {note.excerpt && <p className="text-sm text-muted-foreground line-clamp-2">{note.excerpt}</p>}
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                          <span>Updated {formatDateTime(note.updated_at)}</span>
                          {note.running_since ? (
                            <span className="flex items-center gap-1 text-primary"><Timer className="h-3 w-3" /> Timer running</span>
                          ) : note.tracked_seconds > 0 ? (
                            <span className="flex items-center gap-1"><Clock className="h-3 w-3" /> {formatDuration(note.tracked_seconds)}</span>
                          ) : null}
                          {note.tags.map((t) => <span key={t}>#{t}</span>)}
                        </div>
                      </CardContent>
                    </Card>
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}
