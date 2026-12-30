# Edit outside Verio Forge

Use an editing kit to move one cut into [OpenReel](https://github.com/Augani/openreel-video) or another desktop video editor. The ZIP contains standard media and a cut list. It does not install software, sign in to an editor or send that editor your files. Keep your Verio Forge campaign or storyboard for source edits.

## 1. Choose the cut

**Campaigns.** Open a video or animation and choose **Export → Editing kit**. Check the creative and placement. The list shows the order and exact timecode of each clip. The campaign editor, clip trim, product pose, voice and soundtrack settings all affect these files.

- Leave **Include transparent titles** off for a full-frame picture with product motion. The added type, logo, borders, tint and subtitles are omitted.
- Turn it on to keep the design crop, background treatment and product motion. Each matching transparent PNG carries the logo or brand name, headline, supporting copy, action and disclosure used by that layout. The title is static. Recreate it in the editor from the cut list if you need text animation. On narrow display ads, the disclosure may occupy the supporting line.
- For a translated or catalog variant, confirm the spoken take and subtitle language. A full-ad adaptation clears the previous voice and clip sound. Only tracks with volume are included.
- If you need the exact animation, choose **Video** in Export. For the editable campaign and its source media choose **Download editable file**.

**Video studio.** In the storyboard or producer preview, open **Editing kit · OpenReel**. Film clips retain the fitted picture speed. Illustrated panels use hard cuts and retain their camera moves. Graphic boards keep the figures and lettering drawn into the picture. Added titles, captions, preview guides and the Verio mark are left out. The SRT follows the same timing and line breaks as the preview. Without a recorded take, the timing follows the planned storyboard.

**Download editing kit** builds the package in your browser. Choose a current desktop browser with WebCodecs. Keep the tab open until the download starts. Canceling leaves the project and master unchanged. Choose a smaller size or shorter cut if the media exceeds 400 MiB.

![A three-clip campaign with transparent titles and timed subtitles selected in the editing kit](screenshots/22-editing-kit.png)

## 2. Assemble the edit

Unzip before importing. Create a project with the size listed in README.txt and **30 fps**. For a return to Verio Forge social publishing, use 1080 × 1920. Other placements remain available for external delivery.

| File | How to use it |
| --- | --- |
| `clips/01.mp4`, `02.mp4` and so on | Place the silent clips in number order. A browser without H.264 encoding may create WebM clips. The source trims, motion, repeats and picture speed are already applied. |
| `titles/01.png` and so on, if selected | Place on a track above the same numbered picture. Match the full frame and both ends of the cut. Hide the PNG to replace its lettering. |
| `audio/narration.wav`, `soundtrack.wav`, `clip-audio.wav` | Place each included track at **00:00:00:00**. Keep its leading and trailing silence. The 48 kHz PCM files include the selected gain, fades and speech ducking. |
| `captions.srt` | Import as subtitles. Check every cue against the recording, especially after moving a cut. This file is absent when there is no transcript. |
| `cuts.csv` | Inspect the clip order, copy and frame numbers. Start frames are included. The out frame begins the next clip. |
| `manifest.json` | Check project settings, caption source, audio, public copy and required wording. Keep this file to restore the text on return. |

In OpenReel, select **only the numbered clips** in the media bin. Go to the beginning, choose **Automate to Sequence**, **Sort order (name)** and **Sequentially at playhead**. Leave default transitions off. Adding a dissolve can change the duration of a cut.

Go back to the start before adding each WAV. In the media item's actions choose **Add to timeline**. Import the SRT separately. Under **Text & captions → Captions**, select a subtitle and adjust its style and position. SRT carries timing and words. Its appearance depends on the editor. In our portrait test the imported captions landed close to the bottom. Check the actual MP4 against the channel controls and move any covered lettering.

For a portrait ad with a headline in the middle and a logo above it, try these settings as a starting point in OpenReel. Select each cue, choose **Top**, and set **WebVTT cue settings → Line** to **24 percent** and **Position** to **50 percent**. We used Inter at 36, 10% safe margin and 8 pixels of vertical box padding. All six cues in the example fit in two lines above the headline. Check each scene again if you change the words, typeface or artwork.

Do not copy lines from spreadsheets into a sponsored post without checking punctuation, numbers, destination links and the exact disclosure. A photo may already contain text. A clean clip cannot separate text baked into source media.

## 3. Bring back a finished video

1. In your editor, check the **project settings** at export. A preset may change the frame rate. Include the mixed audio and burn in the subtitles and required wording. Export a full-frame H.264 MP4 with AAC, 1080 × 1920, 30 fps and at least 5 Mbps video. For this external upload path use **27–32 seconds** or **62–68 seconds**. The approved native campaign path also supports other durations.
2. In Verio Forge choose **Upload finished edit** from the kit, or **Publish → Upload video**. Choose the finished video, up to the studio upload limit. A ZIP, SRT or JSON alone is not a video.
3. If you returned through Publish, expand **Bringing back an edit** and select the extracted `manifest.json`. Read the preview before choosing **Use this title and copy**. Review the restored title, description and required wording. **Remove kit copy** restores the previous text. The optional editor name is saved as the source tool.
4. For a 1080 × 1920 MP4 or WebM with one video stream and one audio mix, up to 192 MiB and 90 seconds, **Optimize volume and bitrate** requests a separate server-finished MP4 targeting 30 fps, 7 Mbps and −14 LUFS. It preserves the source file. A higher output rate cannot recover lost picture detail. For a different frame size or a MOV or MKV, **Normalize** fits the file to the portrait format. Use one option at a time.
5. Choose **Upload & check edit**. A fresh production and measured file report are created. A manifest cannot set an account, approval, topic, audience, destination or delivery time. Existing campaign approvals and past file checks never transfer.
6. Review all eleven checks. A flattened upload can pass eight measurements. **First proof figure**, **Safe zones** and **Brand fonts loaded** require your visual review. Watch the full video with sound. Check the first claim and proof, captions, actual brand lettering, key visuals and exact required wording. If a silent stretch exceeds half a second, adjust the mix or cut. Volume optimization cannot fill a gap.
7. For a rejected edit, choose **Replace video** on that production and recheck. For a passing edit, continue to the Publisher. Verify the post copy, channel accounts and visibility, then explicitly confirm any delivery. An exported ZIP, upload or successful file report does not publish anything.

If the connection drops during optimization, keep the dialog open. It retains your chosen file and settings. Once the connection returns, choose **Retry optimization & upload**. Verio Forge requests a new copy only when you retry. The existing production keeps its previous file and checks until the replacement arrives.

![Upload dialog with the kit title, public copy and required wording ready for review](screenshots/23-return-edit.png)

## Inspect a cut on the finished file

In **Video Producer**, pause the uploaded or rendered master and choose **Inspect frames** below its player. Verio Forge reads the picture timestamps from the stored file. Time is shown in minutes, seconds and milliseconds. The first picture is frame **0**.

1. Choose **Opening** and **Before 5 s** to check the first proof figure. The latter opens the last picture that starts before five seconds.
2. Enter a start frame from `cuts.csv`, then use **Previous frame** and **Next frame**. The slider also accepts arrow keys. If your editor changed the frame rate or trimmed the start, compare by time.
3. For a 9:16 file, turn on **Show safe zone and caption band**. Check lettering, required wording and line breaks. **Save frame PNG** saves the decoded picture without guides. Use **Last frame** to check the final offer and action.
4. Press Escape and watch the full master with sound. Inspection does not modify the file, resolve unassessed checks or authorize publishing. If your browser cannot read the codec or the file has ambiguous timestamps, download the master and review it in your editor.

![Inspecting a finished master with the safe zone and caption band visible](screenshots/24-review-frames.png)

## What the return test measured

One local OpenReel trial used three silent clips, a separate 48 kHz narration track and six timed subtitles. It exported 900 frames at 30 fps. The first upload failed two checks. Verio Forge finished a new copy and measured it again.

| Measured on the returned file | Editor export | Finished copy |
| --- | ---: | ---: |
| Video bitrate | 4.94 Mbps | 6.98 Mbps |
| Integrated loudness | −12.8 LUFS | −14.0 LUFS |
| First sound | 0.08 s | 0.08 s |
| Passing measurements | 6 of 8 | 8 of 8 |
| Items requiring visual review | 3 | 3 |

The first trial used clean picture and default subtitle placement near the lower edge. It omitted the advertising copy and required wording.

In a second trial we added all three transparent title cards, the call to action and the disclosure, then moved the subtitles above the headline. The editor exported 900 frames with AAC narration and no music. The upload failed at 4.57 Mbps and −12.8 LUFS. Its optimized copy measured 6.98 Mbps and −14.0 LUFS. Eight measurements passed and three checks still needed visual review. The required booking line appeared in all four disconnected channel drafts after replacement.

**Check both sides of a cut.** The packaged clips contained 328, 327 and 245 frames. OpenReel’s timeline placed the third clip at frame 655, but the first visible frame of that picture and its matching title in the MP4 was 656. The optimized file preserved the exported cut. Step through the finished file before delivery if an exact frame matters. The [test guide](TESTING_GUIDE.md) describes how to repeat both exercises on isolated data.

## Privacy and limits

The manifest contains public-facing information. Source filenames may still be visible inside a shot or in wording you provide. Treat the package as client media and share it only with an authorized editor. The kit leaves out unused variants, results, review comments, private campaign notes, studio media paths, account identifiers and credentials. Normal signed-in asset downloads use your existing workspace access.

OpenReel and Verio Forge keep separate projects. Verio Forge checks the returned flattened video. For further changes to external tracks, keep your editor project and the original ZIP.
