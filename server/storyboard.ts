import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { z } from 'zod';
import { validatePresenterImage } from './presenterImage';
import { geminiClient } from './providerClient';
import { markIdempotencySpent } from './idempotencySpend';
import { resolveArtifactFilePath } from './storage';

const request = z.object({
  topicCode: z.string().regex(/^[A-Za-z0-9_-]{1,48}$/),
  source: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('upload'),
      jpeg: z
        .string()
        .max(3000000)
        .regex(/^\/9j\/[A-Za-z0-9+/=]+$/),
    }),
    z.object({
      kind: z.literal('generate'),
      direction: z.string().min(1).max(6000),
      reference: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    }),
  ]),
});

export async function createPanel(
  body: unknown,
  options: {
    dataDir?: string;
    client?: () => { models: Pick<ReturnType<typeof geminiClient>['models'], 'generateContent'> };
  } = {},
) {
  const parsed = request.safeParse(body);
  if (!parsed.success)
    throw Object.assign(new Error('Check the panel direction or choose a smaller JPEG.'), {
      statusCode: 400,
      safeMessage: true,
    });
  const { topicCode, source } = parsed.data;
  const started = Date.now();
  const model = process.env.STORYBOARD_IMAGE_MODEL || 'gemini-nano-banana-3';
  let bytes: Buffer;
  if (source.kind === 'upload') {
    bytes = Buffer.from(source.jpeg, 'base64');
    const checked = await validatePresenterImage(bytes);
    if ('refused' in checked)
      throw Object.assign(new Error('Use an upright 9:16 JPEG for this panel.'), {
        statusCode: checked.status,
        safeMessage: true,
      });
  } else {
    const reference =
      source.reference &&
      (await readFile(resolveArtifactFilePath(topicCode, `panel-${source.reference}.jpg`, options.dataDir)));
    const client = (options.client ?? geminiClient)();
    // A transport failure after dispatch does not prove the provider did no work.
    markIdempotencySpent();
    const response = await client.models.generateContent({
      model,
      contents: [
        {
          text:
            'Create one original vertical keyframe in the specified medium. No letters, text, logos or borders. Match the reference style and recurring characters. Keep the main subject above the caption area. ' +
            source.direction,
        },
        ...(reference ? [{ inlineData: { mimeType: 'image/jpeg', data: reference.toString('base64') } }] : []),
      ],
      config: {
        responseModalities: ['IMAGE'],
        imageConfig: { aspectRatio: '9:16' },
        httpOptions: { retryOptions: { attempts: 1 } },
      },
    });
    const data = response.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.mimeType?.startsWith('image/'))
      ?.inlineData?.data;
    if (!data)
      throw Object.assign(new Error('No image returned. Review the direction before trying again.'), {
        statusCode: 422,
        safeMessage: true,
      });
    bytes = Buffer.from(data, 'base64');
  }
  // Decode and re-encode pixels only. Never serve the original upload or its metadata.
  const image = await loadImage(bytes);
  const canvas = createCanvas(1080, 1920);
  const scale = Math.max(canvas.width / image.width, canvas.height / image.height);
  const w = image.width * scale,
    h = image.height * scale;
  canvas.getContext('2d').drawImage(image, (1080 - w) / 2, (1920 - h) / 2, w, h);
  const jpeg = await canvas.encode('jpeg', 90);
  const id = createHash('sha256').update(jpeg).digest('hex');
  await writeFile(resolveArtifactFilePath(topicCode, `panel-${id}.jpg`, options.dataDir), jpeg);
  return { id, model: source.kind === 'upload' ? 'upload' : model, elapsedMs: Date.now() - started };
}
