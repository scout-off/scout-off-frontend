/** Pinata API credentials used by lib/pinning/pinataProvider.ts. */
export interface PinataCredentials {
  apiKey: string;
  secret: string;
}

/** Names of the Pinata env vars that are unset (empty when fully configured). */
export function getMissingPinataEnvVars(): string[] {
  return (['PINATA_API_KEY', 'PINATA_SECRET'] as const).filter(
    (name) => !process.env[name],
  );
}

/**
 * Reads Pinata credentials from the environment, or returns `null` when either
 * `PINATA_API_KEY` or `PINATA_SECRET` is unset.
 */
export function getPinataCredentials(): PinataCredentials | null {
  const apiKey = process.env.PINATA_API_KEY;
  const secret = process.env.PINATA_SECRET;
  if (!apiKey || !secret) return null;
  return { apiKey, secret };
}
