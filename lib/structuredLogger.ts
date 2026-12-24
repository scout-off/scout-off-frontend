/* eslint-disable no-console */
/**
 * Edge-safe structured JSON logger shared by `lib/logger.ts` and modules that
 * must remain importable from Next.js Edge Middleware (e.g. `lib/rateLimit.ts`,
 * issue #1831). Contains zero Node-only imports.
 */

export type LogLevel = 'info' | 'warn' | 'error';

export type LogFields = Record<string, unknown>;

/**
 * Key-name patterns that are stripped from logged fields regardless of
 * caller intent — a defense-in-depth backstop, not a substitute for callers
 * choosing what to log in the first place. Matches are case-insensitive and
 * substring-based (e.g. "signedXdr", "contactEmail" both match).
 */
const SENSITIVE_KEY_PATTERN =
  /secret|password|token|signed[-_]?xdr|xdr|signature|authorization|cookie|contact|email|phone/i;

const REDACTED = '[REDACTED]';

export function redactFields(
  fields: LogFields | undefined,
): LogFields | undefined {
  if (!fields) return undefined;
  const redacted: LogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    redacted[key] = SENSITIVE_KEY_PATTERN.test(key) ? REDACTED : value;
  }
  return redacted;
}

/**
 * Emits a structured JSON log line without requiring a request context.
 * Caller fields are redacted and spread first so they cannot overwrite the
 * core envelope fields (`timestamp`, `level`, `route`, `message`).
 */
export function logStructured(
  level: LogLevel,
  route: string,
  message: string,
  fields?: LogFields,
): void {
  const line = JSON.stringify({
    ...redactFields(fields),
    timestamp: new Date().toISOString(),
    level,
    route,
    message,
  });

  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}
