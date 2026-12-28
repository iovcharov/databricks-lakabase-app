import type { Db } from './db';

export const EMBEDDING_DIMENSIONS = 1024;

const SCHEMA_SQL = `
  CREATE EXTENSION IF NOT EXISTS vector;
  CREATE SCHEMA IF NOT EXISTS kb;

  CREATE TABLE IF NOT EXISTS kb.notes (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    priority TEXT NOT NULL DEFAULT 'medium'
      CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS notes_title_lower_idx ON kb.notes (lower(title));

  -- Migration 001 (also in scripts/migrations/001_notes_completed_at.sql): NULL means active.
  ALTER TABLE kb.notes ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;

  CREATE TABLE IF NOT EXISTS kb.tags (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL UNIQUE
  );

  CREATE TABLE IF NOT EXISTS kb.note_tags (
    note_id INTEGER NOT NULL REFERENCES kb.notes(id) ON DELETE CASCADE,
    tag_id INTEGER NOT NULL REFERENCES kb.tags(id) ON DELETE CASCADE,
    PRIMARY KEY (note_id, tag_id)
  );

  CREATE TABLE IF NOT EXISTS kb.note_links (
    source_note_id INTEGER NOT NULL REFERENCES kb.notes(id) ON DELETE CASCADE,
    target_title TEXT NOT NULL,
    target_note_id INTEGER REFERENCES kb.notes(id) ON DELETE SET NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS note_links_source_target_idx
    ON kb.note_links (source_note_id, lower(target_title));
  CREATE INDEX IF NOT EXISTS note_links_target_note_idx ON kb.note_links (target_note_id);

  CREATE TABLE IF NOT EXISTS kb.time_entries (
    id SERIAL PRIMARY KEY,
    note_id INTEGER NOT NULL REFERENCES kb.notes(id) ON DELETE CASCADE,
    started_at TIMESTAMPTZ NOT NULL,
    ended_at TIMESTAMPTZ,
    comment TEXT NOT NULL DEFAULT '',
    CHECK (ended_at IS NULL OR ended_at >= started_at)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS time_entries_one_running_idx
    ON kb.time_entries (note_id) WHERE ended_at IS NULL;

  CREATE TABLE IF NOT EXISTS kb.note_chunks (
    id SERIAL PRIMARY KEY,
    note_id INTEGER NOT NULL REFERENCES kb.notes(id) ON DELETE CASCADE,
    chunk_index INTEGER NOT NULL,
    content TEXT NOT NULL,
    embedding vector(${EMBEDDING_DIMENSIONS}) NOT NULL,
    UNIQUE (note_id, chunk_index)
  );
  CREATE INDEX IF NOT EXISTS note_chunks_embedding_idx
    ON kb.note_chunks USING hnsw (embedding vector_cosine_ops);
`;

// Only the role that owns kb (or a fresh database) runs the DDL. Other roles, such as the app's
// service principal after the grants in scripts/grant-app-sp.sql, cannot CREATE INDEX on tables
// they don't own, even with IF NOT EXISTS.
const CAN_DDL_SQL = `
  SELECT COALESCE(
    (SELECT pg_has_role(current_user, nspowner, 'USAGE') FROM pg_namespace WHERE nspname = 'kb'),
    true
  ) AS can_ddl
`;

export async function initSchema(db: Db): Promise<void> {
  const { rows } = await db.query<{ can_ddl: boolean }>(CAN_DDL_SQL);
  if (!rows[0]?.can_ddl) {
    console.log('[kb] Schema kb is owned by another role, skipping schema init');
    await warnIfMigrationMissing(db);
    return;
  }
  await db.query(SCHEMA_SQL);
  console.log('[kb] Schema kb is ready');
}

async function warnIfMigrationMissing(db: Db): Promise<void> {
  const { rows } = await db.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'kb' AND table_name = 'notes' AND column_name = 'completed_at'`,
  );
  if (rows.length === 0) {
    console.error(
      '[kb] Column kb.notes.completed_at is missing. Run scripts/migrations/001_notes_completed_at.sql as the owner of schema kb.',
    );
  }
}
