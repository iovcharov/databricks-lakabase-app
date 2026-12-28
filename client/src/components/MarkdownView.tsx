import Markdown, { defaultUrlTransform } from 'react-markdown';
import { cn } from '@/lib/utils';

const WIKI_LINK_RE = /\[\[([^[\]|]+)(?:\|([^[\]]*))?\]\]/g;
const WIKI_PREFIX = '#wiki:';

/** Turns [[Title]] / [[Title|alias]] into Markdown links with a `#wiki:` href the renderer recognises. */
function wikiLinksToMarkdown(content: string): string {
  return content.replace(WIKI_LINK_RE, (_full, target: string, alias: string | undefined) => {
    const title = target.trim().replace(/\s+/g, ' ');
    const text = (alias?.trim() || title).replace(/([\\[\]])/g, '\\$1');
    return `[${text}](${WIKI_PREFIX}${encodeURIComponent(title)})`;
  });
}

interface MarkdownViewProps {
  content: string;
  className?: string;
  /** Lower-cased titles of link targets that resolve to an existing note. */
  resolvedTitles?: Set<string>;
  onWikiLinkClick?: (title: string) => void;
}

export function MarkdownView({ content, className, resolvedTitles, onWikiLinkClick }: MarkdownViewProps) {
  const source = onWikiLinkClick ? wikiLinksToMarkdown(content) : content;
  return (
    <div className={cn('markdown', className)}>
      <Markdown
        urlTransform={(url) => (url.startsWith(WIKI_PREFIX) ? url : defaultUrlTransform(url))}
        components={{
          a({ href, children }) {
            if (href?.startsWith(WIKI_PREFIX) && onWikiLinkClick) {
              const title = decodeURIComponent(href.slice(WIKI_PREFIX.length));
              const resolved = resolvedTitles?.has(title.toLowerCase()) ?? false;
              return (
                <button
                  type="button"
                  onClick={() => onWikiLinkClick(title)}
                  className={cn(
                    'underline underline-offset-4',
                    resolved ? 'text-primary hover:text-primary/80' : 'text-muted-foreground decoration-dashed',
                  )}
                  title={resolved ? `Open "${title}"` : `"${title}" doesn't exist yet. Click to create it`}
                >
                  {children}
                </button>
              );
            }
            return (
              <a href={href} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-4">
                {children}
              </a>
            );
          },
        }}
      >
        {source}
      </Markdown>
    </div>
  );
}
