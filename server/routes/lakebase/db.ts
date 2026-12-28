import type { QueryResultRow } from 'pg';

export interface Db {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: R[] }>;
}

/** The subset of pg.PoolClient used inside transactions. */
export interface TxClient extends Db {
  release(): void;
}

export interface DbPool extends Db {
  connect(): Promise<TxClient>;
}

export async function withTransaction<T>(pool: DbPool, fn: (client: TxClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
