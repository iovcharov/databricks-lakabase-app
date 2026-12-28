// Runs the metadata SQL against a real Postgres (Lakebase) using temp tables inside a
// transaction that is rolled back, so no data is written.
// Opt-in: KB_DB_TESTS=1 npx vitest run server/routes/lakebase/metadata.db.test.ts
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool, PoolClient } from 'pg';
import { readMetadata, type KnowledgeBaseMetadata } from './metadata';

const enabled = process.env.KB_DB_TESTS === '1';

describe.skipIf(!enabled)('metadata totals (SQL)', () => {
  let pool: Pool;
  let client: PoolClient;
  let meta: KnowledgeBaseMetadata;

  beforeAll(async () => {
    if (existsSync('.env')) process.loadEnvFile('.env');
    const { createLakebasePool, getUsernameWithApiLookup } = await import('@databricks/lakebase');
    const user = process.env.PGUSER ?? (await getUsernameWithApiLookup());
    pool = createLakebasePool({ user });
    client = await pool.connect();
    await client.query('BEGIN');
    // NOW() is fixed for the whole transaction, so running-timer seconds are exact.
    await client.query(`
      CREATE TEMP TABLE notes (id int PRIMARY KEY, title text, priority text, completed_at timestamptz);
      CREATE TEMP TABLE tags (id int PRIMARY KEY, name text);
      CREATE TEMP TABLE note_tags (note_id int, tag_id int);
      CREATE TEMP TABLE time_entries (id serial PRIMARY KEY, note_id int, started_at timestamptz, ended_at timestamptz);

      INSERT INTO notes VALUES
        (1, 'Alpha', 'high', NULL),
        (2, 'Beta', 'medium', NOW() - interval '1 day'),
        (3, 'Gamma', 'high', NULL),
        (4, 'Delta', 'low', NULL);
      INSERT INTO tags VALUES (1, 'personal'), (2, 'work');
      -- Alpha has two tags; Gamma has none.
      INSERT INTO note_tags VALUES (1, 1), (1, 2), (2, 1), (4, 2);
      INSERT INTO time_entries (note_id, started_at, ended_at) VALUES
        (1, NOW() - interval '2 hours', NOW() - interval '2 hours' + interval '600 seconds'),
        (1, NOW() - interval '1 hour', NOW() - interval '1 hour' + interval '300 seconds'),
        (2, NOW() - interval '3 hours', NOW() - interval '3 hours' + interval '1200 seconds'),
        (3, NOW() - interval '5 hours', NOW() - interval '5 hours' + interval '30 seconds'),
        (3, NOW() - interval '120 seconds', NULL),
        (4, NOW() - interval '1 hour', NOW() - interval '1 hour' + interval '600 milliseconds');
    `);
    meta = await readMetadata(client, 'pg_temp');
  });

  afterAll(async () => {
    await client?.query('ROLLBACK');
    client?.release();
    await pool?.end();
  });

  const total = (dimension: string, key: string) => meta.totals.find((t) => t.dimension === dimension && t.key === key);

  it('computes per-note time from finished entries plus the running timer', () => {
    expect(meta.notes.map((n) => [n.title, n.seconds, n.running])).toEqual([
      ['Beta', 1200, false],
      ['Alpha', 900, false],
      ['Gamma', 150, true],
      ['Delta', 0, false],
    ]);
    expect(meta.notes.find((n) => n.title === 'Alpha')?.tags).toEqual(['personal', 'work']);
  });

  it('counts a note with several tags once in the overall total', () => {
    expect(total('overall', 'all notes')).toMatchObject({ notes: 4, seconds: 2250 });
  });

  it('totals per tag, including untagged notes', () => {
    expect(total('tag', 'personal')).toMatchObject({ notes: 2, seconds: 2100 });
    expect(total('tag', 'work')).toMatchObject({ notes: 2, seconds: 900 });
    expect(total('tag', '(untagged)')).toMatchObject({ notes: 1, seconds: 150 });
  });

  it('totals per status, including completed (archived) notes', () => {
    expect(total('status', 'active')).toMatchObject({ notes: 3, seconds: 1050 });
    expect(total('status', 'completed')).toMatchObject({ notes: 1, seconds: 1200 });
  });

  it('totals per priority', () => {
    expect(total('priority', 'high')).toMatchObject({ notes: 2, seconds: 1050 });
    expect(total('priority', 'medium')).toMatchObject({ notes: 1, seconds: 1200 });
    expect(total('priority', 'low')).toMatchObject({ notes: 1, seconds: 0 });
  });
});
