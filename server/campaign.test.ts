import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { catalog, fromDirection } from '../src/campaign/catalog';
import { defaultKit, emptyCampaign, type Campaign } from '../src/campaign/model';
import { generate } from './campaign/generate';
import { extractProduct, fetchPage } from './campaign/landing';
import { bindFinishedMaster, campaignRequest, verifyFinishedMaster } from './campaign/master';
import {
  addAsset, approve, askForReview, getAsset, library, listReviews, removeAsset, removeDocument,
  respond, reviewAccess, revoke, saveDocument, versions,
} from './campaign/repository';
import { detectAsset } from './campaign/routes';
import { createTestDatabase } from './db/testDb';
import type { Sql } from './db/pool';
import { createTestUser } from './testSupport/authHarness';

const vertical = () => fromDirection(catalog[0],'video','story');
const document = (content:Campaign, revision=0) => ({ kind:'campaign', revision, content });
const status = (statusCode:number) => ({statusCode,safeMessage:true});
const photo = () => readFile(path.resolve('public/campaign/citrus.webp'));

async function isolated(fn:(sql:Sql,owner:string) => Promise<void>) {
  const db=await createTestDatabase();
  try {
    const {user}=await createTestUser(db.sql,{password:null});
    await fn(db.sql,user.id);
  } finally { await db.drop(); }
}

test('a new advertiser has no seeded creative, even when another account uses the same document id',()=>isolated(async (sql,owner)=>{
  const {user:admin}=await createTestUser(sql,{role:'admin',password:null});
  const id=randomUUID();
  await saveDocument(sql,owner,id,document(vertical()));
  assert.deepEqual((await library(sql,admin.id)).campaigns,[]);
  await saveDocument(sql,admin.id,id,document({...vertical(),title:'Another title'}));
  assert.equal((await library(sql,owner)).campaigns[0].content.title,'Citrus splash');
  assert.equal((await library(sql,admin.id)).campaigns[0].content.title,'Another title');
  await removeDocument(sql,admin.id,id,1);
  assert.equal((await library(sql,owner)).campaigns.length,1);
}));

test('concurrent saves serialize, stale updates and deletes conflict, history is capped at 20 immutable versions',()=>isolated(async (sql,owner)=>{
  const id=randomUUID();
  await saveDocument(sql,owner,id,document(vertical()));
  const saves=await Promise.allSettled(['One','Two'].map(title=>saveDocument(sql,owner,id,document({...vertical(),title},1))));
  assert.equal(saves.filter(s=>s.status==='fulfilled').length,1);
  assert.equal(saves.find(s=>s.status==='rejected')?.reason.statusCode,409);
  await assert.rejects(removeDocument(sql,owner,id,1),status(409));
  await assert.rejects(saveDocument(sql,owner,id,{kind:'brand',revision:2,content:defaultKit()}),status(409));
  for (let revision=2;revision<=23;revision++) {
    await saveDocument(sql,owner,id,document({...vertical(),title:'Design '+(revision+1)},revision));
  }
  const past=await versions(sql,owner,id);
  assert.equal(past.length,20);
  assert.equal(past[0].content.title,'Design 23');
  assert.equal(past[19].content.title,'Design 4');
  await removeDocument(sql,owner,id,24);
  assert.equal((await versions(sql,owner,id)).length,0);
}));

test('private media and brand logos stay available for saved revisions and cannot be referenced by another advertiser',()=>isolated(async (sql,owner)=>{
  const other=(await createTestUser(sql,{password:null})).user;
  const image=await addAsset(sql,owner,' /a/b.webp ','image/webp',await photo());
  assert.equal(image.name,'ab.webp');
  assert.equal((await library(sql,other.id)).assets.length,0);
  await assert.rejects(getAsset(sql,other.id,image.id),status(404));
  await assert.rejects(removeAsset(sql,other.id,image.id),status(404));
  await assert.rejects(addAsset(sql,owner,'empty','image/jpeg',Buffer.alloc(0)),status(413));
  const brand={kind:'brand',revision:0,content:{...defaultKit(),name:'Brand',logo:image.id}};
  const id=randomUUID();
  await assert.rejects(saveDocument(sql,other.id,id,brand),status(400));
  await saveDocument(sql,owner,id,brand);
  await assert.rejects(removeAsset(sql,owner,image.id),status(409));
  await saveDocument(sql,owner,id,{...brand,revision:1,content:defaultKit()});
  await assert.rejects(removeAsset(sql,owner,image.id),status(409));
  const c=vertical();
  c.voice={id:image.id,start:0,volume:1,loop:false};
  await assert.rejects(saveDocument(sql,owner,randomUUID(),document(c)),status(400));
  await removeDocument(sql,owner,id,2);
  await removeAsset(sql,owner,image.id);
  await assert.rejects(getAsset(sql,owner,image.id),status(404));
}));

