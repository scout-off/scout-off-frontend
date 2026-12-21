import { markRead } from './chatApi';

export async function sendReadReceipt(threadId: string): Promise<void> {
  try {
    await markRead(threadId);
  } catch {
    /* fire and forget */
  }
}
