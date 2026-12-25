import { useState } from 'react';
import { Play } from 'lucide-react';

export const shots = [
  {
    time: 0, title: 'The opening', alt: 'Guitarist playing a red Mustang under stage lights',
    line: 'How does one tiny string fill a stadium?',
    direction: 'Start close on the player. Let the question promise a much bigger picture, then save that wide shot for the end.',
  },
  {
    time: 4, title: 'The pluck', alt: 'A pick striking a steel string',
    line: 'Pluck a steel string. It starts to vibrate.',
    direction: 'Cut on the downbeat. A burst of ink at the tip of the pick draws the eye to the instant the string starts moving.',
  },
  {
    time: 8, title: 'The pickup', alt: 'Magnetic field lines around the guitar pickup and copper coil',
    line: 'Beneath it? A magnetic pickup. Its coil turns motion into a signal.',
    direction: 'Pull the pickup apart on screen. Give the copper coil six seconds so the viewer can connect a visible vibration to an invisible electrical signal.',
  },
  {
    time: 14, title: 'The amplifier', alt: 'An amplifier and speaker with radiating rings',
    line: 'The amp boosts it. The speaker moves air.',
    direction: 'Match the curve of the coil to the speaker cone. Expanding rings make the movement of air visible, even with the sound off.',
  },
  {
    time: 20, title: 'The payoff', alt: 'The guitarist facing a stadium crowd beneath fireworks',
    line: 'That moving air is sound. One string. A whole stadium.',
    direction: 'Reverse the camera and reveal the crowd. Repeat the opening words as the guitar rings out to bring the story full circle.',
  },
];

export function Screening({ play }: { play: (seconds: number) => void }) {
  const [index, setIndex] = useState(0);
  const shot = shots[index];
  return <section id="film" className="mm-section">
    <p className="mm-label">Concept film · 24 seconds</p>
    <h2>One string. <em>A whole stadium.</em></h2>
    <p className="mm-description">Follow a single note from a guitarist’s fingertips to the back row. Select a frame to read the script and see why the director chose that shot.</p>
    <div className="mm-strip" role="group" aria-label="Storyboard shots">
      {shots.map((item, i) => <button key={item.time} onClick={() => setIndex(i)}
        aria-pressed={index === i}>
        <img src={'/overview/shot-' + i + '.webp'} alt={item.alt} width="720" height="1280" loading="lazy" />
        <span className="sr-only">{item.title}</span>
        <span>0:{String(item.time).padStart(2, '0')}</span>
      </button>)}
    </div>
    <div className="mm-direction" aria-live="polite">
      <blockquote>“{shot.line}”</blockquote>
      <div>
        <h3>{shot.title}</h3>
        <p>{shot.direction}</p>
        <button onClick={() => play(shot.time)}><Play size={15} fill="currentColor" /> Play from here</button>
      </div>
    </div>
  </section>;
}
