import { renderHook, act, waitFor } from '@testing-library/react';
import { useSpendingSummary } from '@/hooks/useSpendingSummary';
import type {
  AnalyticsTimeseriesParams,
  AnalyticsTimeseriesPoint,
} from '@/lib/indexerClient';

const mockUseWallet = jest.fn();
const mockFetchAnalyticsTimeseries = jest.fn();

jest.mock('@/hooks/useWallet', () => ({
  useWallet: () => mockUseWallet(),
}));

jest.mock('@/lib/indexerClient', () => ({
  fetchAnalyticsTimeseries: (...args: unknown[]) =>
    mockFetchAnalyticsTimeseries(...args),
}));

const SCOUT = 'G'.padEnd(56, '1');
const SCOUT2 = 'G'.padEnd(56, '2');

function utcMonthKeyOffset(monthsAgo: number): string {
  const now = new Date();
  const d = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo, 1),
  );
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function mockSeries(
  contacts: AnalyticsTimeseriesPoint[],
  subscriptions: AnalyticsTimeseriesPoint[],
) {
  mockFetchAnalyticsTimeseries.mockImplementation(
    ({ type }: AnalyticsTimeseriesParams) =>
      Promise.resolve({
        type,
        bucket: 'month',
        timezone: 'UTC',
        series: type === 'player_contacted' ? contacts : subscriptions,
      }),
  );
}

describe('useSpendingSummary (server-side aggregates, issue #1821)', () => {
  beforeEach(() => {
    mockUseWallet.mockReset();
    mockFetchAnalyticsTimeseries.mockReset();
    mockUseWallet.mockReturnValue({ publicKey: null });
  });

  it('does not fetch and stays in the initial loading state when no wallet is connected', () => {
    const { result } = renderHook(() => useSpendingSummary());
    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(true);
    expect(mockFetchAnalyticsTimeseries).not.toHaveBeenCalled();
  });

  it('resolves to a zero-filled 12-month breakdown when the wallet has no matching spend', async () => {
    mockUseWallet.mockReturnValue({ publicKey: SCOUT });
    mockSeries([], []);

    const { result } = renderHook(() => useSpendingSummary());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data?.totalXlm).toBe(0);
    expect(result.current.data?.totalContactFeesXlm).toBe(0);
    expect(result.current.data?.totalSubscriptionsXlm).toBe(0);
    expect(result.current.data?.monthlyBreakdown).toHaveLength(12);
    expect(
      result.current.data?.monthlyBreakdown.every((m) => m.totalXlm === 0),
    ).toBe(true);
    expect(result.current.error).toBeNull();
  });

  it('queries server-side monthly aggregates scoped to the connected scout wallet', async () => {
    mockUseWallet.mockReturnValue({ publicKey: SCOUT });
    const currentMonth = utcMonthKeyOffset(0);
    mockSeries(
      [{ bucketStart: currentMonth, count: 2500, sumXlm: 2500 }],
      [{ bucketStart: currentMonth, count: 10, sumXlm: 120 }],
    );

    const { result } = renderHook(() => useSpendingSummary());
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(mockFetchAnalyticsTimeseries).toHaveBeenCalledWith({
      type: 'player_contacted',
      bucket: 'month',
      scout: SCOUT,
    });
    expect(mockFetchAnalyticsTimeseries).toHaveBeenCalledWith({
      type: 'scout_subscribed',
      bucket: 'month',
      scout: SCOUT,
    });
    expect(result.current.data?.totalContactFeesXlm).toBe(2500);
    expect(result.current.data?.totalSubscriptionsXlm).toBe(120);
    expect(result.current.data?.totalXlm).toBe(2620);
    expect(result.current.data?.monthlyBreakdown[0]).toMatchObject({
      monthKey: currentMonth,
      contactFeeXlm: 2500,
      subscriptionXlm: 120,
      totalXlm: 2620,
    });
  });

  it('counts spend from more than 12 months ago in totals but not in the trailing 12-month breakdown', async () => {
    mockUseWallet.mockReturnValue({ publicKey: SCOUT });
    mockSeries(
      [{ bucketStart: utcMonthKeyOffset(14), count: 5, sumXlm: 5 }],
      [],
    );

    const { result } = renderHook(() => useSpendingSummary());
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.data?.totalContactFeesXlm).toBe(5);
    expect(
      result.current.data?.monthlyBreakdown.reduce(
        (sum, m) => sum + m.totalXlm,
        0,
      ),
    ).toBe(0);
  });

  it('surfaces the error message when the indexer fetch rejects', async () => {
    mockUseWallet.mockReturnValue({ publicKey: SCOUT });
    mockFetchAnalyticsTimeseries.mockRejectedValue(
      new Error('indexer unreachable'),
    );

    const { result } = renderHook(() => useSpendingSummary());
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.error).toBe('indexer unreachable');
    expect(result.current.data?.totalXlm).toBe(0);
    expect(result.current.data?.monthlyBreakdown).toHaveLength(12);
  });

  it('falls back to a default error message when the rejection has no message', async () => {
    mockUseWallet.mockReturnValue({ publicKey: SCOUT });
    mockFetchAnalyticsTimeseries.mockRejectedValue({});

    const { result } = renderHook(() => useSpendingSummary());
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.error).toBe('Failed to load spending data');
  });

  it('discards a stale in-flight fetch when the wallet changes before it resolves', async () => {
    const firstContacts = deferred<{ series: AnalyticsTimeseriesPoint[] }>();
    const firstSubs = deferred<{ series: AnalyticsTimeseriesPoint[] }>();
    const secondContacts = deferred<{ series: AnalyticsTimeseriesPoint[] }>();
    const secondSubs = deferred<{ series: AnalyticsTimeseriesPoint[] }>();

    mockFetchAnalyticsTimeseries
      .mockReturnValueOnce(firstContacts.promise)
      .mockReturnValueOnce(firstSubs.promise)
      .mockReturnValueOnce(secondContacts.promise)
      .mockReturnValueOnce(secondSubs.promise);

    mockUseWallet.mockReturnValue({ publicKey: SCOUT });
    const { result, rerender } = renderHook(() => useSpendingSummary());

    mockUseWallet.mockReturnValue({ publicKey: SCOUT2 });
    rerender();

    await act(async () => {
      firstContacts.resolve({
        series: [{ bucketStart: utcMonthKeyOffset(0), count: 1, sumXlm: 1 }],
      });
      firstSubs.resolve({ series: [] });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.loading).toBe(true);

    await act(async () => {
      secondContacts.resolve({ series: [] });
      secondSubs.resolve({
        series: [{ bucketStart: utcMonthKeyOffset(0), count: 1, sumXlm: 5 }],
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data?.totalSubscriptionsXlm).toBe(5);
    expect(result.current.data?.totalContactFeesXlm).toBe(0);
  });
});
