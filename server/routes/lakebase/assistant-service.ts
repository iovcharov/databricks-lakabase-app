import { chunkPrefix } from './chunking';
import type { DbPool } from './db';
import { fetchMetadata, formatMetadataContext } from './metadata';
import { toVectorLiteral, type ChatMessage, type ModelClient } from './models';

export const TOP_K = 6;
const MAX_HISTORY_MESSAGES = 10;

export const SYSTEM_PROMPT = `You are an assistant for a personal knowledge base of notes. "Tasks" means notes.
The latest message contains:
1. Note excerpts: the parts of note text most similar to the question.
2. Knowledge base metadata: every note, including completed (archived) ones, with its status, priority, tags and tracked time, plus totals computed by the database.
Every note has one number, e.g. [3], used in both sections. Cite notes only with these numbers.
Answer using ONLY these sources. Answer questions about time, tags, priority, status or counts from the metadata.
For time totals, quote the precomputed total exactly and cite the notes listed after "counts" on that total's line. Never add, subtract, multiply or estimate times yourself. If the total the question needs isn't listed (for example a combination of a tag and a priority), say it isn't precomputed and list the matching notes with their individual times.
To find the note with the most or least time, compare the listed per-note times; notes are already sorted by tracked time, highest first.
Cite every note you mention or count, and no others. If no note matches the question, say so without citations.
When you cite a completed note, say that it is completed.
If the sources do not contain the answer, say that the notes don't cover it. Do not invent facts or citations.
Be concise and answer in full sentences, without a heading. Use Markdown for lists or emphasis when helpful.`;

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

/** Header line for a numbered excerpt in the LLM context. */
export function excerptLabel(index: number, title: string, completedAt: Date | string | null): string {
  if (!completedAt) return `[${index}] (from note "${title}")`;
  const date = new Date(completedAt).toISOString().slice(0, 10);
  return `[${index}] (from note "${title}", completed on ${date})`;
}

export function citedIndices(answer: string): Set<number> {
  return new Set([...answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
}

export async function ask(
  db: DbPool,
  models: ModelClient,
  question: string,
  history: ChatMessage[],
): Promise<AskResult> {
  const [[queryVector], meta] = await Promise.all([models.embed([question]), fetchMetadata(db)]);
  const { rows } = await db.query<{ note_id: number; title: string; content: string; completed_at: Date | null }>(
    `SELECT c.note_id, n.title, c.content, n.completed_at
     FROM kb.note_chunks c JOIN kb.notes n ON n.id = c.note_id
     ORDER BY c.embedding <=> $1::vector
     LIMIT $2`,
    [toVectorLiteral(queryVector), TOP_K],
  );

  if (meta.notes.length === 0) {
    return { answer: 'There are no notes in the knowledge base yet, so I have nothing to answer from.', sources: [] };
  }

  const metadata = formatMetadataContext(meta);
  // Retrieval runs outside the metadata snapshot, so a just-created note may be missing there.
  const numberFor = (noteId: number) => metadata.numberOf.get(noteId) ?? metadata.refs.size + 1 + noteId;
  const excerpts = rows
    .map((r) => `${excerptLabel(numberFor(r.note_id), r.title, r.completed_at)}\n${r.content}`)
    .join('\n\n---\n\n');
  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...history.slice(-MAX_HISTORY_MESSAGES),
    {
      role: 'user',
      content: `Note excerpts:\n\n${excerpts || '(none)'}\n\n---\n\n${metadata.text}\n\n---\n\nQuestion: ${question}`,
    },
  ];
  const answer = await models.chat(messages);
  const cited = citedIndices(answer);

  // One source per note: every retrieved note, plus metadata notes the answer cited.
  const sources = new Map<number, Source>();
  for (const r of rows) {
    const index = numberFor(r.note_id);
    if (sources.has(index)) continue;
    sources.set(index, {
      index,
      note_id: r.note_id,
      title: r.title,
      excerpt: r.content.slice(chunkPrefix(r.title).length, chunkPrefix(r.title).length + 300),
      cited: cited.has(index),
      completed_at: r.completed_at ? new Date(r.completed_at).toISOString() : null,
    });
  }
  for (const [index, n] of metadata.refs) {
    if (!cited.has(index) || sources.has(index)) continue;
    sources.set(index, {
      index,
      note_id: n.id,
      title: n.title,
      excerpt: '',
      cited: true,
      completed_at: n.completed_at ? new Date(n.completed_at).toISOString() : null,
    });
  }

  return { answer, sources: [...sources.values()].sort((a, b) => a.index - b.index) };
}
