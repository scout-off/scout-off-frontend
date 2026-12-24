/**
 * Parse an HTTP `Retry-After` header value into a delay in seconds.
 *
 * Supports both the delay-seconds form (e.g. "120") and the HTTP-date form
 * (e.g. "Wed, 21 Oct 2026 07:28:00 GMT").
 *
 * @param headerValue Raw header value, or undefined when the header is absent.
 * @param now Current timestamp in milliseconds (defaults to Date.now()).
 * @returns Delay in seconds, or undefined when the value is missing/invalid.
 */
export function parseRetryAfter(
  headerValue: string | null | undefined,
  now: number = Date.now(),
): number | undefined {
  if (headerValue == null) return undefined;

  const trimmed = headerValue.trim();
  if (trimmed === '') return undefined;

  // delay-seconds form: non-negative integer
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    return Number.isFinite(seconds) ? seconds : undefined;
  }

  // Negative numbers are invalid per RFC 7231.
  if (/^-\d+$/.test(trimmed)) return undefined;

  // HTTP-date form
  const dateMs = Date.parse(trimmed);
  if (Number.isNaN(dateMs)) return undefined;

  const diffMs = dateMs - now;
  if (diffMs <= 0) return 0;

  return Math.ceil(diffMs / 1000);
}
