import { bootstrapStorage } from '../db/firstStart';
import { createSeedWorkspace } from '../storage';
import type { Sql } from '../db/pool';

/** Only use with an isolated test database and directory. */
export function bootstrapFixture(sql: Sql, opts: { dataDir: string }) {
  return bootstrapStorage(sql, { ...opts, initialWorkspace: createSeedWorkspace });
}

import { withAccountWorkspace } from '../db/accountWorkspaces';
import { replaceWorkspaceData } from '../db/replaceWorkspace';
import { stripView } from '../../src/utils/workspaceDiff';
import { createStarterWorkspace } from '../storage';
import type { Principal } from '../auth/context';

/** Simulate a pre-upgrade account when an integration test needs the historical storyboard. */
export function withExistingStoryboard(sql:Sql, identity:Principal) {
  if (identity.kind !== 'user') throw new Error('A named account is required for the storyboard fixture.');
  const seed = createSeedWorkspace();
  const topic = seed.topics.find(item => item.id === 13)!;
  const pillar = seed.pillars.find(item => item.id === topic.pillarId)!;
  const run = seed.runs[topic.id];
  const data = stripView({
    ...createStarterWorkspace(), activeTopicId:topic.id,
    topics:[{...topic,priority:1}], pillars:[{...pillar,topicRange:'13'}],
    runs:{[topic.id]:{...run,stage5:{...run.stage5!,feedbackActions:[]}}},
  });
  return withAccountWorkspace(sql,identity,() => sql.begin(tx => replaceWorkspaceData(tx,data)));
}
