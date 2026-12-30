# Try Verio Forge on desktop

Use an isolated local server or a test workspace. Start with a fresh browser profile and a 1024 × 768 or larger window. The first exercise works without an account. The remaining exercises use two invited editors, locally generated speech, your own media and disconnected or simulated channels. Leave live provider purchases, external uploads to social networks and real schedules off.

Check the sidebar in both themes. **Workspace** comes first, followed by **Production** and **Distribution**. Press Control or Command with K to open **Search Verio Forge**. Press Escape to return.

## 1. Make a first ad

1. Open `/`. In **Campaign brief**, enter “Create a 12-second 9:16 video for Cedar coffee for hikers. 15% off through June 7. Ready for dawn? Shop now.” Drop in a product photo you own or pick a template.
2. Check the suggested size, duration and offer. Choose **Create ad**. Change the headline and add an exact disclosure under **Design**.
3. Under **Product**, reposition the packshot. Switch to square, change only the square position, then return to portrait. Check the label, proportions and logo. Record any overlap with the offer or action.
4. Select **Motion**, change the text entrance and scrub the timeline. Add a middle keyframe and scale the headline down. Verify that the disclosure stays still. Undo and redo.
5. Open **Export** and download a PNG of a later frame. Compare it to the frame chooser. Try a clean photo. Check that the latter includes the product and omits the added type and logo.
6. Save a .verio file, open it in another browser session and confirm the media and edits arrived. A new workspace should contain zero prior campaigns. A template becomes a project only when used.

Record time to first editable ad and time to first successful download. Include anything you had to search for.

## 2. Check real timing

1. Use **Audio** to upload a short voice recording. Enter the exact transcript. If a local voice is enabled, you can generate a test take from the transcript.
2. Open **Edit timing or import SRT**. Import the plain UTF-8 sample below, play it, set a new start using the playhead, enable **Show captions in video** and apply. Adjust the speech or transcript for your delivery.
3. Download the SRT. Check the silent gap, timing, punctuation and words against the video. Try an overlapping caption and check that Apply remains disabled until fixed.
4. Choose **Karaoke** and add a background audio file you have permission to use. Enable **Lower background audio during speech**. Listen during the voice and during a pause. Compare the monitor to the actual exported file with sound on.

```srt
1
00:00:00,250 --> 00:00:01,500
Ready for dawn?

2
00:00:02,000 --> 00:00:04,250
Take Cedar on the trail.
```

### Check the downloaded recording

Export the same narrated six-second 1080 × 1920 ad from a guest tab in each target desktop browser. Include recognizable speech near the beginning and near the last cut. Keep the files separate. Check the actual files with sound on, including in a second browser. Verify the first syllable, an edit in the middle and the final syllable against the picture.

Inspect the files with FFprobe. Replace `ad.mp4` with the downloaded name, including the actual extension.

```sh
ffprobe -v error -count_frames -show_entries stream=codec_name,width,height,nb_read_frames,sample_rate -of json ad.mp4
ffprobe -v error -select_streams a:0 -show_entries packet=pts_time,duration_time -of csv=p=0 ad.mp4
```

Expect 180 picture frames, 48 kHz audio and strictly increasing audio timestamps. The first audio packet may start slightly before zero to account for codec delay. Repeated timestamps can make a player stall even when all samples decode. [The export test](../e2e/campaign-motion.spec.ts) checks packet spacing, decoded length, narration and the mix. [Audio timing tests](../src/utils/exportAudio.test.ts) cover calibration, the last partial block, independent channels and cancellation.

For a repeatable [codec timing check](../e2e/check-export-audio.mjs), run `node e2e/check-export-audio.mjs` from the project root. It uses the installed Playwright Chromium, FFprobe and FFmpeg. To check other installed engines, name them explicitly.

```sh
node e2e/check-export-audio.mjs chrome firefox webkit
```

