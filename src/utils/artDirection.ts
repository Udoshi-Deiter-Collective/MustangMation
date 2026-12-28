import type { VisualStyleSnapshot } from '../types/visualStyle';
import type { StoryboardScene } from '../types/pipeline';

const movement: Record<string, string> = {
  'silver-age-comic':
    'Animate original inked characters with anticipation, follow-through, foreshortening and speed lines. Track the action with a low-angle dolly. Keep the halftone dots and printed outlines stable.',
  'needle-felted-claymation':
    'Articulate the miniature puppets frame by frame with tactile, carefully eased poses. Make felt fibers and clothing respond to wind. Track across the physical set with a macro lens and subtle focus pulls.',
  'cut-paper-shadowbox':
    'Slide separate cut-paper layers at different depths. Hinge the joints and track sideways across moving paper shadows.',
  'risograph-zine':
    'Animate screen-printed shapes with staggered ink passes and energetic match cuts. Follow the subject with a lateral pan.',
  'saul-bass-title-sequence':
    'Choreograph angular geometric silhouettes in rhythmic sweeps, then rack the camera to the next shape.',
  'copperplate-gold-leaf':
    'Reveal crosshatching along the moving contours. Tilt the plate so highlights ripple across the foil.',
  'clockwork-automaton':
    'Drive visible linkages with meshing gears. Use a precise tracking shot following each mechanical gesture.',
  'ukiyo-e-sumi-e':
    'Let ink spread along the contours of moving waves and fabric. Pan through successive planes of the print.',
  'airbrush-cyanotype-blueprint':
    'Track the subject as technical linework draws itself and exploded parts slide into place.',
  'stained-glass-cloisonne':
    'Move articulated glass pieces as a shaft of light sweeps through them. Orbit slowly to reveal refractions.',
  'anime-90s':
    'Use expressive hand-drawn poses and smooth follow-through on hair and fabric. Track with multiplane background motion.',
};

export function artDirection(style?: VisualStyleSnapshot | null) {
  if (!style) return 'Original editorial illustration with consistent characters, materials and lighting.';
  return [
    style.name,
    style.prompt,
    movement[style.id] ??
      'Show continuous physical action in this medium. Track the subject and preserve materials, palette and lighting.',
  ].join('. ');
}

export function panelDirection(theme: string, scene: StoryboardScene) {
  return [
    theme,
    'Draw one camera-ready opening frame for this action:',
    scene.visualAction,
    'The theme above controls all materials and lighting. Use this narration only for context:',
    scene.voiceover,
  ]
    .join('\n')
    .slice(0, 6000);
}

export function animationDirection(theme: string, scene: StoryboardScene) {
  return [
    theme,
    'Animate the supplied first frame as one continuous shot. Preserve identity, composition and medium.',
    scene.visualAction,
    scene.motionDirection,
    scene.camera === 'still'
      ? 'Keep the camera fixed while the subjects move.'
      : scene.camera === 'pull'
        ? 'Ease the camera back.'
        : 'Ease the camera forward.',
    'Motion starts immediately and continues through the last frame. No still holds, slideshow, cuts, new characters, text, logos, dialogue or music.',
  ]
    .filter(Boolean)
    .join(' ');
}

export function impactFor(style: VisualStyleSnapshot | undefined, index: number) {
  return style?.id === 'silver-age-comic'
    ? ['WHOOSH!', 'ZAP!', '', 'POW!', 'SWISH!', '', 'BOOM!', ''][index]
    : undefined;
}
