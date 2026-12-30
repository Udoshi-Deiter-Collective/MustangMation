import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { fileName, matchColumns, resultsFromFeed, variantsFromFeed, metricColumns, parseRows, rates, resultsFromCsv, variantsFromCsv, writeCsv } from '../campaign/batch';
import { catalog, fromBrief, fromDirection, hookIdeas, industries, matchIndustry } from '../campaign/catalog';
import {
  variantDraft, verticalDraft, applyVariant, assetUsesValid, atTime, campaignChecks, campaignCopy, campaignSchema, emptyCampaign,
  FORMATS, formats, KINDS, projectAssets, timeline, urlAllowed, type Asset,
} from '../campaign/model';
import { compactFrames, sizeTarget } from '../campaign/display';
import { captionsFor } from '../campaign/paint';
import { subtitleFile } from '../campaign/export';
import { CampaignClient, fetchFile } from '../campaign/client';

const ad = () => fromDirection(catalog[0], 'video', 'story');

test('every advertising direction works in each medium and placement', () => {
  assert.ok(industries.length >= 29);
  assert.equal(new Set(industries).size,catalog.length);
  assert.equal(new Set(catalog.map(t=>t.name)).size,catalog.length);
  assert.equal(industries.at(-1),'Other');
  assert.equal(formats.length,12);
  assert.deepEqual([FORMATS.story.w,FORMATS.story.h],[1080,1920]);
  for (const template of catalog) for (const kind of KINDS) for (const size of formats) {
    const c = campaignSchema.parse(fromDirection(template,kind,size));
    assert.deepEqual(campaignChecks(c),[],template.industry);
    assert.equal(timeline(c).length,kind==='video' ? 3 : 1);
    assert.equal(c.format,size);
    assert.equal(c.industry,template.industry);
    assert.deepEqual(projectAssets(c),[]);
  }
});

test('new work has no media, voice tracks, results, private notes or prior approval', () => {
  const c=campaignSchema.parse(emptyCampaign());
  assert.equal(c.shots.length,1);
  assert.deepEqual([c.shots[0].headline,c.notes,c.narration],['','','']);
  assert.deepEqual([c.voice,c.soundtrack,c.stageTopic],[null,null,null]);
  assert.deepEqual([c.results,c.variants,projectAssets(c)],[[],[],[]]);
  assert.ok(campaignChecks(c).length>0);
});

test('a brief uses its explicit product, audience, wording, campaign goal and selected assets', () => {
  const refs = Array.from({length:14},()=>randomUUID());
  const c=fromBrief({brief:'Create a video ad for a car. “Make it yours.”',kind:'video',format:'wide',
    media:refs,product:'Evoke',industry:'Automotive',goal:'Bookings',audience:'Weekend drivers'});
  assert.equal(campaignSchema.parse(c).shots.length,12);
  assert.equal(c.shots[0].headline,'Make it yours.');
  assert.equal(c.cta,'Book now');
  assert.equal(c.product,'Evoke');
  assert.equal(c.audience,'Weekend drivers');
  assert.deepEqual(projectAssets(c),refs.slice(0,12));
  assert.equal(matchIndustry('Citrus sparkling drinks').industry,'Food & beverage');
  assert.equal(matchIndustry('xylophone').industry,'Other');
  assert.equal(fromBrief({brief:'A blood orange soda',kind:'still',format:'square'}).shots[0].media,'abstract');
});

test('weighted scenes share a single clock and return their exact end states', () => {
  const c=ad();
  const spans=timeline(c);
  assert.equal(spans[0].start,0);
  assert.equal(spans.at(-1)?.end,c.duration);
  assert.equal(atTime(c,-1).progress,0);
  for (const {index,start,end} of spans) {
    assert.equal(atTime(c,start).index,index);
    assert.equal(atTime(c,end-.00001).index,index);
  }
  assert.equal(atTime(c,c.duration).progress,1);
  assert.equal(atTime(c,1e5).index,2);
  assert.equal(atTime({...c,kind:'still'},12).index,0);
  assert.equal(campaignSchema.safeParse({...c,shots:[]}).success,false);
  assert.equal(campaignSchema.safeParse({...c,duration:2}).success,false);
  assert.equal(campaignSchema.safeParse({...c,duration:91}).success,false);
});

