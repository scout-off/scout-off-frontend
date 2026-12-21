'use client';
import { useState, useEffect, useRef } from 'react';
import { getMessages, sendMessage, ChatMessage } from '@/lib/messaging/chatApi';
import { sendReadReceipt } from '@/lib/messaging/readReceipts';

interface Props {
  threadId: string;
  currentWallet: string;
}

function MessageStatusBadge({ status }: { status: ChatMessage['status'] }) {
  const labels: Record<ChatMessage['status'], string> = {
    sent: '✓',
    delivered: '✓✓',
    read: '✓✓',
  };
  const colors: Record<ChatMessage['status'], string> = {
    sent: 'text-gray-400',
    delivered: 'text-gray-400',
    read: 'text-brand-green',
  };
  return (
    <span className={`text-xs ml-1 ${colors[status]}`} aria-label={status}>
      {labels[status]}
    </span>
  );
}

export default function ChatThread({ threadId, currentWallet }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const LIMIT = 30;

  useEffect(() => {
    setLoading(true);
    getMessages(threadId, undefined, LIMIT)
      .then((msgs) => {
        setMessages(msgs);
        setHasMore(msgs.length === LIMIT);
      })
      .catch(() => setError('Failed to load messages.'))
      .finally(() => setLoading(false));

    sendReadReceipt(threadId);
  }, [threadId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = body.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setError(null);
    try {
      const msg = await sendMessage(threadId, trimmed);
      setMessages((prev) => [msg, ...prev]);
      setBody('');
    } catch {
      setError('Failed to send message.');
    } finally {
      setSending(false);
    }
  }

  async function loadMore() {
    if (!hasMore || loadingMore || messages.length === 0) return;
    setLoadingMore(true);
    const oldest = messages[messages.length - 1];
    try {
      const older = await getMessages(threadId, String(oldest.createdAt), LIMIT);
      setMessages((prev) => [...prev, ...older]);
      setHasMore(older.length === LIMIT);
    } catch {
      setError('Failed to load older messages.');
    } finally {
      setLoadingMore(false);
    }
  }

  if (loading) {
    return <p className="text-center text-gray-400 py-8">Loading messages…</p>;
  }

  return (
    <div className="flex flex-col h-full">
      {/* Load more button */}
      {hasMore && (
        <div className="flex justify-center py-2">
          <button
            onClick={loadMore}
            disabled={loadingMore}
            className="text-sm text-brand-green hover:underline disabled:opacity-50"
          >
            {loadingMore ? 'Loading…' : 'Load more'}
          </button>
        </div>
      )}

      {/* Message list */}
      <div className="flex-1 overflow-y-auto flex flex-col-reverse gap-2 px-4 py-2">
        <div ref={bottomRef} />
        {messages.length === 0 && (
          <p className="text-center text-gray-500 text-sm mt-8">
            No messages yet. Start the conversation.
          </p>
        )}
        {messages.map((msg) => {
          const isOwn = msg.senderWallet === currentWallet;
          return (
            <div
              key={msg.id}
              className={`flex ${isOwn ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-xs lg:max-w-md px-4 py-2 rounded-2xl text-sm ${
                  isOwn
                    ? 'bg-brand-green text-black rounded-br-sm'
                    : 'bg-gray-800 text-white rounded-bl-sm'
                }`}
              >
                <p className="whitespace-pre-wrap break-words">{msg.body}</p>
                {isOwn && (
                  <div className="flex justify-end mt-0.5">
                    <MessageStatusBadge status={msg.status} />
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Error */}
      {error && (
        <p className="text-red-400 text-sm text-center px-4 py-1">{error}</p>
      )}

      {/* Input */}
      <form onSubmit={handleSend} className="flex gap-2 p-4 border-t border-gray-800">
        <input
          className="flex-1 bg-gray-900 border border-gray-700 rounded-lg px-4 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-brand-green"
          placeholder="Type a message…"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          maxLength={2000}
          disabled={sending}
        />
        <button
          type="submit"
          disabled={!body.trim() || sending}
          className="px-4 py-2 rounded-lg bg-brand-green text-black text-sm font-semibold hover:opacity-90 transition disabled:opacity-40"
        >
          {sending ? '…' : 'Send'}
        </button>
      </form>
    </div>
  );
}
