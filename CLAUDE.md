<!-- GSD:project-start source:PROJECT.md -->
## Project

**MustangMation Studio**

A studio for producing short educational finance videos for Gen Z (ages 17–27) on TikTok, YouTube Shorts, Instagram Reels and Facebook Reels. It moves a topic through five stages: topic queue, researched script, storyboard with critic review, rendered 1080×1920 MP4 with measured file QA, and a publishing package with a telemetry feedback loop. Today it is a working prototype for a supervised, single-operator local pilot. This project takes it to an invited multi-editor beta, then to production publishing automation.

**Core Value:** An editor can take any topic from the queue to a policy-compliant, QA-passing master and a publication record, repeatably and without losing work. If everything else fails, the topic → verified MP4 → publish path must hold.

### Constraints

- **Domain rules (HANDOFF §5):** Cross-post 62.0–68.0 s (never 60.0), rapid 27.0–32.0 s; 1080×1920, 30 fps, H.264/AAC, ≥5 Mbps; safe zones x 90–990, y 270–1250, captions y 950–1250 ≤2 lines 5–7 words; silence ≤0.5 s; speech ≤0.33 s; proof <5 s; banned phrases; Brand Visual Bible palette; YouTube unlisted-first claim check.
- **Security invariants (HANDOFF §6):** no shell interpolation; all file I/O via `resolveConfinedPath`/`assertSafeTopicCode`/`assertSafeFilename`; secrets server-side only (never `VITE_*`); OAuth tokens encrypted at rest; constant-time MCP auth.
- **Compatibility:** New persistence must migrate existing `workspace.json` (including older workspaces) without loss; unknown keys tolerated on import.
- **Tooling:** npm only (Docker + docs); TypeScript strict; `npm run lint`, `npm test`, `npm run build`, `npm run test:render` must stay green; CI is the merge gate.
- **Cost:** Live provider tests spend real credits; no duplicate paid calls on retry.
- **Work folders:** create git worktrees inside `work_folder/` at the project root (ignored by git), never beside the project: `git worktree add work_folder/<name> -b <branch> origin/main`. Remove the worktree and its branch once merged.
<!-- GSD:project-end -->

<!-- GSD:stack-start source:STACK.md -->
## Technology Stack

Technology stack not yet documented. Will populate after codebase mapping or first phase.
<!-- GSD:stack-end -->

<!-- GSD:conventions-start source:CONVENTIONS.md -->
## Conventions

Conventions not yet established. Will populate as patterns emerge during development.
<!-- GSD:conventions-end -->

<!-- GSD:architecture-start source:ARCHITECTURE.md -->
## Architecture

Architecture not yet mapped. Follow existing patterns found in the codebase.
<!-- GSD:architecture-end -->

<!-- GSD:skills-start source:skills/ -->
## Project Skills

No project skills found. Add skills to any of: `.claude/skills/`, `.agents/skills/`, `.cursor/skills/`, or `.github/skills/` with a `SKILL.md` index file.
<!-- GSD:skills-end -->

<!-- GSD:workflow-start source:GSD defaults -->
## GSD Workflow Enforcement

Before using Edit, Write, or other file-changing tools, start work through a GSD command so planning artifacts and execution context stay in sync.

Use these entry points:
- `/gsd-quick` for small fixes, doc updates, and ad-hoc tasks
- `/gsd-debug` for investigation and bug fixing
- `/gsd-execute-phase` for planned phase work

Do not make direct repo edits outside a GSD workflow unless the user explicitly asks to bypass it.
<!-- GSD:workflow-end -->



<!-- GSD:profile-start -->
## Developer Profile

> Profile not yet configured. Run `/gsd-profile-user` to generate your developer profile.
> This section is managed by `generate-claude-profile` -- do not edit manually.
<!-- GSD:profile-end -->
