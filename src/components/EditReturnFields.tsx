import { useEffect, useRef, useState } from 'react';
import { FileJson, Film } from 'lucide-react';
import { readEditReturn, type EditReturn } from '../utils/editReturn';

interface Props {
  selected?: EditReturn;
  apply: (info: EditReturn) => void;
  clear: () => void;
  tool: string;
  changeTool: (value: string) => void;
  disabled: boolean;
}

/** Local copy preview. A manifest can never select a destination or a topic,
 * supply a video URL, or cause a form submission. */
export function EditReturnFields({ selected, apply, clear, tool, changeTool, disabled }: Props) {
  const [pending, setPending] = useState<EditReturn>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  const load = async (file: File) => {
    const current = ++generation.current;
    setPending(undefined);
    setLoading(true);
    setError('');
    try {
      const info = await readEditReturn(file);
      if (generation.current === current) setPending(info);
    } catch (e) {
      if (generation.current === current) setError(e instanceof Error ? e.message : 'Choose a Verio Forge editing manifest.');
    } finally {
      if (generation.current === current) setLoading(false);
    }
  };
  const editor = (
    <label className="field-label">
      Edited with (optional)
      <input
        type="text"
        list="ext-tool-suggestions"
        value={tool}
        maxLength={80}
        placeholder="OpenReel, Resolve, Premiere…"
        onChange={(e) => changeTool(e.target.value)}
        className="field-input mt-1"
      />
    </label>
  );
  if (selected)
    return (
      <fieldset
        disabled={disabled}
        className="rounded-xl border border-[var(--color-outline-variant)] p-3 text-sm min-w-0 space-y-2"
      >
        <div className="flex items-center justify-between gap-3">
          <strong className="flex gap-2 items-center">
            <Film aria-hidden="true" className="size-4 shrink-0" />
            Editing kit · Copy restored
          </strong>
          <button type="button" className="btn btn-outline btn-sm" onClick={clear}>
            Remove kit copy
          </button>
        </div>
        <div className="grid grid-cols-[1.6fr_1fr] items-start gap-4">
          {selected.requiredWording ? (
            <p className="break-words">
              <strong>Required wording</strong>
              <br />
              <bdi>{selected.requiredWording}</bdi>
              <span className="block mt-1 text-xs">Check it in the video. Verio Forge keeps this line in each post.</span>
            </p>
          ) : (
            <p>Watch the edit and check captions before publishing.</p>
          )}
          {editor}
        </div>
      </fieldset>
    );
  return (
    <details className="rounded-xl border border-[var(--color-outline-variant)] p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Bringing back an edit from OpenReel or another editor?</summary>
      <fieldset disabled={disabled} className="space-y-3 mt-3 min-w-0">
        <p>Upload the finished video above. Load manifest.json from the extracted kit to review its public copy.</p>
        <label className="field-label">
          <span className="flex gap-2 items-center">
            <FileJson aria-hidden="true" className="size-4" />
            Editing manifest (optional)
          </span>
          <input
            type="file"
            accept=".json,application/json"
            aria-label="Editing manifest"
            className="block w-full mt-2 text-sm"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (file) void load(file);
            }}
          />
        </label>
        {loading && <p role="status">Reading manifest…</p>}
        {error && (
          <p role="alert" className="text-xs text-[var(--color-error)]">
            {error}
          </p>
        )}
        {pending && (
          <div className="space-y-2 rounded-lg bg-[var(--color-surface-container-low)] p-3">
            <strong className="break-words">
              <bdi>{pending.title}</bdi>
            </strong>
            <p className="whitespace-pre-wrap break-words max-h-40 overflow-y-auto">
              <bdi>{pending.publicCopy}</bdi>
            </p>
            {!!pending.requiredWording && (
              <p className="break-words">
                Required wording · <bdi>{pending.requiredWording}</bdi>
              </p>
            )}
            <button type="button" className="btn btn-outline btn-sm" onClick={() => apply(pending)}>
              Use this title and copy
            </button>
          </div>
        )}
        {editor}
      </fieldset>
    </details>
  );
}
