export const SYSTEM_PROMPT_BLOCK = `Make a 62–68 s vertical video (1080x1920, 30fps, H.264/AAC).
Speech starts in frame 1 with no intro. Say the promise and
the keyword by 3 s and show proof before 5 s. Use 6–8 panels
with 3–5 numbered beats and one open loop closed
by 60 s. Deliver the payoff as promised, then one spoken
"send this to…" line. End on a complete final sentence and a
settled last shot; never loop back into the opening.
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
