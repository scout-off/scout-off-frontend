import { Readable } from 'stream';
import { normalizeCid } from '@/lib/cid';
import { pinTimeoutMs } from '@/lib/httpClient';
import type { RequestLogger } from '@/lib/logger';
import { withOutboundSpan } from '@/lib/telemetry';
import { UploadTrackingStore } from '@/lib/uploadTrackingStore';
import { verifyUploadedDigest } from '@/lib/uploadVerification';
import { kuboProvider } from './kuboProvider';
import { pinataProvider } from './pinataProvider';
import {
  PinningError,
  type PinJsonOptions,
  type PinningProvider,
} from './types';

export { PinningError } from './types';
export type {
  PinningProvider,
  ProviderHealth,
  ProviderHealthReport,
} from './types';

/**
 * Server-only entry point for pinning content to IPFS (issue #1818).
 *
 * PINNING_PROVIDERS lists the providers to try, in order. A retryable failure
 * falls through to the next one, and the provider that ends up holding a pin
 * is stored in uploadTrackingStore so cleanup unpins from the right place.
 */

/** Error body returned by upload routes when no provider can be used. */
export const PINNING_NOT_CONFIGURED_ERROR = 'IPFS uploads are not configured';

/** Every pin made before provider tracking existed is held by Pinata. */
const LEGACY_PROVIDER = pinataProvider.name;
const DEFAULT_ORDER = [pinataProvider.name];
const SLOW_PIN_MS = 10_000;

const registry = new Map<string, PinningProvider>(
  [pinataProvider, kuboProvider].map((p) => [p.name, p]),
);

type PinLogger = Pick<RequestLogger, 'warn' | 'error'>;

