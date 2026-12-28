// Matches [[Title]] and [[Title|alias]]. Titles cannot contain [, ] or |.
const WIKI_LINK_RE = /\[\[([^[\]|]+)(\|[^[\]]*)?\]\]/g;

export const INVALID_TITLE_CHARS = /[[\]|]/;

export function normalizeTitle(title: string): string {
  return title.trim().replace(/\s+/g, ' ');
}

export function titleKey(title: string): string {
  return normalizeTitle(title).toLowerCase();
}

/** Returns the distinct link targets in `content`, in first-seen order (case-insensitive dedupe). */
export function parseWikiLinks(content: string): string[] {
  const seen = new Map<string, string>();
  for (const match of content.matchAll(WIKI_LINK_RE)) {
    const title = normalizeTitle(match[1]);
    if (!title) continue;
    const key = title.toLowerCase();
    if (!seen.has(key)) seen.set(key, title);
  }
  return [...seen.values()];
}

/** Rewrites every link to `oldTitle` (case-insensitive) so it points to `newTitle`, keeping aliases. */
export function renameWikiLinks(content: string, oldTitle: string, newTitle: string): string {
  const oldKey = titleKey(oldTitle);
  return content.replace(WIKI_LINK_RE, (full, target: string, alias: string | undefined) =>
    titleKey(target) === oldKey ? `[[${newTitle}${alias ?? ''}]]` : full,
  );
}
