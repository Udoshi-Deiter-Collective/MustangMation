import { useMemo, useState } from 'react';
import { Check, Inbox, MessageSquareText, RefreshCw, Trash2 } from 'lucide-react';
import { type Review, type ReviewDoc, reviewSource } from './client';
import { useCreative } from './studio';
import { dateLabel, Empty, ErrorLine, IconButton, Modal, Note, Options, Spinner, TextField, useTask } from './common';
import { Preview, PlayerBar, usePlayback } from './Preview';
import { applyVariant, campaignCopy } from './model';
import { byIndustry } from './catalog';

function Inspect({ item, data, close }: { item: Review; data: ReviewDoc; close: () => void }) {
  const { client, toast, refreshReviews } = useCreative();
  const [feedback, setFeedback] = useState('');
  const [variant,setVariant] = useState('');
  const {busy, error, run} = useTask();
  const c = applyVariant(data.content,data.content.variants.find(v => v.key === variant));
  const source = useMemo(() => reviewSource(item.id),[item.id]);
  const clock = usePlayback(c);
  const decide = (decision: 'changes' | 'approve') => run(async () => {
    await client.respond(item.id,decision,feedback);
    await refreshReviews();
    toast('Review saved.'); close();
  });
  return <Modal title={item.title + ' · v' + data.revision} wide onClose={close} locked={busy}>
    <div className="vc-two">
      <div className="vc-stack">
        <div className="vc-review-art"><Preview campaign={c} source={source} assets={data.assets} clock={clock}/></div>
        {c.kind !== 'still' && <PlayerBar duration={c.duration} clock={clock}/>}
        {!!c.variants.length && <Options label="Creative" value={variant} onChange={setVariant}
          options={[{id:'',name:'Original'}, ...c.variants.map(v => v.key)]}/>}
      </div>
      <div className="vc-stack">
        <h3>From {item.person}</h3><p>{c.brief}</p>
        <Note>{byIndustry(c.industry).review}</Note>
        <h3>Post copy</h3><p className="vc-lines">{campaignCopy(c)}</p>
        {item.decision ? <p>{item.feedback}</p> : <>
          <TextField label="Feedback" value={feedback} onChange={setFeedback} max={1600} lines={4} placeholder="Describe any changes, including the scene or variant."/>
          <ErrorLine text={error}/>
          <div className="vc-inline">
            <button type="button" className="vc-btn" disabled={busy || !feedback.trim()} onClick={() => void decide('changes')}>Request changes</button>
            <button type="button" className="vc-btn vc-primary" disabled={busy} onClick={() => void decide('approve')}><Check size={17}/>Approve version</button>
          </div>
        </>}
      </div>
    </div>
  </Modal>;
}

export function Reviews() {
  const { library, reviews, client, refreshReviews, confirm, signIn, open } = useCreative();
  const {busy, error, run} = useTask();
  const [view, setView] = useState<{ item:Review; data:ReviewDoc }>();
  return <section className="vc-page">
    <div className="vc-row"><h1>Reviews</h1>
      {client.signedIn && <button type="button" className="vc-btn" disabled={busy} onClick={() => void run(refreshReviews)}>
        {busy ? <Spinner/> : <RefreshCw size={16}/>}Refresh</button>}
    </div>
    <ErrorLine text={error}/>
    {!reviews.length ? <Empty icon={Inbox} title="No reviews yet" body="From a campaign, open Review to share the current version with a teammate. Requests and feedback appear here.">
      {!client.signedIn && <button type="button" className="vc-btn vc-primary" onClick={signIn}>Sign in to collaborate</button>}
    </Empty> : [false,true].map(outgoing => {
      const items = reviews.filter(item => item.outgoing === outgoing);
      if (!items.length) return null;
      return <div className="vc-panel" key={String(outgoing)}>
        <h2>{outgoing ? 'Requested by you' : 'Shared with you'}</h2>
        {items.map(item => {
          const doc = library.campaigns.find(d => d.id === item.documentId);
          return <div className="vc-review-row" key={item.id}>
            <div><h3>{item.title} · v{item.revision}</h3>
              <p>{outgoing ? 'To ' : 'From '}{item.person} · {dateLabel(item.requested)}</p>
              {item.feedback && <p className="vc-lines">{item.feedback}</p>}
            </div>
            <span className="vc-status">{item.outdated ? 'Outdated' : item.decision === 'approve' ? 'Approved' : item.decision === 'changes' ? 'Changes requested' : 'Pending'}</span>
            {!outgoing && <button type="button" className="vc-btn" disabled={busy} onClick={() => void run(async () => {
              setView({ item,data:await client.review(item.id) });
            })}><MessageSquareText size={16}/>{item.decision ? 'View' : 'Review'}</button>}
            {doc && <button type="button" className="vc-btn" onClick={() => open(doc)}>Open campaign</button>}
            {outgoing && <IconButton label="Withdraw review" icon={Trash2} disabled={busy} onClick={() => void run(async () => {
              if (!await confirm({ title:'Withdraw review?',body:'End access and remove this review and its feedback.',yes:'Withdraw',danger:true })) return;
              await client.revokeReview(item.id);await refreshReviews();
            })}/>}
          </div>;
        })}
      </div>;
    })}
    {view && <Inspect {...view} close={() => setView(undefined)}/>}
  </section>;
}