/** Provider names from PINNING_PROVIDERS, in order, without duplicates. */
export function getPinningOrder(): string[] {
  const names = (process.env.PINNING_PROVIDERS ?? '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  return names.length ? [...new Set(names)] : DEFAULT_ORDER;
}

export function getPinningProvider(name: string): PinningProvider | undefined {
  return registry.get(name);
}

function isConfigured(provider: PinningProvider): boolean {
  return provider.missingEnvVars().length === 0;
}

/** Providers that new content can be pinned to, in order. */
function getActiveProviders(): PinningProvider[] {
  return getPinningOrder().flatMap((name) => {
    const provider = registry.get(name);
    return provider && isConfigured(provider) ? [provider] : [];
  });
}

export function isPinningConfigured(): boolean {
  return getActiveProviders().length > 0;
}

/**
 * Names to report health for: everything in PINNING_PROVIDERS (including
 * unknown names, so a typo is visible) plus configured providers that were
 * taken out of the order but may still hold pins.
 */
export function getMonitoredProviderNames(): string[] {
  const configured = [...registry.values()].filter(isConfigured);
  return [...new Set([...getPinningOrder(), ...configured.map((p) => p.name)])];
}

/** What stops pinning from working, for logs. */
export function describePinningConfigProblems(): string {
  return getPinningOrder()
    .map((name) => {
      const provider = registry.get(name);
      return provider
        ? `${name}: missing ${provider.missingEnvVars().join(', ')}`
        : `${name}: unknown provider`;
    })
    .join('; ');
}

async function withFailover<T>(
  operation: string,
  budgetMs: number,
  attempt: (provider: PinningProvider, timeoutMs: number) => Promise<T>,
  log?: PinLogger,
): Promise<{ provider: PinningProvider; result: T }> {
  const providers = getActiveProviders();
  const deadline = Date.now() + budgetMs;
  let lastError: unknown = new PinningError(PINNING_NOT_CONFIGURED_ERROR, {
    provider: 'none',
    retryable: false,
  });

  for (const [index, provider] of providers.entries()) {
    // All attempts share one budget, so a provider that hangs still leaves
    // time for the next one before the platform ends the request.
    const remaining = Math.max(1, deadline - Date.now());
    const timeoutMs = Math.floor(remaining / (providers.length - index));
    const startedAt = Date.now();
    try {
      const result = await withOutboundSpan(
        `${provider.name}.${operation}`,
        { dependency: provider.name, operation },
        () => attempt(provider, timeoutMs),
      );
      const pinMs = Date.now() - startedAt;
      if (pinMs > SLOW_PIN_MS) {
        log?.warn('Slow pin', { provider: provider.name, pinMs });
      }
      return { provider, result };
    } catch (err) {
      lastError = err;
      const next = providers[index + 1];
      if (!next || !(err instanceof PinningError) || !err.retryable) break;
      log?.warn('Pinning provider failed; trying the next one', {
        provider: provider.name,
        next: next.name,
        operation,
        reason: err.message,
      });
    }
  }
  throw lastError;
}

/** The content is already pinned here, so losing the record must not fail it. */
function recordPin(cid: string, provider: string, log?: PinLogger): void {
  try {
    UploadTrackingStore.getInstance().recordPinLocation(
      normalizeCid(cid),
      provider,
    );
  } catch (err) {
    log?.error('Failed to record which provider holds a pin', {
      cid,
      provider,
      reason: err instanceof Error ? err.message : String(err),
    });
  }
}

export interface FileSource {
  /** Opens a fresh stream over the file; called once per provider tried. */
  open: () => Readable;
  filename: string;
  contentType: string;
  size: number;
  /** Hex digest of the file, checked against what the provider serves back. */
  sha256: string;
}

export interface PinnedFile {
  cid: string;
  size: number;
  provider: string;
}

/**
 * Pins a file, then reads it back and compares digests (issue #699) before
 * reporting success. Throws the last PinningError when every provider fails,
 * or UploadVerificationError when the pinned content cannot be confirmed.
 */
export async function pinFile(
  source: FileSource,
  log?: PinLogger,
): Promise<PinnedFile> {
  const { provider, result } = await withFailover(
    'pinFile',
    pinTimeoutMs(source.size),
    async (candidate, timeoutMs) => {
      const stream = source.open();
      try {
        return await candidate.pinFile(stream, {
          filename: source.filename,
          contentType: source.contentType,
          size: source.size,
          timeoutMs,
        });
      } finally {
        // A provider can fail before reading everything.
        stream.destroy();
      }
    },
    log,
  );
  recordPin(result.cid, provider.name, log);

  await withOutboundSpan(
    'ipfs.upload.verify',
    { dependency: 'ipfs-gateway', operation: 'verify-upload' },
    () =>
      verifyUploadedDigest(
        result.cid,
        source.sha256,
        provider.readContent && (() => provider.readContent!(result.cid)),
      ),
  );
  return { ...result, provider: provider.name };
}

/** Pins a JSON document. Use lib/pinJson.ts, which also deduplicates. */
export async function pinJsonDocument(
  obj: unknown,
  opts: PinJsonOptions = {},
  log?: PinLogger,
): Promise<{ cid: string; provider: string }> {
  const { provider, result } = await withFailover(
    'pinJson',
    pinTimeoutMs(0),
    (candidate, timeoutMs) => candidate.pinJson(obj, { ...opts, timeoutMs }),
    log,
  );
  recordPin(result.cid, provider.name, log);
  return { cid: result.cid, provider: provider.name };
}

/**
 * Unpins `cid` from every provider recorded as holding it, whether or not
 * that provider is still in PINNING_PROVIDERS. Best effort: never throws, so
 * one bad CID cannot abort a cleanup run.
 */
export async function unpinCid(
  cid: string,
): Promise<{ ok: boolean; error?: string }> {
  const errors: string[] = [];
  try {
    const store = UploadTrackingStore.getInstance();
    const key = normalizeCid(cid);
    const recorded = store.getPinProviders(key);
    for (const name of recorded.length ? recorded : [LEGACY_PROVIDER]) {
      const provider = registry.get(name);
      if (!provider) {
        errors.push(`Unknown pinning provider "${name}"`);
        continue;
      }
      try {
        await provider.unpin(cid);
        store.removePinLocation(key, name);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }
  return errors.length ? { ok: false, error: errors.join('; ') } : { ok: true };
}
