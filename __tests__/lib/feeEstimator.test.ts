/** @jest-environment node */
import {
  clearFeeCache,
  estimateClassicFee,
  estimateInclusionFee,
  MAX_INCLUSION_FEE_STROOPS,
} from '@/lib/feeEstimator';

const mockFeeStats = jest.fn();
const mockGetFeeStats = jest.fn();

jest.mock('@stellar/stellar-sdk', () => {
  const original = jest.requireActual('@stellar/stellar-sdk');
  return {
    ...original,
    Horizon: {
      ...original.Horizon,
      Server: jest.fn().mockImplementation(() => ({ feeStats: mockFeeStats })),
    },
  };
});

jest.mock('@/lib/stellar', () => ({
  HORIZON_URL: 'https://horizon-testnet.stellar.org',
  rpc: { getFeeStats: (...a: unknown[]) => mockGetFeeStats(...a) },
}));

const NOW = 1_700_000_000_000;

beforeEach(() => {
  clearFeeCache();
  mockFeeStats.mockReset();
  mockGetFeeStats.mockReset();
  jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('estimateInclusionFee — classic', () => {
  it('selects the p70 percentile by default', async () => {
    mockFeeStats.mockResolvedValue({
      max_fee: { p70: '250', p90: '900' },
    });
    await expect(estimateInclusionFee('classic')).resolves.toEqual({
      fee: 250,
      surge: false,
    });
  });

  it('selects the p90 percentile for fast', async () => {
    mockFeeStats.mockResolvedValue({
      max_fee: { p70: '250', p90: '900' },
    });
    await expect(estimateInclusionFee('classic', 'p90')).resolves.toEqual({
      fee: 900,
      surge: false,
    });
  });

  it('rounds fractional fees up to the next stroop', async () => {
    mockFeeStats.mockResolvedValue({ max_fee: { p70: '250.2' } });
    await expect(estimateInclusionFee('classic')).resolves.toEqual({
      fee: 251,
      surge: false,
    });
  });

  it('clamps fees above the ceiling', async () => {
    mockFeeStats.mockResolvedValue({ max_fee: { p70: '999999' } });
    await expect(estimateInclusionFee('classic')).resolves.toEqual({
      fee: MAX_INCLUSION_FEE_STROOPS,
      surge: true,
    });
  });

  it('falls back to BASE_FEE when the percentile is missing or invalid', async () => {
    mockFeeStats.mockResolvedValue({ max_fee: { p70: 'not-a-number' } });
    await expect(estimateInclusionFee('classic')).resolves.toEqual({
      fee: 100,
      surge: false,
    });
  });

  it('falls back to BASE_FEE when the percentile is below the floor', async () => {
    mockFeeStats.mockResolvedValue({ max_fee: { p70: '5' } });
    await expect(estimateInclusionFee('classic')).resolves.toEqual({
      fee: 100,
      surge: false,
    });
  });

  it('flags surge when the fee exceeds 10x BASE_FEE', async () => {
    mockFeeStats.mockResolvedValue({ max_fee: { p70: '1001' } });
    await expect(estimateInclusionFee('classic')).resolves.toEqual({
      fee: 1001,
      surge: true,
    });
  });

  it('does not flag surge at exactly 10x BASE_FEE', async () => {
    mockFeeStats.mockResolvedValue({ max_fee: { p70: '1000' } });
    await expect(estimateInclusionFee('classic')).resolves.toEqual({
      fee: 1000,
      surge: false,
    });
  });

  it('falls back to BASE_FEE when the network call throws', async () => {
    mockFeeStats.mockRejectedValue(new Error('horizon down'));
    await expect(estimateInclusionFee('classic')).resolves.toEqual({
      fee: 100,
      surge: false,
    });
  });
});

describe('estimateInclusionFee — soroban', () => {
  it('parses inclusionFee percentiles', async () => {
    mockGetFeeStats.mockResolvedValue({
      inclusionFee: { p70: '400', p90: '1200' },
    });
    await expect(estimateInclusionFee('soroban', 'p90')).resolves.toEqual({
      fee: 1200,
      surge: true,
    });
  });

  it('falls back to BASE_FEE when the RPC call throws', async () => {
    mockGetFeeStats.mockRejectedValue(new Error('rpc down'));
    await expect(estimateInclusionFee('soroban')).resolves.toEqual({
      fee: 100,
      surge: false,
    });
  });
});

describe('caching', () => {
  it('serves cached estimates within the TTL', async () => {
    mockFeeStats.mockResolvedValue({ max_fee: { p70: '250' } });
    await estimateInclusionFee('classic');
    jest.advanceTimersByTime(9_999);
    await estimateInclusionFee('classic');
    expect(mockFeeStats).toHaveBeenCalledTimes(1);
  });

  it('re-fetches once the TTL has elapsed', async () => {
    mockFeeStats.mockResolvedValue({ max_fee: { p70: '250' } });
    await estimateInclusionFee('classic');
    jest.advanceTimersByTime(10_000);
    mockFeeStats.mockResolvedValue({ max_fee: { p70: '300' } });
    await expect(estimateInclusionFee('classic')).resolves.toEqual({
      fee: 300,
      surge: false,
    });
    expect(mockFeeStats).toHaveBeenCalledTimes(2);
  });

  it('caches classic and soroban independently', async () => {
    mockFeeStats.mockResolvedValue({ max_fee: { p70: '250' } });
    mockGetFeeStats.mockResolvedValue({ inclusionFee: { p70: '400' } });
    await estimateInclusionFee('classic');
    await estimateInclusionFee('soroban');
    expect(mockFeeStats).toHaveBeenCalledTimes(1);
    expect(mockGetFeeStats).toHaveBeenCalledTimes(1);
  });

  it('does not cache failed fetches', async () => {
    mockFeeStats.mockRejectedValueOnce(new Error('boom'));
    await expect(estimateInclusionFee('classic')).resolves.toEqual({
      fee: 100,
      surge: false,
    });
    mockFeeStats.mockResolvedValue({ max_fee: { p70: '250' } });
    await expect(estimateInclusionFee('classic')).resolves.toEqual({
      fee: 250,
      surge: false,
    });
    expect(mockFeeStats).toHaveBeenCalledTimes(2);
  });
});

describe('single-flight dedupe', () => {
  it('shares one in-flight request between concurrent callers', async () => {
    let resolveStats: (v: unknown) => void = () => {};
    mockFeeStats.mockReturnValue(
      new Promise((resolve) => {
        resolveStats = resolve;
      }),
    );

    const a = estimateInclusionFee('classic');
    const b = estimateInclusionFee('classic');
    resolveStats({ max_fee: { p70: '250' } });

    await expect(Promise.all([a, b])).resolves.toEqual([
      { fee: 250, surge: false },
      { fee: 250, surge: false },
    ]);
    expect(mockFeeStats).toHaveBeenCalledTimes(1);
  });

  it('clears the in-flight entry after completion', async () => {
    mockFeeStats.mockResolvedValue({ max_fee: { p70: '250' } });
    await estimateInclusionFee('classic');
    jest.advanceTimersByTime(10_000);
    await estimateInclusionFee('classic');
    expect(mockFeeStats).toHaveBeenCalledTimes(2);
  });
});

describe('estimateClassicFee', () => {
  it('returns the fee as a string', async () => {
    mockFeeStats.mockResolvedValue({ max_fee: { p70: '250' } });
    await expect(estimateClassicFee()).resolves.toBe('250');
  });

  it('honours the speed argument', async () => {
    mockFeeStats.mockResolvedValue({ max_fee: { p70: '250', p90: '900' } });
    await expect(estimateClassicFee('p90')).resolves.toBe('900');
  });
});
