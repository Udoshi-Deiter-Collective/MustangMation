/** The account's selectable visual styles: the built-in ones plus its own, and which one its videos use by default. */
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { BUILTIN_STYLES, FALLBACK_STYLE_ID, defaultStyleOf } from '../src/data/visualStyles';
import { STYLE_NAME_MAX, STYLE_PROMPT_MAX, type VisualStyle, type VisualStyleList, type VisualStyleSnapshot } from '../src/types/visualStyle';
import { toStorageError } from './db/errors';
import type { Sql } from './db/pool';
import { workspaceId } from './db/workspaceScope';
import { formatApiError } from './pipelineService';

const MAX_CUSTOM_STYLES = 50;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND = 'That style no longer exists.';

const httpError = (statusCode: number, message: string): Error => Object.assign(new Error(message), { statusCode });

interface StyleRow { id: string; name: string; prompt: string }

export async function listVisualStyles(sql: Sql): Promise<VisualStyle[]> {
  const scope = workspaceId();
  try {
    const [rows, settings] = await Promise.all([
      sql<StyleRow[]>`select id, name, prompt from studio.visual_styles
        where workspace_id = ${scope} and deleted_at is null order by lower(name), id`,
      sql<{ default_style_id: string }[]>`select default_style_id from studio.visual_style_settings where workspace_id = ${scope}`,
    ]);
    const all = [...BUILTIN_STYLES.map((s) => ({ ...s, builtin: true })), ...rows.map((r) => ({ id: r.id, name: r.name, prompt: r.prompt, builtin: false }))];
    const wanted = settings[0]?.default_style_id;
    const defaultId = all.some((s) => s.id === wanted) ? wanted : FALLBACK_STYLE_ID;
    return all.map((s) => ({ ...s, isDefault: s.id === defaultId }));
  } catch (err) {
    throw toStorageError(err);
  }
}

/** The style asked for, else the account's default, which a video uses until one is chosen for it. */
export async function resolveVisualStyle(sql: Sql, styleId?: string): Promise<VisualStyleSnapshot> {
  const styles = await listVisualStyles(sql);
  const chosen = styleId === undefined ? defaultStyleOf(styles) : styles.find((s) => s.id === styleId);
  if (!chosen) throw httpError(404, `${NOT_FOUND} Choose another style.`);
  return { id: chosen.id, name: chosen.name, prompt: chosen.prompt };
}

const styleBody = z.strictObject({
  name: z.string().trim().min(1).max(STYLE_NAME_MAX),
  prompt: z.string().trim().min(1).max(STYLE_PROMPT_MAX),
});
const defaultBody = z.strictObject({ styleId: z.string().min(1).max(80) });
const BODY_MESSAGE = `Give the style a name (up to ${STYLE_NAME_MAX} characters) and a description (up to ${STYLE_PROMPT_MAX}).`;

function parseStyle(body: unknown): { name: string; prompt: string } {
  const parsed = styleBody.safeParse(body ?? {});
  if (!parsed.success) throw httpError(400, BODY_MESSAGE);
  return parsed.data;
}

function nameTaken(err: unknown): never {
  if ((err as { code?: unknown } | null)?.code === '23505') throw httpError(409, 'You already have a style with that name.');
  throw toStorageError(err);
}

function customId(req: Request): string {
  const id = req.params.styleId ?? '';
  if (BUILTIN_STYLES.some((s) => s.id === id)) throw httpError(400, 'Built-in styles cannot be changed. Add your own style instead.');
  if (!UUID_RE.test(id)) throw httpError(404, NOT_FOUND);
  return id;
}

export function registerVisualStyleRoutes(app: Express, sql: Sql): void {
  const respond = (work: (req: Request) => Promise<void>) => async (req: Request, res: Response): Promise<void> => {
    try {
      await work(req);
      const body: VisualStyleList = { styles: await listVisualStyles(sql) };
      res.json(body);
    } catch (err) {
      const { status, ...body } = formatApiError(err);
      res.status(status).json(body);
    }
  };

  app.get('/api/styles', respond(async () => undefined));

  app.post('/api/styles', respond(async (req) => {
    const { name, prompt } = parseStyle(req.body);
    const scope = workspaceId();
    const [{ count }] = await sql<{ count: number }[]>`select count(*)::int as count from studio.visual_styles where workspace_id = ${scope} and deleted_at is null`;
    if (count >= MAX_CUSTOM_STYLES) throw httpError(409, `You can keep up to ${MAX_CUSTOM_STYLES} styles. Delete one first.`);
    if (BUILTIN_STYLES.some((s) => s.name.toLowerCase() === name.toLowerCase())) throw httpError(409, 'You already have a style with that name.');
    await sql`insert into studio.visual_styles (workspace_id, name, prompt) values (${scope}, ${name}, ${prompt})`.catch(nameTaken);
  }));

  app.put('/api/styles/default', respond(async (req) => {
    const parsed = defaultBody.safeParse(req.body ?? {});
    if (!parsed.success) throw httpError(400, 'Choose a style.');
    const { id } = await resolveVisualStyle(sql, parsed.data.styleId);
    await sql`insert into studio.visual_style_settings (workspace_id, default_style_id) values (${workspaceId()}, ${id})
      on conflict (workspace_id) do update set default_style_id = excluded.default_style_id, updated_at = now()`;
  }));

  app.patch('/api/styles/:styleId', respond(async (req) => {
    const id = customId(req);
    const { name, prompt } = parseStyle(req.body);
    if (BUILTIN_STYLES.some((s) => s.name.toLowerCase() === name.toLowerCase())) throw httpError(409, 'You already have a style with that name.');
    const rows = await sql`update studio.visual_styles set name = ${name}, prompt = ${prompt}, updated_at = now()
      where id = ${id} and workspace_id = ${workspaceId()} and deleted_at is null returning id`.catch(nameTaken);
    if (rows.length === 0) throw httpError(404, NOT_FOUND);
  }));

  app.delete('/api/styles/:styleId', respond(async (req) => {
    const id = customId(req);
    const rows = await sql`update studio.visual_styles set deleted_at = now(), updated_at = now()
      where id = ${id} and workspace_id = ${workspaceId()} and deleted_at is null returning id`;
    if (rows.length === 0) throw httpError(404, NOT_FOUND);
  }));
}