test('approval rejects drafts without copy and restricted variant wording on the server',()=>isolated(async (sql,owner)=>{
  const id=randomUUID();
  await saveDocument(sql,owner,id,document(emptyCampaign()));
  await assert.rejects(approve(sql,owner,id,1),status(422));
  const c=vertical();
  c.brand.avoid='instant results';
  c.variants=[{key:'A',headline:'Instant results',body:'',cta:'Learn more',locale:''}];
  await saveDocument(sql,owner,id,document(c,1));
  await assert.rejects(approve(sql,owner,id,2),status(422));
  await assert.rejects(saveDocument(sql,owner,id,document({...c,variants:[...c.variants,...c.variants]},2)),status(400));
}));

test('only active invitees see the requested revision, with relevant assets and without internal data',()=>isolated(async (sql,owner)=>{
  const {user:first}=await createTestUser(sql,{password:null});
  const {user:second}=await createTestUser(sql,{password:null});
  const id=randomUUID();
  const media=await addAsset(sql,owner,'offer.webp','image/webp',await photo());
  await addAsset(sql,owner,'unused.webp','image/webp',await photo());
  const c=vertical();
  c.shots[0].media=media.id;
  c.notes='For internal use only';
  c.stageTopic=18;
  c.results=[{key:'Original',impressions:100,clicks:12,conversions:1,spend:10,revenue:15}];
  await saveDocument(sql,owner,id,document(c));
  assert.ok((await approve(sql,owner,id,1)).approved);
  const a=await askForReview(sql,owner,id,1,first.email.toUpperCase());
  assert.equal((await library(sql,owner)).campaigns[0].approved,null);
  await assert.rejects(askForReview(sql,owner,id,1,first.email),status(409));
  await assert.rejects(approve(sql,owner,id,1),status(409));
  await assert.rejects(reviewAccess(sql,second.id,a.id),status(404));
  await assert.rejects(respond(sql,second.id,a.id,'approve',''),status(409));
  const review=await reviewAccess(sql,first.id,a.id);
  assert.equal(review.assets.length,1);
  assert.equal(review.assets[0].id,media.id);
  assert.equal(review.content.notes,'');
  assert.deepEqual(review.content.results,[]);
  assert.equal(review.content.stageTopic,null);
  assert.equal((await listReviews(sql,first.id))[0].outgoing,false);
  const b=await askForReview(sql,owner,id,1,second.email);
  await respond(sql,first.id,a.id,'approve','Looks good');
  await assert.rejects(approve(sql,owner,id,1),status(409));
  await assert.rejects(respond(sql,first.id,a.id,'changes','Late comment'),status(409));
  await respond(sql,second.id,b.id,'changes','Update the call to action.');
  await assert.rejects(approve(sql,owner,id,1),status(409));
  await saveDocument(sql,owner,id,document({...c,cta:'Find Zest'},1));
  assert.equal((await listReviews(sql,second.id)).length,0);
  await assert.rejects(reviewAccess(sql,first.id,a.id),status(404));
  assert.ok((await listReviews(sql,owner)).every(row=>row.outgoing && row.outdated));
  await assert.rejects(approve(sql,owner,id,1),status(409));
  const d=await askForReview(sql,owner,id,2,second.email);
  await assert.rejects(revoke(sql,first.id,d.id),status(404));
  await revoke(sql,owner,d.id);
  await assert.rejects(reviewAccess(sql,second.id,d.id),status(404));
  const e=await askForReview(sql,owner,id,2,first.email);
  await respond(sql,first.id,e.id,'approve','Ready.');
  assert.ok((await approve(sql,owner,id,2)).approved);
  await removeDocument(sql,owner,id,2);
  assert.equal((await listReviews(sql,owner)).length,0);
}));

