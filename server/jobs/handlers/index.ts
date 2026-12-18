import type { Sql } from '../../db/pool';
import type { JobHandlerRegistry } from '../types';

// 04-15 registers the render, tts and scene clip handlers here.
export function createJobHandlers(_deps: { sql: Sql; dataDir?: string }): JobHandlerRegistry {
  return {};
}
