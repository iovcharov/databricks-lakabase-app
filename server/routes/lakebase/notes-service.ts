import { chunkNote } from './chunking';
import { withTransaction, type Db, type DbPool, type TxClient } from './db';
import { fromPgError, HttpError, notFound } from './errors';
import { toVectorLiteral, type ModelClient } from './models';
import { parseWikiLinks, renameWikiLinks } from './wikilinks';

export const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const SORTS = ['updated', 'created', 'title', 'priority', 'completed'] as const;
export type NoteSort = (typeof SORTS)[number];

export const STATUSES = ['active', 'completed'] as const;
export type NoteStatus = (typeof STATUSES)[number];

export interface NoteInput {
  title: string;
  content: string;
  priority: Priority;
  tags: string[];
}

export interface ListFilters {
  q?: string;
  tags: string[];
  priority?: Priority;
  sort: NoteSort;
  status: NoteStatus;
}

const TITLE_CONFLICT = { '23505': 'A note with this title already exists' };

export function normalizeTags(tags: string[]): string[] {
  return [...new Set(tags.map((t) => t.trim().toLowerCase()).filter(Boolean))];
}

async function syncTags(client: TxClient, noteId: number, tags: string[]): Promise<void> {
  const names = normalizeTags(tags);
  await client.query('DELETE FROM kb.note_tags WHERE note_id = $1', [noteId]);
  if (names.length > 0) {
    await client.query('INSERT INTO kb.tags (name) SELECT unnest($1::text[]) ON CONFLICT (name) DO NOTHING', [names]);
    await client.query(
      'INSERT INTO kb.note_tags (note_id, tag_id) SELECT $1, id FROM kb.tags WHERE name = ANY($2::text[])',
      [noteId, names],
    );
  }
  await client.query('DELETE FROM kb.tags t WHERE NOT EXISTS (SELECT 1 FROM kb.note_tags nt WHERE nt.tag_id = t.id)');
}

/** Replaces the note's outgoing links with those found in `content`, resolving targets by title. */
async function rebuildLinks(client: TxClient, noteId: number, content: string): Promise<void> {
  await client.query('DELETE FROM kb.note_links WHERE source_note_id = $1', [noteId]);
  const titles = parseWikiLinks(content);
  if (titles.length === 0) return;
  await client.query(
    `INSERT INTO kb.note_links (source_note_id, target_title, target_note_id)
     SELECT $1, t.title, n.id
     FROM unnest($2::text[]) AS t(title)
     LEFT JOIN kb.notes n ON lower(n.title) = lower(t.title)`,
    [noteId, titles],
  );
}

/** Points unresolved links whose title matches this note at it. */
async function resolveLinksTo(client: TxClient, noteId: number, title: string): Promise<void> {
  await client.query(
    `UPDATE kb.note_links SET target_note_id = $1
     WHERE target_note_id IS NULL AND lower(target_title) = lower($2)`,
    [noteId, title],
  );
}

async function reembed(
  client: TxClient,
  models: ModelClient,
  noteId: number,
  title: string,
  content: string,
): Promise<void> {
  const chunks = chunkNote(title, content);
  const embeddings = await models.embed(chunks);
  await client.query('DELETE FROM kb.note_chunks WHERE note_id = $1', [noteId]);
  await client.query(
    `INSERT INTO kb.note_chunks (note_id, chunk_index, content, embedding)
     SELECT $1, c.idx - 1, c.content, c.embedding::vector
     FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS c(content, embedding, idx)`,
    [noteId, chunks, embeddings.map(toVectorLiteral)],
  );
}

async function assertTitleAvailable(client: TxClient, title: string, exceptId?: number): Promise<void> {
  const { rows } = await client.query(
    'SELECT 1 FROM kb.notes WHERE lower(title) = lower($1) AND id IS DISTINCT FROM $2',
    [title, exceptId ?? null],
  );
  if (rows.length > 0) throw new HttpError(409, TITLE_CONFLICT['23505']);
}

async function translatePgErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw fromPgError(err, TITLE_CONFLICT) ?? err;
  }
}

