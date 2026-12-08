import type { FuzzyDate } from '../types';
import { MONTHS } from '../model';

const num = (v: string) => (v === '' ? undefined : Number(v));

export function FuzzyDateInput({ value, onChange }: { value: FuzzyDate; onChange: (d: FuzzyDate) => void }) {
  const set = (patch: Partial<FuzzyDate>) => {
    const next = { ...value, ...patch };
    (Object.keys(next) as (keyof FuzzyDate)[]).forEach((k) => next[k] === undefined && delete next[k]);
    onChange(next);
  };
  return (
    <div className="fdate">
      <input
        type="number"
        placeholder="Day"
        min={1}
        max={31}
        value={value.day ?? ''}
        onChange={(e) => set({ day: num(e.target.value) })}
        aria-label="Day"
      />
      <select className={value.month ? undefined : 'empty'} value={value.month ?? ''} onChange={(e) => set({ month: num(e.target.value) })} aria-label="Month">
        <option value="">Month</option>
        {MONTHS.map((m, i) => (
          <option key={m} value={i + 1}>
            {m}
          </option>
        ))}
      </select>
      <input
        type="number"
        placeholder="Year"
        value={value.year ?? ''}
        onChange={(e) => set({ year: num(e.target.value) })}
        aria-label="Year"
        className="year"
      />
      <label className="est" title="Mark this date as estimated">
        <input type="checkbox" checked={!!value.estimated} onChange={(e) => set({ estimated: e.target.checked || undefined })} />
        est.
      </label>
    </div>
  );
}
