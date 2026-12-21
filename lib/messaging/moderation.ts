// blocks are enforced server-side to stop further messages and pay-to-contact unlocks from the blocked party
import api from '@/lib/api';

export interface ChatBlock {
  id: string;
  blockerWallet: string;
  blockedWallet: string;
  createdAt: number;
}

export interface ChatReport {
  id: string;
  reporterWallet: string;
  reportedWallet: string;
  threadId: string;
  reason: string;
  status: string;
  createdAt: number;
}

export const listBlocks = (): Promise<ChatBlock[]> =>
  api.get('/moderation/blocks').then((r) => r.data.data);

export const blockUser = (targetWallet: string): Promise<ChatBlock> =>
  api.post('/moderation/blocks', { targetWallet }).then((r) => r.data.data);

export const unblockUser = (blockId: string): Promise<void> =>
  api.delete(`/moderation/blocks/${blockId}`).then(() => undefined);

export const getBlockStatus = (
  targetWallet: string,
): Promise<{ blocked: boolean; blockedBy: boolean }> =>
  api
    .get(`/moderation/blocks/${targetWallet}/status`)
    .then((r) => r.data.data);

export const fileReport = (
  reportedWallet: string,
  threadId: string,
  reason: string,
): Promise<ChatReport> =>
  api
    .post('/moderation/reports', { reportedWallet, threadId, reason })
    .then((r) => r.data.data);

export const listReports = (): Promise<ChatReport[]> =>
  api.get('/moderation/reports').then((r) => r.data.data);
