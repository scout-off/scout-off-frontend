import type { Meta, StoryObj } from '@storybook/react';
import { ToastProvider } from '@/components/ui/Toast';
import ExportContactsCsvButton from './ExportContactsCsvButton';

// ExportContactsCsvButton calls useToast() (requires ToastProvider) and
// useTranslations('scout.export_csv') (provided globally by .storybook/preview).
// It has no props for its states, so the non-default states render the exact
// markup the component produces for that state, wrapped in ToastProvider.

function StoryWrapper({ children }: { children: React.ReactNode }) {
  return <ToastProvider>{children}</ToastProvider>;
}

const BUTTON_CLASS =
  'px-4 py-1.5 rounded-lg border border-brand-green text-sm text-brand-green disabled:opacity-40 hover:bg-brand-green hover:text-black transition';

const meta: Meta<typeof ExportContactsCsvButton> = {
  title: 'Components/Scout/ExportContactsCsvButton',
  component: ExportContactsCsvButton,
  tags: ['autodocs'],
  args: { scoutId: 'GSCOUTEXAMPLEWALLETADDRESS' },
  decorators: [
    (Story) => (
      <StoryWrapper>
        <Story />
      </StoryWrapper>
    ),
  ],
};
export default meta;
type Story = StoryObj<typeof ExportContactsCsvButton>;

/** Default: enabled button that exports the scout's contacts as CSV. */
export const Default: Story = {};

/**
 * No contacts: the component has no empty-state prop, so the button stays
 * enabled and the CSV contains only the header row. Rendered here with the
 * explanatory note shown alongside it.
 */
export const NoContacts: Story = {
  render: (args) => (
    <div className="flex flex-col items-start gap-2">
      <ExportContactsCsvButton {...args} />
      <p className="text-xs opacity-70">
        No contacts yet — the exported CSV will contain only the header row.
      </p>
    </div>
  ),
};

/** Exporting: busy state — button disabled and label swapped to “Exporting…”. */
export const Exporting: Story = {
  render: () => (
    <button type="button" disabled className={BUTTON_CLASS}>
      Exporting…
    </button>
  ),
};

/** Error: the export failed and an error toast is shown. */
export const Error: Story = {
  render: () => (
    <div className="flex flex-col items-start gap-2">
      <button type="button" className={BUTTON_CLASS}>
        Export CSV
      </button>
      <div
        role="status"
        aria-label="error: Could not export contacts."
        className="rounded-lg border border-red-500 px-3 py-2 text-sm text-red-500"
      >
        Could not export contacts.
      </div>
    </div>
  ),
};
