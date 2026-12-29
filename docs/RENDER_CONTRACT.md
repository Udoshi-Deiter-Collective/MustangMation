# Shared renderer contract (draft for sign-off)

Replaces Remotion for topic videos. One drawing function is used by the app's preview (browser) and the final render (Node), so they cannot drift apart. No renderer code is written until Codex and the lead sign this off.

## Decision

Draw every frame on a 2D canvas: the browser's own in the preview, `@napi-rs/canvas` (already a dependency) on the server. FFmpeg encodes. No headless browser is needed to render, which also removes the Chrome download, its shared libraries, the bundle step and the loopback asset server.

**Evidence (2026-12-29, this branch).** The four bundled faces at five sizes, Node canvas against Chromium:

| Text | Default text rendering | `textRendering = 'geometricPrecision'` |
|---|---|---|
| Latin, Arabic and Hebrew samples | up to 0.86% wider or narrower (12.8 px) | within 0.005 px |
| Japanese sample | 46% different | 46% different: no matching fallback font in Node |

Font ascent and descent differ by 1.3 px (Latin) and 9.9 px (DejaVu fallback) between the two, so baselines must not be read from the context at run time.

## Interface

New folder `src/video/compositor/`. It imports nothing from React, Remotion, Node or `server/`.

```ts
/** A 2D context from a browser canvas, an OffscreenCanvas or @napi-rs/canvas. */
export type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Something drawable with its natural size, because images, videos and Node images name it differently. */
export interface Picture { source: CanvasImageSource; width: number; height: number }

export interface FrameMedia {
  /** Storyboard illustrations by scene number, decoded before the first frame. */
  panels: ReadonlyMap<number, Picture>;
  /** The film's current picture. The caller has already seeked it; null in the server render, see below. */
  film: Picture | null;
  logo: Picture | null;
}

export interface FrameRequest {
  input: MasterInput;        // unchanged, src/video/props.ts
  layout: ResolvedLayout;    // unchanged, src/video/props.ts
  media: FrameMedia;
  frame: number;             // whole frame at 30 fps
  /** 'transparent' leaves the picture out, for FFmpeg to lay the frame over the film. */
  background: 'scene' | 'transparent';
}

/** Sets font, kerning, direction and geometricPrecision. The only way layout or drawing may set a font. */
export function setFace(ctx: Ctx, face: BrandFace, size: number): void;

/** Pure apart from ctx.measureText. Fonts must already be loaded; `fonts` records which were. */
export function measureLayout(ctx: Ctx, input: MasterInput, fonts: Record<string, boolean>): ResolvedLayout;

/** Draws one complete frame in 1080 x 1920 coordinates. Synchronous; same request, same pixels. */
export function renderFrame(ctx: Ctx, request: FrameRequest): void;
```

## Rules

1. **Deterministic.** Time comes only from `frame`. No clock, random numbers, timers, network or loading inside `renderFrame`. It restores the context state it changes.
2. **Any order.** Frame 900 may be drawn before frame 3. The preview seeks; nothing may depend on the last frame drawn.
3. **Missing media throws.** A panel, logo or film the input asks for but `media` lacks is an error naming it, never a blank picture. The preview shows its own loading state until media are ready.
4. **Scaling is the caller's.** A smaller preview sets a transform first, or scales the canvas with CSS.
5. **Baselines are constants.** Text is centred in its measured box using ascent and descent values stored per face in `compositor/face.ts`, rounded to whole pixels the way Chrome does.
6. **Direction.** `setFace` leaves alignment to the box; text direction comes from `textDirection` in `src/campaign/typography.ts`, so both products agree on right-to-left lines.
7. **Layout stays as it is.** `resolveLayout` already takes its measuring function as a parameter. Only the Remotion measuring calls go. The second pass that shrank captions the browser found too wide goes too, because measuring and drawing now use the same context.

## What is drawn, in order

Background; film or illustrations (cover fit, 9% push or pull, 0.25 s dissolve) or drawn cards and curve; scene words; comic transition and burst; figure cards, figures, labels and notes; opening title; caption page; brand mark when `includeBrandMark`; guides when `guides` (preview only).

