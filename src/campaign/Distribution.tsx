import { ArrowRight, CalendarDays, ChartNoAxesCombined, Check, Clapperboard, Film, Link2, Send, Upload } from 'lucide-react';
import { GuideDownloads } from '../components/OnboardingModal';
import { useCreative } from './studio';
import { type PublishPlatformId } from '../types/admin';
import { PLATFORM_LABELS } from '../components/PublishDestinations';
import { ProjectGrid } from './Library';
import { Empty, Note } from './common';

export function Distribution() {
  const { production, library, go, signIn } = useCreative();
  const readiness = production?.settings?.platformReadiness;
  const videos = library.campaigns.filter(d => d.content.kind !== 'still');
  return <section className="vc-page">
    <div className="vc-row"><h1>Publish</h1>
      {production && <button className="vc-btn vc-primary" type="button" onClick={production.upload}><Upload size={16}/> Upload video</button>}
    </div>
    <p>Check a short video, select the channels and review each post before sending.</p>
    <div className="vc-panel">
      <div className="vc-row"><h2>Destinations</h2>
        {production?.channels && <button type="button" className="vc-link" onClick={production.channels}><Link2 size={16}/>Manage connections</button>}
      </div>
      <div className="vc-networks">
        {(Object.keys(PLATFORM_LABELS) as PublishPlatformId[]).map(key => <div key={key} className={'vc-network ' + key}>
          <b aria-hidden="true">{({youtube:'▶', tiktok:'♪',instagram:'◎',facebook:'f'})[key]}</b>
          <span>{PLATFORM_LABELS[key]}<small>{!production ? 'Sign in to connect' : !readiness ? 'Checking connection' : readiness[key] ? 'Ready' : 'Connection required'}</small></span>
          {readiness?.[key] && <Check size={16}/>}
        </div>)}
      </div>
      {!production ? <button className="vc-btn vc-primary" type="button" onClick={signIn}>Sign in to publish <ArrowRight size={16}/></button> :
        <div className="vc-inline">
          <button type="button" className="vc-btn" onClick={() => production.open(5)}><Send size={16}/>Publisher</button>
          <button type="button" className="vc-btn" onClick={() => production.open('calendar')}><CalendarDays size={16}/>Schedule</button>
          <button type="button" className="vc-btn" onClick={() => production.open('catalogue')}><Film size={16}/>Video catalogue</button>
          <button type="button" className="vc-btn" onClick={() => production.open('analytics')}><ChartNoAxesCombined size={16}/>Analytics</button>
        </div>}
    </div>
    {!!videos.length ? <>
      <h2>Campaign videos</h2>
      <p>Open a campaign and choose Publish to prepare a vertical master. Approval and file checks happen before release.</p>
      <ProjectGrid projects={videos}/>
    </> : <Empty icon={Clapperboard} title="Create a video for your channels" body="Start with a brief or a template. For an existing MP4, use Upload video after signing in.">
      <button type="button" className="vc-btn" onClick={() => go('create')}>Create a campaign <ArrowRight size={16}/></button>
    </Empty>}
  </section>;
}

export function Guide() {
  const { production, go } = useCreative();
  return <section className="vc-page vc-guide">
    <h1>Help & shortcuts</h1>
    <div className="vc-panel">
      <h2>Create your first ad</h2>
      <ol>
        <li><b>Write a brief.</b> Name your product, who it’s for and your offer. Put a preferred headline in quotation marks. Add a photo or a clip, or use a product page you own.</li>
        <li><b>Choose an output.</b> Choose a still, animation or video. For a still from a video, move the playhead to the frame you want in Export. Templates can use the brief and media you have already added.</li>
        <li><b>Make it yours.</b> Adjust the layout, upload a logo, add your disclosure and replace any example copy. Images in templates illustrate a style. Verify that the product and claims match your offer.</li>
        <li><b>Place the product.</b> In Product, add an image with a transparent or plain background. Drag the product, set its motion and apply it to one or all scenes.</li>
        <li><b>Adapt each placement.</b> Set your canvas size and open Media. Turn on Adjust only for that size to crop independently. For video clips, choose a trim and switch on the original audio if needed.</li>
        <li><b>Animate the copy.</b> Open Motion. Choose a text effect or set keyframes for position, scale and opacity. Play through the final action.</li>
        <li><b>Time the voice.</b> Open Audio to record or upload a take. Lower background sound during speech. Use Edit timing or import SRT to line up captions with the recording.</li>
        <li><b>Try alternatives.</b> In Variants, test one opening or adapt the full ad. Import a catalog, map columns and preview each row. Check product labels and links before exporting.</li>
        <li><b>Review the work.</b> Check the final art, licensing, captions and destination. Download a review PDF in Export, or ask a teammate with a Verio Forge account to review this version.</li>
        <li><b>Edit in OpenReel.</b> In Export, choose Editing kit for a video or animation. Unzip it and follow README.txt. Place numbered clips in order and WAVs at zero. Style the SRT in your editor.</li>
        <li><b>Return a finished edit.</b> Open Publish and choose Upload video. Use the video and, optionally, manifest.json for its copy. Check the file and review the three items that need a visual check.</li>
        <li><b>Deliver.</b> Download media or prepare a vertical video for the Publisher. Choose one or more channels, review each post and confirm. Check the receipt for each channel. Draft and private uploads still need action.</li>
      </ol>
      <div className="vc-inline"><button className="vc-btn vc-primary" onClick={() => go('create')}>Create an ad</button>
        <button className="vc-btn" onClick={() => go('publish')}>Publishing</button></div>
    </div>
    <div className="vc-panel">
      <h2>Keep a working copy</h2>
      <p>Use Export and Download editable file to keep the design and its source media together. Opening a .verio file creates a separate draft. Private notes, approvals and results stay with the original.</p>
    </div>
    {production && <div className="vc-panel"><h2>Download guides</h2><GuideDownloads/></div>}
    <div className="vc-panel">
      <h2>Shortcuts</h2>
      {[['⌘ / Ctrl + K','Search workspaces and templates'],['⌘ / Ctrl + Enter','Create from a brief'],['⌘ / Ctrl + Z','Undo an edit'],['⌘ / Ctrl + Shift + Z','Redo an edit'],['Space','Play or pause when outside a field'],['Esc','Close a dialog']].map(([key, action]) =>
        <div className="vc-row" key={key}><span>{action}</span><kbd>{key}</kbd></div>)}
    </div>
    <Note>{production ? 'Your designs are private to your account. A reviewer can open the exact version you share, including the assets it uses. Editing the design ends access to that version.' :
      'Guest designs live only in memory. Download your work before refreshing. Save to account lets you sign in and confirm an import. An account is required for persistent storage, provider calls and channel access.'}</Note>
  </section>;
}
