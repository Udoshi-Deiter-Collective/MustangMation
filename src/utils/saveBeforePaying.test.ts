import assert from 'node:assert/strict';
import test from 'node:test';
import { saveBeforePaying } from './saveBeforePaying';
import type { SyncState } from './workspaceSync';

const syncWith = (over: Partial<SyncState>) => ({
  flush: async () => undefined,
  getState: (): SyncState => ({ status: 'ready', data: null, drafts: [], pendingCount: 0, lastError: null, lastSyncedAt: null, durable: true, alerts: [], ...over }),
});
const draft = (itemId: number) => ({ id: 'd', kind: 'run' as const, itemId, field: 'stage3.scenes', label: '', fieldLabel: '', reason: 'conflict' as const, createdAt: '' });

test('nothing is bought while edits to the topic are unsaved or refused', async () => {
  await saveBeforePaying(syncWith({}), 14);
  await saveBeforePaying(syncWith({ drafts: [draft(15)] }), 14);
  await assert.rejects(saveBeforePaying(syncWith({ status: 'offline', pendingCount: 1 }), 14), /not saved yet/);
  await assert.rejects(saveBeforePaying(syncWith({ drafts: [draft(14)] }), 14), /were not saved/);
});
