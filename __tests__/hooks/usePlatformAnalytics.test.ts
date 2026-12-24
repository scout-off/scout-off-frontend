import React from 'react';
import { renderHook, act, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { usePlatformAnalytics } from '@/hooks/usePlatformAnalytics';
import type {
  AnalyticsTimeseriesParams,
  AnalyticsTimeseriesPoint,
} from '@/lib/indexerClient';

const mockFetchAnalyticsTimeseries = jest.fn();

jest.mock('@/lib/indexerClient', () => ({
  fetchAnalyticsTimeseries: (...args: unknown[]) =>
    mockFetchAnalyticsTimeseries(...args),
}));

function wrapper({ children }: { children: React.ReactNode }) {
  return React.createElement(
    SWRConfig,
    { value: { provider: () => new Map(), shouldRetryOnError: false } },
    children,
  );
}

function mockSeriesByType(
  seriesByType: Partial<Record<string, AnalyticsTimeseriesPoint[]>>,
) {
  mockFetchAnalyticsTimeseries.mockImplementation(
    ({ type, bucket = 'day' }: AnalyticsTimeseriesParams) =>
      Promise.resolve({
        type,
        bucket,
        timezone: 'UTC',
        series: seriesByType[type] ?? [],
      }),
  );
}

describe('usePlatformAnalytics (server-side aggregates, issue #1821)', () => {
  beforeEach(() => {
    mockFetchAnalyticsTimeseries.mockReset();
  });

  it('starts with null data and loading true, then resolves to empty series via 3 aggregate requests', async () => {
    mockSeriesByType({});

    const { result } = renderHook(() => usePlatformAnalytics(), { wrapper });

    expect(result.current.data).toBeNull();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data).toEqual({
      playersCumulative: [],
      scoutsCumulative: [],
      milestonesPerWeek: [],
    });
    expect(result.current.error).toBeNull();
    expect(mockFetchAnalyticsTimeseries).toHaveBeenCalledTimes(3);
  });

  it('builds cumulative players and scouts series from server-side first-seen daily counts (>2,000 events)', async () => {
    mockSeriesByType({
      player_registered: [
        { bucketStart: '2026-01-02', count: 1500 },
        { bucketStart: '2026-01-01', count: 2000 },
        { bucketStart: '2026-01-03', count: 1500 },
      ],
      'scout_subscribed,player_contacted': [
        { bucketStart: '2026-01-01', count: 1200 },
        { bucketStart: '2026-01-02', count: 1300 },
      ],
      milestone_approved: [
        { bucketStart: '2026-01-05', count: 2600 },
        { bucketStart: '2026-01-12', count: 2400 },
      ],
    });

    const { result } = renderHook(() => usePlatformAnalytics(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.data?.playersCumulative).toEqual([
      { date: '2026-01-01', count: 2000 },
      { date: '2026-01-02', count: 3500 },
      { date: '2026-01-03', count: 5000 },
    ]);
    expect(result.current.data?.scoutsCumulative).toEqual([
      { date: '2026-01-01', count: 1200 },
      { date: '2026-01-02', count: 2500 },
    ]);
    expect(result.current.data?.milestonesPerWeek).toEqual([
      { weekStart: '2026-01-05', count: 2600 },
      { weekStart: '2026-01-12', count: 2400 },
    ]);
  });

  it('requests exact UTC bucket and distinct parameters from the indexer', async () => {
    mockSeriesByType({});

    const { result } = renderHook(() => usePlatformAnalytics(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(mockFetchAnalyticsTimeseries).toHaveBeenCalledWith({
      type: 'player_registered',
      bucket: 'day',
      distinct: 'first_seen',
    });
    expect(mockFetchAnalyticsTimeseries).toHaveBeenCalledWith({
      type: 'scout_subscribed,player_contacted',
      bucket: 'day',
      distinct: 'first_seen',
    });
    expect(mockFetchAnalyticsTimeseries).toHaveBeenCalledWith({
      type: 'milestone_approved',
      bucket: 'week',
    });
  });

  it('surfaces an error message when the indexer fetch fails', async () => {
    mockFetchAnalyticsTimeseries.mockRejectedValue(
      new Error('indexer unavailable'),
    );

    const { result } = renderHook(() => usePlatformAnalytics(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.error).toBe('indexer unavailable');
    expect(result.current.data).toBeNull();
  });

  it('refetch() triggers revalidation', async () => {
    mockSeriesByType({});

    const { result } = renderHook(() => usePlatformAnalytics(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));

    const callsBefore = mockFetchAnalyticsTimeseries.mock.calls.length;

    await act(async () => {
      await result.current.refetch();
    });

    await waitFor(() =>
      expect(mockFetchAnalyticsTimeseries.mock.calls.length).toBeGreaterThan(
        callsBefore,
      ),
    );
  });
});
