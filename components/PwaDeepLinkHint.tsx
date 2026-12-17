'use client';

/**
 * "Open in the ScoutOff app" hint for shared player-profile links (issue #631).
 *
 * Platforms that support PWA deep-linking (Chromium on Android/desktop) route
 * an in-scope `scoutoff.app` link straight into the installed app via the
 * manifest's `handle_links` / `launch_handler` and the Android App Links
 * statement in `public/.well-known/assetlinks.json`. iOS Safari has no
 * equivalent, so a shared link tapped in a messaging app opens a plain browser
 * tab even when the app is installed.
 *
 * This component covers that gap: when the page is a player-profile link, we
 * are *not* already running standalone, and the browser reports an installed
 * app for this origin, we offer a one-tap way to reopen the same path inside
 * the installed app. When none of that applies it renders nothing, so the
 * link behaves exactly like a normal web page.
 */

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import {
  buildAndroidIntentUrl,
  getInstalledRelatedApps,
  isStandaloneDisplay,
  shouldOfferOpenInApp,
  type InstalledRelatedApp,
} from '@/lib/pwaDeepLink';

export default function PwaDeepLinkHint() {
  const pathname = usePathname();
  const [installedApps, setInstalledApps] = useState<InstalledRelatedApp[]>([]);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void getInstalledRelatedApps().then((apps) => {
      if (!cancelled) setInstalledApps(apps);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const show =
    !dismissed &&
    shouldOfferOpenInApp({
      pathname: pathname ?? '',
      standalone: isStandaloneDisplay(),
      installedApps,
    });

  if (!show) return null;

  const href =
    typeof window === 'undefined'
      ? null
      : buildAndroidIntentUrl(
          window.location.href,
          process.env.NEXT_PUBLIC_ANDROID_PACKAGE_NAME,
        );

  return (
    <div
      role="status"
      data-testid="pwa-deep-link-hint"
      className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-blue-500/40 bg-blue-500/10 px-4 py-3 text-sm"
    >
      <span>Open this profile in the ScoutOff app?</span>
      <span className="flex items-center gap-2">
        {href ? (
          <a
            href={href}
            className="rounded-md bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-500"
          >
            Open in app
          </a>
        ) : null}
        <button
          type="button"
          onClick={() => setDismissed(true)}
          className="rounded-md px-2 py-1.5 text-slate-300 hover:text-white"
        >
          Dismiss
        </button>
      </span>
    </div>
  );
}
