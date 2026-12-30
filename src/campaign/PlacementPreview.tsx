import type { ReactNode } from 'react';
import { Columns2, Scan } from 'lucide-react';
import { Choice, Modal } from './common';
import { FORMATS, formats, type Campaign, type Format } from './model';
import { PlayerBar, type Playback } from './Preview';

export function comparisonSize(current: Format): Format {
  return current === 'story' ? 'feed' : 'story';
}

function sizeLabel(id: Format) {
  const { name, w, h } = FORMATS[id];
  return `${name} · ${w} × ${h}`;
}

interface PlacementPreviewProps {
  campaign: Campaign;
  clock: Playback;
  pictures: { primary: ReactNode; secondary?: ReactNode };
  variant?: string;
  guide: boolean;
  toggleGuide: () => void;
  comparison?: Format;
  setComparison: (value?: Format) => void;
  close: () => void;
}

/** Compare the selected variant without changing the working size, crops or approval. */
export function PlacementPreview({
  campaign, clock, pictures, variant, guide, toggleGuide, comparison, setComparison, close,
}: PlacementPreviewProps) {
  const { format, title, kind, duration } = campaign;
  const otherSizes = formats.filter(id => id !== format).map(id => ({ id, name: sizeLabel(id) }));
  return <Modal title={title || 'Preview'} wide onClose={close}>
    <div className="vc-placements">
      <div className="vc-placement-tools">
        <div className="vc-placement-copy">
          {variant && <strong>Variant · <bdi>{variant}</bdi></strong>}
          {campaign.brand.disclosure ? <>
            <b>Required wording</b>
            <span dir="auto">{campaign.brand.disclosure}</span>
          </> : !variant && <span>{comparison ? 'Choose a second size to check the crop and text.' : 'Current placement'}</span>}
        </div>
        <button type="button" className="vc-btn" aria-pressed={guide} onClick={toggleGuide}>
          <Scan size={16}/> Safe area
        </button>
        <button type="button" className="vc-btn" aria-pressed={!!comparison}
          onClick={() => setComparison(comparison ? undefined : comparisonSize(format))}>
          <Columns2 size={16}/> Compare placements
        </button>
      </div>
      <div className="vc-placement-grid">
        <section aria-label="Current placement">
          <div className="vc-placement-label">{sizeLabel(format)}</div>
          <div className="vc-placement-art">{pictures.primary}</div>
        </section>
        {comparison && <section aria-label="Other placement">
          <div className="vc-placement-label">
            <Choice label="Comparison size" value={comparison} options={otherSizes}
              display={sizeLabel(comparison)} onChange={setComparison}/>
          </div>
          <div className="vc-placement-art">{pictures.secondary}</div>
        </section>}
      </div>
      {kind !== 'still' && <PlayerBar clock={clock} duration={duration}/>}
    </div>
  </Modal>;
}
