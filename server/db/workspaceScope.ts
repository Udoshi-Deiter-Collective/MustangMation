import { getRequestContext } from '../requestContext';

export const LEGACY_WORKSPACE_ID = '00000000-0000-0000-0000-000000000000';

export function workspaceId(): string {
  return getRequestContext()?.workspaceId ?? LEGACY_WORKSPACE_ID;
}