export function createNote(pool: DbPool, models: ModelClient, input: NoteInput): Promise<{ id: number }> {
  return translatePgErrors(() =>
    withTransaction(pool, async (client) => {
      await assertTitleAvailable(client, input.title);
      const { rows } = await client.query<{ id: number }>(
        'INSERT INTO kb.notes (title, content, priority) VALUES ($1, $2, $3) RETURNING id',
        [input.title, input.content, input.priority],
      );
      const id = rows[0].id;
      await syncTags(client, id, input.tags);
      await rebuildLinks(client, id, input.content);
      await resolveLinksTo(client, id, input.title);
      await reembed(client, models, id, input.title, input.content);
      return { id };
    }),
  );
}

export interface UpdateResult {
  id: number;
  /** Other notes whose content was rewritten because this note was renamed. */
  updated_linking_notes: number;
}

export function updateNote(
  pool: DbPool,
  models: ModelClient,
  id: number,
  patch: Partial<NoteInput>,
): Promise<UpdateResult> {
  return translatePgErrors(() =>
    withTransaction(pool, async (client) => {
      const { rows } = await client.query<{ title: string; content: string; priority: Priority }>(
        'SELECT title, content, priority FROM kb.notes WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (rows.length === 0) throw notFound('Note');
      const current = rows[0];

      const newTitle = patch.title ?? current.title;
      const renamed = newTitle !== current.title;
      let newContent = patch.content ?? current.content;
      let linkingNotes: { id: number; title: string; content: string }[] = [];

      if (renamed) {
        await assertTitleAvailable(client, newTitle, id);
        newContent = renameWikiLinks(newContent, current.title, newTitle);
        const linking = await client.query<{ id: number; title: string; content: string }>(
          `SELECT n.id, n.title, n.content FROM kb.notes n
           WHERE n.id <> $1
             AND EXISTS (SELECT 1 FROM kb.note_links l WHERE l.source_note_id = n.id AND l.target_note_id = $1)
           ORDER BY n.id
           FOR UPDATE`,
          [id],
        );
        linkingNotes = linking.rows;
      }

      await client.query(
        'UPDATE kb.notes SET title = $2, content = $3, priority = $4, updated_at = NOW() WHERE id = $1',
        [id, newTitle, newContent, patch.priority ?? current.priority],
      );
      if (patch.tags) await syncTags(client, id, patch.tags);

      if (renamed || newContent !== current.content) {
        await rebuildLinks(client, id, newContent);
      }

      if (renamed) {
        for (const note of linkingNotes) {
          const rewritten = renameWikiLinks(note.content, current.title, newTitle);
          await client.query('UPDATE kb.notes SET content = $2, updated_at = NOW() WHERE id = $1', [note.id, rewritten]);
          // Also resolves any [[newTitle]] links this note already had.
          await rebuildLinks(client, note.id, rewritten);
          await reembed(client, models, note.id, note.title, rewritten);
        }
        await resolveLinksTo(client, id, newTitle);
      }

      if (renamed || newContent !== current.content) {
        await reembed(client, models, id, newTitle, newContent);
      }

      return { id, updated_linking_notes: linkingNotes.length };
    }),
  );
}

export async function deleteNote(db: Db, id: number): Promise<void> {
  const { rows } = await db.query('DELETE FROM kb.notes WHERE id = $1 RETURNING id', [id]);
  if (rows.length === 0) throw notFound('Note');
  await db.query('DELETE FROM kb.tags t WHERE NOT EXISTS (SELECT 1 FROM kb.note_tags nt WHERE nt.tag_id = t.id)');
}

const TAGS_SUBQUERY = `COALESCE((
  SELECT array_agg(t.name ORDER BY t.name) FROM kb.note_tags nt JOIN kb.tags t ON t.id = nt.tag_id
  WHERE nt.note_id = n.id), '{}') AS tags`;

const TIME_SUBQUERY = `
  (SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (te.ended_at - te.started_at))), 0)::float8
   FROM kb.time_entries te WHERE te.note_id = n.id AND te.ended_at IS NOT NULL) AS tracked_seconds,
  (SELECT te.started_at FROM kb.time_entries te WHERE te.note_id = n.id AND te.ended_at IS NULL) AS running_since`;

const ORDER_BY: Record<NoteSort, string> = {
  updated: 'n.updated_at DESC',
  created: 'n.created_at DESC',
  title: 'lower(n.title) ASC',
  priority: `CASE n.priority WHEN 'urgent' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END DESC, n.updated_at DESC`,
  completed: 'n.completed_at DESC NULLS LAST, n.updated_at DESC',
};

export async function listNotes(db: Db, filters: ListFilters) {
  const tags = normalizeTags(filters.tags);
  const { rows } = await db.query(
    `SELECT n.id, n.title, n.priority, n.created_at, n.updated_at, n.completed_at,
            left(n.content, 200) AS excerpt, ${TAGS_SUBQUERY}, ${TIME_SUBQUERY}
     FROM kb.notes n
     WHERE (n.completed_at IS NOT NULL) = ($4::text = 'completed')
       AND ($1::text IS NULL OR strpos(lower(n.title), lower($1)) > 0 OR strpos(lower(n.content), lower($1)) > 0)
       AND ($2::text IS NULL OR n.priority = $2)
       AND (cardinality($3::text[]) = 0 OR (
         SELECT count(*) FROM kb.note_tags nt JOIN kb.tags t ON t.id = nt.tag_id
         WHERE nt.note_id = n.id AND t.name = ANY($3::text[])) = cardinality($3::text[]))
     ORDER BY ${ORDER_BY[filters.sort]}`,
    [filters.q?.trim() || null, filters.priority ?? null, tags, filters.status],
  );
  return rows;
}

export async function getNote(db: Db, id: number) {
  const { rows } = await db.query(
    `SELECT n.id, n.title, n.content, n.priority, n.created_at, n.updated_at, n.completed_at, ${TAGS_SUBQUERY}, ${TIME_SUBQUERY}
     FROM kb.notes n WHERE n.id = $1`,
    [id],
  );
  if (rows.length === 0) throw notFound('Note');
  const [links, backlinks] = await Promise.all([
    db.query(
      `SELECT target_title, target_note_id FROM kb.note_links WHERE source_note_id = $1 ORDER BY lower(target_title)`,
      [id],
    ),
    db.query(
      `SELECT n.id, n.title FROM kb.note_links l JOIN kb.notes n ON n.id = l.source_note_id
       WHERE l.target_note_id = $1 AND l.source_note_id <> $1 ORDER BY lower(n.title)`,
      [id],
    ),
  ]);
  return { ...rows[0], links: links.rows, backlinks: backlinks.rows };
}

export async function findNoteIdByTitle(db: Db, title: string): Promise<number> {
  const { rows } = await db.query<{ id: number }>('SELECT id FROM kb.notes WHERE lower(title) = lower($1)', [title]);
  if (rows.length === 0) throw notFound('Note');
  return rows[0].id;
}

/** Tags used by notes in the given view, with counts for that view only. */
export async function listTags(db: Db, status: NoteStatus) {
  const { rows } = await db.query(
    `SELECT t.name, count(*)::int AS note_count
     FROM kb.tags t
     JOIN kb.note_tags nt ON nt.tag_id = t.id
     JOIN kb.notes n ON n.id = nt.note_id
     WHERE (n.completed_at IS NOT NULL) = ($1::text = 'completed')
     GROUP BY t.name ORDER BY t.name`,
    [status],
  );
  return rows;
}

/** Stops the note's running timer and marks it completed. Re-completing keeps the original date. */
export function completeNote(pool: DbPool, id: number): Promise<{ id: number; completed_at: string }> {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query('SELECT 1 FROM kb.notes WHERE id = $1 FOR UPDATE', [id]);
    if (rows.length === 0) throw notFound('Note');
    await client.query('UPDATE kb.time_entries SET ended_at = NOW() WHERE note_id = $1 AND ended_at IS NULL', [id]);
    const updated = await client.query<{ completed_at: string }>(
      'UPDATE kb.notes SET completed_at = COALESCE(completed_at, NOW()) WHERE id = $1 RETURNING completed_at',
      [id],
    );
    return { id, completed_at: updated.rows[0].completed_at };
  });
}

export async function reopenNote(db: Db, id: number): Promise<{ id: number; completed_at: null }> {
  const { rows } = await db.query('UPDATE kb.notes SET completed_at = NULL WHERE id = $1 RETURNING id', [id]);
  if (rows.length === 0) throw notFound('Note');
  return { id, completed_at: null };
}
