import { useEffect, useId, useRef, useState } from 'react';
import {
  ArrowRight,
  CalendarDays,
  ChartNoAxesCombined,
  Clapperboard,
  ClipboardCheck,
  FileVideo,
  LayoutGrid,
  List,
  Search,
  Sparkles,
  Upload,
  type LucideIcon,
} from 'lucide-react';
import { type PipelineStage } from '../types/pipeline';
import type { TopicProvenance } from '../types/provenance';
import { fetchTopicProvenance } from '../utils/provenanceApi';
import { messageOf } from './client';
import { ErrorLine, Modal } from './common';
import type { Page, Production } from './studio';

type Entry = {
  title: string;
  type: string;
  icon: LucideIcon;
  keywords?: string;
  action: () => void | Promise<unknown>;
  verify?: {
    key: string;
    topicId: number;
    destination: (ledger: TopicProvenance | null) => Pick<Entry, 'type' | 'action'>;
  };
};

const stepLabel = {
  2: 'Script',
  3: 'Storyboard',
  4: 'Video & QA',
  5: 'Publishing',
} as const;

export function productionEntries(production: Production): Entry[] {
  const { open, listBriefs } = production;
  const shortcuts: [PipelineStage, string, LucideIcon, string][] = [
    ['home', 'Video production', Clapperboard, 'home studio'],
    [1, 'Production queue', List, 'the list topics add import briefs'],
    ['catalogue', 'Video catalogue', FileVideo, 'library masters videos'],
    ['calendar', 'Schedule & calendar', CalendarDays, 'upcoming scheduled posts'],
    ['analytics', 'Analytics', ChartNoAxesCombined, 'report results performance'],
    ['playbook', 'Playbook & QA rules', ClipboardCheck, 'retention checks'],
  ];
  return [
    ...shortcuts.map(([stage, title, icon, keywords]) => ({
      title,
      type: 'Go to',
      icon,
      keywords,
      action: () => open(stage),
    })),
    ...listBriefs().map(({ topic, stage, verify }) => {
      const destination = (next: keyof typeof stepLabel) => ({
        type: stepLabel[next],
        action: () => open(next, topic.id),
      });
      return {
        title: `#${topic.topicCode} · ${topic.title}`,
        icon: Clapperboard,
        keywords: `${topic.learningPearl} ${topic.status} brief video`,
        ...destination(stage),
        verify: verify && {
          key: verify.key,
          topicId: topic.id,
          destination: (ledger: TopicProvenance | null) => destination(verify.stageFor(ledger)),
        },
      };
    }),
  ];
}

export function useSearchShortcut() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.altKey || (!e.ctrlKey && !e.metaKey) || e.key.toLowerCase() !== 'k')
        return;
      if (document.querySelector('dialog[open], [aria-modal="true"], [role="menu"]')) return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, []);
  return [open, setOpen] as const;
}

export function ProductionSearch({
  production,
  close,
  go,
}: {
  production: Production;
  close: () => void;
  go: (page: Page) => void;
}) {
  return (
    <div className="vc" style={{ display: 'contents' }}>
      <SearchDialog
        close={close}
        placeholder="Search titles, brief numbers and tools"
        items={[
          { title: 'Create a campaign', type: 'Go to', icon: Sparkles, action: () => go('create') },
          { title: 'Campaigns', type: 'Go to', icon: LayoutGrid, action: () => go('campaigns') },
          { title: 'Upload a finished video', type: 'Open', icon: Upload, action: production.upload },
          ...productionEntries(production),
        ]}
      />
    </div>
  );
}

const folded = (value: string) =>
  value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

function checkBrief(topicId: number, cancel?: AbortSignal) {
  const timeout = AbortSignal.timeout(4000);
  return fetchTopicProvenance(topicId, {
    networkRetries: 0,
    signal: cancel ? AbortSignal.any([cancel, timeout]) : timeout,
  }).catch(() => null); // An unavailable ledger opens review, never an assumed approval.
}

