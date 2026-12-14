/** A segmented choice (radio buttons styled as one bar), used by Studio's dialogs and live options. */
export function Seg<T extends string>({ name, value, options, onChange, small }: { name: string; value: T; options: { value: T; label: string; disabled?: boolean; title?: string }[]; onChange: (v: T) => void; small?: boolean }) {
  return (
    <div className={`st-seg ${small ? "is-small" : ""}`} role="radiogroup" aria-label={name}>
      {options.map((o) => (
        <label key={o.value} title={o.title}>
          <input type="radio" name={name} value={o.value} checked={value === o.value} disabled={o.disabled} onChange={() => onChange(o.value)} />
          {o.label}
        </label>
      ))}
    </div>
  );
}
