'use client';
import { useState, useEffect, useCallback } from 'react';
import { listReports, ChatReport } from '@/lib/messaging/moderation';
import api from '@/lib/api';

type ReportStatus = 'pending' | 'reviewed' | 'resolved' | 'dismissed';

const STATUS_LABELS: Record<ReportStatus, string> = {
  pending: 'Pending',
  reviewed: 'Reviewed',
  resolved: 'Resolved',
  dismissed: 'Dismissed',
};

const STATUS_COLORS: Record<ReportStatus, string> = {
  pending: 'text-yellow-400 bg-yellow-400/10',
  reviewed: 'text-blue-400 bg-blue-400/10',
  resolved: 'text-brand-green bg-brand-green/10',
  dismissed: 'text-gray-400 bg-gray-700',
};

function StatusBadge({ status }: { status: string }) {
  const s = status as ReportStatus;
  return (
    <span
      className={`text-xs font-medium px-2 py-0.5 rounded-full ${STATUS_COLORS[s] ?? 'text-gray-400'}`}
    >
      {STATUS_LABELS[s] ?? status}
    </span>
  );
}

function truncateWallet(wallet: string) {
  if (wallet.length <= 12) return wallet;
  return `${wallet.slice(0, 6)}…${wallet.slice(-6)}`;
}

export default function ModerationPage() {
  const [reports, setReports] = useState<ChatReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updating, setUpdating] = useState<string | null>(null);
  const [filterStatus, setFilterStatus] = useState<string>('');

  const fetchReports = useCallback(() => {
    setLoading(true);
    setError(null);
    listReports()
      .then(setReports)
      .catch(() => setError('Failed to load reports.'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    fetchReports();
  }, [fetchReports]);

  async function updateStatus(reportId: string, status: ReportStatus) {
    setUpdating(reportId);
    try {
      await api.patch(`/moderation/reports/${reportId}`, { status });
      setReports((prev) =>
        prev.map((r) => (r.id === reportId ? { ...r, status } : r)),
      );
    } catch {
      setError('Failed to update report status.');
    } finally {
      setUpdating(null);
    }
  }

  const filtered = filterStatus
    ? reports.filter((r) => r.status === filterStatus)
    : reports;

  return (
    <div className="max-w-5xl mx-auto flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h1 className="text-3xl font-bold text-white">Moderation Reports</h1>
        <button
          onClick={fetchReports}
          disabled={loading}
          className="text-sm text-brand-green hover:underline disabled:opacity-50"
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {/* Filter */}
      <div className="flex gap-2 flex-wrap">
        {(['', 'pending', 'reviewed', 'resolved', 'dismissed'] as const).map(
          (s) => (
            <button
              key={s || 'all'}
              onClick={() => setFilterStatus(s)}
              className={`px-3 py-1 rounded-lg text-sm font-medium transition ${
                filterStatus === s
                  ? 'bg-brand-green text-black'
                  : 'bg-gray-800 text-gray-400 hover:text-white'
              }`}
            >
              {s ? STATUS_LABELS[s as ReportStatus] : 'All'}
            </button>
          ),
        )}
      </div>

      {error && (
        <p className="text-red-400 text-sm bg-red-400/10 px-4 py-2 rounded-lg">
          {error}
        </p>
      )}

      {loading ? (
        <p className="text-gray-400 text-center py-16">Loading reports…</p>
      ) : filtered.length === 0 ? (
        <p className="text-gray-500 text-center py-16">No reports found.</p>
      ) : (
        <div className="flex flex-col gap-4">
          {filtered.map((report) => (
            <div
              key={report.id}
              className="bg-brand-card border border-gray-800 rounded-xl p-5 flex flex-col gap-3"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="flex flex-col gap-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs text-gray-500">Reporter</span>
                    <span className="font-mono text-sm text-gray-200">
                      {truncateWallet(report.reporterWallet)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs text-gray-500">Reported</span>
                    <span className="font-mono text-sm text-gray-200">
                      {truncateWallet(report.reportedWallet)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-gray-500">Thread</span>
                    <span className="font-mono text-xs text-gray-400">
                      {report.threadId}
                    </span>
                  </div>
                </div>
                <StatusBadge status={report.status} />
              </div>

              <p className="text-sm text-gray-300 bg-gray-900 rounded-lg px-3 py-2 italic">
                "{report.reason}"
              </p>

              <div className="flex items-center justify-between">
                <span className="text-xs text-gray-600">
                  {new Date(report.createdAt).toLocaleString()}
                </span>

                {report.status === 'pending' || report.status === 'reviewed' ? (
                  <div className="flex gap-2">
                    {report.status === 'pending' && (
                      <button
                        disabled={updating === report.id}
                        onClick={() => updateStatus(report.id, 'reviewed')}
                        className="px-3 py-1 text-xs rounded-lg bg-blue-500/20 text-blue-400 hover:bg-blue-500/30 transition disabled:opacity-50"
                      >
                        Mark Reviewed
                      </button>
                    )}
                    <button
                      disabled={updating === report.id}
                      onClick={() => updateStatus(report.id, 'resolved')}
                      className="px-3 py-1 text-xs rounded-lg bg-brand-green/20 text-brand-green hover:bg-brand-green/30 transition disabled:opacity-50"
                    >
                      Resolve
                    </button>
                    <button
                      disabled={updating === report.id}
                      onClick={() => updateStatus(report.id, 'dismissed')}
                      className="px-3 py-1 text-xs rounded-lg bg-gray-700 text-gray-400 hover:bg-gray-600 transition disabled:opacity-50"
                    >
                      Dismiss
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
