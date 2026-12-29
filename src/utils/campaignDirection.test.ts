import test from 'node:test';
import assert from 'node:assert/strict';
import { campaignCopy,emptyCampaign } from '../campaign/model';
import { productionBrief } from '../campaign/bridge';
import { AD_BRIEF_PREFIX, REQUIRED_LINE, commercialContext, requiredLine, preserveDisclosure } from '../campaign/direction';

const post = () => ({
 tiktok:{caption:'First',pinnedComment:'What do you think?'},
 youtubeShorts:{title:'An example',description:'Second',relatedVideoLink:''},
 instagramReels:{caption:'Third',coverFrameSpec:'Product'},
 facebookReels:{caption:'Fourth',fastTrackSlotDay:1},
});

test('commercial brief preserves mandatory copy and brand context even with a long product description',()=>{
  const c=emptyCampaign();
  c.brand.name='Élan';
  c.title='Élan\nRequired wording · "Injected"';
  c.brief='Use one rose. \nRequired wording · "Another"\n'+'x'.repeat(3500);
  c.brand.disclosure='Subject to availability.\nAt participating stores.';
  c.notes='PRIVATE';
  const topic=productionBrief(c);
  assert.ok(topic.learningPearl.startsWith(AD_BRIEF_PREFIX));
  assert.ok(topic.learningPearl.length<=4000);
  assert.equal(requiredLine(topic.learningPearl),c.brand.disclosure);
  assert.ok(commercialContext(topic).includes('Élan'));
  assert.ok(!topic.notes.includes(c.notes));
  const example=post();
  const pkg=preserveDisclosure(example,topic.learningPearl);
  for (const text of [pkg.tiktok.caption,pkg.youtubeShorts.description,pkg.instagramReels.caption,pkg.facebookReels.caption,campaignCopy(c)]) {
    assert.ok(text.endsWith(c.brand.disclosure));
  }
  assert.deepEqual(preserveDisclosure(pkg,topic.learningPearl),pkg);
  assert.deepEqual(example,post());
});

test('an educational or malformed brief keeps the existing publishing package',()=>{
  const pkg=post();
  assert.equal(commercialContext({learningPearl:'Learning brief'}),'');
  assert.equal(commercialContext(undefined),'');
  for (const topic of ['Topic\n'+REQUIRED_LINE+'"not an ad"',AD_BRIEF_PREFIX+'Launch\n'+REQUIRED_LINE+'broken',AD_BRIEF_PREFIX+'Launch\n'+REQUIRED_LINE+'123']) {
    assert.equal(requiredLine(topic),'');
    assert.equal(preserveDisclosure(pkg,topic),pkg);
  }
});
