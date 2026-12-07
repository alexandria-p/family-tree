import { Fragment, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useChat } from '../chat';
import { useBoard } from '../context';
import { LIMIT } from '../limits';
import { displayName } from '../model';
import type { ChatMessage, Person } from '../types';
import { confirmAction, tellUser } from './ConfirmDialog';
import { ChatIcon } from './Icons';
import { mentionsUser, parseMessage, toEditable, toStored } from '../mentions';
import { emptyDraft, MentionInput, type MentionDraft } from './MentionInput';
import { Avatar } from './Presence';
import { useIsTouch } from '../useMedia';

const DAY = 86_400_000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
function dayLabel(iso: string): string {
  const d = new Date(iso);
  const diff = Math.round((startOfDay(new Date()) - startOfDay(d)) / DAY);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
  });
}
const timeLabel = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
/** "3 Dec, 1:37 pm" (with the year if it isn't this year): next to the name in a card's comments, which have no day headings. */
const dateTimeLabel = (iso: string) => {
  const d = new Date(iso);
  const date = d.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
  });
  return `${date}, ${timeLabel(iso)}`;
};

/** The chat button for the top right: a speech bubble with a red count of unread messages. */
export function ChatButton({ onClick }: { onClick: () => void }) {
  const { unread, unreadMentions } = useChat();
  const n = unread > 99 ? '99+' : String(unread);
  const about = unreadMentions ? ` (${unreadMentions === 1 ? 'one mentions' : `${unreadMentions} mention`} you)` : '';
  return (
    <button
      className="chat-btn"
      onClick={onClick}
      title={unread ? `Chat: ${n} new message${unread === 1 ? '' : 's'}${about}` : 'Chat'}
      aria-label={unread ? `Chat, ${n} unread${about}` : 'Chat'}
    >
      <ChatIcon />
      <span className="label">Chat</span>
      {unread > 0 && (
        <span className={'chat-badge' + (unreadMentions ? ' at-me' : '')}>
          {unreadMentions ? '@' : ''}
          {n}
        </span>
      )}
    </button>
  );
}

/** A message being edited, in the chat or on a card, keeps the chat / card from closing until it's saved or cancelled. */
export function chatCanClose(): boolean {
  const el = document.querySelector<HTMLElement>('.chat-panel .chat-msg.editing');
  if (!el) return true;
  el.classList.remove('must-finish');
  void el.offsetWidth; // restart the shake animation
  el.classList.add('must-finish');
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  return false;
}

// ---- open a card at its comments (from a card link in a message)
let commentsWanted: string | null = null;
const COMMENTS_EVENT = 'ft-show-comments';
/** Open this card with its comments expanded and scrolled to. */
export function openCardComments(openPerson: (id: string) => boolean, id: string) {
  commentsWanted = id;
  if (!openPerson(id)) commentsWanted = null;
  else window.dispatchEvent(new CustomEvent(COMMENTS_EVENT, { detail: id })); // already open: still scroll there
}

/** Comments shown on a card before "Show N earlier comments". */
const COMMENTS_SHOWN = 5;
/** …and how many more each click on it shows. */
const COMMENTS_MORE = 20;

/** Which messages the chat shows (kept while the app is open). */
type ChatFilter = 'all' | 'chat' | 'comments';
const FILTERS: { id: ChatFilter; label: string; title: string }[] = [
  { id: 'all', label: 'All', title: 'Chat messages and comments on cards' },
  { id: 'chat', label: 'Chat', title: 'Only chat messages' },
  { id: 'comments', label: 'Comments', title: 'Only comments on cards (all of them)' },
];
let lastFilter: ChatFilter = 'all';

// what's been typed but not sent (kept when the chat or the card is closed): '' = the chat, else a card id
const drafts = new Map<string, MentionDraft>();

