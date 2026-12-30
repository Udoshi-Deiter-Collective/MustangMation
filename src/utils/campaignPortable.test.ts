import assert from 'node:assert/strict';
import test from 'node:test';
import { CampaignClient, fetchFile } from '../campaign/client';
import { catalog, fromDirection } from '../campaign/catalog';
import { packageCampaign, readCampaign, restoreCampaign } from '../campaign/portable';
import { projectAssets } from '../campaign/model';
import { variantsFromCsv } from '../campaign/batch';

const makePhoto = (name: string) => new File(['RIFF1234WEBP', name], name, { type: 'image/webp' });
test('desktop WAV labels round-trip as audio/wav without changing the recording', async () => {
  const guest = new CampaignClient(false);
  try {
    for (const type of ['audio/wav', 'audio/x-wav', 'audio/vnd.wave', 'audio/wave']) {
      const original = new File(['RIFF1234WAVE recording'], 'Voice take.wav', { type, lastModified: 1234 });
      const asset = await guest.upload(original);
      assert.equal(asset.mime, 'audio/wav');
      const source = await fetchFile(asset, guest.source(asset.id));
      assert.equal(source.lastModified, original.lastModified);
      const c = fromDirection(catalog[0], 'video', 'story');
      c.voice = { id: asset.id, volume: 1, start: 0, loop: false };
      // Also accept an earlier portable file that kept the browser's label.
      asset.mime = type;
      const opened = await readCampaign(await packageCampaign(c, [asset], guest));
      const restored = opened.files.get(asset.id)!;
      assert.equal(restored.name, original.name);
      assert.equal(restored.type, 'audio/wav');
      assert.deepEqual(await restored.arrayBuffer(), await original.arrayBuffer());
    }
    await assert.rejects(guest.upload(new File(['RIFF1234WEBP'], 'fake.wav', { type: 'audio/vnd.wave' })), /valid WAV/);
  } finally {
    guest.dispose();
  }
});

async function fixture() {
  const guest = new CampaignClient(false);
  try {
    const logo = await guest.upload(makePhoto('mark.webp'));
    const photo = await guest.upload(makePhoto('citrus.webp'));
    const voice = await guest.upload(new File(['RIFF1234WAVE audio'], 'voice.wav', { type: 'audio/x-wav' }));
    const c = fromDirection(catalog[0], 'video', 'story');
    c.title = 'Festival de la musique · été';
    c.notes = 'Internal instructions';
    c.stageTopic = 101;
    c.results = [{ key: 'Original', impressions: 450, clicks: 67, spend: 1, conversions: 2, revenue: 5 }];
    c.brand.logo = logo.id;
    c.shots[0].media = photo.id;
    c.shots[1].productLayer = { asset: photo.id, shadow: 0.42, motion: 'Sway', size: 0.5 };
    c.shots[2].productLayer = { asset: 'zest-can', shadow: 0, motion: 'Still' };
    c.voice = { id: voice.id, volume: 0.7, start: 0, loop: false };
    c.variants = variantsFromCsv('key,headline,media\nété,Citron vert,citrus.webp', c, [photo]);
    const assetList = [logo, photo, voice];
    const file = await packageCampaign(c, assetList, guest);
    return { file, c };
  } finally {
    guest.dispose();
  }
}

test('editable drafts copy original media once, remap all uses and exclude approval, production, notes and results', async () => {
  const { file, c } = await fixture();
  const opened = await readCampaign(file);
  assert.equal(opened.files.size, 3);
  assert.ok(!(await file.text()).includes(c.notes));
  assert.equal(opened.campaign.title, c.title);
  assert.equal(opened.campaign.stageTopic, null);
  assert.deepEqual(opened.campaign.results, []);
  const guest = new CampaignClient(false);
  try {
    const steps: number[] = [];
    const { saved, assets } = await restoreCampaign(opened, guest, (n) => steps.push(n));
    assert.deepEqual(steps, [1, 2, 3]);
    assert.equal(saved.revision, 1);
    assert.equal(saved.approved, null);
    assert.deepEqual(
      projectAssets(saved.content),
      assets.map((a) => a.id),
    );
    assert.ok(assets.every((a) => !projectAssets(c).includes(a.id)));
    assert.equal(saved.content.shots[0].media, saved.content.variants[0].media);
    assert.equal(saved.content.shots[1].productLayer?.asset, saved.content.shots[0].media);
    assert.equal(saved.content.shots[2].productLayer?.asset, 'zest-can');
    for (const a of assets) {
      const source = Array.from(opened.files.values()).find((f) => f.name === a.name)!;
      assert.deepEqual(await (await fetchFile(a, guest.source(a.id))).arrayBuffer(), await source.arrayBuffer());
    }
  } finally {
    guest.dispose();
  }
});

test('rejects partial, padded, malformed, wrongly typed and duplicate entries before import', async () => {
  const { file } = await fixture();
  const buffer = Buffer.from(await file.arrayBuffer());
  const start = buffer.readUInt32BE(8) + 12;
  const data = JSON.parse(buffer.subarray(12, start).toString());
  const badMedia = buffer.slice(0, start);
  const doubles = JSON.stringify({ ...data, media: [data.media[0], data.media[0], data.media[2]] });
  const length = Buffer.alloc(4);
  length.writeUInt32BE(Buffer.byteLength(doubles));
  for (const blob of [
    file.slice(0, -1),
    new Blob([file, 'x']),
    file.slice(2),
    new Blob(['VERIO/1\n!!!!']),
    new Blob(['VERIO/1\n\x00\x00\x00\x01', '{']),
    new Blob([badMedia, 'HTML', file.slice(start + 4)]),
    new Blob([file.slice(0, 8), length, doubles, file.slice(start)]),
  ])
    await assert.rejects(readCampaign(blob), /intact Verio Forge/);
});

test('a failed import removes only its own uploads', async () => {
  const draft = await readCampaign((await fixture()).file);
  class FailingClient extends CampaignClient {
    count = 0;
    override async upload(file: File) {
      if (++this.count === 3) throw new Error('out of storage');
      return super.upload(file);
    }
  }
  const guest = new FailingClient(false);
  try {
    const existing = await guest.upload(makePhoto('mine.webp'));
    await assert.rejects(restoreCampaign(draft, guest), /out of storage/);
    assert.deepEqual((await guest.load()).assets, [existing]);
    assert.deepEqual((await guest.load()).campaigns, []);
  } finally {
    guest.dispose();
  }
});

test('transfers a template without requiring external files and rejects absent originals', async () => {
  const guest = new CampaignClient(false);
  const c = fromDirection(catalog[1], 'still', 'square');
  try {
    assert.equal((await readCampaign(await packageCampaign(c, [], guest))).files.size, 0);
    c.brand.logo = crypto.randomUUID();
    await assert.rejects(packageCampaign(c, [], guest), /missing media/);
    await assert.rejects(packageCampaign(c, [], guest, AbortSignal.abort()), /abort/i);
  } finally {
    guest.dispose();
  }
});