The check runs the browser encoder offline with a small diagnostic canvas, a 65-second mono track and a 90-second stereo track. Each carries ten timing markers, the last ten milliseconds before the end. It decodes the exported bytes, checks packet spacing and reports the largest timing error in samples at 48 kHz. The limit is 1 ms. Use the separate full-resolution exercise above for visual quality and actual speech.

## 3. Review and adapt

1. Sign in, save a private brand kit and apply it. Save the ad as a template without audio. Confirm the new draft contains no voice, transcript or captions.
2. Create two variants with separate offers and URLs. Change a later scene using **Adapt full ad**. Preview each, then import an update to one row. Check the other row and its results stay intact.
3. Make a translated draft. Keep an exact numeral, review the disclosure and confirm the previous voice and captions are gone. Check a right-to-left headline and an unspaced caption in campaign output.
4. Request review from the second editor. Review the correct version and send it back with comments. Approve a revision and edit the original. The old approval must no longer authorize delivery. Consult version history and restore a previous revision.
5. Export a review PDF and a ZIP for selected versions. Check names, dimensions, prices, URLs, alt text, file sizes and any .srt files. Verify that internal notes and results are absent from the PDF.

## 4. Verify production and finished uploads

- **Use the campaign as designed.** Prepare a portrait version for publishing. Review the actual MP4, file checks, creative revision, copy, account, mode and visibility for each selected channel. Leave the final confirmation untouched.
- **Make a narrated production.** Choose **Script & storyboard** and **Use my script and visuals**. Give each of six panels a line. Use **Check timing with local voice**. Create a draft, inspect each panel and approve the correct version. Choose **Slideshow** with a local voice where available. Check that new work starts with the corner emblem off. Review the actual output in **Master** and use **Preview** to check the same frames, safety guides and captions. Confirm the final panel contains the action and disclosure.
- **Listen to the recording on its own.** In Video Producer, play the voiceover beside **WAV**. Check that the preview stays paused and that saving the workspace leaves the recording playing. Download the WAV, reload and play it again. The browser test also blocks the local copy after a reload, plays the saved recording and compares both downloads byte for byte.
- **Bring a finished file.** In Campaigns, choose **Publish → Upload video**. In the Video studio sidebar, choose **Upload & publish**. Try both with an isolated 1080 × 1920 test MP4. An unsuitable file must explain what failed. Verify a valid master has measurable file checks and a separate publishing review. A disabled or disconnected destination should say how to connect it.

In the production preview, use a film with recognizable sound of its own and a different voice take.

1. Check the first picture before playing. Choose **Expand**, jump to a scene and step one frame each way. Turn on guides. **Save clean frame** should match the picture with guides off. Only **Save with guides** should include both outlines and add `-guides` to the PNG name. Press Escape and verify focus returns to **Expand** on the same frame.
2. Mute before pressing **Play**. Pause, select **Unmute**, select **Mute** again and resume. Playback should remain silent, including the first instant.
3. Unmute while paused and resume. You should hear only the selected narration at the previous volume. Pause the preview and play a finished video with sound. Check that it has its own sound, including on desktops that remember application volume.
4. Check the downloaded draft and the editing kit separately. A production without a voice take should yield a silent draft and no narration stem, even if the source film has its own soundtrack.

Test retry, scheduled publishing, partial failure and duplicate prevention only with the local integration fixtures. Keep real channels disconnected throughout this exercise.

## 5. Round-trip through an editor

Follow the [editing kit guide](OPENREEL.md) with three shots, a 30-second local recording and a corrected SRT. First leave titles off. Then export with the static PNGs. Check the sequence order, title transparency, track start time, last frame and exact cue timings. Inspect the ZIP for unrelated private fields. Keep the original design intact.

