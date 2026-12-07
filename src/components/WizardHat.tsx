/** Outlined wizard's hat with a question mark on it: the tutorial button's icon. */
export function WizardHat({ className = 'wizard-hat' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 64 64" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {/* brim */}
      <ellipse cx="32" cy="53" rx="28" ry="7" />
      {/* cone, with its tip curling over to the right */}
      <path d="M15 52 L27 13 C30 5 40 2 53 3 C45 6 40.5 11 40.5 19 L49 52" fill="var(--hat-fill, #fff)" />
      {/* question mark */}
      <path d="M26 27 C26 19.5 38 19.5 38 27 C38 32 32 32 32 37" strokeWidth="3.6" />
      <circle cx="32" cy="44" r="0.6" fill="currentColor" strokeWidth="3.6" />
    </svg>
  );
}
