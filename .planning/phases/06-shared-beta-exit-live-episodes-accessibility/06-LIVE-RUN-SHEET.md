# Phase 6 Live Run Sheet (EPIS-01, EPIS-02)

Operator checklist for the human-gated live work. Every step has an approver (Claude / user) and a Paid? marker. Spend is tracked in `06-SPEND-LEDGER.md` against the $10.00 cap (D-04).

## 0. Ground rules

- [ ] Claude drives the UI in the user's Chrome. The user makes every editorial decision (claims sign-off, storyboard, voiceover, master approvals) and confirms voiceover playback by ear (D-05).
- [ ] Claude announces every paid click as `PAID: <operation>, est. $<x>, ledger after: $<y>` and waits for "go".
- [ ] No Deepgram or ElevenLabs calls. Captions stay studio alignment (D-03).
- [ ] No platform publishing and **do not click "Mark published"** (Phase 7).
- [ ] Never run `npm run test:e2e` on kylo-ren while a scratch instance is in use (the e2e sweep drops `mustangmation_e2e_*` databases older than 6 h).
- [ ] Never touch the :3100 PID, `/etc/mustangmation`, or `data/production` except read-only `ffprobe` / `sha256sum`.
- [ ] Never print or copy a provider key.
- [ ] All database access is read-only: `PGOPTIONS='-c default_transaction_read_only=on' psql -h localhost -U claude_dev -d mustangmation -v ON_ERROR_STOP=1`

## 1. Preflight (free)

| # | Step | Approver | Paid? |
|---|------|----------|-------|
| 1.1 | [x] 07:51Z running total $0.00 (no paid rows). Read the ledger running total (must be under $10.00) | Claude | no |
| 1.2 | [x] 07:52Z. From kylo-ren the public URL can't connect (the router does not loop back to its own public IP), so I checked the same vhost locally: `curl --resolve www.mustangmation.com:443:127.0.0.1` gave 200, and :3100 gave `database: ok`. The user confirms the public site in their browser. `curl -s https://www.mustangmation.com/api/health` shows database ok | Claude | no |
| 1.3 | [x] 07:51Z active. `systemctl is-active mustangmation` prints `active` | Claude | no |
| 1.4 | [x] 07:51Z matches the expected routing: script/storyboard/publishing/voiceover gemini, captions studio, sceneClips runway. The text model is saved as `gemini-4-neon`; the TTS model is the default, and its exact value gets read from Admin in 1.5. Routing snapshot (read-only): `select value->'routing' from studio.admin_settings;` Expect script/storyboard/publishing = gemini, voiceover = gemini, captions = studio, sceneClips = runway | Claude | no |
| 1.5 | [ ] Admin -> connectivity check for Gemini (free probe) | Claude | no |
| 1.6 | [ ] Screenshot the Google AI Studio usage page; note current spend in the ledger | user | no |
| 1.7 | [ ] Copy per-unit prices for the text model and the TTS model from the pricing page into the ledger header, with the date | Claude | no |

## 2. EPIS-01 scratch import/export run (D-01 exception, D-06 "newly created topic")

Production is export-only in this section. Import happens only on scratch instances.

