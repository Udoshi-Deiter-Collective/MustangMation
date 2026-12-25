import type {
  ABHypothesis,
  LearnedHookFormula,
  LearnedVisualTemplate,
  MonetizationProfile,
  ProductionRun,
} from '../types/pipeline';

export const SYSTEM_PROMPT_BLOCK = `Make a 62–68 s vertical video (1080x1920, 30fps, H.264/AAC).
Speech starts in frame 1 with no intro. Say the promise and
the keyword by 3 s; show proof before 5 s. Use 13–16 shots
of 4–5 s each and 3–5 numbered beats, one open loop closed
by 60 s. Deliver the payoff as promised, then one spoken
"send this to…" line. The final line loops into the opening.
Burned captions at y 950–1250, 2 lines max; all key content
inside x90–990, y270–1250. Original or claim-free music
under the voice. No watermarks, logos, end cards, outros,
silence or licensed tracks.`;

export const DEFAULT_BAN_LIST: string[] = [
  'hey guys',
  'welcome back',
  'follow for more',
  'like and subscribe',
  'link in bio',
  'smash that button',
  'before we begin',
  'stay tuned',
  'tiktok watermark',
  'capcut outro',
];

export const INITIAL_AB_HYPOTHESES: ABHypothesis[] = [
  {
    id: 'test-hook-variants',
    tag: 'Hook Variants',
    hypothesis:
      'Rotate 3 single-variable hook variants: (a) spoken claim + result on screen, (b) spoken question + face, (c) result visual first + voice.',
    metric: 'YouTube "stayed to watch" % and Reels 3s-views ÷ impressions',
    status: 'testing',
    notes: 'Topic 13 used curiosity-gap claim; test result-first visual on Topic 17 next.',
  },
  {
    id: 'test-breath-trim',
    tag: 'Breath & Filler Cuts',
    hypothesis:
      'Jump-cut out breaths and filler words inside shots without increasing scene-level cuts past 13–16.',
    metric: '5-second pass rate (TikTok CRP KPI) and completion %',
    status: 'queued',
    notes: 'Keep scene average at 4–5s (~12 shots/min optimal per arXiv 2604.19995).',
  },
  {
    id: 'test-nonface-30s',
    tag: 'Non-Face Shot <30s',
    hypothesis:
      'Transition from talking head to a 2.5D demo/diagram before 25–30s since face benefit reverses by 30s.',
    metric: '30-second retention delta',
    status: 'validated',
    notes: 'Flat 2.5D molecule diagrams sustained 96% avg viewed on Topic 13 sample.',
  },
  {
    id: 'test-send-prompt',
    tag: '45–60s Send Prompt',
    hypothesis:
      'Place one spoken "send this to the friend who…" line right after the main payoff; move comment asks to pinned comment.',
    metric: 'Instagram Reels sends ÷ reach',
    status: 'testing',
    notes: 'Mosseri Jan 2025 confirmed sends per reach leads non-follower distribution.',
  },
  {
    id: 'test-seamless-loop',
    tag: '60–68s Seamless Loop',
    hypothesis:
      'Flow the final spoken clause directly into frame 1 without an end card or outro to lift play duration past 100%.',
    metric: 'Average % viewed (play duration for TikTok CRP & Shorts)',
    status: 'testing',
    notes: 'Note: repeats boost play duration but do not add duplicate CRP qualified views.',
  },
];

export const INITIAL_LEARNED_HOOKS: LearnedHookFormula[] = [
  {
    id: 'hook-curiosity-gap-density',
    formula: 'Why does [familiar object] behave this way in [everyday setting]?',
    bestPillars: 'Pillar 2 & Pillar 5',
    sourceTopicId: 13,
    winMetric: '78% 3s hold rate (YT Shorts)',
  },
];

export const INITIAL_LEARNED_TEMPLATES: LearnedVisualTemplate[] = [
  {
    id: 'tpl-stacked-bars',
    name: 'stacked_volume_comparison',
    description: 'Full-width top-and-bottom comparison bars on 9:16 vertical frame for easy reading on mobile.',
    sourceTopicId: 13,
  },
];

export const INITIAL_MONETIZATION_PROFILE: MonetizationProfile = {
  tiktokFollowers: 14200,
  tiktokViews30d: 184500,
  tiktokPersonalAccount: true,
  youtubeShortsViews90d: 6420000,
  youtubeTermsAccepted: false,
  igAccountStatusChecked: '2026-12-01',
  fbReelsPosted30d: 11,
  fbDistinctDays30d: 8,
};

