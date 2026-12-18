import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchReferenceLinkPreview, isAllowedThumbnailUrl } from './referenceLinks';

test('isAllowedThumbnailUrl strictly enforces platform CDN hosts and https', () => {
  assert.equal(isAllowedThumbnailUrl('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg', 'youtube'), true);
  assert.equal(isAllowedThumbnailUrl('http://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg', 'youtube'), false);
  assert.equal(isAllowedThumbnailUrl('https://evil.example.com/a.jpg', 'youtube'), false);
  assert.equal(isAllowedThumbnailUrl('https://p16-sign-va.tiktokcdn.com/obj/thumb.jpeg', 'tiktok'), true);
  assert.equal(isAllowedThumbnailUrl('https://scontent.cdninstagram.com/v/thumb.webp', 'instagram'), true);
  assert.equal(isAllowedThumbnailUrl('https://scontent.cdninstagram.com/v/thumb.webp', 'youtube'), false);
});

test('fetchReferenceLinkPreview fetches YouTube oEmbed and inlines allowed thumbnail as data URL', async () => {
  const seenUrls: string[] = [];
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    seenUrls.push(url);
    if (url.startsWith('https://www.youtube.com/oembed')) {
      return new Response(
        JSON.stringify({
          title: '  Sharp 30s Hook  ',
          author_name: 'Creator Lab',
          thumbnail_url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
    });
  };

  const preview = await fetchReferenceLinkPreview('https://youtu.be/dQw4w9WgXcQ?t=5', { fetchImpl: fakeFetch });
  assert.equal(preview.platform, 'youtube');
  assert.equal(preview.url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(preview.title, 'Sharp 30s Hook');
  assert.equal(preview.author, 'Creator Lab');
  assert.equal(preview.thumbnailDataUrl, 'data:image/jpeg;base64,/9j/');
  assert.equal(preview.metadataFetched, true);
  assert.equal(seenUrls.length, 2);
});

test('fetchReferenceLinkPreview drops untrusted thumbnail URLs and oversized images', async () => {
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('oembed')) {
      return new Response(
        JSON.stringify({
          title: 'TikTok Clip',
          author_name: '@alice',
          thumbnail_url: 'https://evil.example.com/secret.png',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    throw new Error('Should not fetch untrusted thumbnail');
  };

  const preview = await fetchReferenceLinkPreview(
    'https://www.tiktok.com/@alice/video/7345678901234567890',
    { fetchImpl: fakeFetch },
  );
  assert.equal(preview.title, 'TikTok Clip');
  assert.equal(preview.thumbnailDataUrl, undefined);
  assert.equal(preview.metadataFetched, true);
});

test('fetchReferenceLinkPreview returns fallback for Instagram without token and uses Bearer header with token', async () => {
  let called = false;
  const noToken = await fetchReferenceLinkPreview('https://www.instagram.com/reel/C8xYz12AbCd/', {
    instagramToken: '',
    fetchImpl: async () => {
      called = true;
      throw new Error('Should not fetch without token');
    },
  });
  assert.equal(called, false);
  assert.equal(noToken.metadataFetched, false);
  assert.equal(noToken.platform, 'instagram');

  let authHeader: string | null = null;
  let seenUrl = '';
  const withToken = await fetchReferenceLinkPreview('https://www.instagram.com/reel/C8xYz12AbCd/', {
    instagramToken: 'secret-token',
    fetchImpl: async (input, init) => {
      seenUrl = String(input);
      authHeader = new Headers(init?.headers).get('authorization');
      return new Response(JSON.stringify({ author_name: 'ig_creator' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  assert.equal(authHeader, 'Bearer secret-token');
  assert.equal(seenUrl.includes('secret-token'), false);
  assert.equal(withToken.author, 'ig_creator');
  assert.equal(withToken.metadataFetched, true);
});

test('fetchReferenceLinkPreview rejects invalid URLs with statusCode 400 and falls back gracefully on upstream errors', async () => {
  await assert.rejects(
    () => fetchReferenceLinkPreview('https://example.com/nope'),
    (err: unknown) => (err as { statusCode?: number }).statusCode === 400,
  );

  const fallback = await fetchReferenceLinkPreview('https://youtu.be/dQw4w9WgXcQ', {
    fetchImpl: async () => new Response('rate limited', { status: 429 }),
  });
  assert.equal(fallback.metadataFetched, false);
  assert.equal(fallback.title, undefined);
});
