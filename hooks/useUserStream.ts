'use client';

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import {
  getUserStreamState,
  needsPolling,
  onUserEvent,
  openUserStream,
  type UserStreamEvent,
  type UserStreamTopic,
} from '@/lib/userStream';

export type UserStreamHandlers = Partial<
  Record<UserStreamEvent['type'], (data: Record<string, unknown>) => void>
>;

const getServerSnapshot = () => getUserStreamState(null);

/**
 * Subscribes to the signed-in wallet's private event stream (issue #1816).
 * All callers on a page, and all tabs, share one connection.
 *
 * Handlers should update the relevant SWR cache with `mutate`. `resync` fires
 * when events may have been missed and the data must be refetched.
 *
 * `shouldPoll(topic)` is true when the stream can't deliver that topic (it is
 * blocked, unavailable, or the deployment doesn't publish it).
 */
export function useUserStream(
  wallet: string | null,
  handlers: UserStreamHandlers,
) {
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });

  const subscribe = useCallback(
    (onChange: () => void) =>
      wallet ? openUserStream(wallet, onChange) : () => {},
    [wallet],
  );
  const state = useSyncExternalStore(
    subscribe,
    () => getUserStreamState(wallet),
    getServerSnapshot,
  );

  useEffect(() => {
    if (!wallet) return;
    const types = ['message', 'thread_read', 'notification', 'resync'] as const;
    const removers = types.map((type) =>
      onUserEvent(wallet, type, ({ data }) =>
        handlersRef.current[type]?.(data),
      ),
    );
    return () => removers.forEach((remove) => remove());
  }, [wallet]);

  return {
    status: state.status,
    shouldPoll: (topic: UserStreamTopic) => needsPolling(state, topic),
  };
}
