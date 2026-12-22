'use client';

import { useMemo, useState } from 'react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import { usePlatformAnalytics } from '@/hooks/usePlatformAnalytics';
import type { DailyPoint, WeeklyPoint } from '@/hooks/usePlatformAnalytics';
import EmptyState from '@/components/ui/EmptyState';
import DataFreshnessBadge from '@/components/ui/DataFreshnessBadge';
import ChartDataTable from '@/components/admin/ChartDataTable';
import { summarizeCumulative, summarizeWeekly } from '@/lib/chartSummary';
import { formatNumber } from '@/lib/localeFormat';
import type { Locale } from '@/lib/locales';
import { useLocale, useTranslations } from 'next-intl';

const BRAND_GREEN = '#00C853';
const BRAND_BLUE = '#3B82F6';

function toUnixSeconds(dateInputValue: string): number | undefined {
  if (!dateInputValue) return undefined;
  const ms = new Date(dateInputValue).getTime();
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined;
}

function dailyPointSeconds(point: DailyPoint): number {
  return Math.floor(new Date(`${point.date}T00:00:00Z`).getTime() / 1000);
}

function weeklyPointSeconds(point: WeeklyPoint): number {
  return Math.floor(new Date(`${point.weekStart}T00:00:00Z`).getTime() / 1000);
}

function filterByRange<T>(
  points: T[],
  toSeconds: (point: T) => number,
  from: number | undefined,
  to: number | undefined,
): T[] {
  if (from === undefined && to === undefined) return points;
  return points.filter((p) => {
    const s = toSeconds(p);
    if (from !== undefined && s < from) return false;
    if (to !== undefined && s > to) return false;
    return true;
  });
}

const TOOLTIP_STYLE = {
  backgroundColor: '#111827',
  border: '1px solid #374151',
  borderRadius: 8,
  fontSize: 12,
};

function CumulativeChart({
  title,
  data,
  color,
}: {
  title: string;
  data: DailyPoint[];
  color: string;
}) {
  const t = useTranslations('admin.analytics');
  const locale = useLocale() as Locale;
  return (
    <figure className="flex flex-col gap-2">
      <h3 className="text-sm font-medium text-gray-300">{title}</h3>
      <figcaption className="text-xs text-gray-400">
        {summarizeCumulative(title, data)}
      </figcaption>
      {data.length === 0 ? (
        <p className="text-sm text-gray-500 py-8 text-center">{t('no_data')}</p>
      ) : (
        <>
          <ResponsiveContainer width="100%" height={220}>
            <LineChart
              data={data}
              margin={{ top: 8, right: 16, left: 0, bottom: 0 }}
              accessibilityLayer
            >
              <CartesianGrid strokeDasharray="3 3" stroke="#1F2937" />
              <XAxis
                dataKey="date"
                tick={{ fill: '#9CA3AF', fontSize: 11 }}
                minTickGap={24}
              />
              <YAxis
                tick={{ fill: '#9CA3AF', fontSize: 11 }}
                allowDecimals={false}
                width={40}
              />
              <Tooltip
                contentStyle={TOOLTIP_STYLE}
                labelStyle={{ color: '#E5E7EB' }}
              />
              <Line
                type="monotone"
                dataKey="count"
                stroke={color}
                strokeWidth={2}
                dot={false}
              />
            </LineChart>
          </ResponsiveContainer>
          <ChartDataTable
            caption={title}
            rows={data}
            rowKey={(p) => p.date}
            columns={[
              { header: t('date'), render: (p) => p.date },
              {
                header: t('total'),
                render: (p) => formatNumber(p.count, locale),
              },
            ]}
          />
        </>
      )}
    </figure>
  );
}

