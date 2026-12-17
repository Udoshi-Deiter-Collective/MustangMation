import { useEffect, useRef } from 'react';

export function AccessDenied({ onBack }: { onBack: () => void }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, []);
  return (
    <main className="min-h-screen bg-[var(--color-background)] p-8 text-[var(--color-on-surface)]">
      <section className="ember-card max-w-xl mx-auto p-12 space-y-4">
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] outline-none"
        >
          Admin access required
        </h1>
        <p className="text-sm text-[var(--color-on-surface-variant)]">
          Your account is an editor. Editors can do all production work and publishing. Ask an admin if you need credentials, users, Import or Export.
        </p>
        <button type="button" className="btn btn-outline" onClick={onBack}>
          Back to studio
        </button>
      </section>
    </main>
  );
}
