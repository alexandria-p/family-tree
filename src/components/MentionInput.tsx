import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type TextareaHTMLAttributes } from 'react';
import { useChat } from '../chat';
import { useBoard } from '../context';
import { activeQuery, matchOptions, type Mention, type MentionOption } from '../mentions';
import { displayName, lifespan } from '../model';
import { LengthHint } from './Limited';
import { Avatar } from './Presence';

/** What's in a message box: the text as shown ("@Name") and the mentions picked from the list. */
export interface MentionDraft {
  text: string;
  mentions: Mention[];
}
export const emptyDraft = (): MentionDraft => ({ text: '', mentions: [] });

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange' | 'onSubmit'> & {
  max: number;
  value: MentionDraft;
  onChange: (d: MentionDraft) => void;
  /** Enter (not Shift+Enter) with the list closed. */
  onSubmit?: () => void;
  /** Esc with the list closed. */
  onCancel?: () => void;
};

/** All the people and cards that can be @mentioned: people using the app first, then the tree's cards. */
function useMentionOptions(): MentionOption[] {
  const { users, myId } = useChat();
  const { tree } = useBoard();
  return useMemo(() => {
    const people: MentionOption[] = Object.entries(users)
      .filter(([id]) => id !== myId)
      .map(([id, u]) => ({ kind: 'user', id, label: u.name, detail: 'Uses the app', color: u.color, initials: u.initials }));
    const cards: MentionOption[] = Object.values(tree.people).map((p) => ({ kind: 'card', id: p.id, label: displayName(p), detail: lifespan(p) || 'Index card' }));
    return [...people, ...cards];
  }, [users, myId, tree.people]);
}

/**
 * A message box where "@" brings up a list of people using the app and index cards, narrowed as you type.
 * ↑/↓ move the highlight, Tab (or Enter) adds the highlighted one, Esc closes the list.
 */
export function MentionInput({ max, value, onChange, onSubmit, onCancel, onKeyDown, ...rest }: Props) {
  const all = useMentionOptions();
  const ref = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  // "@" positions the list was closed for (Esc), so it doesn't pop back up while typing on
  const [dismissed, setDismissed] = useState<number | null>(null);

  const q = activeQuery(value.text, caret);
  const matches = q && q.start !== dismissed ? matchOptions(all, q.query) : [];
  const open = matches.length > 0;
  const hi = Math.min(active, matches.length - 1);

  // after a name is put in: the caret goes after it (straight after the render, before the next key press)
  const caretTo = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (caretTo.current === null || !el) return;
    el.focus();
    el.setSelectionRange(caretTo.current, caretTo.current);
    caretTo.current = null;
  });
  const track = () => setCaret(ref.current?.selectionStart ?? 0);
  const pick = (o: MentionOption) => {
    if (!q) return;
    const insert = '@' + o.label + ' ';
    const text = value.text.slice(0, q.start) + insert + value.text.slice(caret);
    if (text.length > max) return;
    const at = q.start + insert.length;
    const mentions = [...value.mentions.filter((m) => !(m.label === o.label && m.kind === o.kind)), { kind: o.kind, id: o.id, label: o.label }];
    onChange({ text, mentions });
    setDismissed(q.start); // done with this "@" (its name still matches, so the list would stay open)
    setCaret(at);
    setActive(0);
    caretTo.current = at;
  };

  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = matches.length;
        setActive((hi + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
        return;
      }
      if ((e.key === 'Tab' && !e.shiftKey) || e.key === 'Enter') {
        e.preventDefault();
        pick(matches[hi]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setDismissed(q!.start);
        return;
      }
    }
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    if (e.key === 'Escape' && onCancel) {
      e.stopPropagation();
      onCancel();
    } else if (e.key === 'Enter' && !e.shiftKey && onSubmit) {
      e.preventDefault();
      onSubmit();
    }
  };

  return (
    <div className="mention-wrap">
      {open && (
        <ul className="mention-list" id={listId} role="listbox" aria-label="Mention someone or a card">
          {matches.map((o, i) => (
            <li
              key={o.kind + o.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === hi}
              className={'mention-opt is-' + o.kind + (i === hi ? ' active' : '')}
              onMouseDown={(e) => {
                e.preventDefault(); // keep the text box focused
                pick(o);
              }}
              onMouseEnter={() => setActive(i)}
            >
              {o.kind === 'user' ? <Avatar name={o.label} color={o.color ?? '#868e96'} initials={o.initials} small /> : <span className="mention-card-icon" aria-hidden="true" />}
              <span className="mention-name">{o.label}</span>
              <span className="muted small mention-detail">{o.detail}</span>
              {i === hi && <kbd className="mention-key">Tab</kbd>}
            </li>
          ))}
        </ul>
      )}
      <textarea
        {...rest}
        ref={ref}
        maxLength={max}
        value={value.text}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${hi}` : undefined}
        onChange={(e) => {
          const text = e.target.value;
          setCaret(e.target.selectionStart ?? text.length);
          setActive(0);
          if (dismissed !== null && text[dismissed] !== '@') setDismissed(null);
          onChange({ text, mentions: value.mentions });
        }}
        onSelect={track}
        onClick={track}
        onKeyDown={keys}
        onBlur={(e) => {
          setDismissed(q?.start ?? null);
          rest.onBlur?.(e);
        }}
        onFocus={(e) => {
          setDismissed(null);
          track();
          rest.onFocus?.(e);
        }}
      />
      <LengthHint length={value.text.length} max={max} />
    </div>
  );
}
