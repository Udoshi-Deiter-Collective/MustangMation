import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpRight, Expand, Menu, Play, Plus, X } from 'lucide-react';
import { motion, useReducedMotion, useScroll, useTransform } from 'framer-motion';
import { Screening, shots } from './Screening';
import topics from '../../docs/screenshots/03-stage1-the-list.png';
import script from '../../docs/screenshots/04-stage2-script-writer.png';
import storyboard from '../../docs/screenshots/05-stage3-animator.png';
import producer from '../../docs/screenshots/06-stage4-video-producer.png';
import publisher from '../../docs/screenshots/07-stage5-publisher-monitor.png';
import catalogue from '../../docs/screenshots/08-video-catalogue.png';
import calendar from '../../docs/screenshots/09-schedule-calendar.png';
import analytics from '../../docs/screenshots/10-analytics.png';
import { ConceptFilm } from './ConceptFilm';
import './overview.css';

const scenes = [
  { image: 'fender-mustang', description: 'Red Fender Mustang suspended in a wave of light' },
  { image: 'mustang-body', description: 'The translucent red body and ivory pickguard of the Mustang' },
  { image: 'mustang-strings', description: 'A close-up of the strings, bridge and pickup' },
];
const links = [
  ['film', 'Featured film'],
  ['workflow', 'Workflow'],
  ['tour', 'Studio tour'],
  ['faq', 'FAQ'],
];

const stages = [
  {
    title: 'Choose a question',
    copy: 'What makes an electric guitar loud enough to fill a stadium? That single question gives the film a beginning and an ending. In the topic queue, collect ideas, attach your research and decide which story goes into production next.',
    screen: topics,
    tab: 'Topics',
    detail: 'Organize a series by subject, filter ideas by production status and schedule the next story. A new private workspace comes with one sample episode.',
  },
  {
    title: 'Write the hook',
    copy: 'Ask for three openings and listen for the one that sounds like you. “How does one tiny string fill a stadium?” gives the audience a puzzle. Give the writer your source material, check the claims and set a time limit for each line.',
    screen: script,
    tab: 'Script',
    detail: 'See how the sample script for Why Ice Floats connects a question to a kitchen experiment. Check the source behind a figure before carrying it into the narration.',
  },
  {
    title: 'Direct each scene',
    copy: 'A magnetic field is hard to film. Draw it. Pair the line about the pickup with a cutaway of its coil. Set visual references, review the critic’s suggestions shot by shot and approve the storyboard before rendering.',
    screen: storyboard,
    tab: 'Storyboard',
    detail: 'Read each line alongside its visual direction. Adjust camera movement and character details, then generate a single shot or the complete sequence.',
  },
  {
    title: 'Finish the cut',
    copy: 'Time “moves air” to the pulse of the speaker. Adjust captions word by word, compare voice takes and preview the vertical frame with platform controls in mind. The studio checks the exported file before you release it.',
    screen: producer,
    tab: 'Production',
    detail: 'Preview the 1080 × 1920 master with safe zones visible. Inspect 11 checks covering the file, audio, text placement and timing before export.',
  },
  {
    title: 'Plan the release',
    copy: 'End with the crowd, then give each audience a different way into the story. Write a searchable title for Shorts and a conversation starter for Reels. Schedule the release and use the first 48 hours of results to shape your next opening.',
    screen: publisher,
    tab: 'Publishing',
    detail: 'Prepare a title, caption and pinned comment for each destination. Confirm the approved storyboard and checked master before sending a post.',
  },
];

const tourViews = [
  ...stages,
  {
    screen: catalogue,
    tab: 'Catalogue',
    detail: 'Find an earlier cut by topic or format, watch the finished episode and download the master or prepare another release.',
  },
  {
    screen: calendar,
    tab: 'Calendar',
    detail: 'See which days have a release planned. Switch to a weekly view to spot a gap and schedule an episode from the queue.',
  },
  {
    screen: analytics,
    tab: 'Analytics',
    detail: 'Compare how long viewers stayed on each platform. This example uses sample data. Enter your own results after 48 hours to see which opening held attention.',
  },
];

const questions = [
  ['Who is MustangMation Studio for?', 'The studio is built for creators and editorial teams making short animated videos. Each editor has a personal workspace with a topic queue, video catalogue and publishing calendar.'],
  ['Can I bring my own material?', 'Yes. Import topics from Word documents, spreadsheets, PDFs, Markdown or CSV files. Add scripts and visual references to guide the writing, or upload a finished vertical video for quality checks and packaging.'],
  ['Which parts use AI?', 'AI can find sources, draft narration, suggest shots and review a storyboard. You can use built-in animation templates or connect a video provider such as Runway, Higgsfield, fal.ai, Google Omni or OpenArt. You approve the storyboard and the final release.'],
  ['Where can I share a video?', 'Export a vertical MP4 and prepare copy for TikTok, YouTube Shorts, Instagram Reels and Facebook Reels. Connected publishing and performance tracking are in beta. Live posting requires an authorized platform account.'],
  ['What can I make without connecting a provider?', 'Render the starter episode locally with built-in animation, voice and captions. You can also upload a finished video for review. Generating new AI scripts, voices or footage through an external service requires a configured account for that service.'],
  ['How do I keep a series consistent?', 'Give the scriptwriter a sample of your voice and set visual references for the storyboard. Review suggested changes before they reach the next cut. After a release, you can save specific lessons in your playbook and undo them later.'],
  ['How do I get access?', 'The studio is in an invite-only beta. A studio administrator can send you a personal setup link. Once you’ve set your password, choose Open studio to sign in.'],
];

