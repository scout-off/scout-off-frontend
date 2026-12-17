# Contributing

## Storybook

### Admin dashboard stories

Admin dashboard components (`AdminNav`, `AdminShell`, `AdminDashboardSkeleton`, `ConfigStatus`, `FraudFlagsPanel`, `AdminAuditLog`, `AcademyManager`, `ValidatorActionLog`, `AutomatedModerationLog`, `DisputedMilestonesPanel`, `FeeRevenueChart`, `PlatformAnalyticsCharts`, `ChartDataTable`) have Storybook stories under `stories/admin/`.

#### Shared SWR/fetch mock decorator

Because these components are data-heavy and normally require a running backend, their stories use a shared decorator that wraps the story in an `SWRConfig` with a `fallback` map. The decorator lives in `.storybook/decorators/withSwrMock.tsx` and is registered in `.storybook/preview.ts` alongside the existing wallet and intl providers.

Usage:

```tsx
import { withSwrMock } from '../../.storybook/decorators/withSwrMock';
import { adminDashboardFixtures } from '../fixtures/admin/dashboard';

export default {
  title: 'Admin/FraudFlagsPanel',
  component: FraudFlagsPanel,
  decorators: [withSwrMock(adminDashboardFixtures.populated)],
};
```

The decorator accepts a fixture map keyed by SWR cache key and provides it as `SWRConfig.fallback`, so components render realistic data without network requests. Pass `{}` for empty states, `{ error: ... }` fixtures for error states, and use the `loading` fixture (or omit the key) to exercise loading skeletons.

#### Fixtures

Mock data lives in `stories/fixtures/admin/*.ts` and is reused by unit tests where possible. Keep fixtures free of real wallet addresses — use clearly fake keys (for example `FAKE_WALLET_ALICE_0000000000000000000000000000000000000000000000000000`).

#### Charts

Chart stories must render their accessible table fallback (`ChartDataTable`) so the data is reviewable and testable without canvas rendering.

#### Running Storybook checks

```bash
npm run build-storybook
npm run test-storybook:ci
node scripts/check-storybook-coverage.js
```
