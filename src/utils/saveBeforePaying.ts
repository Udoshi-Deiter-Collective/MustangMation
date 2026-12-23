import type { SyncState } from './workspaceSync';

interface Syncing { flush(): Promise<void>; getState(): SyncState }

/**
 * Saves pending edits and throws unless the server has them. A flush resolves even when the save was postponed or
 * refused; paid video made then would show the old storyboard.
 */
export async function saveBeforePaying(sync: Syncing, topicId: number): Promise<void> {
  await sync.flush();
  const state = sync.getState();
  if (state.pendingCount > 0) throw new Error('Your latest edits are not saved yet, so nothing was generated or charged. Try again once they are saved.');
  if (state.drafts.some((d) => d.kind === 'run' && d.itemId === topicId)) {
    throw new Error('Some edits to this topic were not saved, so nothing was generated or charged. Re-apply or discard them under "Changes not saved" first.');
  }
}