function Brand() {
  return <a className="mm-brand" href="#overview">
    <img src="/icon-192.png" width="44" height="44" alt="" />
    MustangMation
  </a>;
}

function Header() {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  return <header onKeyDown={event => {
    if (event.key === 'Escape' && open) {
      setOpen(false);
      toggle.current?.focus();
    }
  }} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <Brand />
    <a href="/studio" className="mm-open">Open studio <ArrowUpRight size={17} /></a>
    <button ref={toggle} className="mm-menu" aria-expanded={open} aria-controls="main-links"
      aria-label={open ? 'Close menu' : 'Open menu'} onClick={() => setOpen(!open)}>
      {open ? <X /> : <Menu />}
    </button>
    <nav aria-label="Main" id="main-links" className={open ? 'is-open' : ''}>
      {links.map(([id, name]) => <a href={'#' + id} key={id} onClick={() => setOpen(false)}>{name}</a>)}
    </nav>
  </header>;
}

function Hero({ play }: { play: () => void }) {
  const [scene, setScene] = useState(0);
  const hero = useRef<HTMLElement>(null);
  const reduced = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: hero, offset: ['start start', 'end start'] });
  const scale = useTransform(scrollYProgress, [0, 1], [1, 1.16]);
  const drift = useTransform(scrollYProgress, [0, 1], ['0%', '14%']);
  const lift = useTransform(scrollYProgress, [0, 1], ['0%', '-28%']);
  const shift = (delta: number) => setScene(current => (current + delta + scenes.length) % scenes.length);

  return <section ref={hero} className="mm-hero" id="overview" aria-label="Overview">
    <motion.div className="mm-art" style={reduced ? {} : { scale, y: drift }} aria-hidden="true">
      {scenes.map(({ image }, index) => <img key={image} alt="" src={'/overview/' + image + '.webp'}
        fetchPriority={index === 0 ? 'high' : 'low'} className={index === scene ? 'current' : ''} />)}
    </motion.div>
    <Header />
    <motion.div className="mm-intro" style={reduced ? {} : { y: lift }}>
      <p className="mm-label">AI video production studio</p>
      <h1>A way to flawlessly <em>express yourself.</em></h1>
      <p className="mm-deck">Make short animated films in your own voice. MustangMation brings research, scriptwriting, storyboards and video production into one studio.</p>
      <div className="mm-actions">
        <button className="mm-primary" onClick={play}><Play fill="currentColor" size={17} /> Watch demo <span>0:24</span></button>
        <a href="#workflow">Explore workflow <ArrowDown size={18} /></a>
      </div>
    </motion.div>
    <div className="mm-controls">
      <a className="mm-scroll" href="#film"><span />Scroll to explore</a>
      <div className="mm-slides" role="group" aria-label="Fender Mustang gallery">
        <span aria-live="polite">
          <span className="sr-only">{scenes[scene].description}</span>
          0{scene + 1} <i><b style={{ transform: 'translateX(' + scene * 100 + '%)' }} /></i> 0{scenes.length}
        </span>
        <button aria-label="Previous scene" onClick={() => shift(-1)}><ArrowLeft /></button>
        <button aria-label="Next scene" onClick={() => shift(1)}><ArrowRight /></button>
      </div>
    </div>
  </section>;
}

