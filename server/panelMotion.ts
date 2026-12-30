import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ProductionRun } from '../src/types/pipeline';
import type { VideoContent } from '../src/utils/wholeVideo';
import { animationDirection } from '../src/utils/artDirection';
import { getWorkspaceDataDir, resolveArtifactFilePath } from './storage';
import { sha256Canonical } from './provenance/revisions';
import type { JobContext } from './jobs/types';
import { jobError } from './jobs/errors';
import type { VideoProviderClient } from './videoProviders/types';
import { downloadClipOutput } from './sceneClips';
import { probeClip } from './clipMedia';
import { panelProblem } from './panelAssets';
import { ProviderTaskFailed } from './providerTasks';

export const PANEL_MODEL = 'fal_muse_video_2';
export function motionPlan(run: ProductionRun, content: VideoContent) {
  const scenes = run.stage3?.scenes ?? [];
  if (!scenes.some((s) => s.panel || s.pictorial)) return null;
  return content.shots.map((shot) => {
    const scene = scenes.find((s) => s.sceneNumber === shot.sceneNumber);
    if (!scene) throw jobError(400, 'VALIDATION', 'A shot has no corresponding panel.');
    const duration = shot.toSec - shot.fromSec;
    const seconds = Math.min(30, Math.max(4, Math.ceil(duration)));
    const prompt = animationDirection(content.style + ' ' + content.characters, scene);
    const key = sha256Canonical({
      model: PANEL_MODEL,
      seconds,
      prompt,
      image: scene.panel?.id,
      ...(scene.motionVersion ? { version: scene.motionVersion } : {}),
    });
    return {
      key,
      seconds,
      prompt,
      image: scene.panel?.id,
      frames: Math.round(shot.toSec * 30) - Math.round(shot.fromSec * 30),
    };
  });
}
type Plan = NonNullable<ReturnType<typeof motionPlan>>;
export const billableSeconds = (plan: Plan) => plan.reduce((sum, p) => sum + p.seconds, 0);

// Recheck this bound before each submit so cache eviction can never raise the confirmed price.
export async function missingSeconds(code: string, plan: Plan, dataDir?: string) {
  let seconds = 0;
  for (const shot of plan) {
    try {
      await fs.access(resolveArtifactFilePath(code, 'motion-' + shot.key + '.mp4', dataDir));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      seconds += shot.seconds;
    }
  }
  return seconds;
}

export async function animatePanels(
  ctx: JobContext,
  run: ProductionRun,
  content: VideoContent,
  client: VideoProviderClient,
  dataDir?: string,
  /** Throws to stop a clip from being bought. Clips already bought are still collected. */
  beforePurchase: () => Promise<void> = async () => undefined,
) {
  const code = ctx.job.topicCode;
  const problem = await panelProblem(code, run.stage3!.scenes, dataDir);
  if (problem) throw jobError(400, 'VALIDATION', problem);
  const shots = motionPlan(run, content)!;
  if (shots.some((s) => !s.image || s.frames < 1 || s.frames > 900))
    throw jobError(400, 'VALIDATION', 'Each panel must last at least one frame and at most 30 seconds.');
  const dir = path.join(getWorkspaceDataDir(dataDir), 'panel-motion', code);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  let remaining = Number(ctx.job.params.purchaseSeconds ?? ctx.job.params.durationSec);
  const work = await fs.mkdtemp(path.join(dir, 'join-'));
  try {
    for (const [i, s] of shots.entries()) {
      await ctx.assertOwned();
      ctx.signal.throwIfAborted();
      const name = 'motion-' + s.key + '.mp4';
      const file = resolveArtifactFilePath(code, name, dataDir);
      const receipt = path.join(dir, s.key + '.task');
      if (!(await fs.stat(file).catch(() => null))) {
        const id = await fs.readFile(receipt, 'utf8').catch((e) => {
          if (e.code === 'ENOENT') return null;
          throw e;
        });
        if (id !== null && !/^[A-Za-z0-9-]{8,128}$/.test(id))
          throw jobError(
            409,
            'VALIDATION',
            'An earlier panel purchase is unconfirmed. Check the provider before replacing it.',
          );
        const child: JobContext = {
          ...ctx,
          job: { ...ctx.job, providerTaskId: id, firstAttemptAt: new Date() },
          setProviderTask: async (_provider, task) => {
            await fs.writeFile(receipt, task, { mode: 0o600 });
            await ctx.markSpent();
          },
        };
        let film;
        try {
          film = await client.make(child, async () => {
            await beforePurchase();
            if (!(remaining >= s.seconds))
              throw jobError(
                409,
                'VALIDATION',
                'A cached clip is missing. Review the updated price before continuing.',
              );
            remaining -= s.seconds;
            const image = await fs.readFile(resolveArtifactFilePath(code, 'panel-' + s.image + '.jpg', dataDir));
            await ctx.assertOwned();
            await ctx.setStep('submitted');
            await fs.writeFile(receipt, '?', { flag: 'wx', mode: 0o600 });
            return { model: PANEL_MODEL, prompt: s.prompt, seconds: s.seconds, content, image };
          });
        } catch (e) {
          if (e instanceof ProviderTaskFailed || (e as { category?: string }).category === 'rejected')
            await fs.unlink(receipt).catch(() => {});
          throw e;
        }
        if (!('url' in film)) throw new Error('No animated clip returned');
        await ctx.setStep('downloading');
        await downloadClipOutput(film.url, name, code, ctx.job.id, {
          signal: ctx.signal,
          dataDir,
          from: { provider: 'fal', label: 'fal.ai' },
        });
      }
      const media = await probeClip(file, ctx.signal);
      const ratio = s.frames / (30 * media.durationSec);
      await promisify(execFile)(
        'ffmpeg',
        [
          '-v',
          'error',
          '-threads',
          '2',
          '-i',
          file,
          '-an',
          '-vf',
          'scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1,setpts=' +
            ratio +
            '*(PTS-STARTPTS),fps=30,tpad=stop_mode=clone:stop_duration=1',
          '-frames:v',
          String(s.frames),
          '-c:v',
          'libx264',
          '-threads',
          '3',
          '-preset',
          'veryfast',
          '-crf',
          '16',
          '-pix_fmt',
          'yuv420p',
          i + '.mp4',
        ],
        { cwd: work, signal: ctx.signal, timeout: 120000 },
      );
      await ctx.setProgress(Math.round((95 * (i + 1)) / shots.length));
    }
    await fs.writeFile(path.join(work, 'list.txt'), shots.map((_, i) => 'file ' + i + '.mp4').join('\n'));
    const output = randomUUID() + '.mp4';
    await promisify(execFile)(
      'ffmpeg',
      ['-v', 'error', '-f', 'concat', '-safe', '1', '-i', 'list.txt', '-c', 'copy', output],
      { cwd: work, signal: ctx.signal, timeout: 60000 },
    );
    return { data: await fs.readFile(path.join(work, output)) };
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}
