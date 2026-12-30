import { useState } from 'react';
import type { PublishPlatformId } from '../types/admin';
import type { PublishingPackage } from '../types/pipeline';
import {
  captionFor,
  postLimit,
  postIssue,
  publishText,
  setCaption,
  sharedCaption,
  POST_CHANNELS,
  POST_LABELS,
} from '../utils/platformCopy';

interface Props {
  pkg: PublishingPackage;
  onEdit: (next: PublishingPackage) => void;
  required?: string;
  busy: boolean;
  simple?: boolean;
}

export function PublishCopyEditor({ pkg, onEdit, required = '', busy, simple }: Props) {
  const same = POST_CHANNELS.every((id) => captionFor(pkg, id) === pkg.youtubeShorts.description);
  const [individual, setIndividual] = useState(!same);
  const [expanded, setExpanded] = useState(false);
  const [sharing, setSharing] = useState<PublishPlatformId>();
  const errors = POST_CHANNELS.map((id) => postIssue(pkg, id, required)).filter(Boolean);
  const custom = !simple || individual || !same;
  const fields = (
    <fieldset disabled={busy} className="space-y-4 min-w-0">
      <legend className="sr-only">Channel copy</legend>
      {required && (
        <div className="ember-alert ember-alert-info">
          <div className="min-w-0">
            <p className="text-sm font-semibold">Include this wording in every post</p>
            <p className="text-sm whitespace-pre-line break-words" dir="auto">
              {required}
            </p>
          </div>
        </div>
      )}
      <label className="block text-sm font-medium">
        YouTube title
        <input
          className="field-input mt-1"
          dir="auto"
          value={pkg.youtubeShorts.title}
          onChange={(e) => onEdit({ ...pkg, youtubeShorts: { ...pkg.youtubeShorts, title: e.target.value } })}
        />
      </label>
      {simple && (
        <>
          <label className="flex gap-2 items-center text-sm">
            <input
              type="checkbox"
              checked={custom}
              onChange={(e) => {
                if (!same && !e.target.checked) setSharing('youtube');
                else {
                  setSharing(undefined);
                  setIndividual(e.target.checked);
                }
              }}
            />
            Customize each channel
          </label>
          {!same && sharing && (
            <div className="space-y-3 rounded-xl bg-[var(--color-surface-container)] p-4">
              <label className="block text-sm font-medium">
                Choose a description for all destinations
                <select
                  className="field-input mt-1"
                  value={sharing}
                  onChange={(e) => setSharing(e.target.value as PublishPlatformId)}
                >
                  {POST_CHANNELS.map((id) => (
                    <option key={id} value={id}>
                      {POST_LABELS[id]}
                    </option>
                  ))}
                </select>
              </label>
              <p dir="auto" className="whitespace-pre-wrap break-words text-sm">
                {captionFor(pkg, sharing)}
              </p>
              <p className="text-xs">
                Applying this text replaces the four descriptions. The title, related video and pinned comment stay
                separate.
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled={!captionFor(pkg, sharing).trim()}
                  onClick={() => {
                    onEdit(sharedCaption(pkg, captionFor(pkg, sharing)));
                    setSharing(undefined);
                    setIndividual(false);
                  }}
                >
                  Use this description for all
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSharing(undefined)}>
                  Keep separate
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {custom ? (
        <div className="grid grid-cols-2 gap-4">
          {POST_CHANNELS.map((id) => {
            const problem = postIssue(pkg, id, required);
            const name = POST_LABELS[id] + (id === 'youtube' ? ' description' : ' caption');
            return (
              <div key={id} className="min-w-0">
                <label className="block text-sm font-medium">
                  {name}
                  <textarea
                    aria-label={name}
                    className="field-textarea mt-1"
                    dir="auto"
                    value={captionFor(pkg, id)}
                    rows={4}
                    aria-invalid={!!problem}
                    onChange={(e) => onEdit(setCaption(pkg, id, e.target.value))}
                  />
                </label>
                <div className="flex justify-between items-start gap-3 text-xs mt-1 text-[var(--color-on-surface-variant)]">
                  <span>
                    {publishText(pkg, id).length} / {postLimit(id)}
                  </span>
                  {required && !captionFor(pkg, id).includes(required) && (
                    <button
                      type="button"
                      className="ember-link"
                      onClick={() =>
                        onEdit(
                          setCaption(pkg, id, [captionFor(pkg, id).trimEnd(), required].filter(Boolean).join('\n')),
                        )
                      }
                    >
                      Restore required wording
                    </button>
                  )}
                </div>
                {problem && <p className="mt-1 text-xs text-[var(--color-error)]">{problem}</p>}
              </div>
            );
          })}
          <label className="block text-sm font-medium">
            TikTok pinned comment (manual)
            <textarea
              className="field-textarea mt-1"
              dir="auto"
              rows={2}
              value={pkg.tiktok.pinnedComment}
              onChange={(e) => onEdit({ ...pkg, tiktok: { ...pkg.tiktok, pinnedComment: e.target.value } })}
            />
          </label>
          <label className="block text-sm font-medium">
            Related video for YouTube (optional)
            <input
              className="field-input mt-1"
              dir="auto"
              value={pkg.youtubeShorts.relatedVideoLink}
              onChange={(e) =>
                onEdit({ ...pkg, youtubeShorts: { ...pkg.youtubeShorts, relatedVideoLink: e.target.value } })
              }
            />
          </label>
        </div>
      ) : (
        <>
          <label className="block text-sm font-medium">
            Description for all destinations
            <textarea
              className="field-textarea mt-1"
              dir="auto"
              value={pkg.youtubeShorts.description}
              rows={4}
              onChange={(e) => onEdit(sharedCaption(pkg, e.target.value))}
            />
          </label>
          {!!errors.length && (
            <p role="status" className="text-sm text-[var(--color-error)]">
              {errors[0]}
            </p>
          )}
          {required && !pkg.youtubeShorts.description.includes(required) && (
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() =>
                onEdit(
                  sharedCaption(pkg, [pkg.youtubeShorts.description.trimEnd(), required].filter(Boolean).join('\n')),
                )
              }
            >
              Restore required wording
            </button>
          )}
        </>
      )}
    </fieldset>
  );
  if (simple) return fields;
  return (
    <div className="ember-card p-4 space-y-4">
      <div className="flex items-center gap-4 justify-between">
        <div className="min-w-0">
          <h3 className="font-semibold">Titles and captions</h3>
          <p className="text-xs text-[var(--color-on-surface-variant)]">
            {errors[0] || 'Edit the copy for each channel. Changes save with this project.'}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-outline btn-sm"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Done editing' : 'Edit channel copy'}
        </button>
      </div>
      {expanded && fields}
    </div>
  );
}
