import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useChat } from '../chat';
import { useBoard } from '../context';
import { LIMIT } from '../limits';
import { displayName } from '../model';
import type { ChatMessage, Person } from '../types';
import { confirmAction, tellUser } from './ConfirmDialog';
import { ChatIcon } from './Icons';
import { LimitedTextarea } from './Limited';
import { Avatar } from './Presence';
import { useIsTouch } from '../useMedia';

const DAY = 86_400_000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
function dayLabel(iso: string): string {
  const d = new Date(iso);
  const diff = Math.round((startOfDay(new Date()) - startOfDay(d)) / DAY);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
}
const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** The chat button for the top right: a speech bubble with a red count of unread messages. */
export function ChatButton({ onClick }: { onClick: () => void }) {
  const { unread } = useChat();
  return (
    <button className="chat-btn" onClick={onClick} title={unread ? `Chat: ${unread} new message${unread === 1 ? '' : 's'}` : 'Chat'} aria-label={unread ? `Chat, ${unread} unread` : 'Chat'}>
      <ChatIcon />
      <span className="label">Chat</span>
      {unread > 0 && <span className="chat-badge">{unread > 99 ? '99+' : unread}</span>}
    </button>
  );
}

/** The chat, as a panel on the right (the whole screen on phones). */
export function ChatPanel({ onClose }: { onClose: () => void }) {
  const chat = useChat();
  const { openPerson } = useBoard();
  // where "New" starts: what was unread when the chat was opened
  const [since] = useState(chat.lastRead);
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  useEffect(() => chat.markRead(), [chat.messages]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (atBottom.current) el.scrollTop = el.scrollHeight;
  }, [chat.messages]);
  useEffect(() => {
    const esc = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.confirm-backdrop') && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  return (
    <aside className="chat-panel" aria-label="Chat">
      <header className="chat-head">
        <h2>
          <ChatIcon /> Chat
        </h2>
        <button className="icon close-btn" onClick={onClose} aria-label="Close chat">
          <span className="close-x">✕</span>
          <span className="close-back">← Back to tree</span>
        </button>
      </header>
      <div
        className="chat-scroll"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {chat.messages.length ? (
          <MessageList
            messages={chat.messages}
            since={since}
            onOpenCard={(id) => {
              openPerson(id);
              if (window.matchMedia('(max-width: 640px)').matches) onClose();
            }}
          />
        ) : (
          <p className="muted chat-empty">
            No messages yet. Messages stay here, so people can catch up next time they're on, and comments on cards show here
            too.
          </p>
        )}
      </div>
      <Composer placeholder="Write a message…" />
    </aside>
  );
}

/** Comments on one card, at the bottom of its panel. */
export function CardComments({ person }: { person: Person }) {
  const chat = useChat();
  const list = chat.messages.filter((m) => m.personId === person.id);
  return (
    <details className="section card-comments" open={list.length > 0 || undefined}>
      <summary>
        Comments{list.length > 0 && <span className="muted small"> ({list.length})</span>}
      </summary>
      {list.length ? (
        <MessageList messages={list} />
      ) : (
        <p className="muted small">
          A note for the family about {displayName(person)}: a question, something to check, a memory. Comments also show in
          the chat.
        </p>
      )}
      <Composer personId={person.id} placeholder="Add a comment…" />
    </details>
  );
}

function MessageList({ messages, since, onOpenCard }: { messages: ChatMessage[]; since?: string | null; onOpenCard?: (personId: string) => void }) {
  const { myId } = useChat();
  const firstNew = since === undefined ? -1 : messages.findIndex((m) => m.authorId !== myId && (!since || m.createdAt > since));
  return (
    <ol className="chat-list">
      {messages.map((m, i) => {
        const day = dayLabel(m.createdAt);
        return (
          <li key={m.id} className="chat-row">
            {(i === 0 || dayLabel(messages[i - 1].createdAt) !== day) && <div className="chat-day">{day}</div>}
            {i === firstNew && i > 0 && <div className="chat-new">New</div>}
            <MessageItem m={m} onOpenCard={onOpenCard} />
          </li>
        );
      })}
    </ol>
  );
}

function MessageItem({ m, onOpenCard }: { m: ChatMessage; onOpenCard?: (personId: string) => void }) {
  const chat = useChat();
  const { tree } = useBoard();
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const a = chat.authorOf(m);
  const mine = m.authorId === chat.myId;
  const person = m.personId ? tree.people[m.personId] : undefined;

  const save = async () => {
    if (draft === null) return;
    if (!draft.trim()) return;
    setBusy(true);
    try {
      await chat.edit(m, draft);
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
    <div className={'chat-msg' + (mine ? ' mine' : '') + (draft !== null ? ' editing' : '')} data-msg={m.id}>
      <Avatar name={a.name} color={a.color} initials={a.initials} small />
      <div className="chat-body">
        <div className="chat-meta">
          <b>{mine ? 'You' : a.name}</b> <span className="muted small">{timeLabel(m.createdAt)}{m.editedAt ? ' · edited' : ''}</span>
        </div>
        {onOpenCard && m.personId && (
          <button className="chat-about" disabled={!person} onClick={() => person && onOpenCard(person.id)} title={person ? 'Open this card' : undefined}>
            {person ? `About ${displayName(person)}` : 'About a card that was deleted'}
          </button>
        )}
        {draft !== null ? (
          <>
            <p className="unfinished-msg" role="alert">
              Finish this first: click Save to keep your change, or Cancel.
            </p>
            <LimitedTextarea
              max={LIMIT.chat}
              rows={2}
              value={draft}
              autoFocus
              aria-label="Change your message"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setDraft(null);
                } else if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) {
                  e.preventDefault();
                  void save();
                }
              }}
            />
            <div className="chat-actions">
              <button onClick={() => setDraft(null)} disabled={busy}>
                Cancel
              </button>
              <button className="primary" onClick={() => void save()} disabled={busy || !draft.trim()}>
                {busy ? 'Saving…' : 'Save'}
              </button>
            </div>
          </>
        ) : (
          <p className="chat-text">{m.text}</p>
        )}
        {mine && draft === null && (
          <div className="chat-actions own">
            <button className="link" onClick={() => setDraft(m.text)}>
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
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await chat.send(text, personId);
      setText('');
    } catch (err) {
      await tellUser("Couldn't send the message", String((err as Error).message ?? err));
    } finally {
      setBusy(false);
    }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends (Shift+Enter: new line); on phones the Enter key is for new lines and Send sends
    if (e.key === 'Enter' && !e.shiftKey && !isTouch) {
      e.preventDefault();
      void submit();
    }
  };
  return (
    <form className="chat-composer" onSubmit={submit}>
      <LimitedTextarea max={LIMIT.chat} rows={1} value={text} placeholder={placeholder} aria-label={placeholder.replace('…', '')} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} />
      <button className="primary" type="submit" disabled={busy || !text.trim()}>
        {busy ? 'Sending…' : 'Send'}
      </button>
    </form>
  );
}
