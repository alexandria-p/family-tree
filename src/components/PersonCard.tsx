import { memo, type CSSProperties } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { useBoard } from '../context';
import { useChat } from '../chat';
import { ChatIcon } from './Icons';
import { displayName, isImage, lifespan, resolveDoc, viewFileId } from '../model';
import { useFileUrl } from '../storage';
import { Avatar } from './Presence';

export type PersonNode = Node<{ personId: string }, 'person'>;

const genderMark = { female: '♀', male: '♂', other: '⚥', unknown: '' } as const;

function PersonCardImpl({ id, selected }: NodeProps<PersonNode>) {
  const { tree, peers, openPersonId } = useBoard();
  const { messages, isUnread } = useChat();
  const p = tree.people[id];
  const own = p?.documents.find((d) => d.id === p.profileDocId);
  const shown = own && resolveDoc(tree, own); // may be a photo kept on another card
  const profileDoc = shown && isImage(shown.mime) ? shown : undefined;
  const photo = useFileUrl(profileDoc ? viewFileId(profileDoc) : undefined);
  if (!p) return null;

  const viewers = peers.filter((x) => x.openPersonId === id);
  const outline = viewers[0]?.color;
  const docCount = p.documents.length;
  const onCard = messages.filter((m) => m.personId === id);
  const comments = onCard.length;
  const newComments = onCard.filter(isUnread).length;

  return (
    <div
      className={`card gender-${p.gender}${selected || openPersonId === id ? ' selected' : ''}${outline ? ' peer-open' : ''}`}
      style={outline ? ({ '--peer': outline } as CSSProperties) : undefined}
    >
      {(['top', 'bottom', 'left', 'right'] as const).map((side) => (
        <Handle
          key={side}
          id={side}
          type="source"
          position={{ top: Position.Top, bottom: Position.Bottom, left: Position.Left, right: Position.Right }[side]}
        />
      ))}
      {viewers.length > 0 && (
        <div className="card-peers">
          {viewers.map((v) => (
            <Avatar key={v.id} name={v.name} color={v.color} initials={v.initials} small title={`${v.name} ${v.field ? 'is editing' : 'has this open'}`} />
          ))}
          {viewers.some((v) => v.field) && <span className="card-peers-editing">editing…</span>}
        </div>
      )}
      <div className="card-photo">
        {photo ? <img src={photo} alt="" draggable={false} /> : <span>{genderMark[p.gender] || '?'}</span>}
      </div>
      {newComments > 0 && (
        <span className="card-new-comments" title={`${newComments} new comment${newComments > 1 ? 's' : ''}`}>
          {newComments > 99 ? '99+' : newComments} new
        </span>
      )}
      <div className="card-body">
        <div className="card-name">
          {displayName(p)}
          {genderMark[p.gender] && <span className="card-gender">{genderMark[p.gender]}</span>}
        </div>
        {p.maidenName && <div className="card-maiden">née {p.maidenName}</div>}
        <div className="card-dates">{lifespan(p) || <em>dates unknown</em>}</div>
      </div>
      {(docCount > 0 || comments > 0) && (
        <div className="card-badges">
          {comments > 0 && (
            <span className={'card-comment-count' + (newComments ? ' has-new' : '')} title={`${comments} comment${comments > 1 ? 's' : ''}${newComments ? `, ${newComments} new` : ''}`}>
              <ChatIcon />
              <span>{comments}</span>
            </span>
          )}
          {docCount > 0 && (
            <span className="card-clip" title={`${docCount} attachment${docCount > 1 ? 's' : ''}`}>
              📎<span>{docCount}</span>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export const PersonCard = memo(PersonCardImpl);
