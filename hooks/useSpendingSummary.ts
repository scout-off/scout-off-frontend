'use client';

import { useEffect, useState, useMemo } from 'react';
import { useWallet } from '@/hooks/useWallet';
import {
  fetchAnalyticsTimeseries,
  type AnalyticsTimeseriesPoint,
} from '@/lib/indexerClient';
import { getErrorMessage } from '@/lib/getErrorMessage';

// ── Types ──────────────────────────────────────────────────────────────────────

interface MonthlyBreakdown {
  /** 'YYYY-MM' formatted UTC month key. */
  monthKey: string;
  /** Human-readable month label, e.g. "Jan 2026". */
  label: string;
  /** Total XLM spent on contact fees this month. */
  contactFeeXlm: number;
  /** Total XLM spent on subscriptions this month. */
  subscriptionXlm: number;
  /** Combined total. */
  totalXlm: number;
}

export interface SpendingSummaryData {
  /** Total XLM spent on contact fees (all time). */
  totalContactFeesXlm: number;
  /** Total XLM spent on subscriptions (all time). */
  totalSubscriptionsXlm: number;
  /** Combined total. */
  totalXlm: number;
  /** Month-by-month breakdown (UTC), newest first. */
  monthlyBreakdown: MonthlyBreakdown[];
}

const MONTH_LABEL_FORMAT: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'short',
  timeZone: 'UTC',
};

const MONTH_FORMATTER = new Intl.DateTimeFormat('en-US', MONTH_LABEL_FORMAT);

/** How many trailing months to include in the breakdown. */
const TRAILING_MONTHS = 12;

// ── Helpers ────────────────────────────────────────────────────────────────────

function utcMonthKey(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function monthLabel(date: Date): string {
  return MONTH_FORMATTER.format(date);
}

/**
 * Generates the last N UTC month key -> label pairs so months with zero spend
 * still appear in the breakdown.
 */
function trailingMonthKeys(count: number): { key: string; label: string }[] {
  const now = new Date();
  const months: { key: string; label: string }[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1),
    );
    months.push({ key: utcMonthKey(d), label: monthLabel(d) });
  }
  return months;
}

interface RawSpendingBuckets {
  contacts: AnalyticsTimeseriesPoint[];
  subscriptions: AnalyticsTimeseriesPoint[];
}

// ── Hook ───────────────────────────────────────────────────────────────────────

/**
 * Fetches a scout's server-side aggregated monthly payment series from the
 * indexer's `/analytics/timeseries` endpoint (issue #1821) — eliminating the
 * 2,000-event client pagination truncation cap.
 */
export function useSpendingSummary(): {
  data: SpendingSummaryData | null;
  loading: boolean;
  error: string | null;
  /** True when the server reported that the aggregate was capped. */
  truncated: boolean;
} {
  const { publicKey } = useWallet();
  const [buckets, setBuckets] = useState<RawSpendingBuckets | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);

  useEffect(() => {
    if (!publicKey) return;

    let cancelled = false;
    setLoading(true);
    setError(null);
    setTruncated(false);

    const from = trailingWindowStart(TRAILING_MONTHS).toISOString();
    const to = new Date().toISOString();

    async function load() {
      try {
        const [contactRes, subscriptionRes] = await Promise.all([
          fetchAnalyticsTimeseries({
            type: 'player_contacted',
            bucket: 'month',
            scout: publicKey!,
          }),
          fetchAnalyticsTimeseries({
            type: 'scout_subscribed',
            bucket: 'month',
            scout: publicKey!,
          }),
        ]);

        if (!cancelled) {
          setBuckets({
            contacts: contactRes.series,
            subscriptions: subscriptionRes.series,
          });
          setLoading(false);
        }
      } catch (e: unknown) {
        if (!cancelled) {
          setBuckets({ contacts: [], subscriptions: [] });
          setError(getErrorMessage(e, 'Failed to load spending data'));
          setLoading(false);
        }
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [publicKey]);

  const data = useMemo<SpendingSummaryData | null>(() => {
    if (!buckets) return null;

    let totalContactFees = 0;
    let totalSubscriptions = 0;

    const byMonth = new Map<
      string,
      { contactFeeXlm: number; subscriptionXlm: number }
    >();

    for (const point of buckets.contacts) {
      const fee = point.sumXlm ?? 0;
      totalContactFees += fee;
      const entry = byMonth.get(point.bucketStart) ?? {
        contactFeeXlm: 0,
        subscriptionXlm: 0,
      };
      entry.contactFeeXlm += fee;
      byMonth.set(point.bucketStart, entry);
    }

    for (const point of buckets.subscriptions) {
      const fee = point.sumXlm ?? 0;
      totalSubscriptions += fee;
      const entry = byMonth.get(point.bucketStart) ?? {
        contactFeeXlm: 0,
        subscriptionXlm: 0,
      };
      entry.subscriptionXlm += fee;
      byMonth.set(point.bucketStart, entry);
    }

    const allMonths = trailingMonthKeys(TRAILING_MONTHS);
    const monthlyBreakdown: MonthlyBreakdown[] = allMonths.map((month) => {
      const entry = byMonth.get(month.key);
      const contactFeeXlm = entry?.contactFeeXlm ?? 0;
      const subscriptionXlm = entry?.subscriptionXlm ?? 0;
      return {
        monthKey: month.key,
        label: month.label,
        contactFeeXlm,
        subscriptionXlm,
        totalXlm: contactFeeXlm + subscriptionXlm,
      };
    });

    return {
      totalContactFeesXlm: summary.totalContactFeesXlm,
      totalSubscriptionsXlm: summary.totalSubscriptionsXlm,
      totalXlm: summary.totalContactFeesXlm + summary.totalSubscriptionsXlm,
      monthlyBreakdown,
    };
  }, [buckets]);

  return { data, loading, error, truncated };
}
