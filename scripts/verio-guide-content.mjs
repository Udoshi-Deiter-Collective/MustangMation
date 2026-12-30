// Each object is a page. The builder checks fit, links, text extraction and image loading before writing.
import { CREDENTIALS } from '../src/types/admin.ts';
import { FORMATS } from '../src/campaign/model.ts';

const setupNames = (category) =>
  Object.values(CREDENTIALS)
    .filter((item) => item.category === category)
    .map(({ label, env }) => [label, env]);

const campaign = {
  label: 'Creator guide',
  cover: 'coast',
  title: 'Your first campaign',
  subtitle: 'Turn a product shot, a service or a short brief into an ad you can review, adapt and deliver.',
  chapters: [
    {
      section: 'Workspace',
      title: 'Start with the offer',
      image: '12-create',
      lead: 'Open Verio Forge in a desktop browser. In the Workspace section of the sidebar, choose Create to write a brief or Templates to start from a design.',
      steps: [
        [
          'Pick your workspace',
          'Sign in at /studio to save privately. Explore as guest keeps work in this tab. Download an editable file before reloading or closing it.',
        ],
        [
          'Describe the ad',
          'Name the product, audience, offer and next step. Put the headline in quotation marks. Try “Take the long way.” with a coastal weekend for two and a link to the booking page.',
        ],
        [
          'Choose the output',
          'Attach a photo or clip. Choose Still image, Video or Animation, then the shape. Create ad opens the layout for editing. A finished MP4 can go straight to Upload a finished video.',
        ],
      ],
      tip: [
        'Starting with a link',
        'Use a product page you can reuse. Check the imported title, destination and photo. A private or script-only page may need a typed brief and a local image.',
      ],
    },
    {
      section: 'Design',
      title: 'Make the layout yours',
      image: '14-editor',
      lead: 'Edit the selected scene on the left. The preview and timeline show the result. Switch scenes to check what changes and what stays consistent.',
      steps: [
        [
          'Copy',
          'Set the headline and supporting text for this scene. Check the brand, action and destination for the whole design. Replace every example before delivery.',
        ],
        [
          'Design',
          'Choose a layout and type style. Set colors, logo and exact disclosure. Use a saved brand kit for repeat work. A lock keeps those settings together while you edit.',
        ],
        [
          'Media',
          'Choose a photo or video, then move the focal point. Use Fit entire image to keep an entire product in view. Adjust only for one size when a square and a story need different crops.',
        ],
      ],
      tip: [
        'Check the smallest version',
        'The safe area is a guide. A large logo, a long word or fine print may need a different layout. Inspect each size at its actual dimensions.',
      ],
    },
    {
      section: 'Product photography',
      title: 'Keep the label in focus',
      image: '18-product',
      lead: 'Use separate layers for the background and the product. A real product image keeps the packaging and label intact when you change the setting.',
      steps: [
        [
          'Pick a setting',
          'Use Media to place a photo, clip or color behind your product. Apply the background to all scenes for a consistent look.',
        ],
        [
          'Add a product',
          'Choose Product and upload a transparent PNG or WebP. For a plain backdrop, try Remove solid background. Inspect the edge and check light-colored labels before saving a copy.',
        ],
        [
          'Pose the product',
          'Drag to position, then adjust size, rotation and shadow. Choose a motion and play the result. Apply it across scenes if the same product appears throughout.',
        ],
      ],
      tip: [
        'Check a second shape',
        'Switch from landscape to vertical. Adjust the product only for this placement to keep the original crop intact. Check that text, the logo and the action are clear.',
      ],
    },
    {
      section: 'Motion',
      title: 'Direct the movement',
      image: '20-motion',
      lead: 'In Motion, choose a scene effect and a separate text entrance. Keep the offer readable as the picture moves.',
      steps: [
        [
          'Choose a preset',
          'Select Fade, Rise, Zoom, Wipe or Cascade. Set the entrance duration and easing. Play from the start of the scene to see how the lines arrive.',
        ],
        [
          'Set a keyframe',
          'Choose Keyframes. Scrub within the scene, then select Add keyframe. Adjust scale, opacity and vertical position. The action and disclosure stay in place.',
        ],
        [
          'Review the cut',
          'Select each numbered point to inspect it. Move or remove interior points. The first and last points stay at the scene boundaries.',
        ],
      ],
      tip: [
        'When the length changes',
        'Keyframes keep their percentage of the scene. A point at 50% stays halfway through, even if you shorten the scene. Play the result with the final audio.',
      ],
    },
    {
      section: 'Motion & sound',
      title: 'Play it before you export',
      lead: 'A still uses the first scene. An animation or video plays the timeline. Keep the product visible long enough for someone to understand the offer.',
      steps: [
        [
          'Arrange scenes',
          'Select, duplicate, reorder or add scenes in the timeline. Set the overall length and each scene’s share of it in Motion. Inspect the first frame and the last action.',
        ],
        [
          'Trim a video clip',
          'In Media, set the clip start and end. A short selection repeats within its scene. Turn on the source audio only if you intend to use that recording.',
        ],
        [
          'Add a voice',
          'In Audio, record a take or upload one. A signed-in account can use the local voice when installed. Configured external voices can incur usage charges. Listen before you keep a take.',
        ],
        [
          'Fit the narration',
          'Fit video to voiceover adjusts timing. Recheck the last line. Enable Lower background audio during speech for the soundtrack and original clip audio. Adjust the reduction and listen again.',
        ],
        [
          'Check captions',
          'Enter the actual words. Choose Plain, Highlight word or Karaoke. Word progress within each caption is estimated. Compare the preview and the downloaded video with audio on.',
        ],
      ],
      tip: [
        'Silent deliverables',
        'A GIF or HTML ad has no sound. A silent movie is available through Export. Short-form publishing needs audio and a passing file report.',
      ],
    },
    {
      section: 'Audio',
      title: 'Match captions to speech',
      image: '21-caption-timing',
      lead: 'In Audio, open Edit timing or import SRT. Start with the transcript or a plain UTF-8 SRT. The waveform shows the voiceover when available.',
      steps: [
        [
          'Adjust a line',
          'Select a line. Drag the timeline to the word, then step by frame with the arrow keys. Use Set start here or Set end here, or type seconds.',
        ],
        [
          'Refine the breaks',
          'Use Shift all to align the selected line with the playhead and preserve the gaps. Split, merge or add a line in a gap to refine one section.',
        ],
        [
          'Apply the edit',
          'Enable Show captions in video to burn them into the picture. Apply captions updates the transcript and timings together. Download SRT saves a separate file.',
        ],
      ],
      tip: [
        'Check after changes',
        'Editing the transcript resets custom timing. Changing duration scales the times. Verify the final recording and video together.',
      ],
    },
    {
      section: 'Adaptation',
      title: 'One idea, several placements',
      lead: 'Choose a shape in the editor or select several in Export. The layout adapts at each size. Verify the lettering, product edges and disclosure on every version.',
      columns: ['Placement', 'Pixels', 'Starting use'],
      rows: Object.values(FORMATS).map(({ name, w, h, use }) => [name, w + ' × ' + h, use]),
      tip: [
        'Choose the right file',
        'Use PNG for sharp lettering, JPEG or WebP for lighter images, or a clean photo for separate assets. Check the destination’s current placement requirements before trafficking.',
      ],
    },
    {
      section: 'Adaptation',
      title: 'Compare two placements',
      lead: 'See how the same ad looks in two sizes before export. Both views use the same creative, scene and playback position.',
      image: '26-compare-placements',
      steps: [
        [
          'Start at the scene you want',
          'Choose a size in the editor. For a video or animation, move to the part you want to check. Select Compare above the canvas.',
        ],
        [
          'Check a second size',
          'Pick another size above the right picture. Check the product crop, action and required wording. Turn on Safe area for guides on both sides. Play to check motion with one audio mix.',
        ],
        [
          'Return to the editor',
          'Press Escape. Your original size and current position stay selected. To fix one crop, switch to that size in the editor and use its placement override in Media.',
        ],
      ],
      tip: [
        'Review without changing approval',
        'Comparing sizes leaves the saved version and its approval intact. Check the exported files too, especially small print and platform overlays.',
      ],
    },
    {
      section: 'Variants',
      title: 'Work from a spreadsheet',
      lead: 'Use Variants for a controlled comparison or a product list. Keep a stable key for every version so its exported files and results match.',
      steps: [
        [
          'Prepare your rows',
          'Use a header row and one item per line. Import up to 100 variants. Matching keys update in place. Review changed and removed rows. Unchanged ads keep their results.',
        ],
        [
          'Replace the right fields',
          'For a hook test, change the opening, action or link. Choose Full ad CSV to vary later scenes, products and scripts as well. Check each row before importing.',
        ],
        [
          'Match each visual',
          'Upload files to the media library first. Choose an exact, unique filename for each row. Preview the crops before exporting.',
        ],
      ],
      columns: ['Column', 'Example for a fictional stay'],
      rows: [
        ['key', 'coast-july'],
        ['headline', 'Take the long way.'],
        ['body', 'A weekend of quiet coves and outdoor cinema.'],
        ['cta', 'Plan your stay'],
        ['locale', 'en-GB'],
        ['media', 'coast.webp'],
        ['url', 'https://example.com/stays'],
        ['alt', 'A small boat in a turquoise cove.'],
      ],
      tip: [
        'Start small',
        'Check the first file. In Export use Choose specific creatives or Variants only to skip the original. Select a few rows or download every version.',
      ],
    },
    {
      section: 'Variants',
      title: 'Preview a full catalog ad',
      image: '19-catalog',
      lead: 'Start with a video and a few products. In Variants choose Import catalog CSV. Open Full ad CSV for an example with one row per version.',
      steps: [
        [
          'Choose the scope',
          'Use sequence in the scope column or choose Apply every row to the full ad. Map product_image to the exact filename of a product you have uploaded.',
        ],
        [
          'Review every scene',
          'Set scene_2_headline, scene_2_body or scene_2_media to change a specific scene. Use the number of a scene already in the video. Expand a row to check the pictures, offer and link.',
        ],
        [
          'Prepare a new take',
          'Import the rows. Select a version, then check its transcript. Open it as a separate campaign to record or generate matching speech and request its own approval.',
        ],
      ],
      tip: [
        'Listen again',
        'A replacement transcript does not change a spoken recording. Full ads mute the original voice and clip sound. Review any shared soundtrack for the new market.',
      ],
    },
    {
      section: 'Localization',
      title: 'Adapt a campaign for a market',
      image: '17-market',
      lead: 'In Variants, preview the version you want to start from. Choose Adapt for a market. The new draft has its own approval and a link you can change.',
      steps: [
        [
          'Compare both versions',
          'Enter the language and market. Review each scene beside the original. Type the copy yourself or confirm one translation request if a text provider is available.',
        ],
        [
          'Localize the details',
          'Check narration, alt text, destination and required wording. Verify every offer and number. A locked kit protects the original disclosure. Apply an approved local kit in Design if needed.',
        ],
        [
          'Make a new recording',
          'Create the local campaign. It opens without the old voice, with muted clips. Record or upload the new voice in Audio. Play the captions, check the pace and review every size.',
        ],
      ],
      tip: [
        'Check the original files',
        'Text, voices or prices inside photography and footage stay as supplied. Replace the media if those details differ for your market.',
      ],
    },
    {
      section: 'Review',
      title: 'Get approval for the right version',
      lead: 'Review the output and its source materials. File checks cannot establish that a claim is true or that a person agreed to appear in an ad.',
      steps: [
        [
          'Verify what you can support',
          'Check current prices, inventory, dates and offer conditions. Confirm permissions for every likeness, image, clip, voice and soundtrack. Route sensitive claims to the right reviewer.',
        ],
        [
          'Download a review PDF',
          'In Export, choose placements and versions. Download review PDF includes contact sheets, the project name and copy, without the editable source files. For video, also share the final export to check timing and sound.',
        ],
        [
          'Ask a teammate',
          'Open Review and enter the email of another Verio Forge account. The request appears in their Reviews inbox. They can preview this revision and its media, then approve it or suggest changes.',
        ],
        [
          'Resolve feedback',
          'Use Reviews to see the response. Editing ends access to the earlier version and calls for fresh sign-off. Check that your latest changes have saved. Revoke a request if you sent it to the wrong person.',
        ],
        [
          'Sign off',
          'Approve this version after the outstanding reviews are resolved. An edit or another review request clears approval. Prepare a fresh master before posting an updated version.',
        ],
        [
          'Keep a working copy',
          'The version history lets you return to recent edits. Save a private template for repeat designs. For a portable copy use Export and Download editable file. Opening it creates a separate draft.',
        ],
      ],
      tip: [
        'Share deliberately',
        'An editable .verio file includes the creative and its source media. Approvals, results and internal notes stay with the original. Keep the file in a location appropriate for the client.',
      ],
    },
    {
      section: 'Production',
      title: 'Plan a narrated spot',
      image: '15-board-plan',
      lead: 'For a 30 or 65 second vertical production, open Copy and choose Script & storyboard. Your campaign remains available.',
      steps: [
        [
          'Write from brief',
          'Transfer the campaign direction and optional references into the script writer. Review any proposed provider use. Check hooks, supporting facts, audience and spoken wording.',
        ],
        [
          'Use my script and visuals',
          'Choose six to eight panels. Put one spoken line per panel or let Verio Forge split the script. Choose Check timing with local voice to hear a temporary read. Another narrator may speak at a different pace.',
        ],
        [
          'Inspect the transfer',
          'The storyboard uses vertical still frames, including a final action and disclosure. Clip audio stays in the campaign. Open the panels to review the actual imagery.',
        ],
      ],
      tip: [
        'Timing targets',
        'The 30-second format accepts 27–32 seconds. The longer format accepts 62–68. The measured take determines the final length.',
      ],
    },
    {
      section: 'Production',
      title: 'Review the storyboard',
      image: '05-stage3-animator',
      lead: 'In AI Animator, check that every picture supports the spoken line. Before you have a voice take, the preview uses the planned timing.',
      steps: [
        [
          'Start with the opening',
          'Play the first few seconds. Check the product and the main claim. See whether you can follow the story with the sound off.',
        ],
        [
          'Check each panel',
          'Select a panel and review its image, narration, on-screen words and camera movement. Look for a crop that cuts off the label or a number that changes between scenes.',
        ],
        [
          'Choose a picture source',
          'In Video Producer, Slideshow animates the pictures with camera moves. Animated Video and Presenter use configured services. Read the cost review before starting a paid task.',
        ],
      ],
      tip: [
        'Looking for a job?',
        'Open Jobs in the production account menu. Check whether work is running or completed before starting another take. Video Catalogue collects playable masters.',
      ],
    },
    {
      section: 'Production',
      title: 'Preview a scene',
      image: '25-expanded-preview',
      lead: 'Choose Expand beside the preview timeline in AI Animator or Video Producer. Press Escape to return to the same playhead.',
      steps: [
        [
          'Check a cut',
          'Use Jump to scene. Step one frame back to see the outgoing picture. Step forward to check the incoming picture and its first caption.',
        ],
        [
          'Read the offer',
          'Show the safe zone and caption band. Compare the disclosure in the picture with the required wording from the brief. The reference beside the picture stays out of the video.',
        ],
        [
          'Approve and render',
          'Resolve feedback and approve the board. In Video Producer, render the master. Watch the entire file with sound and read File QA. After an edit, check whether you need a new approval or take.',
        ],
      ],
      tip: [
        'Keep review marks separate',
        'With guides on, Save clean frame gives you a plain PNG. Save with guides adds the outlines and ends the filename in -guides.png. Both are 1080 × 1920.',
      ],
    },
    {
      section: 'Delivery',
      title: 'Hand off the files',
      lead: 'Export a single asset or deliver a group with a manifest. Opening a file and reviewing it at delivery size is the last step before handoff.',
      columns: ['Output', 'What to check'],
      rows: [
        ['Still', 'Choose JPEG, PNG, WebP or the clean photo. For a video frame, set the playhead first.'],
        [
          'Movie',
          'Signed-in finishing produces MP4. Guest output depends on browser support. Reopen the file and check duration, dimensions, picture and sound.',
        ],
        [
          'GIF',
          'A silent animation up to 30 seconds. Compact display GIF reduces frames and colors. Inspect detail and readability.',
        ],
        [
          'HTML',
          'Provide a destination URL for each creative. Open the packaged index file and check the click target, final frame and file weight.',
        ],
        [
          'Batch ZIP',
          'Open manifest.csv. Match the creative key, dimensions, copy and URL to each file. Separate large batches before reaching 400 MiB.',
        ],
        [
          'Caption file',
          'Package the video with copy and SRT when narration is present. Verify timing and spelling against the recorded voice.',
        ],
        [
          'Editable file',
          'Keep a .verio file when a guest session ends. A recipient can open a separate draft and change the source design.',
        ],
      ],
      tip: [
        'File weight',
        'Small display images and GIFs use a 150 KB working target. HTML packages use 600 KB. A size check alone cannot certify acceptance by an ad network.',
      ],
    },
    {
      section: 'Delivery',
      title: 'Take a cut into OpenReel',
      image: '22-editing-kit',
      lead: 'Export one creative at a time. Select Editing kit in Export or open the kit in the storyboard preview. Unzip the download.',
      steps: [
        [
          'Place the picture',
          'Use the size in README.txt at 30 fps. Select only the numbered clips. In OpenReel, choose Automate to Sequence, Sort order (name) and Sequentially at playhead. Keep transitions off.',
        ],
        [
          'Layer the design',
          'Clean clips keep the picture and product. For campaign layouts, select Include transparent titles. Place each PNG above the matching clip for the same duration. Use cuts.csv for copy and timing.',
        ],
        [
          'Add the sound and subtitles',
          'Go to the start. Use Media actions and Add to timeline for each WAV. Import captions.srt separately. Check the words against the recording. Set subtitle size and position in the editor.',
        ],
      ],
      tip: [
        'Watch the exported file',
        'Some presets change the frame rate. Check project settings, then play the actual MP4. Keep captions clear of platform controls. Include every required line.',
      ],
    },
    {
      section: 'Delivery',
      title: 'Bring the edit back',
      image: '23-return-edit',
      lead: 'Use Upload finished edit in the kit or Upload video under Publish. Verio Forge creates a new video and keeps your source design intact.',
      steps: [
        [
          'Choose the finished video',
          'For social delivery, use a 1080 × 1920 MP4 at 30 fps with H.264 and AAC. Finish at 27–32 or 62–68 seconds. Check the disclosure in the picture.',
        ],
        [
          'Restore the public copy',
          'If you opened Publish, expand Bringing back an edit and select manifest.json from the kit. Review the title, description and required text before applying them.',
        ],
        [
          'Run the checks',
          'Choose Upload & check edit. Review all eleven rows. Eight are measurable on an upload. Check the proof, safe zones and fonts by watching the video. Choose channels and review each draft.',
        ],
      ],
      tip: [
        'If the file fails',
        'For portrait MP4 or WebM with audio up to 192 MiB, Optimize volume and bitrate prepares a copy targeting 7 Mbps and −14 LUFS. Repair long pauses in the original edit.',
      ],
    },
    {
      section: 'Delivery',
      title: 'Check the finished frames',
      image: '24-review-frames',
      lead: 'Pause the uploaded or rendered video in Video Producer. Choose Inspect frames below the player to examine the stored file.',
      steps: [
        [
          'Visit the opening',
          'Frame numbers begin at zero. Choose Opening and then Before 5 s. Look for the first proof and check whether there is enough time to read it.',
        ],
        [
          'Compare a cut',
          'Enter a frame from cuts.csv. Use Previous frame and Next frame to check both sides. With the slider focused, use the arrow keys. Verify the title, picture and subtitles change together.',
        ],
        [
          'Check the type',
          'On a vertical master, show the safe zone and caption band. Check the lettering and required wording. Save frame PNG keeps the decoded picture without the guides.',
        ],
      ],
      tip: [
        'Finish the review',
        'Close with Escape. Play the entire file with sound. Inspecting a frame leaves the master, QA result and publishing decision unchanged.',
      ],
    },
    {
      section: 'Distribution',
      title: 'Decide where it goes',
      image: '07-stage5-publisher-monitor',
      lead: 'For direct social publishing, start with an approved vertical ad with audio, an existing master or a finished upload.',
      steps: [
        [
          'Prepare the master',
          'Choose Publish and select connected destinations. Preparation checks the file. It sends no posts. You can review the file before connecting a channel.',
        ],
        [
          'Review the actual post',
          'Play the master. Select the channels you want. Check titles, required wording, accounts and privacy. Review each channel before confirming an upload or choosing a time.',
        ],
        [
          'Check the receipt',
          'An accepted upload may be unlisted, private or a draft. Use its next step to verify visibility. After partial failure, retry only the failed destinations.',
        ],
      ],
      tip: [
        'After delivery',
        'Compare the receipts and 48-hour results in Publisher and Analytics. Use observed results in Variants to choose a starting point for your next test.',
      ],
    },
    {
      section: 'Reference',
      title: 'Find your way back',
      lead: 'Find the source design in Workspace → Campaigns. Under Production, open Video studio or Video catalogue. The next section, Distribution, contains Publish, Schedule and Analytics.',
      columns: ['Shortcut', 'Action'],
      rows: [
        ['Ctrl or ⌘ + K', 'Open “Search Verio Forge” to find designs, templates and tools.'],
        ['Ctrl or ⌘ + Enter', 'Create from the brief.'],
        ['Ctrl or ⌘ + Z', 'Undo in the editor.'],
        ['Ctrl or ⌘ + Shift + Z', 'Redo an edit.'],
        ['Space', 'Play or pause outside a field.'],
        ['Escape', 'Close a dialog when the operation permits.'],
      ],
      steps: [
        [
          'If a save conflicts',
          'Keep a copy of your changes before reloading. Check the newest revision before approving.',
        ],
        [
          'If a service is missing',
          'Ask an administrator to check the selected route and connection. Local media and the editor remain available.',
        ],
        [
          'If a send is uncertain',
          'Check the channel and receipts before trying again. Keep the job or error reference for support.',
        ],
      ],
      tip: [
        'Get the other guides',
        'Open Help & shortcuts in a signed-in account. In Video studio, select the question mark in the toolbar. In “Welcome to Verio Forge”, choose Guides.',
      ],
    },
  ],
};