/** The chat, as a panel on the right (the whole screen on phones). */
export function ChatPanel({ onClose }: { onClose: () => void }) {
  const chat = useChat();
  // which messages were new when the chat was opened (where "New" goes)
  const [newIds] = useState(() => new Set(chat.messages.filter(chat.isUnread).map((m) => m.id)));
  const [filter, setFilterState] = useState<ChatFilter>(lastFilter);
  // comments are all loaded, so "Comments" shows every one; otherwise from the oldest chat message loaded
  const shown =
    filter === 'comments'
      ? chat.messages.filter((m) => m.personId)
      : chat.messages.filter((m) => (filter === 'all' || !m.personId) && (!chat.chatFrom || m.createdAt >= chat.chatFrom));
  const canLoadOlder = chat.hasOlder && filter !== 'comments';
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const placed = useRef(false);
  const setFilter = (f: ChatFilter) => {
    if (f === filter) return;
    lastFilter = f;
    placed.current = false; // start at the latest again
    keepFromBottom.current = null;
    setFilterState(f);
  };
  const unreadIn = (f: ChatFilter) => chat.messages.filter((m) => (f === 'all' || (f === 'comments') === !!m.personId) && chat.isUnread(m)).length;
  // before older messages are put in above: how far from the bottom we were, to stay put
  const keepFromBottom = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (!placed.current) {
      // opening: at the latest message (the "New" line shows where you'd got to)
      placed.current = true;
      el.scrollTop = el.scrollHeight;
    } else if (keepFromBottom.current !== null) {
      el.scrollTop = el.scrollHeight - keepFromBottom.current;
      keepFromBottom.current = null;
    } else if (atBottom.current) el.scrollTop = el.scrollHeight;
    checkNewLine();
  }, [shown.length, chat.messages, filter]); // eslint-disable-line react-hooks/exhaustive-deps

  // the chat is open: its messages count as read (comments on cards only once they've been on screen)
  useEffect(() => chat.markChatRead(), [chat.messages, chat.markChatRead]);

  // the "New" line is up out of sight: offer to jump back to it
  const [newAbove, setNewAbove] = useState(false);
  const newLine = () => scroller.current?.querySelector<HTMLElement>('.chat-new') ?? null;
  const checkNewLine = () => {
    const el = scroller.current;
    const line = newLine();
    setNewAbove(!!el && !!line && line.getBoundingClientRect().top < el.getBoundingClientRect().top);
  };
  const jumpToNew = () => {
    const el = scroller.current;
    const line = newLine();
    if (!el || !line) return;
    el.scrollTop += line.getBoundingClientRect().top - el.getBoundingClientRect().top - 8;
  };

  // scrolled to the top: load the 100 before
  const older = useRef<HTMLDivElement>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const loadOlder = async () => {
    const el = scroller.current;
    if (!el || loadingOlder || !canLoadOlder) return;
    setLoadingOlder(true);
    keepFromBottom.current = el.scrollHeight - el.scrollTop;
    await chat.loadOlder();
    setLoadingOlder(false);
  };
  useEffect(() => {
    const el = older.current;
    if (!el || !placed.current) return;
    const io = new IntersectionObserver((e) => e[0].isIntersecting && void loadOlder(), {
      root: scroller.current,
      rootMargin: '200px 0px 0px 0px',
    });
    io.observe(el);
    return () => io.disconnect();
  }); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const esc = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.confirm-backdrop') && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  return (
    <aside className="chat-panel" aria-label="Chat" tabIndex={-1}>
      <header className="chat-head">
        <h2>
          <ChatIcon /> Chat
        </h2>
        {chat.unread > 0 && (
          <button className="link mark-all-read" onClick={chat.markAllRead} title="Chat messages and comments on every card">
            Mark all as read
          </button>
        )}
        <button className="icon close-btn" onClick={onClose} aria-label="Close chat">
          <span className="close-x">✕</span>
          <span className="close-back">← Back to tree</span>
        </button>
      </header>
      <div className="chat-filter" role="group" aria-label="Show">
        {FILTERS.map((f) => {
          const n = f.id === 'all' ? 0 : unreadIn(f.id);
          return (
            <button key={f.id} className={f.id === filter ? 'on' : ''} aria-pressed={f.id === filter} title={f.title} onClick={() => setFilter(f.id)}>
              {f.label}
              {n > 0 && <span className="chat-filter-new">{n > 99 ? '99+' : n}</span>}
            </button>
          );
        })}
      </div>
      <div className="chat-main">
        <div
          className="chat-scroll"
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
            checkNewLine();
          }}
        >
          {canLoadOlder && (
            <div className="chat-older" ref={older}>
              <button className="link" onClick={() => void loadOlder()} disabled={loadingOlder}>
                {loadingOlder ? 'Loading earlier messages…' : 'Show earlier messages'}
              </button>
            </div>
          )}
          {shown.length ? (
            <MessageList messages={shown} newIds={newIds} inChat />
          ) : (
            <p className="muted chat-empty">
              {filter === 'comments'
                ? 'No comments on cards yet. To comment on someone, open their card and use Comments near the bottom.'
                : filter === 'chat'
                  ? 'No chat messages yet. Type @ to mention someone or a card.'
                  : <>No messages yet. Messages stay here, so people can catch up next time they're on, and comments on cards show here too. Type @ to mention someone or a card.</>}
            </p>
          )}
        </div>
        {newAbove && (
          <button className="chat-jump-new" onClick={jumpToNew}>
            ↑ Jump to new messages
          </button>
        )}
      </div>
      {filter === 'comments' ? (
        <p className="chat-comments-hint muted">
          To add a comment, open the card (click its name on a comment) and use Comments near the bottom.{' '}
          <button className="link" onClick={() => setFilter('all')}>
            Write in the chat
          </button>
        </p>
      ) : (
        <Composer placeholder="Write a message…" />
      )}
    </aside>
  );
}

