import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import enMessages from '@/messages/en.json';
import ContactAccessLogPanel from '@/components/player/ContactAccessLogPanel';

jest.mock('next-intl', () => {
  const { createTranslator } = jest.requireActual('use-intl');
  return {
    useLocale: () => 'en',
    useTranslations: (namespace?: string) =>
      createTranslator({ locale: 'en', messages: enMessages, namespace }),
  };
});

const mockBlockUser = jest.fn();
const mockUnblockUser = jest.fn();
const mockReportUser = jest.fn();
const mockIsBlocked = jest.fn();
const mockRefetchBlocked = jest.fn();

jest.mock('@/lib/messaging/moderation', () => ({
  blockUser: (...args: unknown[]) => mockBlockUser(...args),
  unblockUser: (...args: unknown[]) => mockUnblockUser(...args),
  reportUser: (...args: unknown[]) => mockReportUser(...args),
}));

jest.mock('@/hooks/useBlockedUsers', () => ({
  useBlockedUsers: () => ({
    isBlocked: (...args: unknown[]) => mockIsBlocked(...args),
    refetch: mockRefetchBlocked,
  }),
}));

const PLAYER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const SCOUT_1 = 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC5A2';
const SCOUT_2 = 'GDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD4X7';

const originalFetch = global.fetch;

describe('ContactAccessLogPanel (issue #1830)', () => {
  beforeEach(() => {
    mockBlockUser.mockReset().mockResolvedValue(undefined);
    mockUnblockUser.mockReset().mockResolvedValue(undefined);
    mockReportUser.mockReset().mockResolvedValue(undefined);
    mockIsBlocked.mockReset().mockReturnValue(false);
    mockRefetchBlocked.mockReset();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('renders an empty state when no scouts have unlocked contact details', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ entries: [], nextCursor: null }),
    }) as unknown as typeof fetch;

    render(<ContactAccessLogPanel playerId={PLAYER} />);

    expect(
      await screen.findByText('No contact unlocks yet'),
    ).toBeInTheDocument();
  });

  it('lists scouts newest-first with profile fallback, explorer links, pagination, and block/report moderation actions', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          entries: [
            {
              id: 2,
              scoutWallet: SCOUT_2,
              scoutName: 'Amina Mensah',
              scoutOrganisation: 'Accra FC',
              unlockedAt: 1735700000,
              ledger: 500,
              txHash: 'txhash2',
              explorerUrl: 'https://stellar.expert/explorer/testnet/tx/txhash2',
            },
          ],
          nextCursor: 500,
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          entries: [
            {
              id: 1,
              scoutWallet: SCOUT_1,
              scoutName: null,
              scoutOrganisation: null,
              unlockedAt: 1735600000,
              ledger: 400,
              txHash: null,
              explorerUrl: 'https://stellar.expert/explorer/testnet/ledger/400',
            },
          ],
          nextCursor: null,
        }),
      });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<ContactAccessLogPanel playerId={PLAYER} />);

    // First page renders scout name + organisation + explorer link
    expect(await screen.findByText('Amina Mensah')).toBeInTheDocument();
    expect(screen.getByText('Accra FC')).toBeInTheDocument();
    const txLink = screen.getByRole('link', { name: 'View transaction' });
    expect(txLink).toHaveAttribute(
      'href',
      'https://stellar.expert/explorer/testnet/tx/txhash2',
    );

    // Load second page via cursor pagination
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[1][0]).toContain('before=500');

    // Second scout has no profile -> displays truncated wallet cleanly
    expect(
      (await screen.findAllByText('GCCCCC…C5A2')).length,
    ).toBeGreaterThanOrEqual(1);

    // Block action calls existing moderation pipeline
    const blockButtons = screen.getAllByRole('button', { name: 'Block' });
    fireEvent.click(blockButtons[0]);
    await waitFor(() => expect(mockBlockUser).toHaveBeenCalledWith(SCOUT_2));
    expect(mockRefetchBlocked).toHaveBeenCalledTimes(1);

    // Report action opens inline reason form and calls reportUser
    const reportButtons = screen.getAllByRole('button', { name: 'Report' });
    fireEvent.click(reportButtons[0]);
    const textarea = screen.getByPlaceholderText(/Describe the issue/i);
    fireEvent.change(textarea, { target: { value: 'Unsolicited spam' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit report' }));

    await waitFor(() =>
      expect(mockReportUser).toHaveBeenCalledWith(
        `contact-access:${PLAYER}:${SCOUT_2}`,
        SCOUT_2,
        'Unsolicited spam',
      ),
    );
  });
});