test('timed caption export uses the preview boundaries, line breaks and exact final timestamp', () => {
  const c={...ad(),duration:6,narration:'A single drop of citrus in every sip. Try it today.'};
  const cues=captionsFor(c);
  assert.ok(cues.length>1);
  assert.equal(cues[0].start,0);
  assert.equal(cues.at(-1)?.end,6);
  assert.equal(cues.map(x=>x.text).join(' '),c.narration);
  const srt=subtitleFile(c);
  assert.match(srt,/^1\n00:00:00,000 --> /);
  assert.match(srt,/\n\n2\n/);
  assert.match(srt,/--> 00:00:06,000/);
  assert.equal(subtitleFile({...c,narration:' '}),'');
});

test('checks include restricted phrases in variant copy and preserve mandatory wording in publisher text', () => {
  const c=ad();
  c.brand.avoid='miracle,guaranteed';
  c.brand.disclosure='Conditions apply.';
  c.variants=variantsFromCsv('key,headline\nA,Guaranteed savings',c,[]);
  assert.match(campaignChecks(c).join(),/Variant “A”.*guaranteed/);
  c.variants=hookIdeas(c);
  assert.ok(campaignSchema.safeParse(c).success);
  assert.match(campaignCopy(c),/Conditions apply\.$/);
  assert.equal(urlAllowed('https://shop.example.test/item?p=1#size'),true);
  for (const value of ['file:///tmp/test','javascript:void(0)','https://a:b@shop.example/','foo']) {
    assert.equal(urlAllowed(value),false);
    assert.ok(campaignChecks({...c,url:value}).some(t=>t.includes('URL')));
  }
});

test('the CSV feed supports localized products, quoted prices and an unambiguous media match', () => {
  const c=ad();
  const file:Asset={id:randomUUID(),name:'look.jpg',mime:'image/jpeg',origin:'Upload',created:'',bytes:12};
  const input='sku;product;description;price;market;image\nParis;"Citron; frais";Boisson;"1,90 €";fr;look.jpg';
  const [row]=variantsFromCsv(input,c,[file]);
  assert.deepEqual(row,{key:'Paris',headline:'Citron; frais',body:'Boisson · 1,90 €',cta:c.cta,locale:'fr',media:file.id});
  assert.equal(applyVariant(c,row).shots[0].media,file.id);
  assert.notEqual(c.shots[0].media,file.id);
  assert.ok(assetUsesValid({...c,variants:[row]},[file]));
  assert.ok(!assetUsesValid({...c,variants:[row]},[{...file,mime:'audio/mp4'}]));
  assert.throws(()=>variantsFromCsv(input,c,[]),/matching image/);
  assert.throws(()=>variantsFromCsv(input,c,[file,file]),/matching image/);
});

test('batch import reports malformed rows, duplicates, reserved keys and row limits before editing', () => {
  const c=ad();
  for (const input of ['key,headline\nA,One\na,Two','key,headline\nORIGINAL,Summer','key,headline\nA,',
    'key,headline\nbad,too,many','key,key,headline\nA,a,Read','key,headline\nx,'+'x'.repeat(121)]) {
    assert.throws(()=>variantsFromCsv(input,c,[]),Error,input);
  }
  const rows=(n:number)=>writeCsv(['key','headline'],Array.from({length:n},(_,i)=>[i,'A headline']));
  assert.equal(variantsFromCsv(rows(100),c,[]).length,100);
  assert.throws(()=>variantsFromCsv(rows(101),c,[]),/100/);
  assert.throws(()=>parseRows('a'.repeat(512001)),/500 KB/);
  assert.ok(writeCsv(['name'],[['=SUM(1)']]).includes("'=SUM(1)"));
  assert.equal(fileName('../../ Hi / 桜 "'),'hi-桜');
});

test('campaign results only compare known creatives and report no rates for missing denominators', () => {
  const c=ad();
  c.variants=variantsFromCsv('key,headline\nA,Weekend sale',c,[]);
  const csv=writeCsv(metricColumns,[['Original',0,0,0,0,0],['a',200,10,25,2,80]]);
  const [original,version]=resultsFromCsv(csv,c);
  assert.equal(version.key,'A');
  assert.deepEqual(rates(original),{ctr:'—',cpa:'—',roas:'—'});
  assert.deepEqual(rates(version),{ctr:'5.00%',cpa:'12.50',roas:'3.20×'});
  for (const change of ['Z,200','a,-1','a,1.5','a,not a number']) assert.throws(()=>resultsFromCsv(csv.replace('a,200',change),c));
});