/** Comments on one card, at the bottom of its panel: closed, unless some are new to you. */
export function CardComments({ person }: { person: Person }) {
  const chat = useChat();
  const list = chat.messages.filter((m) => m.personId === person.id);
  const [open, setOpen] = useState(() => commentsWanted === person.id || list.some(chat.isUnread));
  const ref = useRef<HTMLDetailsElement>(null);
  // opened from a card link in a message: open the comments and go there
  useEffect(() => {
    const go = () => {
      if (commentsWanted !== person.id) return;
      commentsWanted = null;
      setOpen(true);
      requestAnimationFrame(() => {
        const el = ref.current;
        if (!el) return;
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        el.classList.remove('flash-here');
        void el.offsetWidth; // restart the animation
        el.classList.add('flash-here');
      });
    };
    go();
    window.addEventListener(COMMENTS_EVENT, go);
    return () => window.removeEventListener(COMMENTS_EVENT, go);
  }, [person.id]);
  const unread = list.filter(chat.isUnread).length;
  // the latest few, or from the first one that's new to you (as it was when the card opened); "Show N earlier" for the rest
  const [more, setMore] = useState(0);
  const [firstNewAtOpen] = useState(() => list.findIndex(chat.isUnread));
  const start = Math.max(0, Math.min(list.length - COMMENTS_SHOWN, firstNewAtOpen < 0 ? Infinity : firstNewAtOpen));
  const shownFrom = Math.max(0, start - more);
  const next = Math.min(COMMENTS_MORE, shownFrom);
  // a new comment arriving while the card is open opens the comments too
  const lastUnread = useRef(unread);
  useEffect(() => {
    if (unread > lastUnread.current) setOpen(true);
    lastUnread.current = unread;
  }, [unread]);
  return (
    <details ref={ref} className="section card-comments" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        Comments
        {list.length > 0 && <span className="muted small"> ({list.length})</span>}
        {unread > 0 && <span className="comments-new">{unread} new</span>}
      </summary>
      {open && (
        <>
          {shownFrom > 0 && (
            <button className="link comments-earlier" onClick={() => setMore((n) => n + COMMENTS_MORE)}>
              {shownFrom > next ? `Show ${next} of ${shownFrom} earlier comments` : `Show ${next === 1 ? '1 earlier comment' : `${next} earlier comments`}`}
            </button>
          )}
          {list.length ? (
            <MessageList messages={list.slice(shownFrom)} />
          ) : (
            <p className="muted small">
              A note for the family about {displayName(person)}: a question, something to check, a memory. Comments also show
              in the chat. Type @ to mention someone or another card.
            </p>
          )}
          <Composer personId={person.id} placeholder="Add a comment…" />
        </>
      )}
    </details>
  );
}

