import { useMemo, useState } from 'react';
import { Captions, StepBack, StepForward, Plus, Scissors, Trash2, Upload } from 'lucide-react';
import {
  alignCaptions,
  captionGap,
  captionMarker,
  canSplitCue,
  captionChanges,
  captionIssue,
  captionTranscript,
  captionsFor,
  MAX_CUES,
  parseSrt,
  roundSeconds,
  splitCue,
  stepCaptionFrame,
  srtIssue,
} from './captions';
import { ErrorLine, FileButton, IconButton, Modal, TextField, Toggle, useTask } from './common';
import { CaptionScrubber } from './CaptionScrubber';
import type { VoiceLevels } from './mix';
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
      <button className="vc-link" type="button" onClick={() => change(captionMarker(now))}>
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
  const [levels, setLevels] = useState<VoiceLevels>();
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
  const gap = !issue && captionGap(rows, clock.time, c.duration);
  const add = () => {
    if (!gap) return;
    const items = [...rows];
    items.splice(gap.index, 0, gap.cue);
    replace(items, gap.index);
  };
  const align = () => {
    clock.pause();
    try {
      replace(alignCaptions(rows, index, clock.time, c.duration), index, false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Choose a time within the video.');
    }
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
              <Preview campaign={preview} clock={clock} resolution={720} onVoiceLevels={setLevels} />
            </div>
            <PlayerBar
              duration={c.duration}
              clock={clock}
              scrubber={
                <CaptionScrubber
                  clock={clock}
                  duration={c.duration}
                  voice={c.voice}
                  levels={levels}
                  cues={rows}
                  selected={index}
                />
              }
            />
            <div className="vc-row">
              <div className="vc-inline">
                <IconButton
                  label="Previous frame"
                  icon={StepBack}
                  disabled={clock.time <= 0}
                  onClick={() => clock.seek(stepCaptionFrame(clock.time, -1, c.duration))}
                />
                <small>Playhead {captionMarker(clock.time).toFixed(3)} s</small>
                <IconButton
                  label="Next frame"
                  icon={StepForward}
                  disabled={clock.time >= c.duration}
                  onClick={() => clock.seek(stepCaptionFrame(clock.time, 1, c.duration))}
                />
              </div>
              <button type="button" className="vc-link" disabled={!gap || rows.length >= MAX_CUES} onClick={add}>
                <Plus size={15} />
                Add in gap
              </button>
            </div>
            <div className="vc-row">
              <button
                type="button"
                className="vc-link"
                disabled={!!issue || busy || captionMarker(clock.time) === selected.start}
                onClick={align}
              >
                Shift all to start caption {index + 1} here
              </button>
              <small>← → Step one frame</small>
            </div>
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
          This preview shows captions while you edit. Applying updates the transcript and timings. Your recording stays
          intact.
        </small>
      </div>
    </Modal>
  );
}