const admin = {
  label: 'Administrator guide',
  cover: 'drive',
  title: 'Account and service setup',
  subtitle:
    'Give the right people access, decide which services each step can use and verify delivery before a release.',
  chapters: [
    {
      section: 'Access',
      title: 'Set up a workspace',
      image: '11-admin',
      lead: 'Sign in with an administrator account. Open the account menu and choose Admin. Overview & Routing shows the configured services and where work is sent.',
      steps: [
        [
          'Invite a teammate',
          'Open Users & access and choose Create invite. Check the person’s address and role. Give creators the editor role and reserve administrator access for people managing the installation.',
        ],
        [
          'Check the account boundary',
          'New accounts have their own campaign and production work. Use a review request to share one revision. Opening someone else’s invite is not a way to inspect their library.',
        ],
        [
          'Verify the first session',
          'Have the invited user check which account is active. Sign-in trouble can involve an expired invite, a disabled account or the configured identity provider. Keep the error reference.',
        ],
      ],
      tip: [
        'On a shared computer',
        'Finish saves, export local guest work and sign out before switching users. Keep passwords, provider keys, invite URLs and tokens out of screenshots and support messages.',
      ],
    },
    {
      section: 'Production routing',
      title: 'Choose what can run locally',
      lead: 'A saved credential, a working connection and an authorized model are different checks. Configure the smallest set of services the team needs.',
      columns: ['Control', 'What it affects'],
      rows: [
        [
          'Topic & template parser',
          'Interprets topic lists during an assisted import. The campaign CSV importer works separately.',
        ],
        ['Research & script', 'Drafts production scripts and campaign copy using the selected text route.'],
        [
          'Animation direction',
          'Creates and critiques storyboards. Supplied pictures and a creator’s script can also build a local draft.',
        ],
        [
          'Video generation',
          'Sets the starting provider for generated footage. An editor can choose a compatible model during review.',
        ],
        [
          'Voiceover',
          'Choose the local studio voice or a configured cloud service. Inspect the saved route even on a new install.',
        ],
        [
          'Captions',
          'Choose studio timing or a supported transcription service. A timed voice take can supply its own measurements.',
        ],
        [
          'Publishing copy',
          'Drafts titles, captions and feedback. This is separate from channel authorization and upload.',
        ],
      ],
      tip: [
        'Save and test',
        'Use Save providers in Overview & Routing. Test connection in the relevant service panel, then run an authorized small job. A successful probe does not test a full render or post.',
      ],
    },
    {
      section: 'Service inventory',
      title: 'Connect AI and media tools',
      lead: 'In AI & Media Services, select the provider, add an authorized credential or use the installation’s environment setting, then save. The table lists registered names only.',
      columns: ['Service', 'Environment name'],
      mono: [1],
      rows: setupNames('ai-media'),
      tip: [
        'Model selection',
        'A service may offer more than one model. Check the selected model and available features in the active installation before assigning it to a route. Local editing needs no cloud model.',
      ],
    },
    {
      section: 'Service inventory',
      title: 'Connect publishing accounts',
      lead: 'Publishing Platforms supports direct connections and the Zernio transport. Decide which account will post, how drafts are handled and who owns release approval.',
      columns: ['Direct connection', 'Environment name'],
      mono: [1],
      rows: setupNames('publishing'),
      steps: [
        [
          'Direct',
          'Check the intended YouTube and TikTok identity. For Meta, verify the Instagram user ID and Facebook Page ID alongside the corresponding access. Save the publishing settings.',
        ],
        [
          'Zernio',
          'Each publisher connects their own profile in Account settings. Check the selected network account. Resolve ambiguous or missing account selections before scheduling.',
        ],
      ],
      tip: [
        'Release defaults',
        'The direct configuration starts with YouTube unlisted and TikTok inbox draft unless changed. Review the current delivery mode in the confirmation screen. Other channels can publish publicly.',
      ],
    },
    {
      section: 'Scheduling',
      title: 'Separate planning from posting',
      image: '09-schedule-calendar',
      lead: 'An entry on a calendar can be a reminder. Automatic publishing is a separate, explicitly confirmed choice.',
      steps: [
        [
          'Set the time zone',
          'Use Calendar & Scheduling for the studio time zone and preferred windows. Verify the date in the creator’s calendar, especially near a clock change.',
        ],
        [
          'Choose a channel',
          'Inspect the master, caption, account, mode and scheduled time. Set individual slots to stagger delivery. Check any remaining all-channel slot before confirming.',
        ],
        [
          'Review at send time',
          'If a run is blocked, check that its master is current, file checks still pass and the campaign is still approved. Correct the problem, then revisit the schedule and channel receipts.',
        ],
      ],
      tip: [
        'Calendar access',
        'A calendar connection does not authorize a social account. A schedule time and an actual publication time are separate records.',
      ],
    },
    {
      section: 'Service inventory',
      title: 'Calendar and automation',
      lead: 'Use Calendar & Scheduling to review provider configuration. Studio & Automation is the home for installation-level automation and runtime settings.',
      columns: ['Connection', 'Environment name'],
      mono: [1],
      rows: [...setupNames('calendar'), ...setupNames('studio')],
      steps: [
        [
          'Calendar connections',
          'Use the redirect information shown for this installation. Connect the intended Google or Outlook calendar. Check the selected destination before syncing scheduled work.',
        ],
        [
          'Personal automation',
          'For new MCP integrations, create a personal token in Account settings. Use a separate name per client. The installation-wide MCP entry is a legacy compatibility setting.',
        ],
        [
          'Runtime checks',
          'Confirm FFmpeg and FFprobe are available to the server process. The local voice uses the FFmpeg flite filter. The production renderer also needs its built video bundle and browser runtime.',
        ],
        [
          'Credential changes',
          'Saved values take precedence over environment defaults. Clearing a saved value can reveal an existing environment setting. Verify the effective route afterward.',
        ],
      ],
      tip: [
        'Scope of this list',
        'These names come from the credential registry. Separate routing, model, account ID and hosting settings are documented with the installation. No secret values belong in this guide.',
      ],
    },
    {
      section: 'Release checks',
      title: 'Prove the workflow in stages',
      lead: 'Test the low-cost, reversible steps before a paid generation or a public upload. Record the account, project, version and outcome of each check.',
      steps: [
        [
          'Create',
          'Use a test product you may publish. Make a still and export at least two shapes. Confirm its destination, text, disclosure and image rights.',
        ],
        [
          'Render',
          'Create a short narrated vertical video. Listen through the ending. Review the master file checks and any visual checks that must be completed by a person.',
        ],
        [
          'Review',
          'Request review from a second account and inspect exactly what it can see. Approve the final revision. Prepare the master and verify a disconnected destination cannot be selected.',
        ],
        [
          'Authorize separately',
          'Test a real provider, post or scheduled release only with explicit authority. Confirm the actual account, audience, spend and wording. Never treat connection testing as release permission.',
        ],
        [
          'Reconcile',
          'Check the receipt and the destination itself. Log each channel independently. For a partial failure, retain successes and retry only the failed channels.',
        ],
      ],
      tip: [
        'If something fails',
        'Keep the error reference and job ID. Check Jobs, delivery receipts, current configuration and account access before trying again. Escalate an uncertain paid or publishing result before repeating it.',
      ],
    },
  ],
};

