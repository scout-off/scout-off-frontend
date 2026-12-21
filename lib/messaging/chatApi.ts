// persists message history for a scout/player thread once pay-to-contact has been unlocked
// The sender is always derived server-side from the session; never send it.
import api from '@/lib/api';

export interface ChatMessage {
  id: string;
  threadId: string;
  senderWallet: string;
  body: string;
  status: 'sent' | 'delivered' | 'read';
  createdAt: number;
}

export interface ChatThread {
  id: string;
  scoutWallet: string;
  playerId: string;
  createdAt: number;
}

export const getOrCreateThread = (
  scoutWallet: string,
  playerId: string,
): Promise<ChatThread> =>
  api.post('/threads', { scoutWallet, playerId }).then((r) => r.data.data);

export const getMessages = (
  threadId: string,
  before?: string,
  limit = 30,
): Promise<ChatMessage[]> =>
  api
    .get(`/threads/${threadId}/messages`, { params: { before, limit } })
    .then((r) => r.data.data);

export const sendMessage = (
  threadId: string,
  body: string,
): Promise<ChatMessage> =>
  api
    .post(`/threads/${threadId}/messages`, { body })
    .then((r) => r.data.data);

export const markRead = (threadId: string): Promise<void> =>
  api.post(`/threads/${threadId}/read`).then(() => undefined);
