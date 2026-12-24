/**
 * Delivery channels for saved-search alerts (issue #1705, #1815). The in-app
 * channel marks alerts delivered so they appear in the notification center
 * (GET /api/saved-searches/alerts). The web-push channel sends an opaque,
 * localized push notification per search (at most one per search per run,
 * capped per scout per day) and prunes dead subscriptions. Further channels
 * (e.g. email) can be appended to SAVED_SEARCH_ALERT_CHANNELS without
 * touching the cron.
 */
import {
  SavedSearchAlertStore,
  type SavedSearchAlert,
} from './savedSearchAlertStore';
import type { SavedSearchAlertPreferences } from './notificationPreferencesStore';
import { publishUserEvent } from './userEventBus';

/** Default per-scout daily cap on web-push notifications. */
export const WEB_PUSH_DAILY_CAP = 5;

export interface SavedSearchAlertChannelContext {
  /** Scout wallet address (never included in push payloads). */
  wallet: string;
  /** Scout's saved-search alert preferences. */
  preferences: SavedSearchAlertPreferences;
  /** Scout's preferred locale (e.g. 'en', 'es'). */
  locale: string;
  /** Current time, injectable for tests. */
  now: Date;
}

export interface SavedSearchAlertChannelResult {
  /** Number of alerts handled by this channel. */
  delivered: number;
  /** Number of alerts skipped (preference off, cap hit, no subscription). */
  skipped: number;
  /** Number of alerts that failed to deliver. */
  failed: number;
  /** Optional human-readable reason when nothing was delivered. */
  reason?: string;
}

export interface SavedSearchAlertChannel {
  name: string;
  deliver(
    alerts: SavedSearchAlert[],
    ctx: SavedSearchAlertChannelContext,
    opts: { digest: boolean },
  ): Promise<SavedSearchAlertChannelResult>;
}

export const inAppAlertChannel: SavedSearchAlertChannel = {
  name: 'in-app',
  async deliver(alerts, _ctx, { digest }) {
    SavedSearchAlertStore.getInstance().markDelivered(
      alerts.map((a) => a.id),
      digest,
    );
    return { delivered: alerts.length, skipped: 0, failed: 0 };
  },
};

/**
 * Tells connected clients to reload their alerts (issue #1816). Must run after
 * the in-app channel, which is what makes the alerts visible.
 */
export const streamAlertChannel: SavedSearchAlertChannel = {
  name: 'stream',
  async deliver(_alerts, ctx) {
    await publishUserEvent(ctx.wallet, 'notification', { kind: 'alerts' });
    return { delivered: 0, skipped: 0, failed: 0 };
  },
};

/** Opaque push payload — must never contain player names or wallet addresses. */
export interface SavedSearchMatchPushPayload {
  type: 'saved_search_match';
  searchId: string;
  count: number;
  url: string;
}

export interface PushSubscriptionRecord {
  endpoint: string;
  keys?: { p256dh: string; auth: string };
}

export interface PushSendResult {
  /** HTTP status from the push service, when available. */
  status?: number;
  ok: boolean;
}

export interface PushSender {
  /** List active push subscriptions for a wallet. */
  getSubscriptions(wallet: string): Promise<PushSubscriptionRecord[]>;
  /** Send a payload to a single subscription. */
  send(
    subscription: PushSubscriptionRecord,
    payload: SavedSearchMatchPushPayload,
  ): Promise<PushSendResult>;
  /** Remove a dead subscription (404/410 from the push service). */
  deleteSubscription(wallet: string, endpoint: string): Promise<void>;
}

/** Minimal store surface the web-push channel needs for daily cap tracking. */
export interface PushCapStore {
  getPushCount(wallet: string, day: string): number;
  incrementPushCount(wallet: string, day: string, by: number): void;
}

function dayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function isDeadSubscription(result: PushSendResult): boolean {
  return result.status === 404 || result.status === 410;
}

function buildPayload(
  searchId: string,
  count: number,
  locale: string,
): SavedSearchMatchPushPayload {
  const safeLocale = /^[a-z]{2}(-[A-Z]{2})?$/.test(locale) ? locale : 'en';
  return {
    type: 'saved_search_match',
    searchId,
    count,
    url: `/${safeLocale}/scout?savedSearch=${encodeURIComponent(searchId)}`,
  };
}

export function createWebPushAlertChannel(deps: {
  sender: PushSender;
  capStore?: PushCapStore;
  dailyCap?: number;
}): SavedSearchAlertChannel {
  const { sender } = deps;
  const capStore = deps.capStore ?? SavedSearchAlertStore.getInstance();
  const dailyCap = deps.dailyCap ?? WEB_PUSH_DAILY_CAP;

  return {
    name: 'web-push',
    async deliver(alerts, ctx, _opts) {
      if (alerts.length === 0) {
        return { delivered: 0, skipped: 0, failed: 0 };
      }

      if (!ctx.preferences?.pushEnabled) {
        return {
          delivered: 0,
          skipped: alerts.length,
          failed: 0,
          reason: 'push-disabled',
        };
      }

      const subscriptions = await sender.getSubscriptions(ctx.wallet);
      if (subscriptions.length === 0) {
        return {
          delivered: 0,
          skipped: alerts.length,
          failed: 0,
          reason: 'no-subscription',
        };
      }

      // Group pending alerts by searchId; one push per search per run.
      const bySearch = new Map<string, SavedSearchAlert[]>();
      for (const alert of alerts) {
        const list = bySearch.get(alert.searchId) ?? [];
        list.push(alert);
        bySearch.set(alert.searchId, list);
      }

      const day = dayKey(ctx.now);
      let used = capStore.getPushCount(ctx.wallet, day);
      let delivered = 0;
      let skipped = 0;
      let failed = 0;

      for (const [searchId, group] of bySearch) {
        if (used >= dailyCap) {
          skipped += group.length;
          continue;
        }

        const payload = buildPayload(searchId, group.length, ctx.locale);
        let anySent = false;
        let anyFailed = false;

        for (const sub of subscriptions) {
          try {
            const result = await sender.send(sub, payload);
            if (result.ok) {
              anySent = true;
            } else if (isDeadSubscription(result)) {
              await sender.deleteSubscription(ctx.wallet, sub.endpoint);
              anyFailed = true;
            } else {
              anyFailed = true;
            }
          } catch {
            anyFailed = true;
          }
        }

        if (anySent) {
          used += 1;
          capStore.incrementPushCount(ctx.wallet, day, 1);
          delivered += group.length;
        } else if (anyFailed) {
          failed += group.length;
        } else {
          skipped += group.length;
        }
      }

      return { delivered, skipped, failed };
    },
  };
}

export const SAVED_SEARCH_ALERT_CHANNELS: SavedSearchAlertChannel[] = [
  inAppAlertChannel,
  streamAlertChannel,
];
