import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyReferenceFile,
  formatMediaDuration,
  formatReferenceBytes,
  mergeReferenceFiles,
  parseReferenceUrl,
  referenceBytes,
  referenceCount,
  referenceEmbedUrl,
  referenceExtensionLabel,
} from './scriptReferences';

function makeFile(name: string, type: string, size = 128, lastModified = 1000): File {
  const blob = new Blob([new Uint8Array(Math.min(size, 4))], { type });
  const file = new File([blob], name, { type, lastModified });
  if (size !== file.size) {
    Object.defineProperty(file, 'size', { value: size });
  }
  return file;
}

test('classifyReferenceFile identifies supported image, video, and text types', () => {
  assert.equal(classifyReferenceFile({ name: 'a.jpg', type: 'image/jpeg' }), 'image');
  assert.equal(classifyReferenceFile({ name: 'b.png', type: 'image/png' }), 'image');
  assert.equal(classifyReferenceFile({ name: 'c.webp', type: 'image/webp' }), 'image');
  assert.equal(classifyReferenceFile({ name: 'd.mp4', type: 'video/mp4' }), 'video');
  assert.equal(classifyReferenceFile({ name: 'e.webm', type: 'video/webm' }), 'video');
  assert.equal(classifyReferenceFile({ name: 'notes.txt', type: 'text/plain' }), 'text');
  assert.equal(classifyReferenceFile({ name: 'NOTES.TXT', type: '' }), 'text');
  assert.equal(classifyReferenceFile({ name: 'doc.pdf', type: 'application/pdf' }), null);
  assert.equal(classifyReferenceFile({ name: 'anim.gif', type: 'image/gif' }), null);
});

test('referenceExtensionLabel returns concise uppercase labels', () => {
  assert.equal(referenceExtensionLabel({ name: 'photo.jpeg', type: 'image/jpeg' }), 'JPG');
  assert.equal(referenceExtensionLabel({ name: 'clip.webm', type: 'video/webm' }), 'WEBM');
  assert.equal(referenceExtensionLabel({ name: 'tone.txt', type: '' }), 'TXT');
  assert.equal(referenceExtensionLabel({ name: 'other.mov', type: 'video/quicktime' }), 'MOV');
});

test('formatReferenceBytes and formatMediaDuration format cleanly', () => {
  assert.equal(formatReferenceBytes(512), '512 B');
  assert.equal(formatReferenceBytes(2048), '2 KiB');
  assert.equal(formatReferenceBytes(3 * 1024 * 1024), '3.0 MiB');
  assert.equal(formatMediaDuration(0), '0:00');
  assert.equal(formatMediaDuration(9.4), '0:09');
  assert.equal(formatMediaDuration(125.6), '2:06');
  assert.equal(formatMediaDuration(Number.NaN), '');
});

test('mergeReferenceFiles accepts valid files and deduplicates exact matches', () => {
  const first = makeFile('frame.png', 'image/png', 1024, 100);
  const dup = makeFile('frame.png', 'image/png', 1024, 100);
  const second = makeFile('script.txt', 'text/plain', 256, 200);

  const res = mergeReferenceFiles([first], [dup, second]);
  assert.equal(res.addedCount, 1);
  assert.equal(res.files.length, 2);
  assert.match(res.error, /1 duplicate file/);
});

test('mergeReferenceFiles filters unsupported, empty, and oversized files while keeping valid ones', () => {
  const valid = makeFile('ref.webp', 'image/webp', 500);
  const badType = makeFile('deck.pdf', 'application/pdf', 500);
  const empty = makeFile('empty.txt', 'text/plain', 0);
  const huge = makeFile('huge.mp4', 'video/mp4', referenceBytes + 1);

  const res = mergeReferenceFiles([], [valid, badType, empty, huge]);
  assert.deepEqual(res.files, [valid]);
  assert.equal(res.addedCount, 1);
  assert.match(res.error, /TXT, JPEG, PNG, WebP, MP4, or WebM/);
  assert.match(res.error, /nonempty and up to 20 MiB/);
});

