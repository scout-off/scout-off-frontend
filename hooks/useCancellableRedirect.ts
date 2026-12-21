'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

export interface UseCancellableRedirectOptions {
  /** Seconds until the redirect fires. Pass 0/null to disable. */
  seconds: number | null;
  /** Destination path. */
  to: string;
  /** Whether the countdown is active. */
  enabled?: boolean;
}

export interface UseCancellableRedirectResult {
  /** Seconds remaining, clamped at 0. */
  remaining: number;
  /** True once the user cancelled the redirect. */
  cancelled: boolean;
  /** Cancel the countdown and stay on the page indefinitely. */
  cancel: () => void;
  /** Redirect immediately. */
  goNow: () => void;
}

/**
 * Countdown-driven redirect that the user can cancel.
 * Timers are always cleaned up on unmount.
 */
export default function useCancellableRedirect({
  seconds,
  to,
  enabled = true,
}: UseCancellableRedirectOptions): UseCancellableRedirectResult {
  const router = useRouter();
  const [remaining, setRemaining] = useState(seconds ?? 0);
  const [cancelled, setCancelled] = useState(false);
  const intervalRef = useRef<number | null>(null);
  const timeoutRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (intervalRef.current !== null) {
      window.clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }, []);

  const cancel = useCallback(() => {
    clearTimers();
    setCancelled(true);
  }, [clearTimers]);

  const goNow = useCallback(() => {
    clearTimers();
    router.push(to);
  }, [clearTimers, router, to]);

  useEffect(() => {
    if (!enabled || cancelled || seconds === null || seconds <= 0) return;

    setRemaining(seconds);
    intervalRef.current = window.setInterval(() => {
      setRemaining((current) => (current > 0 ? current - 1 : 0));
    }, 1000);
    timeoutRef.current = window.setTimeout(() => {
      clearTimers();
      router.push(to);
    }, seconds * 1000);

    return clearTimers;
  }, [enabled, cancelled, seconds, to, router, clearTimers]);

  return { remaining, cancelled, cancel, goNow };
}
