import { useMemo, useState } from 'react';
import { Captions, Plus, Scissors, Trash2, Upload } from 'lucide-react';
import {
  canSplitCue,
  captionChanges,
  captionIssue,
  captionTranscript,
  captionsFor,
  MAX_CUES,
  parseSrt,
  roundSeconds,
  splitCue,
  srtIssue,
} from './captions';
import { ErrorLine, FileButton, IconButton, Modal, TextField, Toggle, useTask } from './common';
import type { Edit } from './editorState';
import { PlayerBar, Preview, usePlayback } from './Preview';
import { useCreative } from './studio';
import { splitCaptions, type CaptionCue } from './typography';

type Props = { edit: Edit; close: () => void };

function CueTime({
  label,
  value,
  now,
  duration,
  change,
}: {
  label: string;
  value: number;
  now: number;
  duration: number;
  change: (v: number) => void;
}) {
  return (
    <div>
      <label className="vc-field">
        {label} (seconds)
        <input
          type="number"
          min={0}
          max={duration}
          step=".001"
          value={Number.isFinite(value) ? value : ''}
          onChange={(e) => change(e.target.valueAsNumber)}
        />
      </label>
      <button className="vc-link" type="button" onClick={() => change(roundSeconds(now))}>
        Set {label.toLowerCase()} here
      </button>
    </div>
  );
}

function initialRows(edit: Edit) {
  const cues = captionsFor(edit.c);
  return cues.length
    ? cues.map((cue) => ({ ...cue, start: roundSeconds(cue.start), end: roundSeconds(cue.end) }))
    : [{ start: 0, end: edit.c.duration, text: '' }];
}

/** All timing changes are staged until Apply. One undo restores the previous
 * transcript, times and visibility together, including after a file import. */