const mcp = {
  label: 'MCP authoring guide',
  cover: 'pace',
  title: 'Author with MCP',
  subtitle:
    'Write and save a production draft from an authorized client. Keep generation, approval and release separate.',
  chapters: [
    {
      section: 'Access',
      title: 'Connect a named account',
      lead: 'The Model Context Protocol (MCP) tools work with production topics. To reuse a campaign, first send it to video production from the editor.',
      steps: [
        [
          'Create a personal token',
          'In Account settings, open MCP tokens and choose Create token. Use a name that identifies the client. Store the value in that client’s private configuration. Never include it in a prompt or a working document.',
        ],
        [
          'Choose a transport',
          'The application accepts authenticated JSON-RPC requests at /api/mcp. For a local stdio client, run npm run mcp from the configured checkout with STUDIO_MCP_TOKEN in the process environment.',
        ],
        [
          'Check the workspace',
          'Start with tools/list and resources/list. Read the workspace summary. Confirm that the project, active account and topic belong to the intended client before making any change.',
        ],
        [
          'Set an explicit scope',
          'Tell the client whether it may write a draft, change a queue or start a job. Preserve the numeric topic ID and the chosen format in every write.',
        ],
      ],
      tip: [
        'What local authoring means',
        'The save tools persist supplied content without calling a generation model. Your MCP client may use its own paid service. Provider jobs and automatic publishing have separate costs and permissions.',
      ],
    },
    {
      section: 'Discovery',
      title: 'Read before writing',
      lead: 'Use the identifiers returned by the running server. The historical URI scheme remains in place so existing integrations continue working.',
      columns: ['Resource URI', 'What to inspect'],
      mono: [0],
      rows: [
        ['mustangmation://workspace/summary', 'Library status, production context and active work.'],
        ['mustangmation://topics/queue', 'Topic IDs, priorities and existing state.'],
        ['mustangmation://playbook/authoring-guide', 'Current scene fields, graphic slots, timing and review checks.'],
        ['mustangmation://playbook/system-prompt', 'Production instructions for the configured workflow.'],
      ],
      steps: [
        [
          'Find the project',
          'Use list_topics with query, pillarId, status or limit. Check the title and topic ID against The List. Do not assume a particular sample topic exists.',
        ],
        [
          'Choose an assignment',
          'Use pull_next_topic only when working the priority queue. For a named campaign, use its existing topicId instead. Keep the target format consistent.',
        ],
        [
          'Recheck before saving',
          'Keep a local copy of the proposed change. If another editor has changed the run, refresh and reconcile before replacing their work.',
        ],
      ],
      tip: [
        'A safe first request',
        'Ask the client to list tools, read the authoring guide and identify the topic. Ask for a proposed script only. Review it before allowing any save or generation.',
      ],
    },
    {
      section: 'Stage 2',
      title: 'Save the advertiser’s words',
      image: '04-stage2-script-writer',
      lead: 'Use save_script with topicId, format and script. Choose rapid-30s or crosspost-65s. Use the actual offer, supported facts and required wording from the brief.',
      steps: [
        [
          'Structure the script',
          'Provide topicKeyword, payoffStatement, sendTriggerLine and hookVariants. Give the opening alternatives distinct IDs and choose the one that matches the first spoken beat.',
        ],
        [
          'Document the sources',
          'Supply researchStats, researchBullets and learningPearls. Use empty arrays where appropriate. Check original evidence for claims and inspect droppedCitations after a save.',
        ],
        [
          'Time the beats',
          'Send beats in order with start and end times, spoken words and short on-screen text. Compare the returned format and word count with the intended read.',
        ],
      ],
      tip: [
        'Review in the browser',
        'Open the same production in AI Script Writer. Confirm product names, dates, pricing, restrictions and voice before saving pictures. A script change can invalidate downstream work.',
      ],
    },
    {
      section: 'Stage 3',
      title: 'Keep approval visible',
      image: '05-stage3-animator',
      lead: 'Use save_storyboard with topicId, scenes and verificationStatus set to draft. A storyboard describes pictures, timing, narration and the action in each shot.',
      steps: [
        [
          'Build the sequence',
          'Use consecutive scene numbers and contiguous time windows. Set voiceover, kineticText, visualAction, template and other required fields from the installed schema. Use only panel references that belong to this topic.',
        ],
        [
          'Review the draft',
          'Verify the product, action, safe area and exact disclosure. Check each picture and the final frame. Resolve feedback and return to the browser if an illustration needs replacing.',
        ],
        [
          'Record the decision',
          'Prefer the browser approval control. An approved save through MCP records the decision under the named account. Use it only after explicit permission for that board.',
        ],
      ],
      tip: [
        'After an edit',
        'Recheck the approval and narration. A previous master or voice take may no longer match the saved story. Keep the changed version as a draft until review is complete.',
      ],
    },
    {
      section: 'Stage 4',
      title: 'Follow a job through playback',
      image: '06-stage4-video-producer',
      lead: 'Use Video Producer to review the configured sources. A render can invoke paid narration or transcription depending on the active settings.',
      steps: [
        [
          'Choose narration',
          'Check the route before calling synthesize_voiceover. Verify the approved script. Wait for the current take and compare its length with the format before commissioning footage.',
        ],
        [
          'Render once',
          'Use render_master_mp4 for the approved topic. Keep its job ID. If waitSeconds expires, use get_job or list_jobs before retrying. Reuse an idempotency key only for the same request.',
        ],
        [
          'Inspect the file',
          'Use run_qa_gate for production checks. Also read the measured file report, open the video, watch to the end and listen for cuts. Inspect any unassessed items manually.',
        ],
      ],
      tip: [
        'When a job stops',
        'Check the saved state and error message. cancel_job can request cancellation where allowed. A provider may have accepted the work already. Verify cost and output before resubmitting.',
      ],
    },
    {
      section: 'Frame review',
      title: 'Inspect the rendered picture',
      lead: 'These read-only tools inspect the current project. Use a client permitted to see the customer’s images and wording. Check the topic ID before opening any media.',
      columns: ['Tool', 'Use'],
      mono: [0],
      rows: [
        [
          'inspect_frames',
          'Provide topicId. The default returns four JPEG samples from the master. Set source to video to inspect a generated film before overlays.',
        ],
        [
          'list_overlays',
          'Provide topicId and an optional timeSec. Review recorded labels, captions, bounds and safety flags. Older videos and uploaded files can lack overlay records.',
        ],
      ],
      steps: [
        [
          'Choose frames',
          'Pass times in seconds or frames as zero-based frame numbers. Use maxSize to set the longest edge. Set includeImage to false for measurements only.',
        ],
        [
          'Cross-check a caption',
          'Use the sampleTimeSec of the returned frame as timeSec in list_overlays. Compare the text and position with the actual image and inspect the cut on both sides.',
        ],
        [
          'Complete the review',
          'Watch and listen through the final file. Review the measured checks and the creative approval before preparing any delivery.',
        ],
      ],
      tip: [
        'Compact discovery',
        'For local stdio, run npm run --silent mcp -- --compact. Use search_studio_tools with a tool name to read the schema. Call run_studio_tool with its name and arguments. The same account permissions apply.',
      ],
    },
    {
      section: 'Stage 5',
      title: 'Prepare copy without posting',
      lead: 'Use save_publish_package with topicId and package to draft the four destinations. The save tools do not send a social post.',
      columns: ['Object', 'Fields'],
      rows: [
        ['tiktok', 'caption and pinnedComment. A pinned comment requires a separate action on the network.'],
        ['youtubeShorts', 'title, description and relatedVideoLink. Verify every appended link.'],
        ['instagramReels', 'caption and coverFrameSpec. Check the product in the cover crop.'],
        ['facebookReels', 'caption and fastTrackSlotDay. Check the intended Page and actual delivery time separately.'],
      ],
      mono: [0],
      steps: [
        [
          'Review the release',
          'Keep the required wording in each post. A person selects destinations, verifies the master and confirms the release in Publisher. Check automatic schedules separately.',
        ],
        [
          'Use observed results',
          'Provide telemetry only when it is measured. Preserve missing values as unknown. Use save_feedback_actions to store recommendations and apply them only with permission to change future work.',
        ],
        [
          'Keep a record',
          'Return the topic ID, format, job IDs, file status and any unresolved checks. State which actions actually ran and which are drafts.',
        ],
      ],
      tip: [
        'If a message is uncertain',
        'Check Jobs, Publisher and the destination account. Repeating a call with a fresh key can cause another generation or submission.',
      ],
    },
    {
      section: 'Tool reference',
      title: 'Know what a call can do',
      lead: 'Read tools/list on the connected server for the current schema. Keep the four save operations separate from provider-backed generation.',
      columns: ['Tool', 'Effect'],
      mono: [0],
      rows: [
        ['list_topics', 'Find topics in this workspace.'],
        ['pull_next_topic', 'Get the next priority brief.'],
        ['save_script', 'Write a supplied script.'],
        ['save_storyboard', 'Write scenes and the specified review status.'],
        ['save_publish_package', 'Save channel copy and optional telemetry.'],
        ['save_feedback_actions', 'Save actions. Applying them changes the workspace.'],
        ['generate_script', 'Use the configured script provider.'],
        ['generate_storyboard', 'Generate a board from a script.'],
        ['run_critic_gate', 'Run an assisted critique.'],
        ['synthesize_voiceover', 'Queue a voice job on the configured route.'],
        ['generate_video', 'Queue paid whole-video generation.'],
        ['generate_scene_clip', 'Retired compatibility entry.'],
        ['render_master_mp4', 'Queue a production master and file checks.'],
        ['run_qa_gate', 'Check the production inputs.'],
        ['generate_publish_package', 'Generate channel metadata.'],
        ['apply_telemetry_feedback', 'Apply feedback or request analysis.'],
        ['get_job', 'Check one job.'],
        ['list_jobs', 'Inspect current and recent jobs.'],
        ['cancel_job', 'Request cancellation when possible.'],
      ],
    },
  ],
};

export const books = [campaign, admin, mcp];