- Reassemble in OpenReel, inspect a frame from every scene and listen to the export. Verify the subtitle position and the disclosure. Return the video through **Publish → Upload video**. Loading a manifest requires an explicit choice. A ZIP in the video picker must show a corrective message.
- Review all 11 checks. Eight measurements may pass on a flattened file. First proof figure, safe zones and brand fonts must be marked unassessed. A rejected master cannot advance. Replace it on the same production. Verify each channel draft without posting.
- The ordinary Playwright tests use an offline FFmpeg reassembly and a deterministic under-target file. To replay the repair exercise on an actual low-bitrate OpenReel export, place the 1080 × 1920, 30-second file with clean continuous narration and video below 5 Mbps in `build/openreel-validation/openreel-check.mp4`. Run `env -u RENDER_ENGINE VERIO_OPENREEL_PROOF=1 npx playwright test e2e/openreel-qa.spec.ts` in an isolated local test checkout. No upload to an external service is needed.
- For the layered trial, put the raw OpenReel MP4 in that same location and the original editing kit’s `manifest.json` beside it. Set `VERIO_OPENREEL_PROOF=layered` for the same test. Use a non-sensitive sample and a fresh local workspace. The test checks the original file stays intact and each of the four drafts keeps its wording after replacement. It saves the optimized copy, both measurements and screenshots in the Playwright output directory.
- The return test interrupts the first request to optimize the replacement. Check that the original file, topic and settings remain selected, the failed measurements remain visible, and keyboard focus returns to **Retry optimization & upload**. Only a user retry should send the replacement for new File QA.
- **Inspect frames** in Video Producer opens the stored file at the paused playback time. On the 30 fps, 30-second example, verify **Opening** at 0, **Before 5 s** at 149 and **Last frame** at 899. Compare 655 and 656, turn guides on and save a PNG. The return test compares the PNG to the unmarked canvas and an independent FFmpeg decode. Escape must restore focus and leave the eleven check statuses intact.

## 6. Check access and recovery

Run through Create, the editor and the production monitor using a keyboard. Use Control or Command with K, the arrow keys, Enter, Tab, Shift with Tab, Space and Escape. Check focus after closing dialogs. Test light, dark and forced colors. Repeat the editor at 1024 × 768 and 1440 × 900. Confirm play controls remain reachable, and try an interrupted save and a stale revision in separate tabs.

Report the page, project or test topic, revision, role, browser, window size, steps, expected result, observed result and any reference code. For media, include the timestamp, whether voice or other sound was present and the output dimensions. Redact personal details and credentials. The [coverage inventory](UI_CHECKLIST.md) maps the automated checks to the screens.

## Reproduce a desktop verification run

