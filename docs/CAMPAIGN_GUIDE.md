# Make and deliver an ad in Verio Forge

Open **Create** on a desktop browser. Start with the offer, a page you own, an existing design or a product shot. The first editable version can be made locally. Sign in to retain work across sessions, share a review, use configured services or prepare a master for publishing.

In the sidebar, **Workspace → Campaigns** holds your designs. Under **Production**, choose **Video studio** to work on a storyboard or **Video catalogue** to find a finished video. **Distribution** follows with **Publish**, **Schedule** and **Analytics**.

## First campaign

1. Enter a product, who should see it, the benefit, any price or dates and a call to action. Put a headline you want verbatim in quotation marks. Add a photo or a clip. Choose still, video or animation and the intended placement.
2. Select **Create ad** or use a template. Replace every example claim. Verify the action, destination, price and date in **Copy**. The brief can suggest defaults. Explicit placement and type choices take precedence.
3. Open **Design** to apply your kit, logo, colors, type and required disclosure. Review any restricted wording. A lock protects the kit's required language in the editor. The advertiser still needs to check that the offer is accurate in each market.
4. In **Media**, position the background for the current shot. If the crop needs to change for just one size, enable the placement override before adjusting it. In **Product**, add a separate image of the item. Check fine lettering and clear edges at output size. Use numeric positioning or drag the product. Reuse it across scenes when appropriate.
5. Choose **Export**. Download the finished ad for its intended use, a review PDF for comments or an editable .verio file to continue elsewhere. In guest mode the working copy lives in this tab. Save the editable file before leaving.

![Creating an advertising campaign](screenshots/12-create.png)

## When to use each path

| Goal | Where to begin | What happens |
| --- | --- | --- |
| Publish the layout you edited | **Publish** in the campaign | Prepare the selected 9:16 creative with its campaign audio and caption styling. Review the measured file and posts before authorizing delivery. |
| Develop a separate narrated story | **Script & storyboard** | Turn the brief into a production, or supply your own script and artwork. This path has its own voice, storyboard approval, timing, captions and master. |
| Use an externally edited video | **Publish → Upload video** in Campaigns or **Upload & publish** in Video studio | Choose the final MP4. Inspect the new file checks, review channel copy and confirm the upload settings. |
| Prepare ad inventory for a buyer | **Export** | Supply the requested sizes, links, language and file types. The buyer handles traffic, spend, placement acceptance and reporting. |
| Update a catalog | **Variants** | Map the input columns, inspect the changes, preview a row and choose the exact versions and placements for delivery. |

### Supported placements

| Group | Output sizes in pixels |
| --- | --- |
| Social | Square 1200 × 1200, Story 1080 × 1920, Portrait 1080 × 1350, Pin 1000 × 1500 |
| Wide | Landscape 1920 × 1080, Link ad 1200 × 628, Ultra HD 3840 × 2160 |
| Display | Rectangle 300 × 250, Leaderboard 728 × 90, Half page 300 × 600, Billboard 970 × 250, Mobile 320 × 100 |

Review each placement. Device and channel overlays can change. Safety guides are approximate. A small display layout reserves room for the brand, action and disclosure, and may show required wording in place of supporting text.

### Compare two placements

Choose a size in the editor and select **Compare** above the canvas. The left side keeps your current size. Pick any of the other eleven sizes on the right. Switch on **Safe area** to check both crops. Compare the wording above the pictures with what appears in each ad.

![A portrait fragrance ad beside its taller Story version, with required wording above both](screenshots/26-compare-placements.png)

For motion, play or scrub once to see the same instant in both sizes and hear one audio mix. Press **Escape** to return at the current position. The comparison leaves your campaign, working size and approval unchanged. To correct one crop, select that size in the editor and use its placement override in **Media**.

## Animate the ad and mix the audio

In **Motion**, set the full length and each scene's share. Use the timeline to add or reorder shots. For separate text movement, select a preset or **Keyframes**. Move the playhead and choose **Add keyframe**. Set the opacity, scale and vertical position, then choose the easing between points. Positions are percentages of the selected scene. The first and last positions stay anchored.

