import { withTransaction, type Db, type DbPool } from './db';

export interface NoteMeta {
  id: number;
  title: string;
  priority: string;
  tags: string[];
  completed_at: Date | null;
  seconds: number;
  running: boolean;
}

export interface TotalRow {
  dimension: 'overall' | 'status' | 'priority' | 'tag';
  key: string;
  notes: number;
  seconds: number;
}

export interface KnowledgeBaseMetadata {
  as_of: Date;
  notes: NoteMeta[];
  totals: TotalRow[];
}

const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

// Whole seconds per note (finished entries + running timer up to NOW()). Totals sum these
// integers, so the numbers given to the model always add up exactly.
const noteTimeCte = (s: string) => `
  note_time AS (
    SELECT n.id, n.title, n.priority, n.completed_at,
      FLOOR(COALESCE(SUM(EXTRACT(EPOCH FROM (COALESCE(te.ended_at, NOW()) - te.started_at))), 0))::bigint AS seconds,
      COALESCE(bool_or(te.id IS NOT NULL AND te.ended_at IS NULL), false) AS running
    FROM ${s}.notes n
    LEFT JOIN ${s}.time_entries te ON te.note_id = n.id
    GROUP BY n.id
  ),
  note_tag AS (
    SELECT nt.note_id, t.name FROM ${s}.note_tags nt JOIN ${s}.tags t ON t.id = nt.tag_id
  )`;

export function metadataQueries(schema = 'kb') {
  if (!SCHEMA_NAME.test(schema)) throw new Error(`Invalid schema name ${schema}`);
  return {
    notes: `
      WITH ${noteTimeCte(schema)}
      SELECT nt.id, nt.title, nt.priority, nt.completed_at, nt.seconds::float8 AS seconds, nt.running,
        COALESCE((SELECT array_agg(tg.name ORDER BY tg.name) FROM note_tag tg WHERE tg.note_id = nt.id), '{}') AS tags
      FROM note_time nt
      ORDER BY nt.seconds DESC, lower(nt.title)`,
    // A note with several tags counts once in overall/status/priority and once under each of its tags.
    totals: `
      WITH ${noteTimeCte(schema)}
      SELECT 'overall' AS dimension, 'all notes' AS key, count(*)::int AS notes, COALESCE(sum(seconds), 0)::float8 AS seconds
      FROM note_time
      UNION ALL
      SELECT 'status', CASE WHEN completed_at IS NULL THEN 'active' ELSE 'completed' END, count(*)::int, sum(seconds)::float8
      FROM note_time GROUP BY 2
      UNION ALL
      SELECT 'priority', priority, count(*)::int, sum(seconds)::float8
      FROM note_time GROUP BY priority
      UNION ALL
      SELECT 'tag', tg.name, count(*)::int, sum(nt.seconds)::float8
      FROM note_time nt JOIN note_tag tg ON tg.note_id = nt.id GROUP BY tg.name
      UNION ALL
      SELECT 'tag', '(untagged)', count(*)::int, COALESCE(sum(seconds), 0)::float8
      FROM note_time nt WHERE NOT EXISTS (SELECT 1 FROM note_tag tg WHERE tg.note_id = nt.id)
      HAVING count(*) > 0`,
  };
}

/** Reads metadata with a client that is already inside a transaction. */
export async function readMetadata(client: Db, schema = 'kb'): Promise<KnowledgeBaseMetadata> {
  const q = metadataQueries(schema);
  const asOf = await client.query<{ now: Date }>('SELECT NOW() AS now');
  const notes = await client.query<NoteMeta>(q.notes);
  const totals = await client.query<TotalRow>(q.totals);
  return { as_of: asOf.rows[0].now, notes: notes.rows, totals: totals.rows };
}

/** One consistent snapshot: all queries see the same data and the same NOW(). */
export function fetchMetadata(pool: DbPool): Promise<KnowledgeBaseMetadata> {
  return withTransaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    return readMetadata(client);
  });
}

