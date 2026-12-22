'use client';

import { useCallback } from 'react';
import useSWR from 'swr';
import {
  fetchAnalyticsTimeseries,
  fetchAnalyticsTotals,
  type AnalyticsBucket,
  type AnalyticsTimeseriesPoint,
  type AnalyticsTotals,
} from '@/lib/indexerClient';

/**
 * Server-side aggregation replaces the old client-side full-history download
 * (which silently truncated at 2,000 events per type). All bucketing is done
 * in UTC by the indexer.
 */

export interface DailyPoint {
  /** 'YYYY-MM-DD', local to UTC day boundaries. */
  date: string;
  count: number;
}

export interface WeeklyPoint {
  /** 'YYYY-MM-DD' of the Monday starting that week (UTC). */
  weekStart: string;
  count: number;
}

export interface PlatformAnalyticsData {
  /** Cumulative distinct players registered, one point per day with activity. */
  playersCumulative: DailyPoint[];
  /**
   * Cumulative distinct scout wallets seen, one point per day with activity.
   * There is no dedicated scout-registration event in the indexer's schema
   * (see packages/indexer's EVENT_TYPES), so a scout's first `scout_subscribed`
   * or `player_contacted` event is used as a proxy for "registered".
   */
  scoutsCumulative: DailyPoint[];
  /** Milestones approved, bucketed per ISO week. */
  milestonesPerWeek: WeeklyPoint[];
  /** Headline KPIs from the server-side totals endpoint. */
  totals: AnalyticsTotals;
}

function bucketDate(point: AnalyticsTimeseriesPoint): string {
  // bucketStart is an ISO timestamp (UTC); the chart series use 'YYYY-MM-DD'.
  return point.bucketStart.slice(0, 10);
}

function toCumulativeSeries(points: AnalyticsTimeseriesPoint[]): DailyPoint[] {
  const sorted = [...points].sort((a, b) =>
    a.bucketStart < b.bucketStart ? -1 : a.bucketStart > b.bucketStart ? 1 : 0,
  );
  let running = 0;
  return sorted.map((point) => {
    running += point.count;
    return { date: bucketDate(point), count: running };
  });
}

function mergeDailySeries(
  ...series: AnalyticsTimeseriesPoint[][]
): AnalyticsTimeseriesPoint[] {
  const byDay = new Map<string, number>();
  for (const points of series) {
    for (const point of points) {
      const day = bucketDate(point);
      byDay.set(day, (byDay.get(day) ?? 0) + point.count);
    }
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([day, count]) => ({ bucketStart: day, count }));
}

function toWeeklySeries(points: AnalyticsTimeseriesPoint[]): WeeklyPoint[] {
  return [...points]
    .sort((a, b) =>
      a.bucketStart < b.bucketStart ? -1 : a.bucketStart > b.bucketStart ? 1 : 0,
    )
    .map((point) => ({ weekStart: bucketDate(point), count: point.count }));
}

async function fetchPlatformAnalytics(): Promise<PlatformAnalyticsData> {
  const day: AnalyticsBucket = 'day';
  const week: AnalyticsBucket = 'week';

  const [
    playerRegistered,
    scoutSubscribed,
    playerContacted,
    milestoneApproved,
    totals,
  ] = await Promise.all([
    fetchAnalyticsTimeseries({ type: 'player_registered', bucket: day }),
    fetchAnalyticsTimeseries({ type: 'scout_subscribed', bucket: day }),
    fetchAnalyticsTimeseries({ type: 'player_contacted', bucket: day }),
    fetchAnalyticsTimeseries({ type: 'milestone_approved', bucket: week }),
    fetchAnalyticsTotals(),
  ]);

  const playersCumulative = toCumulativeSeries(playerRegistered);
  const scoutsCumulative = toCumulativeSeries(
    mergeDailySeries(scoutSubscribed, playerContacted),
  );
  const milestonesPerWeek = toWeeklySeries(milestoneApproved);

  return {
    playersCumulative,
    scoutsCumulative,
    milestonesPerWeek,
    totals,
  };
}

const PLATFORM_ANALYTICS_KEY = 'platform-analytics';

/**
 * Fetches server-side aggregate timeseries (UTC day/week buckets) and headline
 * totals from the indexer. No raw events are downloaded in the browser, so
 * counts stay correct past the old 2,000-event-per-type cap. Date-range
 * "zooming" is applied by the consuming component over this full series
 * rather than re-fetched per range, so cumulative counts stay correct even
 * when the visible window starts mid-history.
 */
export function usePlatformAnalytics() {
  const { data, error, isValidating, mutate } = useSWR<PlatformAnalyticsData>(
    PLATFORM_ANALYTICS_KEY,
    fetchPlatformAnalytics,
    {
      dedupingInterval: 30_000,
      revalidateOnFocus: false,
      errorRetryCount: 2,
    },
  );

  const refetch = useCallback(() => {
    void mutate(undefined, { revalidate: true });
  }, [mutate]);

  return {
    data: data ?? null,
    loading: isValidating && !data,
    error: error?.message ?? null,
    refetch,
    // Aggregates are computed server-side over full history; nothing is capped.
    truncated: false,
  };
}
