import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { editFields } from './captions';
import { campaignSchema, type Campaign, type Project, type Shot } from './model';
import { messageOf } from './client';
import { useCreative } from './studio';

export type SaveHook = RefObject<(() => Promise<void>) | null>;

export function useDocument(project: Project, flush: SaveHook) {
  const { client, saved } = useCreative();
  const [value, setValue] = useState(project.content);
  const [state, setState] = useState<'saved' | 'saving' | 'changed' | 'error'>('saved');
  const [error, setError] = useState('');
  const current = useRef(project);
  const latest = useRef(value);
  const queue = useRef<Promise<Project> | null>(null);
  const past = useRef<Campaign[]>([]);
  const future = useRef<Campaign[]>([]);
  const previousEdit = useRef({ key: '', time: 0 });
  const onCommit = useRef(saved);
  onCommit.current = saved;
  const accept = useCallback((doc: Project) => {
    current.current = doc;
    onCommit.current(doc);
  }, []);
  // At most one write per open editor. If the user keeps typing during the
  // request, persist their latest snapshot against the returned revision.
  const save = useCallback(async (): Promise<Project> => {
    if (queue.current) return queue.current;
    if (latest.current === current.current.content) {
      setState('saved');
      setError('');
      return current.current;
    }
    setState('saving');
    const work = async () => {
      while (latest.current !== current.current.content) {
        const c = latest.current;
        const valid = campaignSchema.safeParse(c);
        if (!valid.success) {
          const first = valid.error.issues[0];
          throw new Error('Check ' + (first.path.join(' ') || 'variant names') + '. ' + first.message);
        }
        const doc = await client.save(current.current.id, c, current.current.revision);
        accept({ ...doc, content: c });
      }
      setState('saved');
      setError('');
      return current.current;
    };
    queue.current = work()
      .catch((e) => {
        setError(messageOf(e));
        setState('error');
        throw e;
      })
      .finally(() => {
        queue.current = null;
      });
    return queue.current;
  }, [client, accept]);
  useLayoutEffect(() => {
    flush.current = async () => {
      await save();
    };
    return () => {
      flush.current = null;
    };
  }, [save, flush]);
  useEffect(() => {
    if (value === current.current.content) return;
    const id = setTimeout(() => {
      void save().catch(() => {});
    }, 780);
    return () => clearTimeout(id);
  }, [value, save]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (latest.current !== current.current.content) {
        e.preventDefault();
        e.returnValue = true;
      }
    };
    const hide = () => {
      if (document.hidden) void save().catch(() => {});
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [save]);
  const update = (next: Campaign) => {
    latest.current = next;
    setValue(next);
    setState(next === current.current.content ? 'saved' : 'changed');
    if (next === current.current.content) setError('');
  };
  const replace = (content: Campaign, key = '') => {
    const timestamp = Date.now();
    if (!key || key !== previousEdit.current.key || timestamp - previousEdit.current.time > 750) {
      past.current = [...past.current.slice(-49), latest.current];
    }
    previousEdit.current = { key, time: timestamp };
    future.current = [];
    update(content);
  };
  const change = (patch: Partial<Campaign>, key = '') => replace(editFields(latest.current, patch), key);
  const shot = (index: number, patch: Partial<Shot>) =>
    change(
      {
        shots: latest.current.shots.map((item, i) => (index === i ? { ...item, ...patch } : item)),
      },
      index + ':' + Object.keys(patch).join(),
    );
  const step = (undo: boolean) => {
    const next = (undo ? past : future).current.pop();
    if (!next) return;
    (undo ? future : past).current.push(latest.current);
    previousEdit.current.key = '';
    update(next);
  };
  const approve = async () => {
    const doc = await save();
    const approved = await client.approve(doc);
    if (current.current.revision === doc.revision) accept({ ...approved, content: doc.content });
    return approved;
  };
  return {
    restore: replace,
    id: project.id,
    c: value,
    change,
    shot,
    state,
    error,
    save,
    approve,
    accept,
    latest,
    undo: () => step(true),
    redo: () => step(false),
    canUndo: !!past.current.length,
    canRedo: !!future.current.length,
    approved: latest.current === current.current.content ? current.current.approved : null,
    revision: current.current.revision,
  };
}
export type Edit = ReturnType<typeof useDocument>;
