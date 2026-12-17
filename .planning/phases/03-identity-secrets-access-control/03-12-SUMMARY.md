---
phase: 03-identity-secrets-access-control
plan: 12
subsystem: auth
tags: [authorization, rbac, mcp, audit]
requires: [03-04, 03-05]
provides:
  - ROUTE_POLICY table + enforceRoutePolicy middleware (mounted in 03-15)
  - resolveMcpBearer / resolveStdioIdentity
  - identity-aware handleMcpJsonRpc with MCP_TOOL_ROLES and mcpToolDenial
key-files:
  created: [server/auth/routePolicy.ts, server/auth/routePolicy.test.ts, server/auth/mcpAuth.ts, server/auth/mcpAuth.test.ts]
  modified: [server/mcpServer.ts, server/mcpServer.test.ts, server/headlessRenderer.integration.ts, mcp-stdio.ts, server.ts]
requirements: [AUTH-05, AUTH-04, AUTH-06]
completed: 2026-12-17
---

# Phase 3 Plan 12: Route policy and MCP identity Summary

Single default-deny route policy table (D-12..D-14) plus per-call MCP identity/role checks over HTTP and stdio, with the shared MCP_API_TOKEN mapped to the Service identity during transition.

## Tasks
1. Route policy table and middleware: 945086e
2. mcpAuth.ts and identity/role/audit in mcpServer.ts: 86b11ce
3. /api/mcp handler and mcp-stdio.ts wiring: a3c9eea

## Decisions
- `enforceRoutePolicy` takes the `requireRole` factory as a parameter (no same-wave import of 03-07).
- Every MCP tool is editor-level; -32003 is reachable only through `mcpToolDenial` today.
- A failed `resolveStdioIdentity` at stdio boot exits 1; per-line failures answer tools/call with -32001 while initialize still works.

## Deviations from Plan
- [Rule 1 - test shape] The existing mcpServer test asserted the tool-call log `user` was `mcp-stdio`; attribution is now the acting identity, so it asserts `Service`.
- server.ts: also removed the now-unused `crypto` and `getCredential` imports (inside the /api/mcp-related scope); nothing else changed.
- `GET /api/settings/summary` is in the policy table per the plan though no such route exists yet.

## Verification
- `npm run lint`: pass
- `npm test`: 479 / 479 pass
- `npm run build`: pass
- `npm run test:render`: 5 / 5 pass
- Playwright e2e not run (expected red until 03-18).

## Known Stubs
None.

## Self-Check: PASSED
