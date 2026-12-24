import type { Readable } from 'stream';

/**
 * The contract every IPFS pinning backend implements (issue #1818). Routes
 * never talk to a backend directly: they use lib/pinning/index.ts, which adds
 * provider ordering, failover, pin tracking and integrity verification.
 *
 * CIDs must not depend on which backend pinned the content, so every
 * implementation has to add content the same way: CIDv1, raw leaves, sha2-256,
 * 256 KiB fixed-size chunks and no wrapping directory
 * (see docs/ipfs-pinning.md).
 */

export type ProviderHealth = 'ok' | 'degraded' | 'down';

export interface ProviderHealthReport {
  status: ProviderHealth;
  /** Why the provider is not `ok`, for operators. */
  error?: string;
}

export interface PinFileOptions {
  filename: string;
  contentType: string;
  /** Exact byte length of the stream; sent as part of Content-Length. */
  size: number;
  timeoutMs?: number;
}

export interface PinJsonOptions {
  /** Label shown in the provider's own dashboard, where supported. */
  name?: string;
  timeoutMs?: number;
}

export interface PinningProvider {
  /** Stable id used in PINNING_PROVIDERS and stored with each pin. */
  name: string;
  /** Display name for operators. */
  label: string;
  /** Environment variables that must be set but are not. */
  missingEnvVars(): string[];
  /** `size` is the size the provider reports for the whole DAG. */
  pinFile(
    stream: Readable,
    opts: PinFileOptions,
  ): Promise<{ cid: string; size: number }>;
  pinJson(obj: unknown, opts?: PinJsonOptions): Promise<{ cid: string }>;
  unpin(cid: string): Promise<void>;
  health(): Promise<ProviderHealth>;
  /** Same probe as `health()`, with the reason. Never throws. */
  checkHealth(): Promise<ProviderHealthReport>;
  /**
   * Reads pinned content back from this provider for verification. Without
   * it, verification uses the public gateway (NEXT_PUBLIC_IPFS_GATEWAY).
   */
  readContent?(cid: string): Promise<AsyncIterable<Uint8Array>>;
}

/** A failed provider call, classified so the caller can decide on failover. */
export class PinningError extends Error {
  readonly provider: string;
  readonly status?: number;
  readonly timedOut: boolean;
  /** Whether another provider could succeed with the same content. */
  readonly retryable: boolean;

  constructor(
    message: string,
    info: {
      provider: string;
      status?: number;
      timedOut?: boolean;
      retryable: boolean;
    },
  ) {
    super(message);
    this.name = 'PinningError';
    this.provider = info.provider;
    this.status = info.status;
    this.timedOut = info.timedOut ?? false;
    this.retryable = info.retryable;
  }
}

/**
 * Statuses worth trying the next provider for: outages and throttling, plus
 * rejections of our account (bad key, plan limit) that say nothing about the
 * content. Any other 4xx means the request itself was refused.
 */
export function isRetryableStatus(status: number): boolean {
  return status >= 500 || [401, 402, 403, 408, 425, 429].includes(status);
}
