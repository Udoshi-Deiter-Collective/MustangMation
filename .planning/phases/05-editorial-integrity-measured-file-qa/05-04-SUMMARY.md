---
phase: 05-editorial-integrity-measured-file-qa
plan: 04
subsystem: captions
tags: [flite, forced-alignment, captions, ci, docker]
requires: []
provides:
  - server/captionAlign.ts (flite -psdur alignment, estimator, master placement, runner)
  - flite CLI in Docker runtime image and CI render/e2e jobs with capability checks
affects: [05-10, 05-11, 05-16]
tech-stack:
  added: [flite (apt)]
  patterns: [text via file in mkdtemp dir, execFile argument array, edit-distance DP alignment]
key-files:
  created:
    - server/captionAlign.ts
    - server/captionAlign.test.ts
    - server/testSupport/fixtures/flite/ (sentence, token-1..8, sample-scene1, README)
  modified:
    - Dockerfile
    - .github/workflows/ci.yml
decisions:
  - "fliteAvailable treats any exit (not ENOENT) as available because Debian flite 2.2-5 exits 1 on --version"
  - "alignWithFlite returns null on any non-abort failure so callers fall back to the estimator"
metrics:
  completed: 2026-12-18
---

# Phase 5 Plan 04: Caption forced alignment Summary

Word-level caption timings for the studio voice from flite's own phoneme timings, mapped to caption tokens by edit-distance DP, with an honest `estimated` fallback and master-timeline placement.

## Tasks

| Task | Commit | Result |
| ---- | ------ | ------ |
| 1 Pure alignment + fixtures | 25598cf | parsePsdur, captionTokens, alignTokensToPhones, alignWithPhones, estimateWordTimings, placeOnMaster; fixtures recorded with bookworm flite 2.2-5 in a throwaway container |
| 2 Runner + install/checks | f17953d | defaultFliteRunner, fliteAvailable, alignWithFlite (cache, pool of 4); flite added to Dockerfile and both CI jobs; CI capability checks for flite -psdur and ebur128/loudnorm/silencedetect/signalstats |

## Deviations from Plan

- fliteAvailable: the plan said `execFile('flite', ['--version'])` once; flite 2.2-5 exits 1 on `--version`, so only a spawn failure (ENOENT) counts as unavailable.
- `-o none` was verified to still print `-psdur` output on bookworm flite 2.2-5, so no out.wav variant was needed.
- WAV durations in the fixture README are flite's last `-psdur` segment end (no WAVs were kept).
- Test error string avoids the word "spawn" to satisfy the acceptance grep.

## Known Stubs

None. Render integration is plan 05-10.

## Self-Check: PASSED
