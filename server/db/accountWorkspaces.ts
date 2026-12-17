import { stripView } from '../../src/utils/workspaceDiff';
import type { Principal } from '../auth/context';
import { getRequestContext, newCorrelationId, runWithContext } from '../requestContext';
import { createStarterWorkspace } from '../storage';
import { withWriterLock, type Sql } from './pool';
import { replaceWorkspaceData } from './replaceWorkspace';
import { LEGACY_WORKSPACE_ID } from './workspaceScope';

/** Provision the account's library exactly once, atomically with its registry record. */
export async function accountWorkspaceId(sql: Sql, user: { userId: string; displayName: string }): Promise<string> {
  const existing = await sql<{ workspace_id: string; initialized: boolean }[]>`
    select workspace_id, initialized from studio.account_workspaces where user_id = ${user.userId}`;
  if (existing[0]?.initialized) return existing[0].workspace_id;
  return sql.begin(async (tx) => {
    await withWriterLock(tx);
    const [record] = await tx<{ workspace_id: string; initialized: boolean }[]>`
      select workspace_id, initialized from studio.account_workspaces where user_id = ${user.userId}`;
    if (record?.initialized) return record.workspace_id;
    // Fresh installations have no user at migration time. Reserve the original library for their first administrator.
    const [firstAdmin] = await tx<{ id: string }[]>`select id from studio.users where role = 'admin' order by created_at, id limit 1`;
    const [legacyOwner] = await tx`select user_id from studio.account_workspaces where workspace_id = ${LEGACY_WORKSPACE_ID}`;
    const id = record?.workspace_id ?? (!legacyOwner && firstAdmin?.id === user.userId ? LEGACY_WORKSPACE_ID : user.userId);
    if (!record) await tx`insert into studio.account_workspaces (user_id, workspace_id) values (${user.userId}, ${id})`;
    if (id !== LEGACY_WORKSPACE_ID) {
      const context = getRequestContext() ?? { correlationId: newCorrelationId(), user: user.displayName };
      await runWithContext({ ...context, workspaceId: id }, () => replaceWorkspaceData(tx, stripView(createStarterWorkspace())));
    }
    await tx`update studio.account_workspaces set initialized = true where user_id = ${user.userId}`;
    return id;
  });
}

/** Scope all workspace repository and media operations to the authenticated account. */
export async function withAccountWorkspace<T>(sql: Sql, user: Extract<Principal, { kind: 'user' }>, fn: () => T): Promise<Awaited<T>> {
  const id = await accountWorkspaceId(sql, user);
  const context = getRequestContext() ?? { correlationId: newCorrelationId(), user: user.displayName };
  return await runWithContext({ ...context, workspaceId: id }, fn);
}