test('mergeReferenceFiles enforces referenceCount limit', () => {
  const existing = Array.from({ length: referenceCount - 1 }, (_, i) =>
    makeFile(`img-${i}.png`, 'image/png', 100 + i, i),
  );
  const extra1 = makeFile('extra-1.png', 'image/png', 200, 999);
  const extra2 = makeFile('extra-2.png', 'image/png', 201, 1000);

  const res = mergeReferenceFiles(existing, [extra1, extra2]);
  assert.equal(res.files.length, referenceCount);
  assert.equal(res.addedCount, 1);
  assert.match(res.error, /1 skipped/);
});

test('parseReferenceUrl accepts and canonicalizes YouTube, TikTok, and Instagram URLs', () => {
  assert.deepEqual(
    parseReferenceUrl('https://youtu.be/dQw4w9WgXcQ?t=12'),
    { platform: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' },
  );
  assert.deepEqual(
    parseReferenceUrl('https://m.youtube.com/shorts/dQw4w9WgXcQ?feature=share'),
    { platform: 'youtube', url: 'https://www.youtube.com/shorts/dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' },
  );
  assert.deepEqual(
    parseReferenceUrl('https://www.tiktok.com/@creator/video/7345678901234567890?is_from_webapp=1'),
    { platform: 'tiktok', url: 'https://www.tiktok.com/@creator/video/7345678901234567890', videoId: '7345678901234567890' },
  );
  assert.deepEqual(
    parseReferenceUrl('https://vm.tiktok.com/ZMrAbCdEf/'),
    { platform: 'tiktok', url: 'https://vm.tiktok.com/ZMrAbCdEf/' },
  );
  assert.deepEqual(
    parseReferenceUrl('https://www.instagram.com/reels/C8xYz12AbCd/?igsh=abc'),
    { platform: 'instagram', url: 'https://www.instagram.com/reel/C8xYz12AbCd/', videoId: 'C8xYz12AbCd' },
  );
  assert.deepEqual(
    parseReferenceUrl('https://instagram.com/p/C8xYz12AbCd/'),
    { platform: 'instagram', url: 'https://www.instagram.com/p/C8xYz12AbCd/', videoId: 'C8xYz12AbCd' },
  );
});

test('parseReferenceUrl rejects unsupported hosts, schemes, ports, credentials, and non-video paths', () => {
  assert.equal(parseReferenceUrl(''), null);
  assert.equal(parseReferenceUrl('not-a-url'), null);
  assert.equal(parseReferenceUrl('javascript:alert(1)'), null);
  assert.equal(parseReferenceUrl('http://127.0.0.1:5432/'), null);
  assert.equal(parseReferenceUrl('https://evil.example.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(parseReferenceUrl('https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(parseReferenceUrl('https://user:pass@www.youtube.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(parseReferenceUrl('https://www.youtube.com:8443/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(parseReferenceUrl('https://www.youtube.com/@somechannel'), null);
  assert.equal(parseReferenceUrl('https://www.instagram.com/explore/'), null);
  assert.equal(parseReferenceUrl('https://www.tiktok.com/@creator'), null);
});

test('referenceEmbedUrl builds nocookie YouTube and TikTok v2 embed URLs only', () => {
  assert.equal(
    referenceEmbedUrl({ platform: 'youtube', videoId: 'dQw4w9WgXcQ' }),
    'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
  );
  assert.equal(
    referenceEmbedUrl({ platform: 'tiktok', videoId: '7345678901234567890' }),
    'https://www.tiktok.com/embed/v2/7345678901234567890',
  );
  assert.equal(referenceEmbedUrl({ platform: 'tiktok' }), null);
  assert.equal(referenceEmbedUrl({ platform: 'instagram', videoId: 'C8xYz12AbCd' }), null);
});
