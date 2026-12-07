import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Me, Peer } from './collab';
import type { Op } from './collab';
import type { ChatMessage } from './types';
import {
  deleteChatMessage,
  editChatMessage,
  loadChat,
  loadChatAuthors,
  loadOlderChat,
  loadTreeUsers,
  sendChatMessage,
  setChatRead,
  type ChatAuthor,
  type CloudTree,
} from './cloud';
import { uid } from './model';
import { mentionsUser } from './mentions';

/**
 * The chat: one conversation per tree that stays, plus comments on cards (messages with `personId`).
 * Live site: stored in Supabase (chat_messages), saved the moment they're sent; others online get them live
 * as a `chat` op. Unread = messages from others newer than when you last had the chat open (chat_reads).
 * Local demo: kept in this browser and shared between its tabs.
 */
export interface ChatState {
  messages: ChatMessage[];
  /** Messages and comments from others you haven't seen yet. */
  unread: number;
  isUnread: (m: ChatMessage) => boolean;
  /** These were on screen: they count as read. */
  markSeen: (ids: string[]) => void;
  /** There are older chat messages to load (scrolling up); `chatFrom`: the chat shows messages from here on. */
  hasOlder: boolean;
  chatFrom: string | null;
  loadOlder: () => Promise<void>;
  /** The author id of your own messages. */
  myId: string;
  /** People using the app, to @mention: account id → name and colour (yourself included). */
  users: Record<string, ChatAuthor>;
  /** Unread messages that @mention you. */
  unreadMentions: number;
  /** Name and colour to show for a message's author. */
  authorOf: (m: ChatMessage) => ChatAuthor;
  send: (text: string, personId?: string) => Promise<void>;
  edit: (m: ChatMessage, text: string) => Promise<void>;
  remove: (m: ChatMessage) => Promise<void>;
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

const DEMO_MAX = 500;

function upsertList(list: ChatMessage[], upsert: ChatMessage[], remove: string[]): ChatMessage[] {
  const gone = new Set([...remove, ...upsert.map((m) => m.id)]);
  return [...list.filter((m) => !gone.has(m.id)), ...upsert].sort(byTime);
}

interface Read {
  lastRead: string | null;
  seen: string[];
}
const readDemo = (id: string): Read => {
  const raw = localStorage.getItem(DEMO_READ + id);
  if (!raw) return { lastRead: null, seen: [] };
  try {
    const r = JSON.parse(raw);
    return { lastRead: r.lastRead ?? null, seen: r.seen ?? [] };
  } catch {
    return { lastRead: raw, seen: [] }; // older format: just the time
  }
};

export function useChatState({ cloud, me, peers = [], send: sendOp }: { cloud: CloudTree | null; me: Me | null; peers?: Peer[]; send: (op: Op) => void }) {
  const myId = (cloud ? me?.userId : me?.id) ?? '';
  const [messages, setMessages] = useState<ChatMessage[]>(() => (cloud ? [] : JSON.parse(localStorage.getItem(DEMO_KEY) ?? '[]')));
  const [read, setRead] = useState<Read>(() => (cloud ? { lastRead: null, seen: [] } : readDemo(myId)));
  const [hasOlder, setHasOlder] = useState(false);
  const [authors, setAuthors] = useState<Record<string, ChatAuthor>>({});
  const asked = useRef(new Set<string>());

  // local demo: keep the chat in this browser
  useEffect(() => {
    if (!cloud) localStorage.setItem(DEMO_KEY, JSON.stringify(messages.slice(-DEMO_MAX)));
  }, [cloud, messages]);

  const reload = useCallback(async () => {
    if (!cloud || !me?.userId) return;
    try {
      const r = await loadChat(cloud.id, me.userId);
      setMessages(r.messages);
      setHasOlder(r.hasOlder);
      setRead({ lastRead: r.lastRead, seen: r.seen });
      askMembers((n) => n + 1); // names / colours may have changed while we were away
    } catch (e) {
      console.error(e);
    }
  }, [cloud, me?.userId]);
  useEffect(() => void reload(), [reload]);

  // everyone in the tree, for @mentions (their names also serve as message authors)
  const [members, setMembers] = useState<Record<string, ChatAuthor>>({});
  const [membersAsked, askMembers] = useState(0);
  useEffect(() => {
    if (!cloud) return;
    loadTreeUsers(cloud.id).then(
      (u) => {
        setMembers(u);
        Object.keys(u).forEach((id) => asked.current.add(id));
        setAuthors((x) => ({ ...u, ...x }));
      },
      (e) => console.error(e),
    );
  }, [cloud, membersAsked]);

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

  // ---- what's been read: up to `lastRead`, plus newer messages already seen
  const isUnread = useCallback(
    (m: ChatMessage) => m.authorId !== myId && (!read.lastRead || m.createdAt > read.lastRead) && !read.seen.includes(m.id),
    [read, myId],
  );
  const saveRead = useRef<ReturnType<typeof setTimeout> | null>(null);
  const markSeen = useCallback(
    (ids: string[]) =>
      setRead((r) => {
        const add = ids.filter((id) => !r.seen.includes(id));
        if (!add.length) return r;
        // move "read up to" past every message that's now been seen, and forget those ids
        const seen = new Set([...r.seen, ...add]);
        let lastRead = r.lastRead;
        for (const m of messagesRef.current) {
          if (lastRead && m.createdAt <= lastRead) continue;
          if (m.authorId !== myId && !seen.has(m.id)) break;
          lastRead = m.createdAt;
        }
        const keep = messagesRef.current.filter((m) => seen.has(m.id) && (!lastRead || m.createdAt > lastRead)).map((m) => m.id);
        const next = { lastRead, seen: keep.slice(-400) };
        if (saveRead.current) clearTimeout(saveRead.current);
        saveRead.current = setTimeout(() => {
          if (cloud && me?.userId) setChatRead(cloud.id, me.userId, next.lastRead, next.seen).catch((e) => console.error(e));
          else localStorage.setItem(DEMO_READ + myId, JSON.stringify(next));
        }, 600);
        return next;
      }),
    [cloud, me?.userId, myId],
  );
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  // ---- older chat messages, as you scroll up (comments on cards are all loaded already)
  const chatFrom = useMemo(() => (hasOlder ? (messages.find((m) => !m.personId)?.createdAt ?? null) : null), [hasOlder, messages]);
  const loadingOlder = useRef(false);
  const loadOlder = useCallback(async () => {
    if (!cloud || !chatFrom || loadingOlder.current) return;
    loadingOlder.current = true;
    try {
      const r = await loadOlderChat(cloud.id, chatFrom);
      setMessages((l) => upsertList(l, r.messages, []));
      setHasOlder(r.hasOlder);
    } catch (e) {
      console.error(e);
    } finally {
      loadingOlder.current = false;
    }
  }, [cloud, chatFrom]);

  const unreadList = useMemo(() => messages.filter(isUnread), [messages, isUnread]);
  const unreadMentions = useMemo(() => unreadList.filter((m) => mentionsUser(m.text, myId)).length, [unreadList, myId]);

  /**
   * Names and colours, newest wins: profiles (loaded on start and after a reconnect), then whoever is online
   * now (their live presence, so a changed name or colour shows straight away in every message), then you.
   * Local demo: the people using the app are whoever has written in the chat or is online, plus you.
   */
  const users = useMemo(() => {
    const out: Record<string, ChatAuthor> = { ...authors, ...members };
    if (!cloud) for (const m of messages) if (m.author && !out[m.authorId]) out[m.authorId] = m.author;
    for (const p of peers) {
      const id = cloud ? p.userId : p.id;
      if (id) out[id] = { name: p.name, color: p.color, ...(p.initials ? { initials: p.initials } : {}) };
    }
    if (me && myId) out[myId] = { name: me.name, color: me.color, initials: me.initials };
    return out;
  }, [authors, members, messages, cloud, me, myId, peers]);
  const authorOf = useCallback((m: ChatMessage): ChatAuthor => users[m.authorId] ?? m.author ?? { name: 'Someone', color: '#868e96' }, [users]);

  const state: ChatState = {
    messages,
    unread: unreadList.length,
    unreadMentions,
    isUnread,
    markSeen,
    hasOlder,
    chatFrom,
    loadOlder,
    myId,
    users,
    authorOf,
    send,
    edit,
    remove,
  };
  return { state, applyRemote, reload };
}