function MessageList({ messages, newIds, inChat }: { messages: ChatMessage[]; newIds?: Set<string>; inChat?: boolean }) {
  const firstNew = newIds ? messages.findIndex((m) => newIds.has(m.id)) : -1;
  return (
    <ol className="chat-list">
      {messages.map((m, i) => {
        const day = dayLabel(m.createdAt);
        return (
          <li key={m.id} className="chat-row">
            {inChat && (i === 0 || dayLabel(messages[i - 1].createdAt) !== day) && <div className="chat-day">{day}</div>}
            {i === firstNew && <div className="chat-new">New</div>}
            <MessageItem m={m} inChat={inChat} />
          </li>
        );
      })}
    </ol>
  );
}

/** A message counts as read once at least half of it has been on screen (with the page in front). */
function useSeen(m: ChatMessage) {
  const chat = useChat();
  const ref = useRef<HTMLDivElement>(null);
  const unread = chat.isUnread(m);
  useEffect(() => {
    const el = ref.current;
    if (!el || !unread) return;
    const io = new IntersectionObserver(
      (e) => {
        if (e[0].isIntersecting && document.visibilityState === 'visible') chat.markSeen([m.id]);
      },
      { threshold: 0.5 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [unread, m.id, chat.markSeen]); // eslint-disable-line react-hooks/exhaustive-deps
  return ref;
}

function MessageItem({ m, inChat }: { m: ChatMessage; inChat?: boolean }) {
  const chat = useChat();
  const { tree, openPerson } = useBoard();
  const seenRef = useSeen(m);
  const [draft, setDraft] = useState<MentionDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const isTouch = useIsTouch();
  const a = chat.authorOf(m);
  const mine = m.authorId === chat.myId;
  const person = m.personId ? tree.people[m.personId] : undefined;

  const save = async () => {
    if (draft === null) return;
    if (!draft.text.trim()) return;
    setBusy(true);
    try {
      await chat.edit(m, toStored(draft.text, draft.mentions));
      setDraft(null);
    } catch (e) {
      await tellUser("Couldn't change the message", String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  };
  const del = async () => {
    if (
      !(await confirmAction({
        title: 'Are you sure you want to delete this message?',
        message: "It's deleted for everyone and can't be put back.",
        confirmLabel: 'Delete message',
      }))
    )
      return;
    try {
      await chat.remove(m);
    } catch (e) {
      await tellUser("Couldn't delete the message", String((e as Error).message ?? e));
    }
  };

  return (
    <div className={'chat-msg' + (mine ? ' mine' : '') + (!mine && mentionsUser(m.text, chat.myId) ? ' mentions-me' : '') + (draft !== null ? ' editing' : '') + (chat.isUnread(m) ? ' unread' : '')} data-msg={m.id} ref={seenRef}>
      <Avatar name={a.name} color={a.color} initials={a.initials} small />
      <div className="chat-body">
        <div className="chat-meta">
          <b>{mine ? 'You' : a.name}</b> <span className="muted small">{inChat ? timeLabel(m.createdAt) : dateTimeLabel(m.createdAt)}{m.editedAt ? ' · edited' : ''}</span>
        </div>
        {inChat && m.personId && (
          <button className="chat-about" disabled={!person} onClick={() => person && openCardComments(openPerson, person.id)} title={person ? 'Open this card at its comments' : undefined}>
            Comment on <span className="chat-about-name">{person ? displayName(person) : 'a card that was deleted'}</span>
          </button>
        )}
        {draft !== null ? (
          <>
            <p className="unfinished-msg" role="alert">
              Finish this first: click Save to keep your change, or Cancel.
            </p>
            <MentionInput
              max={LIMIT.chat}
              rows={2}
              value={draft}
              autoFocus
              aria-label="Change your message"
              onChange={setDraft}
              onCancel={() => setDraft(null)}
              onSubmit={isTouch ? undefined : () => void save()}
            />
            <div className="chat-actions">
              <button onClick={() => setDraft(null)} disabled={busy}>
                Cancel
              </button>
              <button className="primary" onClick={() => void save()} disabled={busy || !draft.text.trim()}>
                {busy ? 'Saving…' : 'Save'}
              </button>
            </div>
          </>
        ) : (
          <p className="chat-text">
            <MessageText text={m.text} />
          </p>
        )}
        {mine && draft === null && (
          <div className="chat-actions own">
            <button className="link" onClick={() => setDraft(toEditable(m.text))}>
              Edit
            </button>
            <button className="link danger" onClick={() => void del()}>
              Delete
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function Composer({ personId, placeholder }: { personId?: string; placeholder: string }) {
  const chat = useChat();
  const isTouch = useIsTouch();
  const key = personId ?? '';
  const [draft, setDraftState] = useState<MentionDraft>(() => drafts.get(key) ?? emptyDraft());
  const setDraft = (d: MentionDraft) => {
    setDraftState(d);
    if (d.text) drafts.set(key, d);
    else drafts.delete(key);
  };
  const [busy, setBusy] = useState(false);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!draft.text.trim() || busy) return;
    setBusy(true);
    try {
      await chat.send(toStored(draft.text, draft.mentions), personId);
      setDraft(emptyDraft());
    } catch (err) {
      await tellUser("Couldn't send the message", String((err as Error).message ?? err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="chat-composer" onSubmit={submit}>
      {/* Enter sends (Shift+Enter: new line); on phones the Enter key is for new lines and Send sends */}
      <MentionInput max={LIMIT.chat} rows={1} value={draft} placeholder={placeholder} aria-label={placeholder.replace('…', '')} onChange={setDraft} onSubmit={isTouch ? undefined : () => void submit()} />
      <button className="primary" type="submit" disabled={busy || !draft.text.trim()}>
        {busy ? 'Sending…' : 'Send'}
      </button>
    </form>
  );
}

/** A message's text, with @mentions shown by their current names; a card mention opens the card. */
function MessageText({ text }: { text: string }) {
  const { users, myId } = useChat();
  const { tree, openPerson } = useBoard();
  return (
    <>
      {parseMessage(text).map((s, i) => {
        if ('text' in s) return <Fragment key={i}>{s.text}</Fragment>;
        const { kind, id, label } = s.mention;
        if (kind === 'user') {
          const name = users[id]?.name ?? label;
          return (
            <span key={i} className={'mention is-user' + (id === myId ? ' me' : '')} title={id === myId ? 'You' : 'Uses the app'}>
              @{name}
            </span>
          );
        }
        const p = tree.people[id];
        if (!p)
          return (
            <span key={i} className="mention is-card gone" title="This card was deleted">
              @{label}
            </span>
          );
        return (
          <button key={i} type="button" className="mention is-card" title="Open this card at its comments" onClick={() => openCardComments(openPerson, id)}>
            @{displayName(p)}
          </button>
        );
      })}
    </>
  );
}
