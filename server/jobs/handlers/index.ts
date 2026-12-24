import type { Sql } from '../../db/pool';
import { jobConfig, type JobConfig } from '../config';
import type { JobHandlerRegistry } from '../types';
import { createRenderHandler } from './render';
import { createSceneClipHandler } from './sceneClip';
import { createTtsHandler } from './tts';
import { createVideoHandler } from './video';

export function createJobHandlers(deps: { sql: Sql; dataDir?: string; config?: JobConfig }): JobHandlerRegistry {
  const config = deps.config ?? jobConfig();
  const common = { sql: deps.sql, dataDir: deps.dataDir, config };
  return {
    render: createRenderHandler(common),
    tts: createTtsHandler(common),
    scene_clip: createSceneClipHandler(common),
    video: createVideoHandler(common),
  };
}