In **Media**, trim a clip and decide whether to use its original sound. In **Audio**, upload or record a voiceover, use a local reading if available or explicitly authorize a configured provider. **Fit video to voiceover** can change the overall duration and voice speed. Listen to the result. Enter the actual words of the final take.

**Lower background audio during speech** attenuates the soundtrack and clip audio as speech begins, then restores the level in pauses. The slider sets the reduction in dB. Listen to both the preview and the downloaded file. Only include audio you have permission to distribute.

### Caption timing

Choose **Edit timing or import SRT**. Use a plain UTF-8 SRT file with ordered times and one or more lines per caption. The import accepts up to 200 captions, 128 KiB and a 2,000-character transcript. Keep all captions inside the video. The editor retains silent gaps.

- Select a line to jump to its start. The timeline shows cue lengths, the selected cue and, when available, a waveform of the voiceover. It follows the voice trim, speed and loop. Music and clip sound are excluded. A long source recording or a browser without audio decoding can show just the captions.
- Drag or focus the timeline. Left and Right step one frame at 30 fps. Pause on the right word and select **Set start here** or **Set end here**. Type seconds to adjust a time directly. A frame boundary displays the millisecond just before or at that frame so a caption cannot slip a frame late.
- If every line is equally early or late, select a line, move the playhead to where its first word should appear, then choose **Shift all**. It moves all the lines together, including silent gaps. If either end would fall outside the video, the editor leaves every line where it was.
- **Split** uses the playhead within the selected caption, or its midpoint when the playhead is outside. **Merge next** combines two lines. Use **Add in gap** when the playhead is between captions.
- Choose **Show captions in video** to burn them into the picture. **Apply captions** updates the transcript and timings together. The recorded audio stays intact. Download an SRT even when visible captions are off.
- **Plain**, **Highlight word** and **Karaoke** affect visible text. Word progress is estimated within the caption. Changing the transcript resets manual timing. Changing the duration scales custom times, so check sync after a speed or length edit.

## Adapt, compare and review

1. In **Variants**, test a single opening or choose **Adapt full ad**. An opening test retains the rest of the original. A full version can change the product, repeated wording, individual scene elements, market, transcript and destination. Original spoken and clip audio are muted for a full adaptation. Make a separate draft to record its own voice.
2. Import CSV or tab-separated rows with a stable key for each product or market. Map custom headings. Use the impact preview to distinguish added, updated and unchanged versions. Partial imports retain unrelated work. Confirm replacement only when the import is the complete set.
3. For another language, use **Adapt for a market**. Compare source and target, check numbers and units, inspect each scene and review locked wording. The original stays available. Check new speech, character support and line wrapping before preparing production.
4. Under **Review**, check all issues and the actual destination. A teammate with a Verio Forge account can review a saved revision. A new edit requires fresh approval. A PDF is useful for someone without an account. Share the video separately for timing and sound.
5. Associate performance results with the correct version key. Compare real observations under similar conditions. Preserve the previous work by copying the version before revising it.

### Example catalog

Use test destinations until the offer has been approved. Check the URL and alt text on each row.

```csv
key,headline,body,cta,locale,url,alt
trail,First light,Whole bean coffee,Shop now,en-US,https://example.com/trail,Coffee beside a trail map
home,Slow mornings,Ground coffee,Explore,en-US,https://example.com/home,Coffee on a kitchen counter
```

## Files and limits

| Output | Guidance |
| --- | --- |
| JPEG, PNG, WebP | Use the frame control to export a later scene from a video. Use a clean photo for the setting and product without the added copy, logo or tint. |
| Animated GIF | Up to 30 seconds. Standard output uses four frames per second. Compact display mode samples fewer frames and checks the 150,000-byte target. Always review the last action. |
| HTML5 ad | Include a destination URL. The ZIP uses a finite CSS animation and a representative JPEG per scene. Test it in the intended channel. The local size target is 600,000 bytes. |
| Video | 30 fps. Guest output depends on browser encoders and may use WebM. Signed-in finishing produces an MP4. Silent files can be exported. Publishing requires audio. |
| Review PDF | Selected frames, placement details, copy and contact sheets. Private notes, source files and results stay out of the PDF. |
| Batch ZIP | Select rows and sizes. Include copy and SRT when needed. Read the manifest for file names, dimensions, destinations and sizes. Split large orders into batches below 400 MiB of media. |
| Editable .verio | Contains the design and original referenced media. Handle it as source material. Up to 256 MiB. Opening it makes a separate draft and omits prior approval, private notes and results. |

