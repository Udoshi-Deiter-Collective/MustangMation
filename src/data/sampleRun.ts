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
  'link in bio for sale',
  'klarna',
  'afterpay',
  'affirm',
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
    notes: 'Flat 2.5D fintech diagrams sustained 96% avg viewed on Topic 13 sample.',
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
    id: 'hook-curiosity-gap-free',
    formula: 'If [0% / free mechanism] charges nothing, how do they make billions?',
    bestPillars: 'Pillar 2 & Pillar 5',
    sourceTopicId: 13,
    winMetric: '78% 3s hold rate (YT Shorts)',
  },
];

export const INITIAL_LEARNED_TEMPLATES: LearnedVisualTemplate[] = [
  {
    id: 'tpl-stacked-bars',
    name: 'stacked_fee_comparison',
    description: 'Full-width top-and-bottom comparison bars on 9:16 vertical frame for clear mobile % legibility.',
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
    topicKeyword: 'Buy Now, Pay Later',
    payoffStatement:
      'Stores gladly pay BNPL apps 4–6% per transaction—double credit card fees—because splitting $100 into $25 today quiets your spending alarm and boosts average orders by 20–40%.',
    sendTriggerLine:
      'Send this to the friend who always clicks "4 interest-free payments" at checkout.',
    selectedHookId: 'a',
    hookVariants: [
      {
        id: 'a',
        label: 'Variant A · Spoken claim + result on screen',
        mechanic: 'Curiosity gap + vault morph',
        line: 'If "Buy Now, Pay Later" charges zero interest… how do they make billions?',
        visualCue: 'Mobile checkout showing "0% APR" morphing into a spinning $BILLIONS vault.',
      },
      {
        id: 'b',
        label: 'Variant B · Spoken question + face',
        mechanic: 'Direct checkout confrontation',
        line: 'Ever wonder why every online checkout begs you to split $100 into four payments?',
        visualCue: 'Speaker mid-sentence with glowing "4x $25" checkout button floating beside them.',
      },
      {
        id: 'c',
        label: 'Variant C · Result visual first + voice',
        mechanic: '6% fee slice reveal',
        line: 'Pay-in-four apps charge stores double what credit cards do—up to 6% on every sale.',
        visualCue: 'Instant coral-red 6% wedge sliced straight out of a crisp $100 bill.',
      },
    ],
    researchStats: [
      { value: '~90%', label: 'of the BNPL user base is Gen Z or Millennial' },
      { value: '4–6%', label: 'typical merchant fee per BNPL transaction (up to 8%)' },
      { value: '+20–40%', label: 'lift in average order value (AOV) for retailers' },
      { value: '47%', label: 'of surveyed U.S. BNPL users paid late at least once in 2026' },
    ],
    researchBullets: [
      'Demographic relevance: Gen Z and Millennials make up nearly 90% of the BNPL user base.',
      'Primary revenue engine: BNPL providers charge retailers 4%–6% (up to 8%) per transaction, roughly double the 2%–3% charged by standard credit card networks.',
      'Why stores pay double: Breaking a price into four chunks lowers checkout friction, lifting conversion and pushing average order values (AOV) up 20%–40%+.',
      'Secondary revenue engines: Late fees (47% paid late in the past year) and interest on longer-term monthly installment plans.',
    ],
    learningPearls: [
      {
        kind: 'Core Economic Pearl',
        text: '"0% interest" isn\'t charity: the merchant pays a steep hidden fee (up to 6%) to the BNPL app.',
      },
      {
        kind: 'Psychological Pearl',
        text: 'Stores gladly pay that fee because splitting a $100 price tag into "$25 today" quiets your brain\'s spending alarm and gets you to buy more.',
      },
    ],
    targetWpm: 165,
    beats: [
      {
        id: 'beat-1',
        startSec: 0,
        endSec: 3,
        beatLabel: 'Hook',
        voiceover: 'If "Buy Now, Pay Later" charges zero interest… how do they make billions?',
        onScreenHeadline: '0% INTEREST → $BILLIONS?',
        opensLoop: true,
      },
      {
        id: 'beat-2',
        startSec: 3,
        endSec: 11,
        beatLabel: 'The mechanism',
        voiceover:
          'Simple: the store pays them. Credit cards take about 2.5% per sale, while pay-in-four apps charge stores up to 6%.',
        isProofShot: true,
      },
      {
        id: 'beat-3',
        startSec: 11,
        endSec: 20,
        beatLabel: 'The psychology',
        voiceover:
          'Why do brands happily pay double? Because turning "$100" into "$25 today" quiets your brain\'s spending alarm, boosting average orders by over 20%.',
      },
      {
        id: 'beat-4',
        startSec: 20,
        endSec: 26,
        beatLabel: 'The catch',
        voiceover: 'Add late fees and interest on longer plans, and "free" money prints billions.',
        closesLoop: true,
      },
      {
        id: 'beat-5',
        startSec: 26,
        endSec: 30,
        beatLabel: 'Curiosity / retention CTA',
        voiceover: 'Next checkout, ask: is it actually cheaper, or just easier to overspend?',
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
        voiceover: 'If "Buy Now, Pay Later" charges zero interest… how do they make billions?',
        visualAction:
          'A sleek mobile checkout screen shows "0% APR" glowing mint green. The "0%" morphs and inflates into a giant spinning $BILLIONS vault.',
        kineticText: '0% INTEREST → $BILLIONS?',
        audioSfx: 'Cash register chime and bass drop.',
        visualTemplate: 'checkout-vault',
        graphicLabels: { label: 'CHECKOUT', value: '0% APR', footer: '$BILLIONS' },
        hasFace: false,
        highlightWords: ['ZERO', 'BILLIONS'],
        assetPrompt:
          'Vertical 9:16 flat 2.5D vector animation on #0E1117 dark charcoal background. Mobile checkout card showing "0% APR" in #00F5A0 mint green morphing into a clean geometric vault wheel labeled $BILLIONS. Crisp vector easing, 60fps.',
      },
      {
        sceneNumber: 2,
        startSec: 3,
        endSec: 11,
        voiceover:
          'Simple: the store pays them. Credit cards take about 2.5% per sale, while pay-in-four apps charge stores up to 6%.',
        visualAction:
          'Top-and-bottom stacked comparison bars: Top bar shows Card Network slicing a 2.5% sliver off $100. Bottom bar shows Pay-in-Four app slicing a chunky 6% coral wedge off $100.',
        kineticText: 'CARD: ~2.5% / BNPL: UP TO 6%',
        audioSfx: 'Crisp scissor-snip effect (a small snip, then a heavy chop).',
        visualTemplate: 'stacked-fee-comparison',
        graphicLabels: {
          label: 'CARD NETWORK', value: '$100', note: 'CARD: ~2.5%',
          compareLabel: 'PAY-IN-FOUR APP', compareValue: '$100', compareNote: 'BNPL: UP TO 6%',
        },
        hasFace: false,
        highlightWords: ['2.5%', '6%'],
        assetPrompt:
          'Vertical 9:16 flat 2.5D motion graphic on #0E1117. Two stacked horizontal comparison bars filling central safe zone width: top $100 bar with small 2.5% grey slice, bottom $100 bar with bold 6% #FF4D6D coral wedge sliced cleanly.',
        revisionNote: 'Revised at verification gate: stacked top-and-bottom instead of side-by-side for mobile legibility.',
      },
      {
        sceneNumber: 3,
        startSec: 11,
        endSec: 20,
        voiceover:
          'Why do brands happily pay double? Because turning "$100" into "$25 today" quiets your brain\'s spending alarm, boosting average orders by over 20%.',
        visualAction:
          'A $100 sneaker price tag triggers a flashing coral alarm icon above a stylized brain. A virtual slice cuts the tag into 4 mint $25 squares; the alarm switches off and two extra items drop into the cart as a +20% meter rises.',
        kineticText: '$100 → 4 × $25 / ORDERS +20%↑',
        audioSfx: 'Soft alarm beep, power-down hum, then 2 cheerful pop-in blips.',
        visualTemplate: 'price-tag-slice',
        graphicLabels: { value: '$100', unit: '$25', footer: 'ORDERS +20% ↑' },
        hasFace: false,
        highlightWords: ['$25', '20%'],
        assetPrompt:
          'Vertical 9:16 flat 2.5D vector animation on #0E1117 dark charcoal background. Crisp white minimalist sneaker icon with $100 tag. Coral #FF4D6D alarm vibrates, tag slices into four mint #00F5A0 squares labeled $25, two extra items drop into wireframe cart.',
        revisionNote: 'Generic "4× PAY" UI button used instead of real brand logos for global trademark neutrality.',
      },
      {
        sceneNumber: 4,
        startSec: 20,
        endSec: 26,
        voiceover: 'Add late fees and interest on longer plans, and "free" money prints billions.',
        visualAction:
          'Four $25 calendar tiles stack fast. One tile flips coral red and stamps "LATE FEE", feeding into a minimalist mint coin dispenser.',
        kineticText: 'LATE FEES + LONG-TERM APR',
        audioSfx: 'Rapid calendar flip, stamp thud, and coin clink.',
        visualTemplate: 'calendar-late-fee',
        graphicLabels: { unit: '$25', note: 'LATE FEE' },
        hasFace: false,
        highlightWords: ['LATE', 'BILLIONS'],
        assetPrompt:
          'Vertical 9:16 flat 2.5D animation on #0E1117. Four geometric $25 calendar tiles stack; fourth tile flips #FF4D6D coral stamped LATE FEE, triggering crisp #00F5A0 dollar coins.',
      },
      {
        sceneNumber: 5,
        startSec: 26,
        endSec: 30,
        voiceover: 'Next checkout, ask: is it actually cheaper, or just easier to overspend?',
        visualAction:
          'Zoom back into the exact checkout button from Scene 1 (4× PAY). A hovering cursor pauses over the mint button as the frame pulses, looping cleanly back into Scene 1.',
        kineticText: 'CHEAPER? / OR EASIER TO OVERSPEND?',
        audioSfx: 'Music cuts cleanly on the final word for a dramatic pause.',
        visualTemplate: 'checkout-loop',
        graphicLabels: { label: 'CHECKOUT', note: '$100', value: '4× PAY' },
        hasFace: false,
        highlightWords: ['CHEAPER', 'OVERSPEND'],
        assetPrompt:
          'Vertical 9:16 flat 2.5D animation on #0E1117. Sleek checkout card with mint #00F5A0 "4x PAY" pill button and crisp white vector cursor hovering, looping seamlessly to Scene 1.',
      },
    ],
    criticFlags: [
      {
        id: 'flag-1',
        category: 'Pacing & Clutter',
        sceneNumber: 2,
        issue:
          'Showing two full conveyor belts side by side on a 9:16 vertical screen makes the % labels too small on mobile.',
        refinement:
          'Stack them top and bottom instead of left and right, so each bar fills the full width of the central safe zone.',
        resolved: true,
      },
      {
        id: 'flag-2',
        category: 'Global Neutrality',
        sceneNumber: 3,
        issue:
          'Avoid using a specific real-world brand logo (e.g., Klarna or Afterpay) to keep the video globally evergreen and legally safe from trademark takedowns.',
        refinement: 'Use a generic UI button labeled "4× PAY".',
        resolved: true,
      },
    ],
  },
  stage4: {
    audioDirection: {
      voicePersona: 'Conversational, sharp, 24-year-old gender-neutral narrator (a curious peer, not a lecturing professor).',
      voiceName: 'Kore',
      musicBedDescription: 'Minimalist lo-fi synth pluck at 112 BPM, original claim-free synthesis.',
      musicBpm: 112,
      duckingDb: -18,
      targetLufs: -14.0,
      captionStyle: 'Bold sans-serif word-by-word highlighting power words (ZERO, 6%, 20%, OVERSPEND) in Mint Green or Coral.',
      captionYBand: 'y 950–1250 px (central 70% safe zone)',
      includeBrandMark: true,
    },
    youtubeUnlistedVerified: true,
    manifest: {
      asset_id: 'VID_013_BNPL_V1_FINAL',
      file_path: '/renders/2026-12/VID_013_BNPL_1080x1920_30fps.webm',
      duration_sec: 29.8,
      resolution: '1080x1920',
      fps: 30,
      bitrate_mbps: 6.2,
      audio_loudness_lufs: -14.0,
      subtitles_burned: true,
      loop_seamless: true,
      claim_free_audio: true,
      youtube_unlisted_verified: true,
      compliance_check: 'PASS (Educational only; no personalized financial advice)',
    },
  },
  stage5: {
    generatedAt: '2026-12-15T11:40:00Z',
    publishedAt: '2026-12-15T12:00:00Z',
    package: {
      tiktok: {
        caption:
          'Ever wondered how "0% interest" Buy Now, Pay Later checkout apps actually make money? The store is paying a price you don\'t see. #personalfinance #fintech #bnpl #moneypsychology #genzfinance',
        pinnedComment:
          'Fun fact: nearly half of BNPL users admit to missing at least one payment when multiple "pay-in-4" plans overlap. Drop "GUIDE" if you want our 1-page breakdown on safely tracking installments.',
      },
      youtubeShorts: {
        title: 'How "0% Interest" Buy Now Pay Later Apps Make Billions',
        description:
          'Why stores happily pay up to 6% in hidden fees for Buy Now, Pay Later, and the checkout psychology behind "$25 today."',
        relatedVideoLink: 'Playlist: Pillar 02 — Fintech, Neobanks & Modern Payments',
      },
      instagramReels: {
        caption:
          '"4 easy payments of $25" hits different than "$100," and retailers pay double in processing fees because they know it works. Send this to a friend before their next online checkout.',
        coverFrameSpec: 'Clean custom thumbnail of the "0% APR → $BILLIONS?" vault frame, centered for the 1:1 profile grid crop.',
      },
      facebookReels: {
        caption:
          'How "0% interest" checkout apps make billions: retailers pay up to 6% per sale because splitting $100 into $25 today lifts average orders by 20–40%.',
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
        topCommentTheme: 'I literally have 5 pay-in-4 payments running right now.',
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
        topCommentTheme: 'Wait stores pay 6%?! Small biz owner here, can confirm.',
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
        topCommentTheme: 'Do one on how credit card points and interchange fees are funded next!',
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
        topCommentTheme: 'Didn\'t realize merchants eat double the credit card processing cost.',
        simulated: true,
      },
    ],
    feedbackActions: [
      {
        id: 'fb-1',
        title: 'Trigger next-in-queue topics',
        signalAndResponse:
          'Comment demand on YouTube Shorts ("how credit card points/fees are funded"), together with the 44.8 shares/1K rate on IG Reels, bumps Topic 17 (Interchange Fees) and Topic 44 (The Pain of Paying) to the top of next week\'s production queue.',
        routedTo: 'Stage 1',
        applied: false,
        bumpTopicIds: [17, 44],
      },
      {
        id: 'fb-2',
        title: 'Double down on visual mechanic',
        signalAndResponse:
          'Scene 2\'s top-and-bottom comparison bar caused a visible retention spike; log "stacked_fee_comparison" as a high-performing visual template for Pillar 2 & 4.',
        routedTo: 'Stage 3',
        applied: false,
        newVisualTemplate: {
          id: 'tpl-stacked-bars-v2',
          name: 'stacked_fee_comparison_wide',
          description: 'Full-width stacked horizontal percentage wedges for clear 9:16 mobile comparison.',
        },
      },
      {
        id: 'fb-3',
        title: 'Hook refinement',
        signalAndResponse:
          'YouTube Shorts\' 78% 3-second hold rate confirms that the "If X is free, how do they make billions?" curiosity gap is a winning hook formula for Pillar 2 and Pillar 5 topics.',
        routedTo: 'Stage 2',
        applied: false,
        newHookFormula: {
          id: 'hook-free-billions-v2',
          formula: 'If [product/app] charges zero fees, how does it print billions?',
          bestPillars: 'Pillar 2 & Pillar 5',
        },
      },
    ],
  },
};