export function CaptionEditor({ edit, close }: Props) {
  const { c } = edit;
  const { confirm, toast } = useCreative();
  const { busy, run, error, setError } = useTask();
  const [rows, setRows] = useState<CaptionCue[]>(() => initialRows(edit));
  const [show, setShow] = useState(c.captions);
  const [index, setIndex] = useState(0);
  const [modified, setModified] = useState(false);
  const clock = usePlayback(c);
  const issue = useMemo(() => captionIssue(rows, c.duration) || srtIssue(rows), [rows, c.duration]);
  const selected = rows[index];
  const preview = useMemo(
    () => ({ ...c, ...(issue ? {} : captionChanges(rows, c.duration)), captions: !issue }),
    [c, rows, issue],
  );
  const seek = (time: number) => clock.seek(Number.isFinite(time) ? time : 0);
  const jump = (i: number) => {
    setIndex(i);
    seek(rows[i].start);
  };
  const replace = (items: CaptionCue[], i: number, move = true) => {
    setRows(items);
    setIndex(i);
    setError('');
    setModified(true);
    if (move) seek(items[i].start);
  };
  const update = (patch: Partial<CaptionCue>) =>
    replace(
      rows.map((cue, i) => (i === index ? { ...cue, ...patch } : cue)),
      index,
      false,
    );
  const split = () => {
    const items = [...rows];
    items.splice(index, 1, ...splitCue(selected, clock.time));
    replace(items, index + 1);
  };
  const merge = () => {
    const next = rows[index + 1];
    const items = [...rows];
    items.splice(index, 2, {
      start: selected.start,
      end: next.end,
      text: [selected.text, next.text].filter(Boolean).join(' '),
    });
    replace(items, index);
  };
  const add = () => {
    const items = [...rows];
    const previous = items.filter((cue) => cue.end <= clock.time).length - 1;
    const start = roundSeconds(clock.time);
    const end = Math.min(start + 2, rows[previous + 1]?.start ?? c.duration);
    items.splice(previous + 1, 0, { start, end: roundSeconds(end), text: '' });
    replace(items, previous + 1);
  };
  const load = ([file]: File[]) =>
    run(async () => {
      clock.pause();
      if (file.size > 128 * 1024) throw new Error('Use a plain-text SRT file smaller than 128 KB.');
      const cues = parseSrt(await file.text(), c.duration);
      replace(cues, 0);
    });
  const cancel = async () => {
    clock.pause();
    if (
      modified &&
      !(await confirm({
        title: 'Discard caption edits?',
        body: 'Your current transcript and timings will stay as they were.',
        yes: 'Discard changes',
      }))
    )
      return;
    close();
  };
  const apply = () => {
    if (issue) return;
    const captions = rows.map(({ text, start, end }) => ({
      text: text.trim(),
      start: roundSeconds(start),
      end: roundSeconds(end),
    }));
    edit.change({ ...captionChanges(captions, c.duration), captions: show });
    close();
    toast(`Saved ${rows.length} timed ${rows.length === 1 ? 'caption' : 'captions'}. Your audio is unchanged.`);
  };
  const hasGap =
    !issue &&
    clock.time <= c.duration - 0.034 &&
    !rows.some((cue) => clock.time >= cue.start - 0.034 && clock.time < cue.end);
  return (
    <Modal title="Caption timing" wide locked={busy} onClose={cancel}>
      <div className="vc-stack vc-cue-sheet">
        <div className="vc-row">
          <p>Play the audio, pause on a word and set a start or end time.</p>
          <FileButton label="Import SRT" accept=".srt,application/x-subrip,text/plain" onFiles={load} disabled={busy}>
            <Upload size={15} />
            Import SRT
          </FileButton>
        </div>
        <div className="vc-cue-layout">
          <div>
            <div className="vc-full-preview">
              <Preview campaign={preview} clock={clock} resolution={720} />
            </div>
            <PlayerBar duration={c.duration} clock={clock} />
            <div className="vc-row">
              <small>Playhead {clock.time.toFixed(3)} s</small>
              <button type="button" className="vc-link" disabled={!hasGap || rows.length >= MAX_CUES} onClick={add}>
                <Plus size={15} />
                Add in gap
              </button>
            </div>
            <small>Preview includes captions while timing. The SRT file and the video use the same timings.</small>
          </div>
          <div className="vc-stack">
            <div className="vc-cues" role="group" aria-label="Caption list">
              {rows.map((cue, i) => (
                <button
                  type="button"
                  key={i}
                  aria-pressed={index === i}
                  data-playing={clock.time >= cue.start && clock.time < cue.end}
                  onClick={() => jump(i)}
                >
                  <span>{i + 1}</span>
                  <span>{Number.isFinite(cue.start) ? cue.start.toFixed(3) : '—'} s</span>
                  <bdi>{cue.text || 'New caption'}</bdi>
                </button>
              ))}
            </div>
            <div className="vc-row">
              <h3>
                Caption {index + 1} of {rows.length}
              </h3>
              <div className="vc-inline">
                <button
                  type="button"
                  className="vc-link"
                  disabled={!!issue || !canSplitCue(selected) || rows.length >= MAX_CUES}
                  onClick={split}
                >
                  <Scissors size={14} />
                  Split
                </button>
                <button type="button" className="vc-link" onClick={merge} disabled={index === rows.length - 1}>
                  Merge next
                </button>
                <IconButton
                  label="Remove caption"
                  disabled={rows.length === 1}
                  icon={Trash2}
                  onClick={() =>
                    replace(
                      rows.filter((_, i) => i !== index),
                      Math.min(index, rows.length - 2),
                    )
                  }
                />
              </div>
            </div>
            <TextField
              label="Caption text"
              lines={2}
              max={2000}
              value={selected.text}
              onChange={(text) => update({ text })}
            />
            <div className="vc-cue-times">
              <CueTime
                label="Start"
                duration={c.duration}
                value={selected.start}
                now={clock.time}
                change={(start) => update({ start })}
              />
              <CueTime
                label="End"
                duration={c.duration}
                value={selected.end}
                now={clock.time}
                change={(end) => update({ end })}
              />
            </div>
            <div className="vc-row">
              <small>{captionTranscript(rows).length} / 2,000 characters</small>
              <button
                type="button"
                className="vc-link"
                disabled={!captionTranscript(rows).trim()}
                onClick={() => replace(splitCaptions(captionTranscript(rows), c.duration), 0)}
              >
                Recalculate timing
              </button>
            </div>
          </div>
        </div>
        <ErrorLine text={error || issue} />
        <div className="vc-row">
          <Toggle
            label="Show captions in video"
            checked={show}
            onChange={(v) => {
              setModified(true);
              setShow(v);
            }}
          />
          <button type="button" className="vc-btn vc-primary" disabled={busy || !!issue} onClick={apply}>
            <Captions size={16} />
            Apply captions
          </button>
        </div>
        <small>
          Applying updates the transcript. Your recording stays intact. Check sync again if you change the voice or
          duration.
        </small>
      </div>
    </Modal>
  );
}