The editor accepts up to 12 scenes and 100 variant rows per campaign. Video lengths run from 3 to 90 seconds. Each campaign media upload is limited to 64 MiB. Detailed script references have a separate limit of 16 files up to 20 MiB each.

## Edit outside Verio Forge

For one video or animation, choose **Export → Editing kit**. Select the creative and placement. Choose **Include transparent titles** for a designed picture with matching PNG overlays. Leave it off for full-frame clean footage. The storyboard and producer monitors have a kit for the current 9:16 production. **Download draft** is a separate 540 × 960 review file.

Follow the [OpenReel workflow](OPENREEL.md) to assemble the clips, WAV tracks, timed SRT and optional titles. Use **Upload finished edit** or **Publish → Upload video** for the completed portrait file. Review the manifest before applying its text. All eleven file checks run again. Check proof, safe zones and type visually. Confirm each destination and post separately from the upload.

Choose **Inspect frames** under a finished video to [check the actual cuts](OPENREEL.md#inspect-a-cut-on-the-finished-file). Step between pictures, compare the opening proof and final offer, or show the safe zone and caption band. Frame numbering begins at zero. A saved PNG excludes the guides.

## From review to a scheduled post

**Campaign.** Choose a ready version. For a still or a wide canvas, use **Make a vertical copy** and check the new crop and timing. Provide audio. Review and approve the saved version. Choose destinations or prepare the file first. **Prepare and check master** produces a file for review. The channel confirmation follows separately.

**Storyboard.** Choose **Use my script and visuals** for a local 30 or 65 second draft with six to eight panels. One spoken line per panel sets the breaks. Clips provide still panels. The campaign's audio remains with the original ad. Check the local read, picture choices and the closing card. Approve the storyboard. Use a slideshow for a local assembly where available. Read any provider price before choosing a paid option. Compare the measured preview with the actual master. Check caption timing and the opening image. New ads leave the Verio emblem off.

**Check the preview.** In AI Animator or Video Producer, choose **Expand** beside the timeline. Select a scene, then use the left or right arrow on the frame slider to check a cut. Read the caption and on-screen text beside the picture. With guides on, choose **Save clean frame** for artwork or **Save with guides** for a marked review copy. Both are 1080 × 1920 PNGs. Press Escape to return to the same preview.

**Review a disclosure.** If the campaign brief includes required wording, the expanded view keeps it beside the picture as a reference across scenes. Go to the scene with the disclosure and compare every word. Check its size, contrast and time on screen in the finished file before approval. The reference itself stays out of the artwork.

![The last scene of a travel campaign showing the disclosure, safe zone, caption band and required wording from the brief](screenshots/25-expanded-preview.png)

**Publisher.** Review the current file, hard checks, destination accounts, post text, required wording, visibility, channel mode and time. Confirm only the selected channels. Check each outcome for YouTube Shorts, TikTok, Instagram Reels and Facebook Reels. A draft, queued upload, private post and public post need different follow-up. On a partial failure, check receipts before retrying only the failed destinations. Revisit **Schedule & Calendar**, **Video Catalogue** and **Analytics** for the result.

## Recovery

- If a guest page is still open, use **Download editable file** before refreshing or changing browsers.
- If another editor saved first, keep a separate copy of your work. Compare revisions before restoring. History retains the last 20 saves. Restoring creates a fresh draft.
- If text does not fit, shorten the affected line or adjust the placement. Keep required wording intact. If the advanced video compositor reports an unsupported script, use a supported campaign export or a reviewed externally rendered file.
- If media is missing, reconnect it and check every placement using it. If the browser cannot encode the chosen resolution, try a smaller size on a secure desktop browser with video encoding support.
- If a master or schedule is blocked, read the failed check and reference. Verify the approved revision and the actual file again after changes. For an uncertain provider outcome, check the job and stored receipt before ordering another one.