function MilestonesPerWeekChart({ data }: { data: WeeklyPoint[] }) {
  const t = useTranslations('admin.analytics');
  const locale = useLocale() as Locale;
  const MILESTONES_TITLE = t('milestones_per_week');
  return (
    <figure className="flex flex-col gap-2">
      <h3 className="text-sm font-medium text-gray-300">{MILESTONES_TITLE}</h3>
      <figcaption className="text-xs text-gray-400">
        {summarizeWeekly(MILESTONES_TITLE, data)}
      </figcaption>
      {data.length === 0 ? (
        <p className="text-sm text-gray-500 py-8 text-center">{t('no_data')}</p>
      ) : (
        <>
          <ResponsiveContainer width="100%" height={220}>
            <BarChart
              data={data}
              margin={{ top: 8, right: 16, left: 0, bottom: 0 }}
              accessibilityLayer
            >
              <CartesianGrid strokeDasharray="3 3" stroke="#1F2937" />
              <XAxis
                dataKey="weekStart"
                tick={{ fill: '#9CA3AF', fontSize: 11 }}
                minTickGap={24}
              />
              <YAxis
                tick={{ fill: '#9CA3AF', fontSize: 11 }}
                allowDecimals={false}
                width={40}
              />
              <Tooltip
                contentStyle={TOOLTIP_STYLE}
                labelStyle={{ color: '#E5E7EB' }}
              />
              <Bar dataKey="count" fill={BRAND_GREEN} radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
          <ChartDataTable
            caption={MILESTONES_TITLE}
            rows={data}
            rowKey={(p) => p.weekStart}
            columns={[
              { header: t('week_starting'), render: (p) => p.weekStart },
              {
                header: t('approved'),
                render: (p) => formatNumber(p.count, locale),
              },
            ]}
          />
        </>
      )}
    </figure>
  );
}

export default function PlatformAnalyticsCharts() {
  const t = useTranslations('admin.analytics');
  const tAdmin = useTranslations('admin');
  const { data, loading, error, truncated } = usePlatformAnalytics();
  const [fromInput, setFromInput] = useState('');
  const [toInput, setToInput] = useState('');

  const from = toUnixSeconds(fromInput);
  const to = toUnixSeconds(toInput);

  const filtered = useMemo(() => {
    if (!data) return null;
    return {
      playersCumulative: filterByRange(
        data.playersCumulative,
        dailyPointSeconds,
        from,
        to,
      ),
      scoutsCumulative: filterByRange(
        data.scoutsCumulative,
        dailyPointSeconds,
        from,
        to,
      ),
      milestonesPerWeek: filterByRange(
        data.milestonesPerWeek,
        weeklyPointSeconds,
        from,
        to,
      ),
    };
  }, [data, from, to]);

  return (
    <section className="bg-brand-card border border-gray-800 rounded-xl p-6 flex flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold text-white">{t('title')}</h2>
        <p className="text-sm text-gray-400 mt-1">{t('description')}</p>
        <p className="text-xs text-gray-500 mt-1">{t('utc_note')}</p>
        <div className="flex flex-wrap items-center gap-2 mt-2">
          <DataFreshnessBadge />
          {truncated && (
            <span
              role="status"
              className="inline-flex items-center rounded-full border border-yellow-700 bg-yellow-900/30 px-2 py-0.5 text-xs text-yellow-300"
            >
              {t('data_truncated')}
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs text-gray-400">
          {t('from')}
          <input
            type="date"
            className="input"
            value={fromInput}
            onChange={(e) => setFromInput(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-gray-400">
          {t('to')}
          <input
            type="date"
            className="input"
            value={toInput}
            onChange={(e) => setToInput(e.target.value)}
          />
        </label>
        {(fromInput || toInput) && (
          <button
            onClick={() => {
              setFromInput('');
              setToInput('');
            }}
            className="px-4 py-2 rounded-lg border border-gray-700 text-gray-300 hover:border-brand-green transition text-sm"
          >
            {t('clear')}
          </button>
        )}
      </div>

      {loading ? (
        <p className="text-sm text-gray-400">{tAdmin('loading')}</p>
      ) : error ? (
        <p role="alert" className="text-sm text-red-400">
          {t('load_failed')}
        </p>
      ) : !filtered ||
        (filtered.playersCumulative.length === 0 &&
          filtered.scoutsCumulative.length === 0 &&
          filtered.milestonesPerWeek.length === 0) ? (
        <EmptyState
          title={t('empty_title')}
          description={t('empty_description')}
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <CumulativeChart
            title={t('players_cumulative')}
            data={filtered.playersCumulative}
            color={BRAND_GREEN}
          />
          <CumulativeChart
            title={t('scouts_cumulative')}
            data={filtered.scoutsCumulative}
            color={BRAND_BLUE}
          />
          <div className="lg:col-span-2">
            <MilestonesPerWeekChart data={filtered.milestonesPerWeek} />
          </div>
        </div>
      )}
    </section>
  );
}
