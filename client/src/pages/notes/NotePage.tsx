import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from '@databricks/appkit-ui/react';
import { ArrowLeft, CheckCircle2, RotateCcw, Trash2 } from 'lucide-react';
import { MarkdownView } from '@/components/MarkdownView';
import { TagInput } from '@/components/TagInput';
import { TimeTotal } from '@/components/TimeTotal';
import { TimeTracker } from '@/components/TimeTracker';
import {
  ApiError,
  api,
  errorMessage,
  PRIORITIES,
  type NoteDetail,
  type NoteInput,
  type Priority,
  type TimeEntry,
} from '@/lib/api';
import { formatDateTime, PRIORITY_LABEL } from '@/lib/format';
import { liveSeconds, totalFromEntries, useNow } from '@/lib/time';

const EMPTY_FORM: NoteInput = { title: '', content: '', priority: 'medium', tags: [] };
const sameTags = (a: string[], b: string[]) => a.length === b.length && a.every((t, i) => t === b[i]);

/** Keyed by id so that navigating between notes remounts the page with fresh state. */
export function NotePageRoute() {
  const { id = 'new' } = useParams();
  return <NotePage key={id} id={id === 'new' ? null : Number(id)} />;
}

function NotePage({ id }: { id: number | null }) {
  const navigate = useNavigate();
  const [note, setNote] = useState<NoteDetail | null>(null);
  const [form, setForm] = useState<NoteInput>(EMPTY_FORM);
  const [tab, setTab] = useState(id === null ? 'edit' : 'preview');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [createTarget, setCreateTarget] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [entries, setEntries] = useState<TimeEntry[] | null>(null);
  const [timeError, setTimeError] = useState<string | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);

  const applyNote = (n: NoteDetail) => {
    setNote(n);
    setForm({ title: n.title, content: n.content, priority: n.priority, tags: n.tags });
  };

  useEffect(() => {
    if (id === null) return;
    if (!Number.isInteger(id) || id <= 0) {
      setLoadError('Invalid note id');
      return;
    }
    api
      .getNote(id)
      .then((n) => {
        applyNote(n);
        if (!n.content.trim()) setTab('edit');
      })
      .catch((err) => setLoadError(errorMessage(err)));
  }, [id]);

  const loadEntries = useCallback(async () => {
    if (id === null) return;
    try {
      setEntries(await api.listTime(id));
      setTimeError(null);
    } catch (err) {
      setTimeError(errorMessage(err));
    }
  }, [id]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  // Prefer the live entry list; fall back to the note's summary fields until it loads.
  const { finishedSeconds, runningSince } = entries
    ? totalFromEntries(entries)
    : { finishedSeconds: note?.tracked_seconds ?? 0, runningSince: note?.running_since ?? null };
  const now = useNow(runningSince !== null);
  const totalSeconds = liveSeconds(finishedSeconds, runningSince, now);
  const completed = Boolean(note?.completed_at);

  // Updates only the completion state, so unsaved edits in the form are kept.
  const setCompletion = async (complete: boolean) => {
    if (id === null || !note) return;
    setStatusBusy(true);
    setError(null);
    setInfo(null);
    try {
      const result = complete ? await api.completeNote(id) : await api.reopenNote(id);
      setNote({ ...note, completed_at: result.completed_at });
      await loadEntries();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setStatusBusy(false);
    }
  };

  const dirty =
    id === null
      ? Boolean(form.title.trim() || form.content.trim() || form.tags.length)
      : note !== null &&
        (form.title !== note.title ||
          form.content !== note.content ||
          form.priority !== note.priority ||
          !sameTags(form.tags, note.tags));

  const resolvedTitles = useMemo(
    () => new Set((note?.links ?? []).filter((l) => l.target_note_id !== null).map((l) => l.target_title.toLowerCase())),
    [note],
  );

  const save = async () => {
    setError(null);
    setInfo(null);
    if (!form.title.trim()) {
      setError('Title is required');
      return;
    }
    setSaving(true);
    try {
      if (id === null) {
        const created = await api.createNote(form);
        void navigate(`/notes/${created.id}`, { replace: true });
        return;
      }
      if (!note) return;
      const patch: Partial<NoteInput> = {};
      if (form.title !== note.title) patch.title = form.title;
      if (form.content !== note.content) patch.content = form.content;
      if (form.priority !== note.priority) patch.priority = form.priority;
      if (!sameTags(form.tags, note.tags)) patch.tags = form.tags;
      const result = await api.updateNote(id, patch);
      applyNote(await api.getNote(id));
      if (result.updated_linking_notes > 0) {
        const n = result.updated_linking_notes;
        setInfo(`Note renamed. Updated links in ${n} other ${n === 1 ? 'note' : 'notes'}.`);
      } else {
        setInfo('Saved.');
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const openWikiLink = async (title: string) => {
    if (dirty && !window.confirm('You have unsaved changes. Leave this note anyway?')) return;
    try {
      const target = await api.findNoteByTitle(title);
      void navigate(`/notes/${target.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setCreateTarget(title);
      else setError(errorMessage(err));
    }
  };

  const createLinkedNote = async () => {
    if (!createTarget) return;
    try {
      const created = await api.createNote({ title: createTarget, content: '', priority: 'medium', tags: [] });
      void navigate(`/notes/${created.id}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setCreateTarget(null);
    }
  };

  const remove = async () => {
    if (id === null) return;
    try {
      await api.deleteNote(id);
      void navigate(completed ? '/archive' : '/', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setConfirmDelete(false);
    }
  };

  if (loadError) {
    return (
      <div className="max-w-3xl mx-auto space-y-4">
        <div className="text-destructive bg-destructive/10 p-3 rounded-md">{loadError}</div>
        <Button variant="outline" asChild><Link to="/">Back to notes</Link></Button>
      </div>
    );
  }

  if (id !== null && !note) {
    return (
      <div className="max-w-6xl mx-auto space-y-4">
        <Skeleton className="h-10 w-1/2" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto space-y-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" asChild>
          {completed ? (
            <Link to="/archive"><ArrowLeft className="h-4 w-4" /> Archive</Link>
          ) : (
            <Link to="/"><ArrowLeft className="h-4 w-4" /> Notes</Link>
          )}
        </Button>
        {note && (
          <span className="text-xs text-muted-foreground">
            Created {formatDateTime(note.created_at)} · Updated {formatDateTime(note.updated_at)}
          </span>
        )}
        {id !== null && (
          <TimeTotal
            seconds={totalSeconds}
            running={runningSince !== null}
            label="Total"
            className="ml-auto rounded-md border px-3 py-1 text-sm"
          />
        )}
      </div>

      {note?.completed_at && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border bg-muted/50 px-4 py-2 text-sm">
          <CheckCircle2 className="h-4 w-4 text-success" />
          <span>Completed on {formatDateTime(note.completed_at)}. This note is in the Archive.</span>
          <Button size="sm" variant="outline" className="ml-auto" disabled={statusBusy} onClick={() => void setCompletion(false)}>
            <RotateCcw className="h-4 w-4" /> Reopen
          </Button>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <Card>
          <CardContent className="space-y-4">
            <Input
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="Note title"
              aria-label="Title"
              className="text-lg font-semibold h-11"
              autoFocus={id === null}
            />
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                <Label htmlFor="priority" className="text-sm text-muted-foreground">Priority</Label>
                <Select value={form.priority} onValueChange={(v) => setForm({ ...form, priority: v as Priority })}>
                  <SelectTrigger id="priority" className="w-32">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PRIORITIES.map((p) => (
                      <SelectItem key={p} value={p}>{PRIORITY_LABEL[p]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <TagInput tags={form.tags} onChange={(tags) => setForm({ ...form, tags })} />
            </div>

            <Tabs value={tab} onValueChange={setTab}>
              <TabsList>
                <TabsTrigger value="edit">Edit</TabsTrigger>
                <TabsTrigger value="preview">Preview</TabsTrigger>
              </TabsList>
              <TabsContent value="edit">
                <Textarea
                  value={form.content}
                  onChange={(e) => setForm({ ...form, content: e.target.value })}
                  placeholder={'Write in Markdown. Link to other notes with [[Note Title]] or [[Note Title|label]].'}
                  className="min-h-96 font-mono text-sm"
                  aria-label="Content"
                />
              </TabsContent>
              <TabsContent value="preview">
                <div className="min-h-96 rounded-md border p-4">
                  {form.content.trim() ? (
                    <MarkdownView content={form.content} resolvedTitles={resolvedTitles} onWikiLinkClick={(title) => void openWikiLink(title)} />
                  ) : (
                    <p className="text-sm text-muted-foreground">Nothing to preview yet. Switch to Edit to write this note.</p>
                  )}
                </div>
              </TabsContent>
            </Tabs>

            {error && <div className="text-destructive bg-destructive/10 p-3 rounded-md text-sm">{error}</div>}
            {info && !dirty && <div className="text-sm text-muted-foreground">{info}</div>}

            <div className="flex items-center gap-2">
              <Button onClick={() => void save()} disabled={saving || !dirty}>
                {saving ? 'Saving…' : id === null ? 'Create note' : 'Save'}
              </Button>
              {dirty && id !== null && (
                <Button variant="ghost" disabled={saving} onClick={() => note && applyNote(note)}>Discard changes</Button>
              )}
              {id !== null && !completed && (
                <Button variant="outline" disabled={statusBusy} onClick={() => void setCompletion(true)}>
                  <CheckCircle2 className="h-4 w-4" /> Complete
                </Button>
              )}
              {id !== null && (
                <Button variant="ghost" className="ml-auto text-muted-foreground hover:text-destructive" onClick={() => setConfirmDelete(true)}>
                  <Trash2 className="h-4 w-4" /> Delete
                </Button>
              )}
            </div>
            {saving && <p className="text-xs text-muted-foreground">Saving also updates the assistant&apos;s search index for this note.</p>}
          </CardContent>
        </Card>

        <div className="space-y-6">
          {id !== null && (
            <TimeTracker
              noteId={id}
              entries={entries}
              totalSeconds={totalSeconds}
              now={now}
              loadError={timeError}
              completed={completed}
              onChanged={loadEntries}
            />
          )}

          {note && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Backlinks</CardTitle>
              </CardHeader>
              <CardContent>
                {note.backlinks.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No other notes link here yet.</p>
                ) : (
                  <ul className="space-y-1">
                    {note.backlinks.map((b) => (
                      <li key={b.id}>
                        <Link to={`/notes/${b.id}`} className="text-sm text-primary underline-offset-4 hover:underline">
                          {b.title}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      <AlertDialog open={createTarget !== null} onOpenChange={(open) => !open && setCreateTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Create “{createTarget}”?</AlertDialogTitle>
            <AlertDialogDescription>No note with this title exists yet. Create it now?</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void createLinkedNote()}>Create note</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{note?.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This deletes the note and its time entries. Links to it in other notes will become unresolved.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void remove()}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
