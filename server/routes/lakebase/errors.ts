export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const notFound = (what: string) => new HttpError(404, `${what} not found`);

/** Maps known Postgres error codes to HTTP errors; returns undefined for anything else. */
export function fromPgError(err: unknown, messages: Partial<Record<string, string>> = {}): HttpError | undefined {
  const code = typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : undefined;
  switch (code) {
    case '23505':
      return new HttpError(409, messages['23505'] ?? 'Already exists');
    case '23503':
      return new HttpError(404, messages['23503'] ?? 'Referenced item not found');
    case '23514':
      return new HttpError(400, messages['23514'] ?? 'Invalid value');
    default:
      return undefined;
  }
}
