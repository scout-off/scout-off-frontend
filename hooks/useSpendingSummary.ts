'use client';

import { useEffect, useState, useMemo } from 'react';
import { useWallet } from '@/hooks/useWallet';
import {
  fetchAnalyticsTimeseries,
  fetchAnalyticsTotals,
  type AnalyticsTimeseriesPoint,
} from '@/lib/indexerClient';
import { getErrorMessage } from '@/lib/getErrorMessage';

// ── Types ──────────────────────────────────────────────────────────────────────

interface MonthlyBreakdown {
  /** 'YYYY-MM' formatted month key. */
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
  /** Month-by-month breakdown, newest first. */
  monthlyBreakdown: MonthlyBreakdown[];
}

import { resolveContactFee, resolveSubscriptionFee } from '@/lib/feeSchedule';

const MONTH_LABEL_FORMAT: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'short',
};

const MONTH_FORMATTER = new Intl.DateTimeFormat('en-US', MONTH_LABEL_FORMAT);

/** How many trailing months to include in the breakdown. */
const TRAILING_MONTHS = 12;

// ── Helpers ────────────────────────────────────────────────────────────────────

/** UTC 'YYYY-MM' month key. */
function monthKey(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function monthLabel(date: Date): string {
  return MONTH_FORMATTER.format(date);
}

/**
 * Generates the last N UTC month key → label pairs so months with zero spend
 * still appear in the breakdown.
 */
function trailingMonthKeys(count: number): { key: string; label: string }[] {
  const now = new Date();
  const months: { key: string; label: string }[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    months.push({ key: monthKey(d), label: monthLabel(d) });
  }
  return months;
}

/** Start of the trailing window (UTC), inclusive. */
function trailingWindowStart(count: number): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (count - 1), 1));
}

// ── Hook ───────────────────────────────────────────────────────────────────────

/**
 * Fetches a scout's spending summary from the indexer's server-side aggregate
 * endpoints (totals + monthly timeseries), scoped to the connected wallet.
 *
 * Only `scout_subscribed` and `player_contacted` events are included as they
 * represent actual XLM outflows from the scout's wallet. Buckets are UTC.
 */
export function useSpendingSummary(): {
  data: SpendingSummaryData | null;
  loading: boolean;
  error: string | null;
  /** True when the server reported that the aggregate was capped. */
  truncated: boolean;
} {
  const { publicKey } = useWallet();
  const [summary, setSummary] = useState<{
    totalContactFeesXlm: number;
    totalSubscriptionsXlm: number;
    byMonth: Map<string, { contactFeeXlm: number; subscriptionXlm: number }>;
  } | null>(null);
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
        const [contactTotals, subscriptionTotals, contactSeries, subscriptionSeries] =
          await Promise.all([
            fetchAnalyticsTotals({ type: 'player_contacted', scout: publicKey }),
            fetchAnalyticsTotals({ type: 'scout_subscribed', scout: publicKey }),
            fetchAnalyticsTimeseries({
              type: 'player_contacted',
              bucket: 'month',
              from,
              to,
              scout: publicKey,
            }),
            fetchAnalyticsTimeseries({
              type: 'scout_subscribed',
              bucket: 'month',
              from,
              to,
              scout: publicKey,
            }),
          ]);

        const byMonth = new Map<
          string,
          { contactFeeXlm: number; subscriptionXlm: number }
        >();

        const addSeries = (
          points: AnalyticsTimeseriesPoint[],
          field: 'contactFeeXlm' | 'subscriptionXlm',
        ) => {
          for (const point of points) {
            const key = monthKey(new Date(point.bucketStart));
            if (!byMonth.has(key)) {
              byMonth.set(key, { contactFeeXlm: 0, subscriptionXlm: 0 });
            }
            byMonth.get(key)![field] += point.sumXlm ?? 0;
          }
        };

        addSeries(contactSeries, 'contactFeeXlm');
        addSeries(subscriptionSeries, 'subscriptionXlm');

        if (!cancelled) {
          setSummary({
            totalContactFeesXlm: contactTotals.sumXlm ?? 0,
            totalSubscriptionsXlm: subscriptionTotals.sumXlm ?? 0,
            byMonth,
          });
          setTruncated(
            Boolean(contactTotals.truncated) ||
              Boolean(subscriptionTotals.truncated) ||
              contactSeries.some((p) => p.truncated) ||
              subscriptionSeries.some((p) => p.truncated),
          );
          setLoading(false);
        }
      } catch (e: unknown) {
        if (!cancelled) {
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
    if (!summary) {
      if (loading) return null;
      return {
        totalContactFeesXlm: 0,
        totalSubscriptionsXlm: 0,
        totalXlm: 0,
        monthlyBreakdown: trailingMonthKeys(TRAILING_MONTHS).map((m) => ({
          monthKey: m.key,
          label: m.label,
          contactFeeXlm: 0,
          subscriptionXlm: 0,
          totalXlm: 0,
        })),
      };
    }

    // Build month breakdown — include trailing 12 UTC months, fill zeroes for missing.
    const allMonths = trailingMonthKeys(TRAILING_MONTHS);
    const monthlyBreakdown: MonthlyBreakdown[] = [];
    for (const month of allMonths) {
      const entry = summary.byMonth.get(month.key);
      const contactFeeXlm = entry?.contactFeeXlm ?? 0;
      const subscriptionXlm = entry?.subscriptionXlm ?? 0;
      monthlyBreakdown.push({
        monthKey: month.key,
        label: month.label,
        contactFeeXlm,
        subscriptionXlm,
        totalXlm: contactFeeXlm + subscriptionXlm,
      });
    }

    return {
      totalContactFeesXlm: summary.totalContactFeesXlm,
      totalSubscriptionsXlm: summary.totalSubscriptionsXlm,
      totalXlm: summary.totalContactFeesXlm + summary.totalSubscriptionsXlm,
      monthlyBreakdown,
    };
  }, [summary, loading]);

  return { data, loading, error, truncated };
}
