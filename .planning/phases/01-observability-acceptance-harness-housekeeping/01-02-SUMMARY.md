---
phase: 01-observability-acceptance-harness-housekeeping
plan: 02
requirements: [OBS-01, OBS-02, OBS-04]
---
# Phase 1 Plan 02: MCP correlation and provider-call logging Summary

MCP (HTTP and stdio) now carries correlation IDs and logs tool lines; every provider seam logs one structured line per call via `server/providerLog.ts`.

## Tasks
1. MCP correlation, tool lines, stdio context (8a09e77): isError results always include correlationId; outer catch uses formatApiError (error.data.correlationId); stdio logs to stderr, one context per line (user mcp-stdio).
2. providerLog helper + 6 tests: trackProviderCall, logProviderCall, instrumentFetch (query-free), categorizeProviderFailure, httpStatusCategory.
3. Instrumented Gemini (text, models.list, model_check, TTS), OpenAI, ElevenLabs, Deepgram, Runway (start/status/download), publishers (summary + per-HTTP call); publish/all failed outcomes carry correlationId.

## Deviations
- Test expectation for inline error used the actual message of run_qa_gate ("No production run found for topic N."); normalizePathForLog turns "v3" into ":id", so the youtube operation reads `.../upload/youtube/:id/videos`.

## Gates
- npm test: 98 pass, 0 fail
- npm run lint (tsc --noEmit): 0 errors
- npx vite build: built
- stdio smoke: exactly one stdout JSON-RPC line (smoke ok)
- no console.* in server code

## Self-Check: PASSED