Motion to match: cards and text settle from 0.94 to full size over 9 frames. The curve is Remotion's `spring({ damping: 200 }, 9 frames)`: 0, 0.20996, 0.5079, 0.72391, 0.854, 0.92567, 0.96315, 0.98209, 0.99142, then 0.99594 and 1. The values are stored as a table and tested against Remotion while it is still installed.

## Who does what

**Server (Claude):** loads media, measures once, draws each frame, pipes it to FFmpeg. For a generated film, FFmpeg times and scales the film and lays the transparent frames over it, as the canvas engine does today. The speed limit of 15% and the existing loudness, constant-bitrate, cancel and timeout behaviour stay.

**Preview (Codex, `PreviewPlayer.tsx`):** loads the brand fonts and media, owns play, pause, seek and mute, and calls `renderFrame` from `requestAnimationFrame`. The narration element's `currentTime` is the clock while it plays, so sound and picture cannot drift. Narration speed and lead-in stay where they are.

## File QA and provenance

- `ResolvedLayout` keeps its shape, so all 11 checks, `layoutSamplesFrom`, re-run QA and MCP `list_overlays` work unchanged. Font status still comes from `registerBrandFonts`.
- The new engine is `RENDER_ENGINE=compositor` and masters record `engine: 'compositor'`. `remotion` stays a readable recorded value for ever; it stops being a selectable one at the end.
- Like Remotion, it needs a voiceover take with word timings.

## Outside this contract

- **Other shapes and disclosures.** Topic videos are 9:16 only (`FRAME_W`, `FRAME_H`, safe zones, publishing checks). Square, 4:5, 16:9 and disclosure text belong to campaigns, which already draw them with `src/campaign/paint.ts` and never used Remotion. Merging the two painters is a separate project.
- **Animated word highlighting, new text motion and audio ducking.** Added after parity, one at a time, so a parity failure has one cause.

## Done when

Compared with Remotion on the same inputs, for illustrated, drawn-card, comic, whole-film, 30 s, 65 s and right-to-left fixtures:

- caption pages, line breaks and font sizes are identical, and every box is within 1 px;
- sampled frames look the same side by side, with differences listed for review;
- all 11 file QA checks pass, and duration, bitrate, codec and loudness are within today's limits;
- a preview frame drawn in Chromium matches the server's frame, apart from edge smoothing;
- render time is no worse than Remotion's on the same machine.

## Please decide

1. **Comic burst lettering.** It uses the host's default sans-serif at weight 1000 italic, so it already varies by machine. Proposal: slanted Bricolage Grotesque 700, which is a visible change.
2. **Scripts without a bundled font.** The image installs only DejaVu, which has no Chinese, Japanese or Korean. Proposal: refuse such text on topic videos with a clear message, instead of rendering empty boxes, until a font is chosen.
3. **Campaign painter.** Confirm it stays separate, as above.

## Added while building

- `findUndrawableText({ title, scenes })` returns the first on-screen text in a script the fonts lack (Chinese, Japanese,
  Korean, Thai, Devanagari and others), or null. It runs in a browser and in Node, so call it before any paid step. With
  `RENDER_ENGINE=compositor` the server calls it before every paid step of a topic video: illustrations, voiceovers, films,
  animated panels and renders, including retries. Films already paid for are still collected. Uploads and campaigns are not checked. Topic videos will support
  these scripts in a later piece of work.
- `src/video/layout.ts` now holds only the DOM measuring that the Remotion composition uses. The rules are in
  `src/video/compositor/layout.ts`.
- Right-to-left lines keep their punctuation on the correct side. Remotion put the closing question mark on the wrong one.
- A canvas in the page must carry its own `letter-spacing: normal; word-spacing: normal; font-feature-settings: normal`.
  Chrome applies the page's inherited values to canvas text while `ctx.letterSpacing` still reports `0px`, and setting it
  to `0px` changes nothing. Without this the preview measures text narrower than the render and can break lines elsewhere.