test('short master eligibility is tied to approved version, account, vertical motion and finished bytes',()=>isolated(async (sql,owner)=>{
  const folder=await mkdtemp(path.join(tmpdir(),'verio-master-'));
  const file=path.join(folder,'finished.mp4');
  const id=randomUUID();
  const spec={id,revision:1};
  const {user:other}=await createTestUser(sql,{password:null});
  try {
    await writeFile(file,'finished');
    await saveDocument(sql,owner,id,document({...vertical(),duration:6}));
    await assert.rejects(bindFinishedMaster(sql,owner,spec,file),status(409));
    await approve(sql,owner,id,1);
    await bindFinishedMaster(sql,owner,spec,file);
    assert.deepEqual(await verifyFinishedMaster(sql,owner,spec,file),{...spec,duration:6});
    await assert.rejects(verifyFinishedMaster(sql,other.id,spec,file),status(409));
    await writeFile(file,'different');
    await assert.rejects(verifyFinishedMaster(sql,owner,spec,file),status(409));
    await writeFile(file,'finished');
    await askForReview(sql,owner,id,1,other.email);
    await assert.rejects(verifyFinishedMaster(sql,owner,spec,file),status(409));
    await saveDocument(sql,owner,id,document({...vertical(),format:'square'},1));
    await approve(sql,owner,id,2);
    await assert.rejects(bindFinishedMaster(sql,owner,{id,revision:2},file),status(409));
    await saveDocument(sql,owner,id,document({...vertical(),kind:'still'},2));
    await approve(sql,owner,id,3);
    await assert.rejects(bindFinishedMaster(sql,owner,{id,revision:3},file),status(409));
  } finally { await rm(folder,{recursive:true,force:true}); }
}));

test('ordinary uploads retain the standard checks and cannot supply a campaign duration',()=>{
  const campaign=randomUUID();
  assert.equal(campaignRequest({duration:5}),undefined);
  assert.deepEqual(campaignRequest({campaign,revision:'4',duration:'60'}),{id:campaign,revision:4});
  for (const query of [{campaign,revision:'-1'},{campaign},{revision:'4'},{campaign,revision:['1','2']}]) {
    assert.throws(()=>campaignRequest(query),status(400));
  }
});

test('product imports normalize metadata and only accept supported public page inputs',async ()=>{
  const url='https://brand.example/items/one';
  const product=extractProduct('<title>Page</title><meta property="og:title" content="Red &amp; Gold"><meta name="description" content="  Fresh    citrus "><meta property="og:image" content="../a.jpg">',url);
  assert.deepEqual(product,{title:'Red & Gold',brand:'',url,description:'Fresh citrus',image:'https://brand.example/a.jpg'});
  assert.equal(extractProduct('<title>Fallback</title>',url).title,'Fallback');
  assert.equal(extractProduct('<meta property="og:image" content="data:text/plain,hello">',url).image,null);
  for (const input of ['not a link','file:///tmp/file','http://localhost/product','https://user:password@brand.example/']) {
    await assert.rejects(fetchPage(input),status(400));
  }
});

test('upload types come from the media content and exclude active documents',async ()=>{
  assert.equal(detectAsset(await photo(),'audio/mp4'),'image/webp');
  assert.equal(detectAsset(Buffer.from('RIFF....WAVE'),'audio/x-wav'),'audio/wav');
  assert.equal(detectAsset(Buffer.from('....ftypmp42'),'audio/mp4'),'audio/mp4');
  assert.throws(()=>detectAsset(Buffer.from('<html>not a photo</html>'),'image/jpeg'),status(415));
});

