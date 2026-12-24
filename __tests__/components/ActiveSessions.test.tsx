import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ActiveSessions from '@/components/ActiveSessions';

const mockDisconnect = jest.fn();
let walletState: { isAuthenticated: boolean; disconnect: () => void };
jest.mock('@/hooks/useWallet', () => ({
  useWallet: () => walletState,
}));

const mockShow = jest.fn();
jest.mock('@/components/ui/Toast', () => ({
  useToast: () => ({ show: mockShow }),
}));

const mockRefreshSession = jest.fn();
jest.mock('@/lib/sessionClient', () => ({
  refreshSession: () => mockRefreshSession(),
}));

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sess-1',
    deviceLabel: 'Chrome on macOS',
    createdAt: 1_700_000_000_000,
    lastSeenAt: 1_700_000_100_000,
    isCurrent: false,
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  walletState = { isAuthenticated: true, disconnect: mockDisconnect };
  global.fetch = jest.fn();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('ActiveSessions', () => {
  it('prompts to connect when unauthenticated', () => {
    walletState = { isAuthenticated: false, disconnect: mockDisconnect };
    render(<ActiveSessions />);
    expect(
      screen.getByText('Connect your wallet to view active sessions.'),
    ).toBeInTheDocument();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('loads and lists sessions, tagging the current device', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        sessions: [
          session({ id: 'a', isCurrent: true, deviceLabel: 'This browser' }),
          session({ id: 'b', deviceLabel: 'Firefox on Linux' }),
        ],
      }),
    });

    render(<ActiveSessions />);
    expect(screen.getByText('Loading sessions…')).toBeInTheDocument();

    expect(await screen.findByText('This browser')).toBeInTheDocument();
    expect(screen.getByText('Firefox on Linux')).toBeInTheDocument();
    expect(screen.getByText('This device')).toBeInTheDocument();
  });

  it('renders an error state when the request fails', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: false,
      status: 500,
    });

    render(<ActiveSessions />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to load active sessions.',
    );
  });

  it('renders the empty state when there are no sessions', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ sessions: [] }),
    });

    render(<ActiveSessions />);

    expect(
      await screen.findByText('No active sessions found.'),
    ).toBeInTheDocument();
  });

  it('revokes a non-current session and drops it from the list', async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          sessions: [
            session({ id: 'keep' }),
            session({ id: 'drop', deviceLabel: 'Old iPad' }),
          ],
        }),
      })
      .mockResolvedValueOnce({ ok: true });

    render(<ActiveSessions />);
    const row = (await screen.findByText('Old iPad')).closest('li')!;
    await userEvent.click(within(row).getByRole('button', { name: 'Revoke' }));

    await waitFor(() =>
      expect(screen.queryByText('Old iPad')).not.toBeInTheDocument(),
    );
    expect(global.fetch).toHaveBeenLastCalledWith('/api/auth/sessions/drop', {
      method: 'DELETE',
    });
    expect(mockShow).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Session revoked',
        variant: 'success',
      }),
    );
    expect(mockDisconnect).not.toHaveBeenCalled();
  });

  it('confirms, then logs out, when revoking the current session', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm');
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          sessions: [session({ id: 'me', isCurrent: true })],
        }),
      })
      .mockResolvedValueOnce({ ok: true });

    render(<ActiveSessions />);
    await screen.findByText('Chrome on macOS');
    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));

    const dialog = await screen.findByRole('dialog');
    expect(confirmSpy).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: /confirm/i }));

    await waitFor(() => expect(mockDisconnect).toHaveBeenCalled());
    expect(mockShow).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Session revoked — you have been logged out',
      }),
    );
  });

  it('aborts revoking the current session when the confirm is dismissed', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        sessions: [session({ id: 'me', isCurrent: true })],
      }),
    });

    render(<ActiveSessions />);
    await screen.findByText('Chrome on macOS');
    const revokeButton = screen.getByRole('button', { name: 'Revoke' });
    await userEvent.click(revokeButton);

    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: /cancel/i }));

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    // Only the initial load fetch happened — no DELETE.
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(mockDisconnect).not.toHaveBeenCalled();
    expect(revokeButton).toHaveFocus();
  });

  it('shows an error toast when the revoke request fails', async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ sessions: [session()] }),
      })
      .mockResolvedValueOnce({ ok: false, status: 500 });

    render(<ActiveSessions />);
    await screen.findByText('Chrome on macOS');
    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));

    await waitFor(() =>
      expect(mockShow).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Failed to revoke session',
          variant: 'error',
        }),
      ),
    );
  });

  it('refreshes an expired access token once and retries the revoke', async () => {
    mockRefreshSession.mockResolvedValue({
      authenticated: true,
      publicKey: 'GWALLET',
    });
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ sessions: [session()] }),
      })
      .mockResolvedValueOnce({ ok: false, status: 401 })
      .mockResolvedValueOnce({ ok: true });

    render(<ActiveSessions />);
    await screen.findByText('Chrome on macOS');
    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));

    await waitFor(() =>
      expect(screen.queryByText('Chrome on macOS')).not.toBeInTheDocument(),
    );
    expect(mockRefreshSession).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledTimes(3);
    expect(global.fetch).toHaveBeenLastCalledWith('/api/auth/sessions/sess-1', {
      method: 'DELETE',
    });
  });

  it('does not retry when the session cannot be refreshed', async () => {
    mockRefreshSession.mockResolvedValue({
      authenticated: false,
      publicKey: null,
    });
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ sessions: [session()] }),
      })
      .mockResolvedValueOnce({ ok: false, status: 401 });

    render(<ActiveSessions />);
    await screen.findByText('Chrome on macOS');
    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));

    await waitFor(() =>
      expect(mockShow).toHaveBeenCalledWith(
        expect.objectContaining({ variant: 'error' }),
      ),
    );
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });
});
