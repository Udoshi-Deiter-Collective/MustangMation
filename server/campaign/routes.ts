import express, { type Express, type Request, type Response, type RequestHandler } from 'express';
import { z } from 'zod';
import { requireUserPrincipal } from '../auth/context';
import type { Sql } from '../db/pool';
import { idempotent } from '../idempotency';
import { capabilities, generate } from './generate';
import { extractProduct, fetchPage } from './landing';
import { finishVideo } from './encode';
import {
  addAsset, approve, askForReview, getAsset, issue, library, listReviews, read, removeAsset, removeDocument, respond,
  reviewAccess, revoke, saveDocument, versions,
} from './repository';

const route = (fn: (req: Request, res: Response, user: string) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    void fn(req, res, requireUserPrincipal(res).userId).catch(next);
  };
const id = (req: Request) => read(z.uuid(), req.params.id);
const revision = (req: Request) => read(z.number().int().positive(), req.body?.revision);

export function detectAsset(data: Buffer, mime: string) {
  const magic = (start: number, value: string) => data.toString('latin1', start, start + value.length) === value;
  if (magic(0, '\xff\xd8\xff')) return 'image/jpeg';
  if (magic(0, '\x89PNG\r\n\x1a\n')) return 'image/png';
  if (magic(0, 'RIFF') && magic(8, 'WEBP')) return 'image/webp';
  if (magic(0, 'RIFF') && magic(8, 'WAVE')) return 'audio/wav';
  if (magic(0, 'ID3') || (data[0] === 255 && (data[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (magic(4, 'ftyp')) return mime.startsWith('audio/') ? 'audio/mp4' : 'video/mp4';
  if (magic(0, '\x1a\x45\xdf\xa3')) return mime.startsWith('audio/') ? 'audio/webm' : 'video/webm';
  if (magic(0, 'OggS')) return 'audio/ogg';
  return issue(415, 'Choose JPEG, PNG, WebP, MP4, WebM, WAV, MP3, Ogg or M4A media.');
}

async function sendAsset(sql: Sql, res: Response, owner: string, assetId: string) {
  const asset = await getAsset(sql, owner, assetId);
  res.setHeader('Content-Type', asset.mime);
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.send(asset.payload);
}

export function registerCampaignRoutes(app: Express, sql: Sql) {
  app.get('/api/campaigns', route(async (_req, res, user) => {
    const [items, available] = await Promise.all([library(sql, user), capabilities()]);
    res.json({ ...items, capabilities: available });
  }));
  app.put('/api/campaigns/documents/:id', route(async (req, res, user) =>
    res.json(await saveDocument(sql, user, id(req), req.body))));
  app.delete('/api/campaigns/documents/:id', route(async (req, res, user) => {
    await removeDocument(sql, user, id(req), revision(req));
    res.status(204).end();
  }));
  app.get('/api/campaigns/documents/:id/versions', route(async (req, res, user) =>
    res.json(await versions(sql, user, id(req)))));
  app.post('/api/campaigns/documents/:id/approve', route(async (req, res, user) =>
    res.json(await approve(sql, user, id(req), revision(req)))));
  app.post('/api/campaigns/documents/:id/review', route(async (req, res, user) =>
    res.json(await askForReview(sql, user, id(req), revision(req), read(z.email().max(254), req.body?.email)))));
  app.get('/api/campaigns/reviews', route(async (_req, res, user) => res.json(await listReviews(sql, user))));
  app.get('/api/campaigns/reviews/:id', route(async (req, res, user) => {
    const { content, revision, assets } = await reviewAccess(sql, user, id(req));
    res.json({ content, revision, assets });
  }));
  app.get('/api/campaigns/reviews/:id/assets/:asset', route(async (req, res, user) => {
    const { owner, assets } = await reviewAccess(sql, user, id(req));
    const key = read(z.uuid(), req.params.asset);
    if (!assets.find(a => a.id === key)) issue(404, 'Media unavailable.');
    await sendAsset(sql, res, owner, key);
  }));
  app.post('/api/campaigns/reviews/:id', route(async (req, res, user) => {
    const decision = read(z.enum(['approve', 'changes']), req.body?.decision);
    const feedback = read(z.string().trim().max(1600), req.body?.feedback);
    if (decision === 'changes' && !feedback) issue(400, 'Describe the changes you need.');
    await respond(sql, user, id(req), decision, feedback);
    res.status(204).end();
  }));
  app.delete('/api/campaigns/reviews/:id', route(async (req, res, user) => {
    await revoke(sql, user, id(req));
    res.status(204).end();
  }));
  app.get('/api/campaigns/assets/:id', route(async (req, res, user) => sendAsset(sql, res, user, id(req))));
  app.post('/api/campaigns/assets', express.raw({ type: 'application/octet-stream', limit: '64mb' }),
    route(async (req, res, user) => {
      if (!Buffer.isBuffer(req.body)) issue(400, 'Choose a media file.');
      const mime = detectAsset(req.body, req.get('X-Asset-Type') || '');
      const name = read(z.string().max(500), req.query.name);
      res.status(201).json(await addAsset(sql, user, name, mime, req.body));
    }));
  app.delete('/api/campaigns/assets/:id', route(async (req, res, user) => {
    await removeAsset(sql, user, id(req));
    res.status(204).end();
  }));
  app.post('/api/campaigns/product', route(async (req, res, user) => {
    const url = read(z.string().trim().min(1).max(2048), req.body?.url);
    const page = await fetchPage(url).catch(() => issue(422, 'Cannot read this page. Use a public product link or enter the product details yourself.'));
    const { image, ...fields } = extractProduct(page.body.toString('utf8'), page.url);
    if (!fields.title && !fields.description) issue(422, 'No product description found. Enter a brief instead.');
    let asset;
    if (image && req.body?.includeImage === true) {
      const photo = await fetchPage(image, true).catch(() => null);
      if (photo) {
        const mime = detectAsset(photo.body, photo.mime);
        if (mime.startsWith('image/')) asset = await addAsset(sql, user, fields.title || 'Product photo', mime, photo.body, new URL(page.url).hostname);
      }
    }
    res.json({ ...fields, asset });
  }));
  app.post('/api/campaigns/generate', idempotent('campaign-generate'), route(async (req, res, user) => {
    if (!req.get('Idempotency-Key')) issue(400, 'Add a request ID before generating.');
    res.json(await generate(sql, user, req.body));
  }));
  app.post('/api/campaigns/encode', route((req,res,owner) => finishVideo(req,res,owner,sql)));
}
