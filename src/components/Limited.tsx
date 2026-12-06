import type { InputHTMLAttributes, TextareaHTMLAttributes } from 'react';
import { WARN_AT } from '../limits';

/**
 * Counts characters once a box is nearly full ("182 / 200") and says so when it is full. The browser's
 * maxLength stops typing and cuts a paste off at the limit.
 */
export function LengthHint({ length, max }: { length: number; max: number }) {
  if (length < max * WARN_AT) return null;
  const full = length >= max;
  return (
    <div className={'length-hint' + (full ? ' full' : '')} role={full ? 'status' : undefined}>
      {full ? `Limit reached: ${max.toLocaleString()} characters` : `${length.toLocaleString()} / ${max.toLocaleString()} characters`}
    </div>
  );
}

type InputProps = InputHTMLAttributes<HTMLInputElement> & { max: number };
type AreaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & { max: number };

export function LimitedInput({ max, ...rest }: InputProps) {
  return (
    <>
      <input {...rest} maxLength={max} />
      <LengthHint length={String(rest.value ?? '').length} max={max} />
    </>
  );
}

export function LimitedTextarea({ max, ...rest }: AreaProps) {
  return (
    <>
      <textarea {...rest} maxLength={max} />
      <LengthHint length={String(rest.value ?? '').length} max={max} />
    </>
  );
}
