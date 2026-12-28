import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Spinner,
  Textarea,
} from '@databricks/appkit-ui/react';
import { Info, RotateCcw, Send } from 'lucide-react';
import { MarkdownView } from '@/components/MarkdownView';
import { api, errorMessage, type ChatTurn, type Source } from '@/lib/api';

interface Message extends ChatTurn {
  id: string;
  sources?: Source[];
}

function isMessage(value: unknown): value is Message {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === 'string' && (v.role === 'user' || v.role === 'assistant') && typeof v.content === 'string';
}

// History lives for the browser tab session only; it is never sent to the server for storage.
const STORAGE_KEY = 'kb-assistant-history';

function loadHistory(): Message[] {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(isMessage) : [];
  } catch {
    return [];
  }
}

/** One entry per cited note, listing the excerpt numbers that pointed at it. */
function citedNotes(sources: Source[]) {
  const byNote = new Map<number, { note_id: number; title: string; completed_at: string | null; indices: number[] }>();
  for (const s of sources.filter((x) => x.cited)) {
    const entry = byNote.get(s.note_id) ?? { note_id: s.note_id, title: s.title, completed_at: s.completed_at, indices: [] };
    entry.indices.push(s.index);
    byNote.set(s.note_id, entry);
  }
  return [...byNote.values()];
}

const EXAMPLES = ['What are my urgent tasks about?', 'Summarize what I know about a project', 'What did we decide in recent meetings?'];

export function AssistantPage() {
  const [messages, setMessages] = useState<Message[]>(loadHistory);
  const [question, setQuestion] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ message: string; question: string } | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(messages));
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, pending]);

  const ask = async (text: string) => {
    const q = text.trim();
    if (!q || pending) return;
    const history: ChatTurn[] = messages.map(({ role, content }) => ({ role, content }));
    setMessages((prev) => [...prev, { id: crypto.randomUUID(), role: 'user', content: q }]);
    setQuestion('');
    setError(null);
    setPending(true);
    try {
      const result = await api.ask(q, history);
      setMessages((prev) => [...prev, { id: crypto.randomUUID(), role: 'assistant', content: result.answer, sources: result.sources }]);
    } catch (err) {
      setMessages((prev) => prev.slice(0, -1));
      setError({ message: errorMessage(err), question: q });
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto flex flex-col gap-4 h-[calc(100vh-8rem)]">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-semibold">Assistant</h2>
          <p className="text-sm text-muted-foreground">Answers questions using only your notes, with citations.</p>
        </div>
        {messages.length > 0 && (
          <Button variant="ghost" size="sm" onClick={() => { setMessages([]); setError(null); }} disabled={pending}>
            <RotateCcw className="h-4 w-4" /> New chat
          </Button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto space-y-4 pr-1">
        {messages.length === 0 && !pending && (
          <Empty className="border">
            <EmptyHeader>
              <EmptyTitle>Ask about your notes</EmptyTitle>
              <EmptyDescription>The assistant finds the most relevant notes and answers from them.</EmptyDescription>
            </EmptyHeader>
            <div className="flex flex-wrap justify-center gap-2">
              {EXAMPLES.map((ex) => (
                <Button key={ex} variant="outline" size="sm" onClick={() => void ask(ex)}>{ex}</Button>
              ))}
            </div>
          </Empty>
        )}

        {messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="flex justify-end">
              <div className="max-w-[85%] rounded-lg bg-primary text-primary-foreground px-3 py-2 text-sm whitespace-pre-wrap">{m.content}</div>
            </div>
          ) : (
            <Card key={m.id}>
              <CardContent className="space-y-3">
                <MarkdownView content={m.content} className="text-sm" />
                {m.sources && <Citations sources={m.sources} />}
                <p className="flex items-center gap-1 text-xs text-muted-foreground">
                  <Info className="h-3 w-3" /> AI-generated from your notes. Verify important details in the cited notes.
                </p>
              </CardContent>
            </Card>
          ),
        )}

        {pending && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
            <Spinner /> Searching your notes and writing an answer…
          </div>
        )}

        {error && (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center gap-2">
              <span>The assistant couldn’t answer: {error.message}</span>
              <Button variant="outline" size="sm" onClick={() => void ask(error.question)}>Retry</Button>
            </AlertDescription>
          </Alert>
        )}
        <div ref={bottomRef} />
      </div>

      <form
        className="flex gap-2 items-end"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(question);
        }}
      >
        <Textarea
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void ask(question);
            }
          }}
          placeholder="Ask a question about your notes (Enter to send, Shift+Enter for a new line)"
          className="min-h-12 max-h-40"
          aria-label="Question"
          disabled={pending}
        />
        <Button type="submit" disabled={pending || !question.trim()} aria-label="Send">
          <Send className="h-4 w-4" />
        </Button>
      </form>
    </div>
  );
}

function Citations({ sources }: { sources: Source[] }) {
  const cited = citedNotes(sources);
  if (cited.length === 0) {
    return <p className="text-xs text-muted-foreground">No notes were cited in this answer.</p>;
  }
  return (
    <div className="border-t pt-2">
      <p className="text-xs font-medium text-muted-foreground mb-1">Sources</p>
      <ul className="space-y-1">
        {cited.map((c) => (
          <li key={c.note_id} className="text-sm">
            <span className="text-muted-foreground tabular-nums mr-2">{c.indices.map((n) => `[${n}]`).join('')}</span>
            <Link to={`/notes/${c.note_id}`} className="text-primary underline-offset-4 hover:underline">{c.title}</Link>
            {c.completed_at && (
              <Badge variant="outline" className="ml-2" title={`Completed on ${new Date(c.completed_at).toLocaleDateString()}`}>
                Completed
              </Badge>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
