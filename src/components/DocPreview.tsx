import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatDate, isImage, type ShownDoc } from '../model';
import { useFileUrl } from '../storage';

/** What can be shown in the page itself (anything else: a download link). */
const kindOf = (mime = '') =>
  isImage(mime)
    ? 'image'
    : mime === 'application/pdf' || mime === 'text/plain'
      ? 'frame'
      : mime.startsWith('audio/')
        ? 'audio'
        : mime.startsWith('video/')
          ? 'video'
          : 'other';

/** A larger look at a document's file, without leaving the card. Esc, ✕ or clicking outside closes it. */
export function DocPreview({ doc, onClose }: { doc: ShownDoc; onClose: () => void }) {
  // the original (full size); if the browser can't show it (e.g. HEIC), the display copy
  const [useCopy, setUseCopy] = useState(false);
  const url = useFileUrl(doc.fileId);
  const copyUrl = useFileUrl(useCopy ? doc.thumbId : undefined);
  const kind = kindOf(doc.mime);
  const title = doc.name || doc.fileName || 'Document';
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), onClose());
    document.addEventListener('keydown', esc, true);
    return () => document.removeEventListener('keydown', esc, true);
  }, [onClose]);

  return createPortal(
    <div className="modal-backdrop preview-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal preview-modal" role="dialog" aria-label={`Preview: ${title}`}>
        <div className="preview-head">
          <div>
            <h2>{title}</h2>
            <div className="muted small">
              {[formatDate(doc.date), doc.fileName, doc.from && `from ${doc.from.name}'s card`].filter(Boolean).join(' · ')}
            </div>
          </div>
          <button className="preview-close" onClick={onClose} aria-label="Close preview">
            ✕
          </button>
        </div>
        <div className={`preview-body preview-${kind}`}>
          {!url ? (
            <p className="muted">Loading…</p>
          ) : kind === 'image' ? (
            <img src={useCopy && copyUrl ? copyUrl : url} alt={title} onError={() => doc.thumbId && setUseCopy(true)} />
          ) : kind === 'frame' ? (
            <iframe src={url} title={title} />
          ) : kind === 'audio' ? (
            <audio src={url} controls />
          ) : kind === 'video' ? (
            <video src={url} controls />
          ) : (
            <p className="muted">This kind of file can't be shown here. Download it to open it.</p>
          )}
        </div>
        {doc.note && <p className="small doc-note">{doc.note}</p>}
        <div className="modal-actions">
          {url && (
            <>
              <a className="button-link" href={url} target="_blank" rel="noreferrer">
                Open in a new tab
              </a>
              <a className="button-link" href={url} download={doc.fileName || title}>
                Download
              </a>
            </>
          )}
          <span className="spacer" />
          <button className="primary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
