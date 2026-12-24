import { isTimeoutError, withTimeoutSignal } from '@/lib/fetchTimeout';
import { PinningError, isRetryableStatus } from './types';

const MAX_ERROR_BODY_CHARS = 200;

export interface ProviderRequest {
  provider: string;
  label: string;
  url: string;
  init: RequestInit & { duplex?: 'half' };
  timeoutMs: number;
}

/**
 * fetch() for pinning providers: applies a timeout that also covers reading
 * the response, and turns every failure into a classified PinningError.
 */
export async function providerFetch<T>(
  { provider, label, url, init, timeoutMs }: ProviderRequest,
  read: (res: Response) => Promise<T>,
): Promise<T> {
  try {
    return await withTimeoutSignal(timeoutMs, async (signal) => {
      const res = await fetch(url, { ...init, cache: 'no-store', signal });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new PinningError(
          `${label} responded ${res.status}: ${body.slice(0, MAX_ERROR_BODY_CHARS)}`,
          {
            provider,
            status: res.status,
            retryable: isRetryableStatus(res.status),
          },
        );
      }
      return await read(res);
    });
  } catch (err) {
    if (err instanceof PinningError) throw err;
    // Network failure, timeout or an unreadable response.
    throw new PinningError(err instanceof Error ? err.message : String(err), {
      provider,
      timedOut: isTimeoutError(err),
      retryable: true,
    });
  }
}

/** A 2xx response that does not carry what the API promises. */
export function malformedResponse(
  provider: string,
  label: string,
  what: string,
): PinningError {
  return new PinningError(`${label} response missing ${what}`, {
    provider,
    retryable: true,
  });
}

export function multipartBoundary(): string {
  return `----scoutoff-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
