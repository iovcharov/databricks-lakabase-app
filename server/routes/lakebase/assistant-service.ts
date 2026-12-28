import { chunkPrefix } from './chunking';
import type { Db } from './db';
import { toVectorLiteral, type ChatMessage, type ModelClient } from './models';

export const TOP_K = 6;
const MAX_HISTORY_MESSAGES = 10;

const SYSTEM_PROMPT = `You are an assistant for a personal knowledge base of notes.
Answer the user's question using ONLY the numbered note excerpts provided in the latest message.
Cite every statement that comes from an excerpt with its number in square brackets, e.g. [1] or [2][3].
If the excerpts do not contain the answer, say that the notes don't cover it. Do not invent facts or citations.
Be concise and answer directly, without a heading. Use Markdown for lists or emphasis when helpful.`;

export interface Source {
  index: number;
  note_id: number;
  title: string;
  excerpt: string;
  cited: boolean;
}

export interface AskResult {
  answer: string;
  sources: Source[];
}

export function citedIndices(answer: string): Set<number> {
  return new Set([...answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
}

export async function ask(
  db: Db,
  models: ModelClient,
  question: string,
  history: ChatMessage[],
): Promise<AskResult> {
  const [queryVector] = await models.embed([question]);
  const { rows } = await db.query<{ note_id: number; title: string; content: string }>(
    `SELECT c.note_id, n.title, c.content
     FROM kb.note_chunks c JOIN kb.notes n ON n.id = c.note_id
     ORDER BY c.embedding <=> $1::vector
     LIMIT $2`,
    [toVectorLiteral(queryVector), TOP_K],
  );

  if (rows.length === 0) {
    return { answer: 'There are no notes in the knowledge base yet, so I have nothing to answer from.', sources: [] };
  }

  const context = rows.map((r, i) => `[${i + 1}] (from note "${r.title}")\n${r.content}`).join('\n\n---\n\n');
  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...history.slice(-MAX_HISTORY_MESSAGES),
    { role: 'user', content: `Note excerpts:\n\n${context}\n\n---\n\nQuestion: ${question}` },
  ];
  const answer = await models.chat(messages);
  const cited = citedIndices(answer);

  return {
    answer,
    sources: rows.map((r, i) => ({
      index: i + 1,
      note_id: r.note_id,
      title: r.title,
      excerpt: r.content.slice(chunkPrefix(r.title).length, chunkPrefix(r.title).length + 300),
      cited: cited.has(i + 1),
    })),
  };
}
