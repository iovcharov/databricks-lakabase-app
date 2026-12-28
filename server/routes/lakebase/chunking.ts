// Token counts are approximated as characters / 4, which is close enough for English text.
const CHARS_PER_TOKEN = 4;
export const CHUNK_TOKENS = 800;
export const CHUNK_OVERLAP_TOKENS = 100;

export function chunkPrefix(title: string): string {
  return `Title: ${title}\n\n`;
}

/**
 * Splits note content into overlapping chunks. Each chunk is prefixed with the note title
 * so that it carries the note's subject into the embedding and the LLM context.
 */
export function chunkNote(
  title: string,
  content: string,
  chunkTokens = CHUNK_TOKENS,
  overlapTokens = CHUNK_OVERLAP_TOKENS,
): string[] {
  const prefix = chunkPrefix(title);
  const text = content.trim();
  if (!text) return [prefix.trimEnd()];

  const size = chunkTokens * CHARS_PER_TOKEN;
  const overlap = overlapTokens * CHARS_PER_TOKEN;
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + size, text.length);
    if (end < text.length) {
      // Prefer to break on a paragraph, line or word boundary in the second half of the window.
      const window = text.slice(start, end);
      const breakAt = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), window.lastIndexOf(' '));
      if (breakAt > size / 2) end = start + breakAt;
    }
    chunks.push(prefix + text.slice(start, end).trim());
    if (end >= text.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}
