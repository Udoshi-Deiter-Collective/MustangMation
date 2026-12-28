import type { VisualStyle, VisualStyleSnapshot } from '../types/visualStyle';

export const CUT_PAPER_SHADOWBOX_STYLE: VisualStyleSnapshot = {
  id: 'cut-paper-shadowbox',
  name: 'Backlit Cut-Paper Shadowbox',
  prompt:
    'Layered hand-cut matte cardstock diorama inside a backlit theatrical shadowbox, visible deckled paper fibers, deep multi-plane parallax shadows, warm rim glow, tactile 12fps stop-motion.',
};

export const RISOGRAPH_ZINE_STYLE: VisualStyleSnapshot = {
  id: 'risograph-zine',
  name: 'Risograph Zine Printmaking',
  prompt:
    'Hand-cranked soy-ink risograph print animation on fibrous cream newsprint, bold halftone dot grain, deliberate slight color-plate misregistration, kinetic screenprint overprint textures.',
};

export const NEEDLE_FELTED_CLAYMATION_STYLE: VisualStyleSnapshot = {
  id: 'needle-felted-claymation',
  name: 'Needle-Felted & Clay Stop-Motion',
  prompt:
    'Handcrafted polymer clay and needle-felted wool miniatures on practical tabletop sets, shallow macro tilt-shift lens, visible thumbprints and fuzzy wool fibers, soft studio lighting, 15fps stop-motion.',
};

export const SAUL_BASS_TITLE_STYLE: VisualStyleSnapshot = {
  id: 'saul-bass-title-sequence',
  name: '1960s Saul Bass Title Sequence',
  prompt:
    'Mid-century 1960s modernist title-sequence animation, bold jagged cut-paper silhouettes, textured dry-brush gouache lithograph fills, dramatic asymmetrical framing, snappy jazz-era editorial cuts.',
};

export const COPPERPLATE_GOLD_LEAF_STYLE: VisualStyleSnapshot = {
  id: 'copperplate-gold-leaf',
  name: 'Copperplate Engraving & Gold-Leaf Manuscript',
  prompt:
    'Animated cross-hatched copperplate intaglio engravings and woodcuts on aged cotton rag parchment, hand-tinted mineral pigments, burnished gold-leaf accents catching warm flickering candlelight.',
};

export const CLOCKWORK_AUTOMATON_STYLE: VisualStyleSnapshot = {
  id: 'clockwork-automaton',
  name: 'Clockwork Mechanical Automaton',
  prompt:
    'Practical macro tabletop stage of precision brass gears, enameled mechanical gauges, physical split-flap display boards, and articulated wooden automata under warm tungsten studio key lighting.',
};

export const UKIYO_E_SUMI_E_STYLE: VisualStyleSnapshot = {
  id: 'ukiyo-e-sumi-e',
  name: 'Ukiyo-e Woodblock & Sumi-e Ink Wash',
  prompt:
    'Fluid black sumi-e ink blooming across textured handmade washi paper, crisp carved ukiyo-e woodblock contours, mineral indigo, vermilion, and ochre pigment washes, bold negative space.',
};

export const AIRBRUSH_CYANOTYPE_STYLE: VisualStyleSnapshot = {
  id: 'airbrush-cyanotype-blueprint',
  name: '1980s Airbrush & Cyanotype Blueprint',
  prompt:
    'Retro-futuristic 1980s hand-painted gouache and airbrush industrial illustration blended with glowing architectural cyanotype schematics, crisp drafting-table linework, chrome highlights, subtle 35mm film halation.',
};

export const STAINED_GLASS_CLOISONNE_STYLE: VisualStyleSnapshot = {
  id: 'stained-glass-cloisonne',
  name: 'Backlit Stained Glass & Cloisonné',
  prompt:
    'Luminous cathedral-grade leaded stained glass and hammered brass cloisonné mosaic cells, shifting prism caustic light rays, rich jewel-tone translucency, kinetic leaded-glass scene transitions.',
};

export const ANIME_90S_STYLE: VisualStyleSnapshot = {
  id: 'anime-90s',
  name: '1990s hand-painted anime',
  prompt: '1990s hand-painted cel anime, thick ink outlines, two-tone shading, gouache background.',
};

export const BUILTIN_STYLES: readonly VisualStyleSnapshot[] = [
  { id: "silver-age-comic", name: "Silver Age Comic Book", prompt: "Original 1960s adventure comic art. Bold hand-inked outlines, Ben-Day halftones, saturated primary colors, warm off-white paper, dynamic diagonal framing, dramatic shadows and expressive poses. No existing comic characters or insignia. Leave lettering and impact bursts to post-production." },
  CUT_PAPER_SHADOWBOX_STYLE,
  RISOGRAPH_ZINE_STYLE,
  NEEDLE_FELTED_CLAYMATION_STYLE,
  SAUL_BASS_TITLE_STYLE,
  COPPERPLATE_GOLD_LEAF_STYLE,
  CLOCKWORK_AUTOMATON_STYLE,
  UKIYO_E_SUMI_E_STYLE,
  AIRBRUSH_CYANOTYPE_STYLE,
  STAINED_GLASS_CLOISONNE_STYLE,
  ANIME_90S_STYLE,
];

export const FALLBACK_STYLE_ID = CUT_PAPER_SHADOWBOX_STYLE.id;

export function defaultStyleOf(styles: readonly VisualStyle[]): VisualStyleSnapshot {
  return styles.find((s) => s.isDefault) ?? CUT_PAPER_SHADOWBOX_STYLE;
}
