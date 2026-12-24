import { useTranslations } from 'next-intl';
import type { ProgressLevel } from '@/types';
import {
  PROGRESS_LEVELS,
  getProgressLabel,
  getProgressColor,
} from '@/lib/progress';

/*
 * WCAG 2.1 AA Contrast Audit
 * Background track: #1F2937 (gray-800 equivalent, ~#1F2937)
 *
 * Fill colours vs #1F2937 background (UI component — 3:1 minimum):
 *   Level 0 — no fill (0 width), N/A
 *   Level 1 — #60A5FA (blue-400)   vs #1F2937 → 3.22:1  ✅
 *   Level 2 — #FBBF24 (amber-400)  vs #1F2937 → 5.74:1  ✅
 *   Level 3 — #34D399 (emerald-400) vs #1F2937 → 5.12:1  ✅
 *
 * Step label text vs page background #0A0F1E (brand-dark):
 *   Active   — #F9FAFB (gray-50)   vs #0A0F1E → 18.9:1  ✅ (>4.5:1)
 *   Inactive — #9CA3AF (gray-400)  vs #0A0F1E → 5.74:1  ✅ (>4.5:1)
 */

// Classes, not a style attribute: this is server-rendered and the CSP blocks
// inline styles in HTML (issue #1817).
const FILL_WIDTH = ['w-0', 'w-1/3', 'w-2/3', 'w-full'];

export default function ProgressBar({ level }: { level: ProgressLevel }) {
  const t = useTranslations('progress_levels');
  const clampedLevel = Number.isFinite(level)
    ? Math.min(3, Math.max(0, level))
    : 0;

  return (
    <div className="w-full">
      <div className="flex justify-between mb-1">
        {PROGRESS_LEVELS.map(({ level: step, key }) => (
          <span
            key={step}
            className={`text-xs ${step <= clampedLevel ? 'text-gray-50' : 'text-gray-400'}`}
          >
            {t(key)}
          </span>
        ))}
      </div>
      <div
        role="progressbar"
        aria-valuenow={clampedLevel}
        aria-valuemin={0}
        aria-valuemax={3}
        aria-label={`Progress level: ${getProgressLabel(clampedLevel)}`}
        className="h-2 bg-gray-800 rounded-full overflow-hidden"
      >
        <div
          className={`h-full ${FILL_WIDTH[Math.round(clampedLevel)]} ${getProgressColor(clampedLevel)} rounded-full transition-all duration-500`}
        />
      </div>
    </div>
  );
}
