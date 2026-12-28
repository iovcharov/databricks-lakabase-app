import type { QueryResultRow } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { excerptLabel } from './assistant-service';
import { chunkNote } from './chunking';
import type { DbPool, TxClient } from './db';
import { formatMetadataContext, type KnowledgeBaseMetadata } from './metadata';
import type { ModelClient } from './models';
import { updateNote } from './notes-service';
import { parseWikiLinks, renameWikiLinks } from './wikilinks';

describe('parseWikiLinks', () => {
  it('returns distinct targets, ignoring aliases and case', () => {
    const content = 'See [[Project X]], [[project x|the project]] and [[ Meeting  Notes ]]. Not [single] or [[]].';
    expect(parseWikiLinks(content)).toEqual(['Project X', 'Meeting Notes']);
  });
});

describe('renameWikiLinks', () => {
  it('rewrites plain and aliased links to the renamed note only', () => {
    const content = 'A [[Old Name]], B [[old name|alias]], C [[Old Name Two]], D [[Other]]';
    expect(renameWikiLinks(content, 'Old Name', 'New Name')).toBe(
      'A [[New Name]], B [[New Name|alias]], C [[Old Name Two]], D [[Other]]',
    );
  });

  it('leaves content without matching links unchanged', () => {
    const content = 'No links to [[Something Else]] here';
    expect(renameWikiLinks(content, 'Old', 'New')).toBe(content);
  });
});

describe('chunkNote', () => {
  it('prefixes every chunk with the note title', () => {
    const content = Array.from({ length: 2000 }, (_, i) => `word${i}`).join(' ');
    const chunks = chunkNote('My Note', content, 100, 20);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.startsWith('Title: My Note\n\n')).toBe(true);
  });

  it('overlaps consecutive chunks and covers the whole text', () => {
    const content = Array.from({ length: 500 }, (_, i) => `w${i}`).join(' ');
    const chunks = chunkNote('T', content, 50, 10).map((c) => c.replace('Title: T\n\n', ''));
    const firstWordOfSecond = chunks[1].split(' ')[0];
    expect(chunks[0]).toContain(firstWordOfSecond);
    expect(chunks[chunks.length - 1].endsWith('w499')).toBe(true);
  });

  it('produces a single title-only chunk for an empty note', () => {
    expect(chunkNote('Empty', '   ')).toEqual(['Title: Empty']);
  });
});

describe('excerptLabel', () => {
  it('marks excerpts from completed notes with the completion date', () => {
    expect(excerptLabel(2, 'Old Project', '2026-12-20T15:30:00Z')).toBe(
      '[2] (from note "Old Project", completed on 2026-12-20)',
    );
  });

  it('leaves excerpts from active notes unmarked', () => {
    expect(excerptLabel(1, 'Live Project', null)).toBe('[1] (from note "Live Project")');
  });
});

describe('formatMetadataContext', () => {
  const meta: KnowledgeBaseMetadata = {
    as_of: new Date('2026-12-28T12:00:00Z'),
    notes: [
      { id: 2, title: 'Beta', priority: 'medium', tags: ['personal'], completed_at: new Date('2026-12-27T10:00:00Z'), seconds: 3725, running: false },
      { id: 3, title: 'Gamma', priority: 'high', tags: [], completed_at: null, seconds: 150, running: true },
    ],
    totals: [
      { dimension: 'overall', key: 'all notes', notes: 2, seconds: 3875 },
      { dimension: 'tag', key: '(untagged)', notes: 1, seconds: 150 },
      { dimension: 'tag', key: 'personal', notes: 1, seconds: 3725 },
    ],
  };

  it('gives each note one number and maps numbers back to notes', () => {
    const { text, refs, numberOf } = formatMetadataContext(meta);
    expect(text).toContain('[1] "Beta" | status: completed on 2026-12-27 | priority: medium | tags: #personal | tracked: 1h 02m 05s');
    expect(text).toContain('[2] "Gamma" | status: active | priority: high | tags: (no tags) | tracked: 2m 30s (includes a running timer)');
    expect(refs.get(1)?.id).toBe(2);
    expect(numberOf.get(3)).toBe(2);
  });

  it('passes the SQL totals through unchanged and lists the notes each total counts', () => {
    const { text } = formatMetadataContext(meta);
    expect(text).toContain('- All notes (each note counted once): 2 notes, 1h 04m 35s, counts [1][2]');
    expect(text).toContain('- Tag #personal: 1 note, 1h 02m 05s, counts [1]');
    expect(text).toContain('- Notes without tags: 1 note, 2m 30s, counts [2]');
    expect(text.indexOf('Tag #personal')).toBeLessThan(text.indexOf('Notes without tags'));
  });
});

describe('updateNote embeddings', () => {
  /** Records every SQL statement; the row lock returns one existing note. */
  function fakePool() {
    const queries: string[] = [];
    async function query<R extends QueryResultRow>(text: string): Promise<{ rows: R[] }> {
      queries.push(text);
      const isNoteLock = text.includes('FOR UPDATE') && text.includes('SELECT title, content, priority');
      const rows: QueryResultRow[] = isNoteLock ? [{ title: 'Note', content: 'Body', priority: 'medium' }] : [];
      return { rows: rows as R[] };
    }
    const client: TxClient = { query, release: () => undefined };
    const pool: DbPool = { query, connect: async () => client };
    return { pool, queries };
  }
  function fakeModels() {
    const embed = vi.fn(async (texts: string[]) => texts.map(() => Array<number>(1024).fill(0)));
    const models: ModelClient = { embed, chat: async () => '' };
    return { models, embed };
  }

  it('does not re-embed when only tags or priority change', async () => {
    const { pool, queries } = fakePool();
    const { models, embed } = fakeModels();
    await updateNote(pool, models, 1, { tags: ['personal'], priority: 'high' });
    expect(embed).not.toHaveBeenCalled();
    expect(queries.some((q) => q.includes('note_chunks'))).toBe(false);
  });

  it('re-embeds when the content changes', async () => {
    const { pool } = fakePool();
    const { models, embed } = fakeModels();
    await updateNote(pool, models, 1, { content: 'New body' });
    expect(embed).toHaveBeenCalledOnce();
  });
});
