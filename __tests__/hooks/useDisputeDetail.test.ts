import { renderHook, waitFor, act } from '@testing-library/react';
import { SWRConfig } from 'swr';
import React from 'react';
import { useDisputeDetail } from '@/hooks/useDisputeDetail';
import { fetchDispute, addDisputeEvidence } from '@/lib/disputesClient';

jest.mock('@/lib/disputesClient', () => ({
  fetchDispute: jest.fn(),
  addDisputeEvidence: jest.fn(),
}));

const mockFetchDispute = fetchDispute as jest.Mock;
const mockAddDisputeEvidence = addDisputeEvidence as jest.Mock;

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    {children}
  </SWRConfig>
);

const dispute = { id: 'd-1', status: 'open', events: [] };
const events = [{ id: 'e-1', type: 'created' }];

describe('useDisputeDetail', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('fetches the dispute by id and returns dispute and events', async () => {
    mockFetchDispute.mockResolvedValue({ dispute, events });

    const { result } = renderHook(() => useDisputeDetail('d-1'), { wrapper });

    await waitFor(() => expect(result.current.dispute).toEqual(dispute));
    expect(mockFetchDispute).toHaveBeenCalledWith('d-1');
    expect(result.current.events).toEqual(events);
    expect(result.current.error).toBeUndefined();
  });

  it('does not request when id is null or undefined', async () => {
    const { result: nullResult } = renderHook(() => useDisputeDetail(null), { wrapper });
    const { result: undefinedResult } = renderHook(() => useDisputeDetail(undefined), { wrapper });

    await waitFor(() => expect(nullResult.current.isLoading).toBe(false));
    await waitFor(() => expect(undefinedResult.current.isLoading).toBe(false));
    expect(mockFetchDispute).not.toHaveBeenCalled();
  });

  it('populates error and leaves dispute undefined on fetch failure', async () => {
    const err = new Error('fetch failed');
    mockFetchDispute.mockRejectedValue(err);

    const { result } = renderHook(() => useDisputeDetail('d-1'), { wrapper });

    await waitFor(() => expect(result.current.error).toBeDefined());
    expect(result.current.dispute).toBeUndefined();
  });

  it('submits evidence and revalidates the cache so the new event appears', async () => {
    mockFetchDispute.mockResolvedValueOnce({ dispute, events });
    const newEvent = { id: 'e-2', type: 'evidence' };
    mockAddDisputeEvidence.mockResolvedValue(newEvent);
    mockFetchDispute.mockResolvedValueOnce({ dispute, events: [...events, newEvent] });

    const { result } = renderHook(() => useDisputeDetail('d-1'), { wrapper });
    await waitFor(() => expect(result.current.dispute).toEqual(dispute));

    const params = { disputeId: 'd-1', description: 'proof', fileUrl: 'https://x/y' };
    await act(async () => {
      await result.current.addEvidence(params);
    });

    expect(mockAddDisputeEvidence).toHaveBeenCalledWith(params);
    await waitFor(() => expect(result.current.events).toEqual([...events, newEvent]));
  });

  it('propagates addEvidence failure and leaves the cache unchanged', async () => {
    mockFetchDispute.mockResolvedValue({ dispute, events });
    const err = new Error('submit failed');
    mockAddDisputeEvidence.mockRejectedValue(err);

    const { result } = renderHook(() => useDisputeDetail('d-1'), { wrapper });
    await waitFor(() => expect(result.current.dispute).toEqual(dispute));

    await expect(
      act(async () => {
        await result.current.addEvidence({ disputeId: 'd-1', description: 'proof' });
      })
    ).rejects.toThrow('submit failed');

    expect(result.current.events).toEqual(events);
  });
});
