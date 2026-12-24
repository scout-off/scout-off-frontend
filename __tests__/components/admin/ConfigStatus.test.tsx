import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import ConfigStatus from '@/components/admin/ConfigStatus';

type ConfigEntry = {
  name: string;
  required: boolean;
  present: boolean;
  rateLimitRedis?: {
    configured: boolean;
    partial: boolean;
    productionWithoutRedis: boolean;
  };
};

const originalFetch = global.fetch;

function mockConfigResponse(config: ConfigEntry[]) {
  global.fetch = jest.fn().mockResolvedValue({
    json: async () => config,
  } as Response) as unknown as typeof fetch;
}

describe('ConfigStatus', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = originalFetch;
  });

  it('renders an all-green state when every configuration value is present', async () => {
    mockConfigResponse([
      { name: 'NEXT_PUBLIC_CONTRACT_ID', required: true, present: true },
      { name: 'NEXT_PUBLIC_NETWORK', required: true, present: true },
      { name: 'NEXT_PUBLIC_IPFS_GATEWAY', required: false, present: true },
    ]);

    render(<ConfigStatus />);

    expect(
      await screen.findByRole('heading', {
        name: 'Runtime Configuration Status',
      }),
    ).toBeInTheDocument();
    // Scope to the status <span>s — "Present" is also a column header.
    expect(screen.getAllByText('Present', { selector: 'span' })).toHaveLength(
      3,
    );
    expect(screen.queryByText('Missing')).not.toBeInTheDocument();
  });

  it('clearly marks each missing configuration value', async () => {
    mockConfigResponse([
      { name: 'NEXT_PUBLIC_CONTRACT_ID', required: true, present: false },
      { name: 'NEXT_PUBLIC_NETWORK', required: true, present: true },
      { name: 'NEXT_PUBLIC_IPFS_GATEWAY', required: false, present: false },
    ]);

    render(<ConfigStatus />);

    expect(
      await screen.findByRole('heading', {
        name: 'Runtime Configuration Status',
      }),
    ).toBeInTheDocument();

    for (const name of [
      'NEXT_PUBLIC_CONTRACT_ID',
      'NEXT_PUBLIC_IPFS_GATEWAY',
    ]) {
      const row = screen.getByText(name).closest('tr');
      expect(row).not.toBeNull();
      expect(
        within(row as HTMLElement).getByText('Missing'),
      ).toBeInTheDocument();
    }

    const presentRow = screen.getByText('NEXT_PUBLIC_NETWORK').closest('tr');
    expect(presentRow).not.toBeNull();
    expect(
      within(presentRow as HTMLElement).getByText('Present'),
    ).toBeInTheDocument();
  });

  it('shows the status of each pinning provider', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      json: async () => [
        {
          name: 'PINNING: pinata',
          required: false,
          present: false,
          pinning: {
            status: 'unreachable',
            error: 'Pinata returned HTTP 503',
          },
        },
        {
          name: 'PINNING: kubo',
          required: false,
          present: true,
          pinning: { status: 'ok' },
        },
      ],
    } as Response) as unknown as typeof fetch;

    render(<ConfigStatus />);

    const pinata = (await screen.findByText('PINNING: pinata')).closest('tr')!;
    expect(within(pinata).getByText('Unreachable')).toHaveAttribute(
      'title',
      'Pinata returned HTTP 503',
    );
    const kubo = screen.getByText('PINNING: kubo').closest('tr')!;
    expect(within(kubo).getByText('Healthy')).toBeInTheDocument();
  });

  it('renders a red misconfiguration warning when production runs without Redis', async () => {
    mockConfigResponse([
      {
        name: 'RATE_LIMIT_REDIS',
        required: true,
        present: false,
        rateLimitRedis: {
          configured: false,
          partial: false,
          productionWithoutRedis: true,
        },
      },
    ]);

    render(<ConfigStatus />);

    const row = (await screen.findByText('RATE_LIMIT_REDIS')).closest('tr');
    expect(row).not.toBeNull();
    const badge = within(row as HTMLElement).getByText(
      /Missing Redis in production/i,
    );
    expect(badge).toHaveClass('text-red-400');
  });
});