export function SearchDialog({
  close,
  items,
  placeholder = 'Campaigns, briefs, templates and tools',
}: {
  close: () => void;
  items: Entry[];
  placeholder?: string;
}) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  const query = folded(search.trim());
  const words = query.split(/\s+/);
  const entries = items
    .flatMap((entry) => {
      const title = folded(entry.title);
      const all = title + ' ' + folded(entry.type + ' ' + (entry.keywords ?? ''));
      if (!words.every((word) => all.includes(word))) return [];
      const score = !query
        ? 0
        : title === query
          ? 4
          : title.startsWith(query) || title.startsWith('#' + query)
            ? 3
            : title.includes(query)
              ? 2
              : words.every((word) => title.includes(word))
                ? 1
                : 0;
      return [{ ...entry, score }];
    })
    .sort((a, b) => b.score - a.score);
  const active = Math.min(entries.length - 1, selected);
  useEffect(() => {
    ref.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, search]);
  // Check just the highlighted production. Opening a result with the mouse
  // can skip highlighting entirely. Both paths use the same review decision.
  const [checked, setChecked] = useState<{
    key: string;
    request: Promise<TopicProvenance | null>;
    ledger?: TopicProvenance | null;
  }>();
  const { key, topicId } = entries[active]?.verify ?? {};
  useEffect(() => {
    if (!key || !topicId) {
      setChecked(undefined);
      return;
    }
    const controller = new AbortController();
    const request = checkBrief(topicId, controller.signal);
    setChecked({ key, request });
    void request.then((ledger) => {
      if (!controller.signal.aborted) setChecked({ key, request, ledger });
    });
    return () => controller.abort();
  }, [key, topicId]);
  const label = ({ verify, type }: Entry) => {
    if (!verify) return type;
    if (verify.key !== key) return 'Video production';
    if (checked?.key !== key || checked?.ledger === undefined) return 'Checking…';
    return verify.destination(checked.ledger).type;
  };
  const pick = async (i: number) => {
    if (busy || !entries[i]) return;
    setBusy(true);
    try {
      const entry = entries[i];
      const check = entry.verify;
      const destination = check
        ? check.destination(await (checked?.key === check.key ? checked.request : checkBrief(check.topicId)))
        : entry;
      await destination.action();
      close();
    } catch (e) {
      setBusy(false);
      setError(messageOf(e));
    }
  };
  return (
    <Modal title="Search Verio Forge" onClose={close} locked={busy}>
      <div className="vc-stack">
        <label className="vc-search">
          <Search size={17} aria-hidden="true" />
          <input
            data-initial-focus
            type="search"
            role="combobox"
            aria-expanded="true"
            aria-controls={id}
            aria-autocomplete="list"
            aria-activedescendant={active >= 0 ? id + '-' + active : undefined}
            value={search}
            placeholder={placeholder}
            aria-label="Search Verio Forge"
            readOnly={busy}
            onChange={(e) => {
              setSearch(e.target.value);
              setSelected(0);
              setError('');
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || busy) return;
              if (e.key === 'Escape') {
                e.preventDefault();
                close();
              }
              if (e.key === 'Enter') {
                e.preventDefault();
                void pick(active);
              }
              if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
                e.preventDefault();
                setSelected(Math.max(0, Math.min(entries.length - 1, active + (e.key === 'ArrowUp' ? -1 : 1))));
              }
            }}
          />
        </label>
        <ErrorLine text={error} />
        <div className="vc-options" id={id} ref={ref} role="listbox" aria-label="Search results" aria-busy={busy}>
          {entries.map(({ title, icon: Icon }, i) => (
            <button
              type="button"
              id={id + '-' + i}
              key={i}
              role="option"
              tabIndex={-1}
              aria-selected={active === i}
              className={active === i ? 'is-selected' : ''}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void pick(i)}
            >
              <Icon size={17} aria-hidden="true" />
              <span>{title}</span>
              <small>{label(entries[i])}</small>
              {active === i && <ArrowRight size={15} aria-hidden="true" />}
            </button>
          ))}
        </div>
        <small role="status">
          {error
            ? ''
            : busy
              ? 'Opening…'
              : entries.length
                ? `${entries.length} ${entries.length === 1 ? 'result' : 'results'} · ↑ ↓ to move · Enter to open`
                : 'No matches. Try a title, number or tool.'}
        </small>
      </div>
    </Modal>
  );
}