function Workflow({ play }: { play: () => void }) {
  const story = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const reduced = useReducedMotion();
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    const region = story.current;
    if (!region) return;
    const film = video.current;
    const compact = matchMedia('(max-width: 760px), (max-height: 540px)');
    let raf = 0;
    const update = () => {
      raf = 0;
      const rect = region.getBoundingClientRect();
      if (rect.top > innerHeight || rect.bottom < 0) return;
      const progress = Math.min(1, Math.max(0, (innerHeight / 2 - rect.top) / rect.height));
      const position = progress * stages.length;
      const scene = Math.min(stages.length - 1, Math.floor(position));
      setFrame(scene);
      if (!compact.matches && film?.duration && !film.seeking) {
        const start = shots[scene].time;
        const end = shots[scene + 1]?.time ?? film.duration;
        const time = Math.min(film.duration - 0.1, start + (position - scene) * (end - start));
        if (Math.abs(film.currentTime - time) >= 0.08) film.currentTime = time;
      }
    };
    function schedule() {
      if (!raf) raf = requestAnimationFrame(update);
    }
    schedule();
    window.addEventListener('scroll', schedule);
    window.addEventListener('resize', schedule);
    film?.addEventListener('loadedmetadata', schedule);
    film?.addEventListener('seeked', schedule);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      film?.removeEventListener('loadedmetadata', schedule);
      film?.removeEventListener('seeked', schedule);
    };
  }, [reduced]);

  return <section id="workflow" className="mm-section">
    <p className="mm-label">The workflow</p>
    <h2>One question. <em>Five stages.</em></h2>
    <div className="mm-story" ref={story}>
      <div className="mm-reel">
        <button onClick={play}>
          <img alt="" src={'/overview/shot-' + frame + '.webp'} loading="lazy" />
          {!reduced && (
            <video muted playsInline aria-hidden="true" preload="metadata" ref={video}
              src="/overview/one-string-scrub.webm" onError={event => { event.currentTarget.hidden = true; }} />
          )}
          <span><Play size={15} fill="currentColor" /> Play episode</span>
        </button>
      </div>
      <div className="mm-steps">
        {stages.map(({ title, copy }, index) => <article key={title} className={frame === index ? 'active' : ''}>
          <p className="mm-label">Stage 0{index + 1}</p>
          <h3>{title}</h3>
          <p>{copy}</p>
          <img width="450" height="800" src={'/overview/shot-' + index + '.webp'} alt={shots[index].alt} loading="lazy" />
        </article>)}
      </div>
    </div>
  </section>;
}

function StudioTour({ enlarge }: { enlarge: (index: number) => void }) {
  const [index, setIndex] = useState(2);
  const stage = tourViews[index];
  return <section id="tour" className="mm-section">
    <p className="mm-label">Studio tour</p>
    <h2>Inside <em>MustangMation.</em></h2>
    <p className="mm-description">Explore the studio through a second project, <i>Why Ice Floats</i>. Choose a workspace below and open the screenshot to inspect the controls.</p>
    <div className="mm-tabs" role="group" aria-label="Studio views">
      {tourViews.map((item, i) => <button key={item.tab} aria-pressed={index === i} onClick={() => setIndex(i)}>{item.tab}</button>)}
    </div>
    <div aria-live="polite"><p>{stage.detail}</p></div>
    <button className="mm-screen" aria-label={'Enlarge ' + stage.tab + ' screenshot'} onClick={() => enlarge(index)}>
      <img loading="lazy" width="1440" height="900" src={stage.screen} alt={stage.tab + ' view of the MustangMation demo workspace'} />
      <Expand />
    </button>
  </section>;
}

export default function Overview() {
  const dialog = useRef<HTMLDialogElement>(null);
  const screenshot = useRef<HTMLDivElement>(null);
  const [media, setMedia] = useState<number | 'demo' | null>(null);
  const startTime = useRef(0);
  const play = (seconds = 0) => {
    startTime.current = seconds;
    setMedia('demo');
  };

  // Deep links can arrive before the session check has mounted the destination.
  useEffect(() => {
    document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: 'instant' });
  }, []);

  useEffect(() => {
    if (media === null) return;
    dialog.current?.showModal();
    const view = screenshot.current;
    if (view && view.clientWidth < view.scrollWidth) {
      // The sidebar takes up the left 18% of every demo screenshot.
      view.scrollLeft = view.scrollWidth * 0.18;
    }
  }, [media]);

  return <main className="overview">
    <Hero play={() => play()} />
    <Screening play={play} />
    <Workflow play={() => play()} />
    <StudioTour enlarge={setMedia} />
    <section className="mm-section" id="faq">
      <div>
        <p className="mm-label">FAQ</p>
        <h2>Quick <em>answers.</em></h2>
      </div>
      <div>
        {questions.map(([question, answer]) => <details key={question}>
          <summary>{question}<Plus /></summary>
          <p>{answer}</p>
        </details>)}
      </div>
    </section>
    <section className="mm-finale">
      <div className="mm-section">
        <p className="mm-label">Invite-only beta</p>
        <h2>What will you <em>make?</em></h2>
        <p className="mm-description">Have an invitation? Follow your setup link to create a private workspace. Start with the sample episode or bring your own script.</p>
        <a href="/studio" className="mm-primary">Open studio <ArrowUpRight size={18} /></a>
      </div>
    </section>
    <footer>
      <Brand />
      <a href="#overview">Back to top <ArrowUp size={17} /></a>
    </footer>
    <dialog ref={dialog} className="mm-viewer" aria-label={media === 'demo' ? 'Sample episode' : 'Studio screenshot'}
      onClose={() => setMedia(null)} onClick={event => {
        if (event.target === dialog.current) dialog.current.close();
      }}>
      <button aria-label="Close" onClick={() => dialog.current?.close()}><X /></button>
      {media === 'demo' && <ConceptFilm startTime={startTime.current} />}
      {typeof media === 'number' && <div ref={screenshot} className="mm-zoom" role="region" aria-label="Scrollable studio screenshot" tabIndex={0}>
        <img src={tourViews[media].screen} alt={tourViews[media].tab + ' workspace'} />
      </div>}
    </dialog>
  </main>;
}