export const SAMPLE_RUN_TOPIC_13: ProductionRun = {
  topicId: 13,
  format: 'rapid-30s',
  updatedAt: '2026-12-15T12:00:00Z',
  stage2: {
    format: 'rapid-30s',
    generatedAt: '2026-12-15T10:15:00Z',
    topicKeyword: 'Why Ice Floats',
    payoffStatement:
      'When water freezes, its molecules settle into an open crystal structure. The same mass takes up more space, so ice is less dense and floats.',
    sendTriggerLine: 'Send this to a friend who loves a kitchen experiment.',
    selectedHookId: 'a',
    hookVariants: [
      {
        id: 'a',
        label: 'Variant A · Spoken claim + result on screen',
        mechanic: 'A familiar observation in close-up',
        line: 'Why does ice float in a glass of water?',
        visualCue: 'A cube dips below the surface, then bobs back up.',
      },
      {
        id: 'b',
        label: 'Variant B · Spoken question + face',
        mechanic: 'Prediction before the demonstration',
        line: 'Freeze a cup of water. Does the water take up more space or less?',
        visualCue: 'The presenter holds a marked plastic cup beside a frozen sample.',
      },
      {
        id: 'c',
        label: 'Variant C · Result visual first + voice',
        mechanic: 'A visible change in volume',
        line: 'This water takes up about nine percent more space as ice.',
        visualCue: 'The frozen sample rises above the original fill line.',
      },
    ],
    researchStats: [
      { value: '100 mL', label: 'initial volume of liquid water near freezing in this example' },
      { value: '9%', label: 'approximate increase in volume as water freezes' },
      { value: '109 mL', label: 'approximate volume of the same sample as ice' },
      { value: '0°C', label: 'freezing point of pure water at standard atmospheric pressure' },
    ],
    researchBullets: [
      'Mark the level of a small sample of water in an open plastic cup before freezing it.',
      'As ice crystals grow, hydrogen bonds hold the water molecules in an open lattice.',
      'The mass of the sample stays the same if no water escapes.',
      'Density is mass divided by volume. A larger volume at the same mass means lower density.',
    ],
    learningPearls: [
      {
        kind: 'Core Science Pearl',
        text: 'An ice cube floats because it is less dense than the liquid water around it.',
      },
      {
        kind: 'Observation Pearl',
        text: 'Marking the water level before freezing makes the expansion visible.',
      },
    ],
    targetWpm: 165,
    beats: [
      {
        id: 'beat-1',
        startSec: 0,
        endSec: 3,
        beatLabel: 'Hook',
        voiceover: 'Why does ice float in a glass of water?',
        onScreenHeadline: 'WHY DOES ICE FLOAT?',
        opensLoop: true,
      },
      {
        id: 'beat-2',
        startSec: 3,
        endSec: 11,
        beatLabel: 'The mechanism',
        voiceover: 'Mark the water level on a clear plastic cup. Freeze it overnight. In the morning, the ice reaches above your mark.',
        isProofShot: true,
      },
      {
        id: 'beat-3',
        startSec: 11,
        endSec: 20,
        beatLabel: 'The crystal structure',
        voiceover: 'Zoom in. As the water freezes, the molecules settle into an open crystal pattern. That pattern takes up about nine percent more space.',
      },
      {
        id: 'beat-4',
        startSec: 20,
        endSec: 26,
        beatLabel: 'The result',
        voiceover: 'Same mass, more space. That makes ice less dense than water, so it floats.',
        closesLoop: true,
      },
      {
        id: 'beat-5',
        startSec: 26,
        endSec: 30,
        beatLabel: 'Share the experiment',
        voiceover: 'Send this to a friend who loves a kitchen experiment.',
      },
    ],
  },
  stage3: {
    generatedAt: '2026-12-15T10:30:00Z',
    verificationStatus: 'approved',
    scenes: [
      {
        sceneNumber: 1,
        startSec: 0,
        endSec: 3,
        voiceover: 'Why does ice float in a glass of water?',
        visualAction: 'A single ice cube splashes into a glass of water and rises to the surface.',
        kineticText: 'WHY DOES ICE FLOAT?',
        audioSfx: 'A soft splash and two bubbles.',
        visualTemplate: 'reveal-card',
        graphicLabels: { label: 'WATER', value: 'ICE FLOATS', footer: 'WHY?' },
        hasFace: false,
        highlightWords: ['ICE', 'FLOATS'],
        assetPrompt: 'Vertical 9:16 vector animation on dark charcoal with mint and coral accents. A clear glass with a single cube breaking the waterline. Loop on its first bounce.',
      },
      {
        sceneNumber: 2,
        startSec: 3,
        endSec: 11,
        voiceover: 'Mark the water level on a clear plastic cup. Freeze it overnight. In the morning, the ice reaches above your mark.',
        visualAction: 'Draw a line at the water level. A time lapse reveals the ice above the mark. Stack two volume bars for comparison.',
        kineticText: '100 mL → 109 mL',
        audioSfx: 'A marker squeak followed by a soft crackle.',
        visualTemplate: 'stacked-comparison',
        graphicLabels: {
          label: 'WATER', value: '100 mL', note: 'BEFORE',
          compareLabel: 'ICE', compareValue: '109 mL', compareNote: '9% MORE SPACE',
        },
        hasFace: false,
        highlightWords: ['WATER', 'ICE'],
        assetPrompt: 'Vertical 9:16 vector animation on dark charcoal with mint and coral accents. Two clear cups stacked vertically with the same starting mark. Frozen water extends above the line in the lower cup.',
        revisionNote: 'Stack the samples so the volume labels fit on a phone screen.',
      },
      {
        sceneNumber: 3,
        startSec: 11,
        endSec: 20,
        voiceover: 'Zoom in. As the water freezes, the molecules settle into an open crystal pattern. That pattern takes up about nine percent more space.',
        visualAction: 'Track four groups of water molecules as they move into a crystal. Keep each group visible as the gaps widen.',
        kineticText: '9% MORE SPACE',
        audioSfx: 'Four soft clicks as the groups line up.',
        visualTemplate: 'four-parts',
        graphicLabels: { value: '4 PARTS', unit: '1 PART', footer: 'SAME MASS' },
        hasFace: false,
        highlightWords: ['NINE', 'SPACE'],
        assetPrompt: 'Vertical 9:16 vector animation on dark charcoal with mint and coral accents. Follow four clusters of dots into a hexagonal lattice. Keep the dot count constant throughout the transition.',
        revisionNote: 'Keep the same number of molecules visible throughout the shot.',
      },
      {
        sceneNumber: 4,
        startSec: 20,
        endSec: 26,
        voiceover: 'Same mass, more space. That makes ice less dense than water, so it floats.',
        visualAction: 'Show three ice cubes dropping into water. Flip the final tile to reveal what they have in common.',
        kineticText: 'MORE SPACE / LESS DENSE',
        audioSfx: 'Three plops and a soft flip.',
        visualTemplate: 'calendar-highlight',
        graphicLabels: { unit: 'ICE', note: 'LESS DENSE' },
        hasFace: false,
        highlightWords: ['DENSE', 'FLOATS'],
        assetPrompt: 'Vertical 9:16 vector animation on dark charcoal with mint and coral accents. Three tiles show identical floating ice cubes. A fourth tile turns coral and reveals the density label.',
      },
      {
        sceneNumber: 5,
        startSec: 26,
        endSec: 30,
        voiceover: 'Send this to a friend who loves a kitchen experiment.',
        visualAction: 'Return to the glass as a second cube falls toward the water. Match the opening angle.',
        kineticText: 'TRY IT AT HOME',
        audioSfx: 'The first drop touches the surface.',
        visualTemplate: 'replay-loop',
        graphicLabels: { label: 'ICE', note: 'WHY?', value: 'FLOATS' },
        hasFace: false,
        highlightWords: ['FRIEND', 'EXPERIMENT'],
        assetPrompt: 'Vertical 9:16 vector animation on dark charcoal with mint and coral accents. Close-up of a clear glass and a suspended ice cube. End just before the first splash.',
      },
    ],
    criticFlags: [
      {
        id: 'flag-1',
        category: 'Pacing & Clutter',
        sceneNumber: 2,
        issue: 'The volume labels are hard to read with two cups side by side.',
        refinement: 'Stack the cups to give each label the full width of the frame.',
        resolved: true,
      },
      {
        id: 'flag-2',
        category: 'Negative Prompt',
        sceneNumber: 3,
        issue: 'Extra dots appearing during the transition suggest that freezing adds water.',
        refinement: 'Keep the same number of dots and change only the space between them.',
        resolved: true,
      },
    ],
  },
  stage4: {
    audioDirection: {
      voicePersona: 'Conversational, curious narrator who gives viewers time to make a prediction.',
      voiceName: 'Kore',
      musicBedDescription: 'Minimalist lo-fi synth pluck at 112 BPM, original claim-free synthesis.',
      musicBpm: 112,
      duckingDb: -18,
      targetLufs: -14.0,
      captionStyle: 'Bold sans-serif captions with ICE, SPACE, DENSE and FLOATS highlighted in mint or coral.',
      captionYBand: 'y 950–1250 px (central 70% safe zone)',
      includeBrandMark: true,
    },
    youtubeUnlistedVerified: true,
    manifest: {
      asset_id: 'VID_013_ICE_V1_FINAL',
      file_path: '/renders/2026-12/VID_013_ICE_1080x1920_30fps.webm',
      duration_sec: 29.8,
      resolution: '1080x1920',
      fps: 30,
      bitrate_mbps: 6.2,
      audio_loudness_lufs: -14.0,
      subtitles_burned: true,
      loop_seamless: true,
      claim_free_audio: true,
      youtube_unlisted_verified: true,
      compliance_check: 'PASS (General educational content)',
    },
  },
  stage5: {
    generatedAt: '2026-12-15T11:40:00Z',
    publishedAt: '2026-12-15T12:00:00Z',
    package: {
      tiktok: {
        caption: 'One ice cube, one glass, one puzzle. What changes when water freezes? #Ice #Water #EverydayScience',
        pinnedComment: 'Mark the water level on an open plastic cup before you freeze it. Where is the ice in the morning?',
      },
      youtubeShorts: {
        title: 'Why Ice Floats in Water',
        description: 'Watch a sample of water freeze and see how the shape of an ice crystal helps it float.',
        relatedVideoLink: 'Playlist: Pillar 02 — Water & Weather',
      },
      instagramReels: {
        caption: 'The water line tells the story. A cup of ice takes up more room than the same water did before it froze.',
        coverFrameSpec: 'Center the floating ice cube and its waterline within the square thumbnail crop.',
      },
      facebookReels: {
        caption: 'Why does ice float? Follow the water molecules as they settle into a crystal and leave a little more space between them.',
        fastTrackSlotDay: 9,
      },
    },
    telemetry: [
      {
        platform: 'TikTok',
        views48h: 84200,
        holdRate3sPct: 74,
        passRate5sPct: 58,
        avgViewedPct: 96,
        saves: 4120,
        shares: 1890,
        likes: 6940,
        topCommentTheme: 'Trying this with a clear cup tonight!',
        simulated: true,
      },
      {
        platform: 'IG Reels',
        views48h: 51600,
        holdRate3sPct: 69,
        passRate5sPct: 53,
        avgViewedPct: 88,
        saves: 3450,
        shares: 2310,
        likes: 4410,
        topCommentTheme: 'How much of the ice cube stays under water?',
        simulated: true,
      },
      {
        platform: 'YT Shorts',
        views48h: 38900,
        holdRate3sPct: 78,
        passRate5sPct: 64,
        avgViewedPct: 104,
        saves: null,
        shares: 640,
        likes: 2890,
        topCommentTheme: 'Can you show how fog forms next?',
        simulated: true,
      },
      {
        platform: 'FB Reels',
        views48h: 22400,
        holdRate3sPct: 66,
        passRate5sPct: 49,
        avgViewedPct: 84,
        saves: 980,
        shares: 720,
        likes: 1640,
        topCommentTheme: 'I always see faces in the clouds above the lake. Why is that?',
        simulated: true,
      },
    ],
    feedbackActions: [
      {
        id: 'fb-1',
        title: 'Trigger next-in-queue topics',
        signalAndResponse: 'Viewers asked how fog forms and why they see faces in clouds. Move Topics 17 and 44 to the top of the queue.',
        routedTo: 'Stage 1',
        applied: false,
        bumpTopicIds: [17, 44],
      },
      {
        id: 'fb-2',
        title: 'Double down on visual mechanic',
        signalAndResponse: 'Viewers replayed the stacked volume comparison in Scene 2. Try the same layout in another episode.',
        routedTo: 'Stage 3',
        applied: false,
        newVisualTemplate: {
          id: 'tpl-stacked-bars-v2',
          name: 'stacked_volume_comparison_wide',
          description: 'Full-width stacked horizontal percentage wedges for clear 9:16 mobile comparison.',
        },
      },
      {
        id: 'fb-3',
        title: 'Hook refinement',
        signalAndResponse: 'The opening question held 78% of YouTube Shorts viewers for three seconds. Try a similar question about fog.',
        routedTo: 'Stage 2',
        applied: false,
        newHookFormula: {
          id: 'hook-density-v2',
          formula: 'Why does [everyday object] behave this way in [familiar place]?',
          bestPillars: 'Pillar 2 & Pillar 5',
        },
      },
    ],
  },
};
