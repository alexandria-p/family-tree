import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Me } from './collab';
import type { Op } from './collab';
import type { ChatMessage } from './types';
import {
  CHAT_HISTORY,
  deleteChatMessage,
  editChatMessage,
  loadChat,
  loadChatAuthors,
  sendChatMessage,
  setChatRead,
  type ChatAuthor,
  type CloudTree,
} from './cloud';
import { uid } from './model';

/**
 * The chat: one conversation per tree that stays, plus comments on cards (messages with `personId`).
 * Live site: stored in Supabase (chat_messages), saved the moment they're sent; others online get them live
 * as a `chat` op. Unread = messages from others newer than when you last had the chat open (chat_reads).
 * Local demo: kept in this browser and shared between its tabs.
 */
export interface ChatState {
  messages: ChatMessage[];
  /** Messages and comments from others you haven't seen in the chat yet. */
  unread: number;
  /** When you last had the chat open (null: never). */
  lastRead: string | null;
  /** The author id of your own messages. */
  myId: string;
  /** Name and colour to show for a message's author. */
  authorOf: (m: ChatMessage) => ChatAuthor;
  send: (text: string, personId?: string) => Promise<void>;
  edit: (m: ChatMessage, text: string) => Promise<void>;
  remove: (m: ChatMessage) => Promise<void>;
  /** The chat is on screen: everything in it counts as read. */
  markRead: () => void;
}

export const ChatContext = createContext<ChatState | null>(null);
export function useChat(): ChatState {
  const c = useContext(ChatContext);
  if (!c) throw new Error('useChat outside provider');
  return c;
}

const DEMO_KEY = 'ft-demo-chat';
const DEMO_READ = 'ft-demo-chat-read:';
const byTime = (a: ChatMessage, b: ChatMessage) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
const latest = (ms: ChatMessage[]) => ms.reduce((t, m) => (m.createdAt > t ? m.createdAt : t), '');

function upsertList(list: ChatMessage[], upsert: ChatMessage[], remove: string[]): ChatMessage[] {
  const gone = new Set([...remove, ...upsert.map((m) => m.id)]);
  return [...list.filter((m) => !gone.has(m.id)), ...upsert].sort(byTime).slice(-CHAT_HISTORY);
}

export function useChatState({ cloud, me, send: sendOp }: { cloud: CloudTree | null; me: Me | null; send: (op: Op) => void }) {
  const myId = (cloud ? me?.userId : me?.id) ?? '';
  const [messages, setMessages] = useState<ChatMessage[]>(() => (cloud ? [] : JSON.parse(localStorage.getItem(DEMO_KEY) ?? '[]')));
  const [lastRead, setLastRead] = useState<string | null>(() => (cloud ? null : localStorage.getItem(DEMO_READ + myId)));
  const [authors, setAuthors] = useState<Record<string, ChatAuthor>>({});
  const asked = useRef(new Set<string>());

  // local demo: keep the chat in this browser
  useEffect(() => {
    if (!cloud) localStorage.setItem(DEMO_KEY, JSON.stringify(messages));
  }, [cloud, messages]);

  const reload = useCallback(async () => {
    if (!cloud || !me?.userId) return;
    try {
      const r = await loadChat(cloud.id, me.userId);
      setMessages(r.messages);
      setLastRead(r.lastRead);
    } catch (e) {
      console.error(e);
    }
  }, [cloud, me?.userId]);
  useEffect(() => void reload(), [reload]);

  // look up the names of people who wrote (once each)
  useEffect(() => {
    if (!cloud) return;
    const missing = [...new Set(messages.map((m) => m.authorId))].filter((id) => !asked.current.has(id));
    if (!missing.length) return;
    missing.forEach((id) => asked.current.add(id));
    loadChatAuthors(missing).then((a) => setAuthors((x) => ({ ...x, ...a })), (e) => console.error(e));
  }, [cloud, messages]);

  /** A `chat` op from someone else. */
  const applyRemote = useCallback((op: Extract<Op, { type: 'chat' }>) => setMessages((l) => upsertList(l, op.upsert, op.remove)), []);

  const share = useCallback((upsert: ChatMessage[], remove: string[] = []) => sendOp({ type: 'chat', upsert, remove }), [sendOp]);
  const stamp = me ? { name: me.name, color: me.color, ...(me.initials ? { initials: me.initials } : {}) } : undefined;

  const send = useCallback(
    async (text: string, personId?: string) => {
      const t = text.trim();
      if (!t || !me) return;
      const draft = { id: uid(), text: t, ...(personId ? { personId } : {}) };
      const m: ChatMessage = cloud ? await sendChatMessage(cloud.id, draft) : { ...draft, authorId: myId, createdAt: new Date().toISOString(), author: stamp };
      setMessages((l) => upsertList(l, [m], []));
      share([m]);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cloud, me, myId, share],
  );

  const edit = useCallback(
    async (m: ChatMessage, text: string) => {
      const t = text.trim();
      if (!t || t === m.text) return;
      const changed: ChatMessage = { ...m, text: t, editedAt: new Date().toISOString() };
      const saved = cloud ? { ...(await editChatMessage(cloud.id, changed)), author: m.author } : changed;
      setMessages((l) => upsertList(l, [saved], []));
      share([saved]);
    },
    [cloud, share],
  );

  const remove = useCallback(
    async (m: ChatMessage) => {
      if (cloud) await deleteChatMessage(cloud.id, m.id);
      setMessages((l) => upsertList(l, [], [m.id]));
      share([], [m.id]);
    },
    [cloud, share],
  );

  const markRead = useCallback(() => {
    const at = latest(messages);
    if (!at || (lastRead && at <= lastRead)) return;
    setLastRead(at);
    if (cloud && me?.userId) setChatRead(cloud.id, me.userId, at).catch((e) => console.error(e));
    else localStorage.setItem(DEMO_READ + myId, at);
  }, [messages, lastRead, cloud, me?.userId, myId]);

  const authorOf = useCallback(
    (m: ChatMessage): ChatAuthor =>
      m.authorId === myId && me
        ? { name: me.name, color: me.color, initials: me.initials }
        : (authors[m.authorId] ?? m.author ?? { name: 'Someone', color: '#868e96' }),
    [authors, me, myId],
  );

  const unread = useMemo(() => messages.filter((m) => m.authorId !== myId && (!lastRead || m.createdAt > lastRead)).length, [messages, lastRead, myId]);

  const state: ChatState = { messages, unread, lastRead, myId, authorOf, send, edit, remove, markRead };
  return { state, applyRemote, reload };
}