export function formatSeconds(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (h > 0) return `${h}h ${pad(m)}m ${pad(sec)}s`;
  if (m > 0) return `${m}m ${pad(sec)}s`;
  return `${sec}s`;
}

const PRIORITY_ORDER = ['urgent', 'high', 'medium', 'low'];
const isoDate = (d: Date) => new Date(d).toISOString().slice(0, 10);

/** Which notes a total row counts. Membership only; the seconds come from SQL. */
function membersOf(t: TotalRow, n: NoteMeta): boolean {
  switch (t.dimension) {
    case 'overall':
      return true;
    case 'status':
      return (n.completed_at ? 'completed' : 'active') === t.key;
    case 'priority':
      return n.priority === t.key;
    case 'tag':
      return t.key === '(untagged)' ? n.tags.length === 0 : n.tags.includes(t.key);
  }
}

/**
 * Renders the metadata block for the model. Every note gets one number, 1..n, used for both
 * metadata and excerpts, and each total lists the numbers of the notes it counts.
 */
export function formatMetadataContext(meta: KnowledgeBaseMetadata): {
  text: string;
  refs: Map<number, NoteMeta>;
  numberOf: Map<number, number>;
} {
  const numberOf = new Map(meta.notes.map((n, i) => [n.id, i + 1]));
  const line = (t: TotalRow, label: string) => {
    const counted = meta.notes.filter((n) => membersOf(t, n)).map((n) => `[${numberOf.get(n.id)}]`).join('');
    return `- ${label}: ${t.notes} ${t.notes === 1 ? 'note' : 'notes'}, ${formatSeconds(t.seconds)}${counted ? `, counts ${counted}` : ''}`;
  };
  const byDim = (d: TotalRow['dimension']) => meta.totals.filter((t) => t.dimension === d);

  const overall = byDim('overall')[0] ?? { dimension: 'overall', key: 'all notes', notes: 0, seconds: 0 };
  const status = byDim('status').sort((a, b) => a.key.localeCompare(b.key));
  const priority = byDim('priority').sort((a, b) => PRIORITY_ORDER.indexOf(a.key) - PRIORITY_ORDER.indexOf(b.key));
  const tags = byDim('tag').sort((a, b) => (a.key === '(untagged)' ? 1 : b.key === '(untagged)' ? -1 : a.key.localeCompare(b.key)));

  const refs = new Map<number, NoteMeta>();
  const noteLines = meta.notes.map((n, i) => {
    const index = i + 1;
    refs.set(index, n);
    const status = n.completed_at ? `completed on ${isoDate(n.completed_at)}` : 'active';
    const tagText = n.tags.length ? n.tags.map((t) => `#${t}`).join(' ') : '(no tags)';
    const running = n.running ? ' (includes a running timer)' : '';
    return `[${index}] "${n.title}" | status: ${status} | priority: ${n.priority} | tags: ${tagText} | tracked: ${formatSeconds(n.seconds)}${running}`;
  });

  const text = [
    `Knowledge base metadata, computed by the database at ${new Date(meta.as_of).toISOString()}.`,
    'Tracked time = finished time entries (manual and stopped timers) + time elapsed on running timers. Completed (archived) notes are included.',
    '',
    'Totals:',
    line(overall, 'All notes (each note counted once)'),
    ...status.map((t) => line(t, `Status ${t.key}`)),
    ...priority.map((t) => line(t, `Priority ${t.key}`)),
    ...tags.map((t) => line(t, t.key === '(untagged)' ? 'Notes without tags' : `Tag #${t.key}`)),
    '(A note with several tags is counted under each of its tags, so tag totals can add up to more than the overall total.)',
    '',
    'Notes, by tracked time (highest first):',
    ...(noteLines.length ? noteLines : ['(no notes)']),
  ].join('\n');

  return { text, refs, numberOf };
}
