interface JobProgressBarProps {
  percent: number | null;
  valueText: string;
  labelledBy: string;
}

export function JobProgressBar({ percent, valueText, labelledBy }: JobProgressBarProps) {
  const determinate = percent !== null;
  const clamped = determinate ? Math.min(100, Math.max(0, percent)) : 0;
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={determinate ? Math.round(clamped) : undefined}
      aria-valuetext={valueText}
      aria-labelledby={labelledBy}
      className="relative h-2 w-full overflow-hidden rounded-full bg-[var(--color-outline-variant)]"
    >
      {determinate ? (
        <div
          className="h-full rounded-full bg-[var(--color-tertiary)] transition-[width] duration-[400ms] ease-out motion-reduce:transition-none"
          style={{ width: `${clamped}%` }}
        />
      ) : (
        <div className="h-full w-[30%] rounded-full bg-[var(--color-tertiary)] animate-[job-slide_1.6s_linear_infinite] motion-reduce:animate-none motion-reduce:w-full motion-reduce:opacity-40" />
      )}
    </div>
  );
}
