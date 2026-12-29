import { useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight } from 'lucide-react';
import { IconButton, useStudioTheme, Verio } from '../campaign/common';
import '../campaign/core.css';
import '../campaign/workspace.css';
import './studio-login.css';

const scenes = [
  { image:'pace', title:'Make a product move.', type:'Animation', alt:'Lime running shoe against a streak of blue light' },
  { image:'atelier', title:'Find your signature shot.', type:'Still image', alt:'Rose fragrance in an amber glass bottle' },
  { image:'drive', title:'Launch on every channel.', type:'Short video', alt:'Silver coupe on a mountain road at dusk' },
] as const;

export function AuthCardShell({ children }: { children: ReactNode }) {
  const { dark, switcher } = useStudioTheme();
  const [index, setIndex] = useState(0);
  const [help, setHelp] = useState(false);
  const current = scenes[index];
  return <main className={'vc mm-auth-page ' + (dark ? 'vc-dark' : 'vc-light')}>
    <header className="mm-auth-top"><a aria-label="Verio home" href="/"><Verio/></a>{switcher}</header>
    <div className="mm-auth-area">
      <div className="mm-auth-card">
        {children}
        <div className="mm-auth-links">
          <button type="button" className="vc-link" aria-expanded={help} onClick={() => setHelp(!help)}>Need access?</button>
          <a href="/" className="vc-link">Explore as guest <ArrowUpRight size={15}/></a>
        </div>
        {help && <p className="vc-note">Ask your Verio administrator for a personal invitation or password reset link. You can also try the editor as a guest.</p>}
      </div>
    </div>
    <section className="mm-auth-showcase" aria-label="Creative formats">
      <img key={current.image} src={'/campaign/' + current.image + '.webp'} alt={current.alt} />
      <div className="mm-auth-caption" aria-live="polite">
        <span>{current.type}</span><h2>{current.title}</h2>
        <div className="vc-inline">
          <IconButton label="Previous visual" icon={ArrowLeft} onClick={() => setIndex((index+scenes.length-1)%scenes.length)}/>
          <IconButton label="Next visual" icon={ArrowRight} onClick={() => setIndex((index+1)%scenes.length)}/>
          <div className="mm-auth-dots" aria-hidden="true">{scenes.map((s,i) => <i key={s.image} className={i === index ? 'is-active' : ''}/>)}</div>
        </div>
      </div>
    </section>
  </main>;
}
