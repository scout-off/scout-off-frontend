/**
 * Collapse dynamic admin route segments (Stellar keys, UUIDs, numeric ids,
 * Soroban contract ids) into `[id]` so the admin rate limiter cannot be
 * bypassed by varying path parameters (#1494).
 *
 * Edge-safe: no Node.js APIs or third-party imports.
 */

const STELLAR_KEY_RE = /^G[A-Z2-7]{55}$/;
const SOROBAN_CONTRACT_RE = /^C[A-Z2-7]{55}$/;
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const NUMERIC_ID_RE = /^\d+$/;

function isDynamicSegment(segment: string): boolean {
  return (
    NUMERIC_ID_RE.test(segment) ||
    UUID_RE.test(segment) ||
    STELLAR_KEY_RE.test(segment) ||
    SOROBAN_CONTRACT_RE.test(segment)
  );
}

export function normaliseAdminPath(path: string): string {
  const segments = path.split("/").filter((segment) => segment.length > 0);
  const normalised = segments.map((segment) =>
    isDynamicSegment(segment) ? "[id]" : segment,
  );
  return "/" + normalised.join("/");
}
