import { WorkspaceClient } from '@databricks/sdk-experimental';
import { HttpError } from './errors';
import { EMBEDDING_DIMENSIONS } from './schema';

const EMBEDDING_BATCH_SIZE = 16;
const REQUEST_TIMEOUT_MS = 45_000;

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ModelClient {
  embed(texts: string[]): Promise<number[][]>;
  chat(messages: ChatMessage[]): Promise<string>;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

/**
 * Calls Databricks Model Serving endpoints. Auth comes from the SDK's default chain:
 * the app's service principal when deployed, the CLI profile locally.
 */
export function createModelClient(): ModelClient {
  const embeddingEndpoint = requireEnv('EMBEDDING_ENDPOINT');
  const chatEndpoint = requireEnv('CHAT_ENDPOINT');
  const client = new WorkspaceClient({});

  async function invoke(endpoint: string, body: unknown): Promise<unknown> {
    try {
      const host = (await client.config.getHost()).toString().replace(/\/$/, '');
      const headers = new Headers({ 'Content-Type': 'application/json' });
      await client.config.authenticate(headers);
      const res = await fetch(`${host}/serving-endpoints/${endpoint}/invocations`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        const detail = (await res.text()).slice(0, 300);
        throw new Error(`returned ${res.status}: ${detail}`);
      }
      return await res.json();
    } catch (err) {
      console.error(`[kb] Serving endpoint ${endpoint} failed:`, err);
      // Surfaced to the client; for saves, the whole transaction is rolled back.
      throw new HttpError(502, `Model endpoint ${endpoint} is unavailable, please try again`);
    }
  }

  return {
    async embed(texts) {
      const vectors: number[][] = [];
      for (let i = 0; i < texts.length; i += EMBEDDING_BATCH_SIZE) {
        const batch = texts.slice(i, i + EMBEDDING_BATCH_SIZE);
        const body = (await invoke(embeddingEndpoint, { input: batch })) as {
          data?: { index: number; embedding: number[] }[];
        };
        const data = [...(body.data ?? [])].sort((a, b) => a.index - b.index);
        if (data.length !== batch.length) throw new Error('Embedding response size mismatch');
        for (const item of data) {
          if (item.embedding.length !== EMBEDDING_DIMENSIONS) {
            throw new Error(`Expected ${EMBEDDING_DIMENSIONS}-dim embeddings, got ${item.embedding.length}`);
          }
          vectors.push(item.embedding);
        }
      }
      return vectors;
    },

    async chat(messages) {
      const body = (await invoke(chatEndpoint, { messages, max_tokens: 1024, temperature: 0.2 })) as {
        choices?: { message?: { content?: string } }[];
      };
      const content = body.choices?.[0]?.message?.content;
      if (typeof content !== 'string') throw new Error('Chat response has no content');
      return content;
    },
  };
}

export function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(',')}]`;
}