test('guest files stay in memory and deletion respects revision references', async () => {
  const guest=new CampaignClient(false);
  const other=new CampaignClient(false);
  const original=new File(['image'],'local.png',{type:'image/png'});
  const asset=await guest.upload(original);
  const c=ad();
  c.shots[0].media=asset.id;
  const id=randomUUID();
  try {
    assert.equal(await fetchFile(asset,guest.source(asset.id)),original);
    const first=await guest.save(id,c,0);
    assert.ok((await guest.approve(first)).approved);
    const second=await guest.save(id,ad(),first.revision);
    assert.equal(second.approved,null);
    assert.equal((await guest.versions(id)).length,1);
    assert.equal((await other.load()).campaigns.length,0);
    await assert.rejects(guest.removeAsset(asset.id),/saved version/);
    await guest.remove(second);
    await guest.removeAsset(asset.id);
    assert.equal((await guest.load()).assets.length,0);
    assert.equal((await guest.versions(id)).length,0);
  } finally { guest.dispose();other.dispose(); }
});

test('compact GIFs preserve every scene, including extreme weights, with integer delays and a finite duration', () => {
  const c=ad();
  c.duration=3;
  c.shots=Array.from({length:12},(_,i)=>({...c.shots[0],weight:i===0 ? 8 : 1}));
  const frames=compactFrames(c);
  assert.equal(frames.length,12);
  assert.ok(frames.every((f,i)=>f.delay===250 && atTime(c,f.time).index===i));
  c.duration=11;
  const longer=compactFrames(c);
  assert.equal(longer.reduce((sum,f)=>sum+f.delay,0),11000);
  assert.ok(longer.every(f=>f.delay>=250 && f.delay%10===0));
  assert.equal(sizeTarget('story','gif'),0);
  assert.equal(sizeTarget('rectangle','gif'),150000);
  assert.equal(sizeTarget('rectangle','html'),600000);
});

test('column mapping accepts client headers, enforces links and applies descriptions to the matching product', () => {
  const c={...ad(),url:'https://example.com/main',alt:'Main line'};
  const raw=parseRows('Stock #,Color,MSRP,Product_URL,alt text\n123,Red,$20,https://example.com/red,Crimson shoes\n124,Blue,$30,,');
  const fields=matchColumns(Object.keys(raw[0]),false);
  assert.throws(()=>variantsFromFeed(raw,c,[],fields),/column for headline/);
  const mapped={...fields,key:'stock #',headline:'color',price:'msrp'};
  const [red,blue]=variantsFromFeed(raw,c,[],mapped);
  assert.equal(red.key,'123');
  assert.equal(red.headline,'Red');
  assert.match(red.body,/\$20/);
  assert.equal(applyVariant(c,red).url,'https://example.com/red');
  assert.equal(applyVariant(c,red).alt,'Crimson shoes');
  assert.equal(applyVariant(c,blue).url,c.url);
  assert.equal(applyVariant(c,blue).alt,c.alt);
  assert.throws(()=>variantsFromCsv('title,link\nA,wrong',c,[]),/Row 2.*destination URL/);
  assert.throws(()=>variantsFromCsv('title,link\nA,https://a:b@example.com',c,[]),/destination URL/);
  const totals=parseRows('Item,Impressions,Clicks,Cost,Conversions,Order Value\n123,100,5,12,1,60');
  const [performance]=resultsFromFeed(totals,{...c,variants:[red,blue]},{
    ...matchColumns(Object.keys(totals[0]),true),key:'item',revenue:'order value',
  });
  assert.equal(performance.key,'123');
  assert.equal(rates(performance).roas,'5.00×');
});

test('a publication draft carries the selected market, product and offer but never an original approval or link to a prior master',()=>{
  const source=ad();
  source.notes='Private';source.stageTopic=99;source.title='X'.repeat(120);
  const row={key:'A'.repeat(64),headline:'Arancia',body:'Fresco',cta:'Acquista',url:'https://example.test/it',locale:'it'};
  source.variants=[row];
  const next=campaignSchema.parse(variantDraft(source,row));
  assert.equal(next.market,'it');
  assert.ok(next.title.endsWith(row.key));
  assert.ok(next.title.length<=120);
  assert.equal(next.url,row.url);assert.equal(next.shots[0].headline,row.headline);assert.equal(next.cta,row.cta);
  assert.deepEqual([next.stageTopic,next.results,next.notes,next.variants],[null,[],'',[]]);
  const adapted=campaignSchema.parse(verticalDraft({...next,kind:'still',format:'square'}));
  assert.equal(adapted.kind,'video');assert.equal(adapted.format,'story');assert.equal(adapted.stageTopic,null);
  assert.equal(source.stageTopic,99);assert.equal(source.variants.length,1);
});
