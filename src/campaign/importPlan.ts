import { resultSchema, variantSchema, type Campaign, type Result, type Variant } from './model';

type Import = { kind: 'creative'; rows: Variant[] } | { kind: 'performance'; rows: Result[] };
export type Strategy = 'update' | 'replace';
const id = (row: { key: string }) => row.key.toLowerCase();

/** A performance row belongs to the exact creative it measured. Keep the original
 * spelling of matched IDs so reports, exported files and links remain stable. */
export function importPlan(c: Campaign, input: Import, strategy: Strategy) {
  const replace = strategy === 'replace';
  const removed: string[] = [];
  const changed: string[] = [];
  const added: string[] = [];
  const cleared: string[] = [];
  function reconcile<T extends { key: string }>(current: T[], incoming: T[], canonical: (row: T) => string) {
    const byId = new Map(current.map((row) => [id(row), row]));
    const updates = new Map<string, T>();
    for (const next of incoming) {
      const previous = byId.get(id(next));
      const value = previous ? { ...next, key: previous.key } : next;
      if (!previous) added.push(value.key);
      else if (canonical(previous) !== canonical(value)) changed.push(value.key);
      else {
        updates.set(id(value), previous);
        continue;
      }
      updates.set(id(value), value);
    }
    const output: T[] = [];
    for (const old of current) {
      const replacement = updates.get(id(old));
      if (!replacement && replace) {
        removed.push(old.key);
        continue;
      }
      output.push(replacement ?? old);
    }
    for (const [key, row] of updates) if (!byId.has(key)) output.push(row);
    return output;
  }
  let { variants, results } = c;
  if (input.kind === 'creative') {
    variants = reconcile(variants, input.rows, (v) => JSON.stringify(variantSchema.parse(v)));
    const stale = new Set([...removed, ...changed].map((key) => key.toLowerCase()));
    results = results.filter((row) => {
      if (!stale.has(id(row))) return true;
      cleared.push(row.key);
      return false;
    });
  } else {
    results = reconcile(results, input.rows, (r) => JSON.stringify(resultSchema.parse(r)));
  }
  const size = new TextEncoder().encode(JSON.stringify({ ...c, variants, results })).byteLength;
  const issue =
    variants.length > 100
      ? 'This update would create ' + variants.length + ' variants. Keep up to 100 per campaign.'
      : size > 160_000
        ? 'The combined text is too large for a campaign. Shorten fields or import fewer rows.'
        : '';
  const key = input.rows[0]?.key;
  const selection = key ? variants.find((row) => id(row) === key.toLowerCase())?.key : undefined;
  return {
    variants,
    results,
    selection,
    removed,
    changed,
    added,
    cleared,
    issue,
    identical: added.length + removed.length + changed.length === 0,
  };
}
