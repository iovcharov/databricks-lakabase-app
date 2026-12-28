import type { Db } from './db';
import { fromPgError, HttpError, notFound } from './errors';

const ENTRY_COLUMNS = 'id, note_id, started_at, ended_at, comment';
const NOTE_FK = { '23503': 'Note not found', '23514': 'End time must be after start time' };

async function run<T>(fn: () => Promise<T>, messages: Record<string, string> = NOTE_FK): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw fromPgError(err, messages) ?? err;
  }
}

export async function listEntries(db: Db, noteId: number) {
  const { rows } = await db.query(
    `SELECT ${ENTRY_COLUMNS} FROM kb.time_entries WHERE note_id = $1 ORDER BY started_at DESC`,
    [noteId],
  );
  return rows;
}

export function startTimer(db: Db, noteId: number) {
  return run(
    async () => {
      // FOR SHARE makes a concurrent completeNote either finish first (no row inserted)
      // or see this timer and stop it.
      const { rows } = await db.query(
        `INSERT INTO kb.time_entries (note_id, started_at)
         SELECT id, NOW() FROM kb.notes WHERE id = $1 AND completed_at IS NULL FOR SHARE
         RETURNING ${ENTRY_COLUMNS}`,
        [noteId],
      );
      if (rows.length > 0) return rows[0];
      const note = await db.query('SELECT 1 FROM kb.notes WHERE id = $1', [noteId]);
      if (note.rows.length === 0) throw notFound('Note');
      throw new HttpError(409, 'This note is completed. Reopen it to track time.');
    },
    { ...NOTE_FK, '23505': 'A timer is already running for this note' },
  );
}

export async function stopTimer(db: Db, noteId: number) {
  const { rows } = await db.query(
    `UPDATE kb.time_entries SET ended_at = NOW()
     WHERE note_id = $1 AND ended_at IS NULL RETURNING ${ENTRY_COLUMNS}`,
    [noteId],
  );
  if (rows.length === 0) throw new HttpError(409, 'No timer is running for this note');
  return rows[0];
}

export function addManualEntry(db: Db, noteId: number, entry: { started_at: Date; ended_at: Date; comment: string }) {
  return run(async () => {
    const { rows } = await db.query(
      `INSERT INTO kb.time_entries (note_id, started_at, ended_at, comment)
       VALUES ($1, $2, $3, $4) RETURNING ${ENTRY_COLUMNS}`,
      [noteId, entry.started_at, entry.ended_at, entry.comment],
    );
    return rows[0];
  });
}

export function updateEntry(
  db: Db,
  entryId: number,
  patch: { started_at?: Date; ended_at?: Date; comment?: string },
) {
  return run(async () => {
    const { rows } = await db.query(
      `UPDATE kb.time_entries SET
         started_at = COALESCE($2, started_at),
         ended_at = COALESCE($3, ended_at),
         comment = COALESCE($4, comment)
       WHERE id = $1 RETURNING ${ENTRY_COLUMNS}`,
      [entryId, patch.started_at ?? null, patch.ended_at ?? null, patch.comment ?? null],
    );
    if (rows.length === 0) throw notFound('Time entry');
    return rows[0];
  });
}

export async function deleteEntry(db: Db, entryId: number): Promise<void> {
  const { rows } = await db.query('DELETE FROM kb.time_entries WHERE id = $1 RETURNING id', [entryId]);
  if (rows.length === 0) throw notFound('Time entry');
}