| # | Step | Approver | Paid? |
|---|------|----------|-------|
| 2.1 | [ ] `npm run build` | Claude | no |
| 2.2 | [ ] Production Export (read-only), saved to `~/Downloads` as export0 | Claude | no |
| 2.3 | [ ] User approves loading the key by file path | user | no |
| 2.4 | [ ] `npx tsx scripts/scratch-instance.ts start --label epis01 --mode production --routing gemini --key-env-file /home/smudoshi/Github/UDC/Mustangmation/.apikeys` ; note URL, admin email `scratch-epis01@example.test`, password file path | Claude | no |
| 2.5 | [ ] Sign in at the printed URL | Claude | no |
| 2.6 | [ ] Import export0; confirm "Replace workspace" (scratch only) | Claude | no |
| 2.7 | [ ] Add Topic with a new title chosen by the user | user | no |
| 2.8 | [ ] Stage 2: choose format, Generate research/script. PAID: grounded text generation | user "go" | PAID |
| 2.9 | [ ] Review cited research; add a source to any unsourced stat | user | no |
| 2.10 | [ ] Stage 3 Compile Storyboard. PAID: storyboard text generation | user "go" | PAID |
| 2.11 | [ ] Stage 3 critic review. PAID: critic text generation | user "go" | PAID |
| 2.12 | [ ] User approves storyboard | user | no |
| 2.13 | [ ] Stage 4 Gemini voiceover job, read the cost dialog first. PAID: TTS | user "go" | PAID |
| 2.14 | [ ] User plays the voiceover in the browser and confirms by ear | user | no |
| 2.15 | [ ] User approves voiceover | user | no |
| 2.16 | [ ] Word-timing editor: review and correct the estimated timings, Save timings | user | no |
| 2.17 | [ ] Click "Master MP4 (FFmpeg)" (local render, free) | Claude | no |
| 2.18 | [ ] File QA shows 11 checks passing | Claude | no |
| 2.19 | [ ] User approves master | user | no |
| 2.20 | [ ] Export the scratch workspace as export1 | Claude | no |
| 2.21 | [ ] `npx tsx scripts/db-import.ts --file <export0> --check` then `--file <export1> --check` (no DB writes). Topics in export1 = topics in export0 + 1 | Claude | no |
| 2.22 | [ ] `npx tsx scripts/scratch-instance.ts start --label epis01-rt --mode production` (no key) | Claude | no |
| 2.23 | [ ] On epis01-rt, Import export1; confirm the new topic and its Stage 2-5 content appear | Claude | no |
| 2.24 | [ ] Record evidence in section 6 | Claude | no |
| 2.25 | [ ] `npx tsx scripts/scratch-instance.ts stop --label epis01` and `... stop --label epis01-rt`; remove downloaded exports if the user wants | Claude | no |

## 3. D-06 topic picks with veto

Read-only candidate query (untouched seeded topics, original library):

```sql
select t.id, t.topic_code, t.pillar_id, t.value->>'title' as title, t.status, t.priority
from studio.topics t
left join studio.runs r on r.workspace_id = t.workspace_id and r.topic_id = t.id and r.deleted_at is null
where t.workspace_id = '00000000-0000-0000-0000-000000000000' and t.deleted_at is null and not t.archived
  and t.status = 'queued' and r.topic_id is null
order by t.pillar_id, t.priority desc;
```

- [ ] Claude proposes one rapid topic (27-32 s, single mechanic) and one cross-post topic (62-68 s, multi-step explanation) from DIFFERENT pillars, with a one-line rationale each.
- [ ] The user approves or vetoes before any spend. A veto picks the next candidate.

## 4. EPIS-02 production episodes (www.mustangmation.com)

Run once per episode: Episode A = rapid-30s, Episode B = crosspost-65s. Check ledger headroom before each PAID step.

| # | Step | Approver | Paid? |
|---|------|----------|-------|
| 4.1 | [ ] Open the approved topic on production; set format | user | no |
| 4.2 | [ ] Stage 2 Generate. PAID: grounded text generation | user "go" | PAID |
| 4.3 | [ ] Review citations; every stat cited or explicitly acknowledged | user | no |
| 4.4 | [ ] Stage 3 Compile Storyboard. PAID | user "go" | PAID |
| 4.5 | [ ] Critic review. PAID | user "go" | PAID |
| 4.6 | [ ] User approves storyboard | user | no |
| 4.7 | [ ] Stage 4 Gemini voiceover (cost dialog first). PAID: TTS | user "go" | PAID |
| 4.8 | [ ] User plays and confirms by ear; approves voiceover | user | no |
| 4.9 | [ ] Review and correct estimated caption timings; Save timings | user | no |
| 4.10 | [ ] "Master MP4 (FFmpeg)" (free); File QA passes | Claude | no |
| 4.11 | [ ] User approves master | user | no |
| 4.12 | [ ] Stage 5 "Generate publishing package". PAID | user "go" | PAID |
| 4.13 | [ ] "Review and sign off claims" with the link check; user signs off | user | no |
| 4.14 | [ ] STOP. Do not click "Mark published" | n/a | no |
| 4.15 | [ ] Run section 5 queries; paste into section 6 | Claude | no |

