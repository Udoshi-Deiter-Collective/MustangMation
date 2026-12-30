import type { ProductionRun, TopicItem } from '../types/pipeline';
import type { TopicProvenance } from '../types/provenance';
import type { VisualStyleSnapshot } from '../types/visualStyle';
import type { VisualStyles } from '../hooks/useVisualStyles';
import { defaultStyleOf } from '../data/visualStyles';
import { runVideoStyle } from '../utils/productionRun';
import type { VideoProviderId, VideoProviderReadiness } from '../utils/wholeVideo';
import { EarlierSceneClips } from './EarlierSceneClips';
import { WholeVideoPanel } from './WholeVideoPanel';

interface FilmTakesProps {
  topic: Pick<TopicItem, 'id' | 'topicCode'>;
  run: ProductionRun;
  /** Which providers can make a whole video; undefined until the settings load. */
  providers?: VideoProviderReadiness;
  preferredProvider: VideoProviderId | null;
  /** This topic's provenance, or null while it loads or when it could not be loaded. */
  provenance: TopicProvenance | null;
  approved: boolean;
  styles: VisualStyles;
  /** Sets the style the video is generated in; the storyboard itself is not affected. */
  onVideoStyleChange: (style: VisualStyleSnapshot) => void;
  /** Opens Stage 2D scrolled to the Video Style selector. */
  onOpenStage2Style: () => void;
  /** Saves pending edits before anything is bought; rejects when the server does not have them. */
  onFlush: () => Promise<void>;
  onChanged: () => void;
}

/** Model and style for a generated film, the takes already made, and clips kept from before one-pass video. */
export function FilmTakes({ topic, run, providers, preferredProvider, provenance, approved, styles, onVideoStyleChange, onOpenStage2Style, onFlush, onChanged }: FilmTakesProps) {
  const scenes = run.stage3?.scenes ?? [];
  const own = provenance?.topicId === topic.id ? provenance : null;
  const style = runVideoStyle(run);
  // From the stored versions, not the clips of the current scenes, so none is lost when a scene was removed.
  const earlierClips = own?.versions.filter((v) => v.kind === 'clip' && (v.status === 'active' || v.status === 'superseded')) ?? [];
  // Fixes the default style on the video when it is first generated, so changing the default later leaves it alone.
  const prepare = async () => {
    if (!style && styles.styles) {
      const { id, name, prompt } = defaultStyleOf(styles.styles);
      onVideoStyleChange({ id, name, prompt });
    }
    await onFlush();
  };
  if (scenes.length === 0) return null;
  return (
    <>
      {providers && (
        <details data-testid="film-takes" className="ember-card p-5 space-y-4">
          <summary className="cursor-pointer text-sm font-semibold text-[var(--color-on-surface)]">Film settings and earlier takes</summary>
          <WholeVideoPanel key={topic.id} topicId={topic.id} preferred={preferredProvider} providers={providers} scenes={scenes}
            characters={run.stage3?.characters ?? ''} takes={own ? own.visuals?.videoTakes ?? [] : null} inUse={own?.visuals?.mode === 'video'}
            approved={approved} styles={styles} style={style} onChangeStyleInStage2={onOpenStage2Style} onFlush={prepare} onChanged={onChanged} />
        </details>
      )}
      <EarlierSceneClips topicCode={topic.topicCode} clips={earlierClips} />
    </>
  );
}
