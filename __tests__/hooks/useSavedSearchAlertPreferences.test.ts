import { renderHook, act, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import type { ReactNode } from 'react';
import { useSavedSearchAlertPreferences } from '@/hooks/useSavedSearchAlertPreferences';
import { DEFAULT_SAVED_SEARCH_ALERT_PREFERENCES } from '@/lib/savedSearchAlertDefaults';

const ENDPOINT = '/api/notification-preferences/saved-search-alerts';

function createWrapper() {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        {children}
      </SWRConfig>
    );
  };
}

function mockFetchOnce(status: number, body: unknown) {
  const response = {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
  return jest.spyOn(global, 'fetch').mockResolvedValueOnce(response);
}

describe('useSavedSearchAlertPreferences', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('uses defaults before data loads', () => {
    jest.spyOn(global, 'fetch').mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useSavedSearchAlertPreferences(), {
      wrapper: createWrapper(),
    });
    expect(result.current.preferences).toEqual(
      DEFAULT_SAVED_SEARCH_ALERT_PREFERENCES,
    );
  });

  it('loads preferences from the saved-search-alerts endpoint', async () => {
    const loaded = { enabled: false, delivery: 'daily' };
    const fetchSpy = mockFetchOnce(200, loaded);
    const { result } = renderHook(() => useSavedSearchAlertPreferences(), {
      wrapper: createWrapper(),
    });
    await waitFor(() => {
      expect(result.current.preferences).toEqual(loaded);
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      ENDPOINT,
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('sends the right payload on update and reflects it in state', async () => {
    mockFetchOnce(200, DEFAULT_SAVED_SEARCH_ALERT_PREFERENCES);
    const { result } = renderHook(() => useSavedSearchAlertPreferences(), {
      wrapper: createWrapper(),
    });
    await waitFor(() => {
      expect(result.current.preferences).toEqual(
        DEFAULT_SAVED_SEARCH_ALERT_PREFERENCES,
      );
    });

    const updated = { enabled: false, delivery: 'daily' };
    const updateSpy = mockFetchOnce(200, updated);

    await act(async () => {
      await result.current.updatePreferences(updated);
    });

    expect(updateSpy).toHaveBeenCalledWith(
      ENDPOINT,
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify(updated),
      }),
    );
    expect(result.current.preferences).toEqual(updated);
  });

  it('rolls back to the previous value and exposes an error on failed update', async () => {
    mockFetchOnce(200, DEFAULT_SAVED_SEARCH_ALERT_PREFERENCES);
    const { result } = renderHook(() => useSavedSearchAlertPreferences(), {
      wrapper: createWrapper(),
    });
    await waitFor(() => {
      expect(result.current.preferences).toEqual(
        DEFAULT_SAVED_SEARCH_ALERT_PREFERENCES,
      );
    });

    mockFetchOnce(500, { error: 'boom' });

    await act(async () => {
      await result.current.updatePreferences({
        enabled: false,
        delivery: 'daily',
      });
    });

    expect(result.current.preferences).toEqual(
      DEFAULT_SAVED_SEARCH_ALERT_PREFERENCES,
    );
    expect(result.current.error).toBeTruthy();
  });

  it('handles a 401 response without throwing', async () => {
    mockFetchOnce(401, { error: 'unauthorized' });
    const { result } = renderHook(() => useSavedSearchAlertPreferences(), {
      wrapper: createWrapper(),
    });
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.preferences).toEqual(
      DEFAULT_SAVED_SEARCH_ALERT_PREFERENCES,
    );
  });
});
