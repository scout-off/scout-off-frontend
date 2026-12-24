/** @jest-environment node */
/**
 * The production CSP blocks style attributes in server-rendered HTML (issue
 * #1817). These components are part of the first response, so their initial
 * markup must not contain any.
 */
import { renderToString } from 'react-dom/server';
import ProgressBar from '@/components/ProgressBar';
import PullToRefresh from '@/components/ui/PullToRefresh';
import type { ProgressLevel } from '@/types';

it.each([
  [0, 'w-0'],
  [1, 'w-1/3'],
  [2, 'w-2/3'],
  [3, 'w-full'],
])('ProgressBar level %i is sized with a class', (level, width) => {
  const html = renderToString(<ProgressBar level={level as ProgressLevel} />);
  expect(html).not.toContain('style=');
  expect(html).toContain(`h-full ${width} `);
});

it.each([false, true])(
  'PullToRefresh has no inline style at rest (isLoading: %s)',
  (isLoading) => {
    const html = renderToString(
      <PullToRefresh onRefresh={() => {}} isLoading={isLoading}>
        <p>Content</p>
      </PullToRefresh>,
    );
    expect(html).toContain('Content');
    expect(html).not.toContain('style=');
  },
);