Pass criteria per episode: every stat cited or explicitly acknowledged; claims signed off at the current copy; caption timings reviewed and saved; master `qa_schema` = `measured-1` with `passedAllHardChecks` true and `durationSec` inside the format window (rapid 27.0-32.0 s, cross-post 62.0-68.0 s, never 60.0).

## 5. Server-side verification (read-only)

Run after each session. Prefix psql with `PGOPTIONS='-c default_transaction_read_only=on'`. For scratch instances, use the scratch database name printed by `scratch-instance.ts status --label <l>` instead of `mustangmation`.

Workspace id:

```sql
select u.email, w.workspace_id from studio.account_workspaces w join studio.users u on u.id = w.user_id;
```

Run state (set `-v ws=<workspace_id> -v id=<topic id>`):

```sql
select topic_id, format,
  jsonb_array_length(value->'stage2'->'researchStats') as stats,
  (select count(*) from jsonb_array_elements(value->'stage2'->'researchStats') s where jsonb_array_length(coalesce(s->'citations','[]'::jsonb)) > 0) as cited_stats,
  value->'stage4'->>'ttsProvider' as tts_provider, value->'stage4'->>'ttsFilename' as wav,
  value->'stage4'->'captionTimings' is not null as caption_timings_saved,
  value->'stage4'->'masterRender'->'report'->>'qaSchema' as qa_schema,
  value->'stage4'->'masterRender'->'report'->>'passedAllHardChecks' as qa_passed,
  value->'stage4'->'masterRender'->'report'->>'durationSec' as duration_sec
from studio.runs where workspace_id = :'ws' and topic_id = :id;
```

Approvals (expect storyboard, voiceover, claims, master by the user):

```sql
select stage, approved_by_label, source, approved_at from studio.approvals where workspace_id = :'ws' and topic_id = :id order by approved_at;
```

Jobs (expect no duplicate paid tts job for one take):

```sql
select kind, state, attempt, paid, provider, spent_at is not null as spent, error_code, created_at, finished_at from studio.jobs where workspace_id = :'ws' and topic_id = :id order by created_at;
```

Artifact versions (`-v code=<topic_code>`):

```sql
select kind, version, filename, status, provider, model, created_at from studio.artifact_versions where workspace_id = :'ws' and topic_code = :'code' order by id;
```

Audit (`-v start=<ISO start>`):

```sql
select occurred_at, actor_label, action, target_label, outcome from studio.audit_events where occurred_at > :'start' and action in ('approval.granted','claims.acknowledged','job.retried','job.new_take') order by id;
```

Files (read-only; original library WAV at `<DATA_DIR>/renders/topic_<code>/<ttsFilename>`, other accounts under `<DATA_DIR>/workspaces/<workspace_id>/renders/...`):

```bash
ffprobe -v error -show_entries format=duration:stream=codec_name,width,height,r_frame_rate -of json <wav or mp4>
sha256sum <wav>
```

Provider calls (scratch: run the same jq over `<os.tmpdir()>/mustangmation-scratch-<l>/server.log`):

```bash
sudo -A journalctl -u mustangmation -o cat --since '<start>' | jq -c 'select(.msg=="provider call") | {time, operation, model, category, attempt}'
```

Reconcile the call count against the ledger "Calls (log)" column.

## 6. Evidence (fill in)

### EPIS-01 evidence

| Item | Value |
|------|-------|
| Topic (new) | |
| Format | |
| Export0 / Export1 topic counts | |
| Round-trip on epis01-rt | |
| Duration / QA | |
| Approvals | |
| WAV path, duration, sha256 | |
| Provider-call counts | |
| Ledger rows | |

### Episode A evidence (rapid)

| Item | Value |
|------|-------|
| Topic / pillar | |
| Format | |
| Duration / QA | |
| Approvals | |
| WAV path, duration, sha256 | |
| Provider-call counts | |
| Ledger rows | |

### Episode B evidence (cross-post)

| Item | Value |
|------|-------|
| Topic / pillar | |
| Format | |
| Duration / QA | |
| Approvals | |
| WAV path, duration, sha256 | |
| Provider-call counts | |
| Ledger rows | |