Follow the [repository checks](../README.md#checks) with a disposable PostgreSQL instance and no external test URL. Leave `RENDER_ENGINE` unset and run the suites one at a time. After a successful production build, use `E2E_SKIP_BUILD=1 VERIO_RENDER_BOARD=1 npm run test:e2e` in that same checkout. This exercises the complete storyboard on the default compositor. Rebuild if you change the application.

On Linux, choose a short temporary directory on a volume where test programs can run. A long `TMPDIR` can make child processes collide on the local `tsx` socket and report `EADDRINUSE` on a `.pipe` path. A volume mounted with `noexec` prevents the OpenArt and FFprobe test doubles from starting. A short private directory on an executable volume resolves both cases without changing application permissions or test thresholds.

To refresh the guides, run `npm run guides:screenshots` on that same local setup. The capture command uses the test runner's temporary directory and copies only the 26 named demonstration screens after all workflows pass. Check the placement comparison, storyboard, expanded preview and delivered master, then run `npm run guides` to build the PDFs. The layout check also runs separately with `npm run guides -- --check-layout`.

### Check the preview in three browser engines

The [desktop preview suite](../e2e/desktop-preview.config.ts) uses the same disposable database and local server as the main suite. Set `TEST_DATABASE_ADMIN_URL` as described in the [repository checks](../README.md#checks). Use FFmpeg with the Flite speech filter, VP9 and Opus encoders, and install the Playwright browsers and their system dependencies.

```sh
npx playwright install chromium firefox webkit
env -u E2E_BASE_URL -u RENDER_ENGINE VERIO_RENDER_BOARD=1 npx playwright test --config=e2e/desktop-preview.config.ts
```

Use `--project=webkit` to isolate one engine. The suite covers campaign typography, keyboard and audio controls, scrubbing, saving a picture, local drafts and editing kits. To test just the returned edit, interruption and repair across all three browsers, append `e2e/openreel-qa.spec.ts` to the command. The retry message and button must fit at 1024 × 720.

Append `e2e/campaign-comparison.spec.ts` to check **Compare placements**. Start a clip with a WAV recording. Compare two sizes, switch the right size while playing, toggle the guides and close the view. Check that both pictures follow one playhead and that the same audio element plays once. Repeat with an approved still. Its working size, approval and required wording must survive the comparison without a campaign write.

The suite checks the planned storyboard, the narrated storyboard and the producer at 1024 × 720, 1024 × 768, 1280 × 720, 1280 × 800, 1440 × 900 and 1600 × 1100. **Play**, **Expand**, **Inspect frame** and, when present, **Mute** must receive clicks above the persistent action bar without scrolling. The expanded picture at 1024 × 720 must match the inline picture pixel for pixel. To save each view by browser, set `PREVIEW_SHOTS_DIR` to an empty local directory.

For each narrated comparison the test writes `preview-over-master.png` and `preview-over-draft.png` beside the corresponding frame metrics. The top row is the live canvas. The bottom row is decoded video. Each pair is compared at 270 × 480. The mean absolute difference must be under 5 levels per RGB channel. Fewer than 2% of pixels may differ by more than 48 levels in any channel. These comparisons supplement File QA. Listen on the intended device and check macOS Safari separately before a Safari release.

**Check the native player too.** In Video Producer, pause the finished MP4, choose **Inspect frames** and compare the picture with the player and a saved PNG. A successful seek can still show a solid color. On one Linux Playwright WebKit host, native H.264 playback through GStreamer showed green at all six scene samples. The same file matched FFmpeg at all six positions when that browser process ran with `WEBKIT_GST_DISABLE_GL_SINK=1 WEBKIT_GST_DMABUF_SINK_DISABLED=1`. Use those settings only for a diagnostic comparison on an affected runner. Record the default result as well.

**Check the saved picture.** In the returned-edit test, compare the PNG of frame 656 to the decoded picture from FFmpeg at 180 × 320. The mean absolute RGB difference must stay below 4 levels. The low-bitrate fixture uses the BT.470 BG matrix. When a decoder supplies those YUV planes, the inspector uses the equivalent SMPTE 170M matrix for the canvas. Verify the stored MP4 is unchanged. Test the real external edit separately with the [OpenReel procedure](OPENREEL.md).

### Measure the sound coming out of the browser

On Linux, use the same test setup with `pulseaudio`, `pactl`, `pacat` and `parec` on the command path. Run as a regular user. This separate check starts a private PulseAudio server for each browser. Its only device is a virtual output. It measures that output and uses no microphone. The default browser suite has no PulseAudio dependency.

```sh
env -u E2E_BASE_URL -u RENDER_ENGINE VERIO_PREVIEW_AUDIO=1 npx playwright test --config=e2e/desktop-preview.config.ts
```

Read each browser's `monitor.json` in the test results. The first mute and voice measurements use the inline player. The next pair use the expanded view. Both muted sections must have a peak of zero, including startup. Both voice sections must contain speech without a sustained 1,900 Hz tone. A separate player must then reproduce that tone from the original film. This last check catches an inaudible test device or a volume setting that carries over into the next video.

In the campaign editor, the same isolated output also measures a known WAV test signal during comparison, resizing, return to the editor and expansion. Inspect `placement-monitor.json` for the four readings. One recording should produce a peak near 4,095 and RMS near 2,896, then silence after pause. Listen to a spoken take as well. A delayed redraw must leave the words intact and bring both pictures to the recording's current position.
