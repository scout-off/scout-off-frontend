'use client';

import { useCallback } from 'react';
import useSWR from 'swr';
import {
  fetchAnalyticsTimeseries,
  type AnalyticsTimeseriesPoint,
} from '@/lib/indexerClient';

export interface DailyPoint {
  /** 'YYYY-MM-DD', UTC day boundaries. */
  date: string;
  count: number;
}

export interface WeeklyPoint {
  /** 'YYYY-MM-DD' of the Monday starting that week (UTC). */
  weekStart: string;
  count: number;
}

export interface PlatformAnalyticsData {
  /** Cumulative distinct players registered, one point per UTC day with activity. */
  playersCumulative: DailyPoint[];
  /**
   * Cumulative distinct scout wallets seen, one point per UTC day with activity.
   * There is no dedicated scout-registration event in the indexer's schema
   * (see packages/indexer's EVENT_TYPES), so a scout's first `scout_subscribed`
   * or `player_contacted` event is used as a proxy for "registered".
   */
  scoutsCumulative: DailyPoint[];
  /** Milestones approved, bucketed per ISO week (Monday start, UTC). */
  milestonesPerWeek: WeeklyPoint[];
  /** Headline KPIs from the server-side totals endpoint. */
  totals: AnalyticsTotals;
}

function toCumulativeDaily(series: AnalyticsTimeseriesPoint[]): DailyPoint[] {
  const sorted = [...series].sort((a, b) =>
    a.bucketStart < b.bucketStart ? -1 : a.bucketStart > b.bucketStart ? 1 : 0,
  );
  let running = 0;
  return sorted.map((point) => {
    running += point.count;
    return { date: point.bucketStart, count: running };
  });
}

async function fetchPlatformAnalytics(): Promise<PlatformAnalyticsData> {
  const [playersDaily, scoutsDaily, milestonesWeekly] = await Promise.all([
    fetchAnalyticsTimeseries({
      type: 'player_registered',
      bucket: 'day',
      distinct: 'first_seen',
    }),
    fetchAnalyticsTimeseries({
      type: 'scout_subscribed,player_contacted',
      bucket: 'day',
      distinct: 'first_seen',
    }),
    fetchAnalyticsTimeseries({
      type: 'milestone_approved',
      bucket: 'week',
    }),
  ]);

  const playersCumulative = toCumulativeDaily(playersDaily.series);
  const scoutsCumulative = toCumulativeDaily(scoutsDaily.series);
  const milestonesPerWeek: WeeklyPoint[] = [...milestonesWeekly.series]
    .sort((a, b) =>
      a.bucketStart < b.bucketStart
        ? -1
        : a.bucketStart > b.bucketStart
          ? 1
          : 0,
    )
    .map((point) => ({ weekStart: point.bucketStart, count: point.count }));

  return { playersCumulative, scoutsCumulative, milestonesPerWeek };
}

const PLATFORM_ANALYTICS_KEY = 'platform-analytics';

/**
 * Fetches server-side aggregated platform analytics series from the indexer's
 * `/analytics/timeseries` endpoint (issue #1821), avoiding the 2,000-event
 * client pagination cap while preserving exact UTC bucketing and cumulative
 * counts across arbitrary history depth.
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