test('generation uses the chosen reference and ratio, requires opt-in, checks writer output and stores results privately',()=>isolated(async (sql,owner)=>{
  const calls:unknown[]=[];
  const art=await photo();
  const ref=await addAsset(sql,owner,'offer.webp','image/webp',art);
  const input={task:'image',reference:ref.id,instruction:'Show the orange product at sunrise.',format:'story'};
  const draft={headline:'Bright by nature',body:'Blood orange and a little fizz.',cta:'Find a store',narration:'See Zest.'};
  let answer=JSON.stringify(draft);
  const fake={
    image:()=>({models:{generateContent:async (request:unknown) => {
      calls.push(request);
      return {candidates:[{content:{parts:[{inlineData:{mimeType:'image/webp',data:art.toString('base64')}}]}}]};
    }}}),
    copy:async (_task:string,body:unknown) => {calls.push(body);return {output_text:answer};},
    voice:async (body:unknown)=>{calls.push(body);return {mimeType:'audio/wav',audioBase64:Buffer.from('RIFF....WAVE').toString('base64')};},
  } as unknown as NonNullable<Parameters<typeof generate>[3]>;
  await assert.rejects(generate(sql,owner,input,fake),status(400));
  await assert.rejects(generate(sql,owner,{...input,confirmed:false},fake),status(400));
  assert.equal(calls.length,0);
  const result=await generate(sql,owner,{...input,confirmed:true},fake);
  assert.ok(result.asset);
  assert.equal((await getAsset(sql,owner,result.asset.id)).payload.compare(art),0);
  const request=calls[0] as {contents:{inlineData:{data:string}}[];config:{imageConfig:{aspectRatio:string}}};
  assert.equal(request.config.imageConfig.aspectRatio,'9:16');
  assert.equal(request.contents[1].inlineData.data,art.toString('base64'));
  const copy={task:'copy',confirmed:true,input:{product:'Zest',brand:'Zest',brief:'Reach shoppers.',audience:'Shoppers',
    industry:'Food',tone:'Clear',goal:'Sales',avoid:'Banned',locale:'French',headline:'Fresh',body:'Juice',cta:'Buy',duration:6}};
  assert.deepEqual((await generate(sql,owner,copy,fake)).copy,draft);
  assert.ok(JSON.stringify(calls[1]).includes('French'));
  const english = { scenes:[{number:1,headline:'Zest',body:'$3 for 2'},{number:2,headline:'Summer',body:''}],
    cta:'Try it',alt:'Orange soda',narration:'Discover Zest.' };
  const french = { scenes:[{number:1,headline:'Zest',body:'$3 pour 2'},{number:2,headline:'Été',body:''}],
    cta:'Essayez',alt:'Soda à l’orange',narration:'Découvrez Zest.' };
  const inputCopy = {market:'French',brand:'Zest',product:'Zest',copy:english};
  const translate = {task:'translate',confirmed:true,input:inputCopy};
  await assert.rejects(generate(sql,owner,{...translate,confirmed:false},fake),status(400));
  await assert.rejects(generate(sql,owner,{...translate,input:{...inputCopy,notes:'internal'}},fake),status(400));
  assert.equal(calls.length,2);
  answer=JSON.stringify(french);
  assert.deepEqual((await generate(sql,owner,translate,fake)).translation,french);
  assert.deepEqual(JSON.parse((calls[2] as {input:string}).input),inputCopy);
  answer=JSON.stringify(french).replace('$3','$5');
  await assert.rejects(generate(sql,owner,translate,fake),status(502));
  answer='invalid';
  await assert.rejects(generate(sql,owner,copy,fake),status(502));
  const voice=await generate(sql,owner,{task:'voice',confirmed:false,local:true,voice:'Kore',text:'Zest'},fake);
  assert.equal(voice.asset?.mime,'audio/wav');
  assert.equal((calls.at(-1) as {provider:string}).provider,'studio');
}));

test('template snapshots keep files private and cannot be approved, reviewed or mutated in place',()=>isolated(async(sql,owner)=>{
  const {user}=await createTestUser(sql,{password:null});
  const asset=await addAsset(sql,owner,'brand.webp','image/webp',await photo());
  const content=vertical();
  content.brand.logo=asset.id;
  content.notes='Private notes';
  content.stageTopic=13;
  content.results=[{key:'Original',impressions:100,clicks:20,spend:10,conversions:5,revenue:50}];
  const id=randomUUID();
  const request={kind:'template',revision:0,content};
  await saveDocument(sql,owner,id,request);
  const own=await library(sql,owner);
  assert.equal(own.templates.length,1);
  const [snapshot]=own.templates;
  assert.equal(snapshot.content.brand.logo,asset.id);
  assert.equal(snapshot.content.notes,'');
  assert.equal(snapshot.content.stageTopic,null);
  assert.deepEqual(snapshot.content.results,[]);
  assert.deepEqual(own.campaigns,[]);
  assert.deepEqual((await library(sql,user.id)).templates,[]);
  await assert.rejects(approve(sql,owner,id,1),status(400));
  await assert.rejects(askForReview(sql,owner,id,1,user.email),status(409));
  await assert.rejects(removeAsset(sql,owner,asset.id),status(409));
  await assert.rejects(saveDocument(sql,owner,id,{...request,revision:1}),status(400));
  await assert.rejects(saveDocument(sql,owner,id,document(content,1)),status(409));
  await removeDocument(sql,owner,id,1);
  await removeAsset(sql,owner,asset.id);
}));
