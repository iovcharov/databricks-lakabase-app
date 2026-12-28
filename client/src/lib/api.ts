export const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const SORTS = ['updated', 'created', 'title', 'priority', 'completed'] as const;
export type NoteSort = (typeof SORTS)[number];

export type NoteStatus = 'active' | 'completed';

export interface NoteSummary {
  id: number;
  title: string;
  priority: Priority;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  excerpt: string;
  tags: string[];
  tracked_seconds: number;
  running_since: string | null;
}

export interface NoteLink {
  target_title: string;
  target_note_id: number | null;
}

export interface NoteDetail extends Omit<NoteSummary, 'excerpt'> {
  content: string;
  links: NoteLink[];
  backlinks: { id: number; title: string }[];
}

export interface NoteInput {
  title: string;
  content: string;
  priority: Priority;
  tags: string[];
}

export interface TagCount {
  name: string;
  note_count: number;
}

export interface TimeEntry {
  id: number;
  note_id: number;
  started_at: string;
  ended_at: string | null;
  comment: string;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface Source {
  index: number;
  note_id: number;
  title: string;
  excerpt: string;
  cited: boolean;
  completed_at: string | null;
}

export interface AskResult {
  answer: string;
  sources: Source[];
}

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    let message = res.statusText || `Request failed (${res.status})`;
    try {
      const data: unknown = await res.json();
      if (data && typeof data === 'object' && 'error' in data && typeof data.error === 'string') message = data.error;
    } catch {
      // Non-JSON error body; keep the status text.
    }
    throw new ApiError(res.status, message);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export interface ListParams {
  q?: string;
  tags?: string[];
  priority?: Priority;
  sort?: NoteSort;
  status?: NoteStatus;
}

export const api = {
  listNotes(params: ListParams) {
    const search = new URLSearchParams();
    if (params.q) search.set('q', params.q);
    if (params.tags?.length) search.set('tags', params.tags.join(','));
    if (params.priority) search.set('priority', params.priority);
    if (params.sort) search.set('sort', params.sort);
    if (params.status) search.set('status', params.status);
    return request<NoteSummary[]>('GET', `/api/notes?${search}`);
  },
  getNote: (id: number) => request<NoteDetail>('GET', `/api/notes/${id}`),
  findNoteByTitle: (title: string) =>
    request<{ id: number }>('GET', `/api/notes/by-title/${encodeURIComponent(title)}`),
  createNote: (input: NoteInput) => request<{ id: number }>('POST', '/api/notes', input),
  updateNote: (id: number, patch: Partial<NoteInput>) =>
    request<{ id: number; updated_linking_notes: number }>('PATCH', `/api/notes/${id}`, patch),
  deleteNote: (id: number) => request<void>('DELETE', `/api/notes/${id}`),
  completeNote: (id: number) => request<{ id: number; completed_at: string }>('POST', `/api/notes/${id}/complete`),
  reopenNote: (id: number) => request<{ id: number; completed_at: null }>('POST', `/api/notes/${id}/reopen`),
  listTags: (status: NoteStatus) => request<TagCount[]>('GET', `/api/tags?status=${status}`),

  listTime: (noteId: number) => request<TimeEntry[]>('GET', `/api/notes/${noteId}/time`),
  startTimer: (noteId: number) => request<TimeEntry>('POST', `/api/notes/${noteId}/time/start`),
  stopTimer: (noteId: number) => request<TimeEntry>('POST', `/api/notes/${noteId}/time/stop`),
  addTime: (noteId: number, entry: { started_at: string; duration_minutes: number; comment: string }) =>
    request<TimeEntry>('POST', `/api/notes/${noteId}/time`, entry),
  updateTime: (entryId: number, patch: { started_at?: string; ended_at?: string; comment?: string }) =>
    request<TimeEntry>('PATCH', `/api/time/${entryId}`, patch),
  deleteTime: (entryId: number) => request<void>('DELETE', `/api/time/${entryId}`),

  ask: (question: string, history: ChatTurn[]) =>
    request<AskResult>('POST', '/api/assistant/ask', { question, history }),
};

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong';
}
