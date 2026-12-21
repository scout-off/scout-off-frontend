import type { Meta, StoryObj } from '@storybook/react';
import { expect, userEvent, waitFor, within } from '@storybook/test';
import MediaReportButton from './MediaReportButton';

/**
 * MediaReportButton posts to /api/media/report. Storybook has no backend, so
 * each story stubs `fetch` for the duration of the story (restored in the
 * returned cleanup) to drive the component into its sending / sent / error
 * states without network access.
 */
function stubFetch(impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  const original = globalThis.fetch;
  globalThis.fetch = impl as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

const meta: Meta<typeof MediaReportButton> = {
  title: 'Components/Player/MediaReportButton',
  component: MediaReportButton,
  tags: ['autodocs'],
  args: { cid: 'QmCid', playerId: 'player-1' },
  parameters: { layout: 'centered' },
  beforeEach: () => stubFetch(async () => new Response('{}', { status: 200 })),
};
export default meta;
type Story = StoryObj<typeof MediaReportButton>;

/** Default: the "Report" trigger button, dialog closed. */
export const Default: Story = {};

/** Dialog open with the default reason selected. */
export const DialogOpen: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /report/i }));
    const dialog = await canvas.findByRole('dialog');
    await expect(within(dialog).getByLabelText(/reason/i)).toBeInTheDocument();
  },
};

/** A non-default reason selected and details typed in. */
export const ReasonSelected: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /report/i }));
    const dialog = await canvas.findByRole('dialog');
    await userEvent.selectOptions(
      within(dialog).getByLabelText(/reason/i),
      'copyright',
    );
    await userEvent.type(
      within(dialog).getByLabelText(/details/i),
      'Used without permission',
    );
    await expect(within(dialog).getByLabelText(/reason/i)).toHaveValue(
      'copyright',
    );
  },
};

/** Submitting: the request is in flight, so the button shows "Sending…". */
export const Submitting: Story = {
  beforeEach: () =>
    stubFetch(
      () =>
        new Promise<Response>(() => {
          /* never resolves — keeps the form in the sending state */
        }),
    ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /report/i }));
    const dialog = await canvas.findByRole('dialog');
    await userEvent.click(
      within(dialog).getByRole('button', { name: /submit report/i }),
    );
    await expect(
      await within(dialog).findByRole('button', { name: /sending/i }),
    ).toBeDisabled();
  },
};

/** Already reported: the success message replaces the form. */
export const AlreadyReported: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /report/i }));
    const dialog = await canvas.findByRole('dialog');
    await userEvent.click(
      within(dialog).getByRole('button', { name: /submit report/i }),
    );
    await expect(await within(dialog).findByRole('status')).toHaveTextContent(
      /thanks/i,
    );
  },
};

/** Error: the API rejects the report and the error message is shown. */
export const ErrorState: Story = {
  beforeEach: () =>
    stubFetch(
      async () =>
        new Response(JSON.stringify({ error: 'Rate limited' }), {
          status: 429,
          headers: { 'Content-Type': 'application/json' },
        }),
    ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /report/i }));
    const dialog = await canvas.findByRole('dialog');
    await userEvent.click(
      within(dialog).getByRole('button', { name: /submit report/i }),
    );
    await waitFor(async () =>
      expect(await within(dialog).findByRole('alert')).toHaveTextContent(
        'Rate limited',
      ),
    );
  },
};
