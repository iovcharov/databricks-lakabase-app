import type { Application, Request, Response } from 'express';
import { z } from 'zod';
import { ask } from './assistant-service';
import type { DbPool } from './db';
import { HttpError } from './errors';
import { createModelClient, type ModelClient } from './models';
import {
  createNote,
  deleteNote,
  findNoteIdByTitle,
  getNote,
  listNotes,
  listTags,
  completeNote,
  PRIORITIES,
  reopenNote,
  SORTS,
  STATUSES,
  updateNote,
} from './notes-service';
import { initSchema } from './schema';
import { addManualEntry, deleteEntry, listEntries, startTimer, stopTimer, updateEntry } from './time-service';
import { INVALID_TITLE_CHARS, normalizeTitle } from './wikilinks';

interface AppKitWithLakebase {
  lakebase: { pool: DbPool };
  server: { extend(fn: (app: Application) => void): void };
}

const Title = z
  .string()
  .transform(normalizeTitle)
  .pipe(
    z
      .string()
      .min(1, 'Title is required')
      .max(200, 'Title is too long')
      .refine((t) => !INVALID_TITLE_CHARS.test(t), 'Title cannot contain [, ] or |'),
  );
const Tags = z.array(z.string().max(50)).max(50);

const NoteFields = {
  title: Title,
  content: z.string().max(200_000),
  priority: z.enum(PRIORITIES),
  tags: Tags,
};
const CreateNoteBody = z.object({
  ...NoteFields,
  content: NoteFields.content.default(''),
  priority: NoteFields.priority.default('medium'),
  tags: NoteFields.tags.default([]),
});
// Built without defaults: zod applies defaults even inside .partial(), which would reset omitted fields.
const UpdateNoteBody = z.object(NoteFields).partial().strict();

const csv = (v: unknown) => (typeof v === 'string' && v ? v.split(',') : []);
const ListQuery = z.object({
  q: z.string().optional(),
  tags: z.preprocess(csv, z.array(z.string())),
  priority: z.enum(PRIORITIES).optional(),
  sort: z.enum(SORTS).default('updated'),
  status: z.enum(STATUSES).default('active'),
});
const StatusQuery = z.object({ status: z.enum(STATUSES).default('active') });

const ManualEntryBody = z
  .object({
    started_at: z.coerce.date(),
    ended_at: z.coerce.date().optional(),
    duration_minutes: z.number().positive().max(24 * 60).optional(),
    comment: z.string().max(500).default(''),
  })
  .refine((b) => (b.ended_at === undefined) !== (b.duration_minutes === undefined), {
    message: 'Provide either ended_at or duration_minutes',
  });
const UpdateEntryBody = z
  .object({
    started_at: z.coerce.date().optional(),
    ended_at: z.coerce.date().optional(),
    comment: z.string().max(500).optional(),
  })
  .strict();

const AskBody = z.object({
  question: z.string().trim().min(1).max(2000),
  history: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(20_000) }))
    .max(50)
    .default([]),
});

function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError(400, result.error.issues.map((i) => i.message).join('; '));
  return result.data;
}

function idParam(req: Request, name = 'id'): number {
  const id = Number(req.params[name]);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, `Invalid ${name}`);
  return id;
}

function handle(label: string, fn: (req: Request, res: Response) => Promise<unknown>) {
  return async (req: Request, res: Response) => {
    try {
      const body = await fn(req, res);
      if (!res.headersSent) res.json(body);
    } catch (err) {
      if (err instanceof HttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error(`[kb] ${label} failed:`, err);
      res.status(500).json({ error: `${label} failed` });
    }
  };
}

export async function setupKnowledgeBaseRoutes(appkit: AppKitWithLakebase): Promise<void> {
  const db = appkit.lakebase.pool;
  try {
    await initSchema(db);
  } catch (err) {
    console.warn('[kb] Schema init failed:', (err as Error).message);
    console.warn('[kb] Routes will be registered but may return errors');
  }

  let models: ModelClient | undefined;
  const getModels = () => (models ??= createModelClient());

  appkit.server.extend((app) => {
    app.get(
      '/api/notes',
      handle('List notes', (req) => listNotes(db, parse(ListQuery, req.query))),
    );
    app.get(
      '/api/notes/by-title/:title',
      handle('Find note', async (req) => ({ id: await findNoteIdByTitle(db, String(req.params.title)) })),
    );
    app.get(
      '/api/notes/:id',
      handle('Get note', (req) => getNote(db, idParam(req))),
    );
    app.post(
      '/api/notes',
      handle('Create note', async (req, res) => {
        const note = await createNote(db, getModels(), parse(CreateNoteBody, req.body));
        res.status(201);
        return note;
      }),
    );
    app.patch(
      '/api/notes/:id',
      handle('Update note', (req) => updateNote(db, getModels(), idParam(req), parse(UpdateNoteBody, req.body))),
    );
    app.post(
      '/api/notes/:id/complete',
      handle('Complete note', (req) => completeNote(db, idParam(req))),
    );
    app.post(
      '/api/notes/:id/reopen',
      handle('Reopen note', (req) => reopenNote(db, idParam(req))),
    );
    app.delete(
      '/api/notes/:id',
      handle('Delete note', async (req, res) => {
        await deleteNote(db, idParam(req));
        res.status(204).send();
      }),
    );

    app.get(
      '/api/tags',
      handle('List tags', (req) => listTags(db, parse(StatusQuery, req.query).status)),
    );

    app.get(
      '/api/notes/:id/time',
      handle('List time entries', (req) => listEntries(db, idParam(req))),
    );
    app.post(
      '/api/notes/:id/time/start',
      handle('Start timer', (req) => startTimer(db, idParam(req))),
    );
    app.post(
      '/api/notes/:id/time/stop',
      handle('Stop timer', (req) => stopTimer(db, idParam(req))),
    );
    app.post(
      '/api/notes/:id/time',
      handle('Add time entry', async (req, res) => {
        const body = parse(ManualEntryBody, req.body);
        const ended_at = body.ended_at ?? new Date(body.started_at.getTime() + body.duration_minutes! * 60_000);
        const entry = await addManualEntry(db, idParam(req), { started_at: body.started_at, ended_at, comment: body.comment });
        res.status(201);
        return entry;
      }),
    );
    app.patch(
      '/api/time/:entryId',
      handle('Update time entry', (req) => updateEntry(db, idParam(req, 'entryId'), parse(UpdateEntryBody, req.body))),
    );
    app.delete(
      '/api/time/:entryId',
      handle('Delete time entry', async (req, res) => {
        await deleteEntry(db, idParam(req, 'entryId'));
        res.status(204).send();
      }),
    );

    app.post(
      '/api/assistant/ask',
      handle('Ask assistant', (req) => {
        const body = parse(AskBody, req.body);
        return ask(db, getModels(), body.question, body.history);
      }),
    );
  });
}
