# AGENTS.md — IG Lead Engine

Instagram lead-tracking CRM for the Coach (fitness coach): a Google Sheet, Node pipelines on the office
PC, a Chrome reader extension, the Meta API, a WhatsApp service and a Cloudflare dashboard. **Start every session with
`_meta/handoff/README.md` and the newest month file.** When something is down: `_meta/broken.md`. Deploys: `node _tools/cli/deploy.js [--apply]`. Privacy: `_meta/privacy.md`. The full pre-trim version of this file (with old procedures) is
`_archive/claude-md/CLAUDE-2026-12-05-full.md`.

## Folder map (ICM layout, 2026-12-09)

Interpretable Context Methodology: numbered folders are the stages, underscore folders are workspace-level. This file
is L0 (`CLAUDE.md` only imports it); `CONTEXT.md` at the root is L1 routing; each stage's `CONTEXT.md` is its L2
contract (Inputs, Process, Outputs, Check). Read the stage's `CONTEXT.md` before working in it.

- `01_capture/` — `instagram/` (Chrome reader + service, Meta API, ingest, IGT snippet), `post-engagement/`.
- `02_match/` — `templates/` (match, seed, rules), `prospects/`, `calls/` (call bookings).
- `03_sheet/` — `sheets/` (apply, provision, probe, schema, exclusions), `apps-script/` (bound code, clasp).
- `04_whatsapp/` — `whatsapp/` (service, end-shift, brief, gate, ctl).
- `05_reports/` — `reports/` (weekly/monthly code), `output/` (Daily, Weekly, Monthly, Notes: what reaches people).
- `06_dashboard/` — Cloudflare Worker + React SPA.
- `_shared/lib/paths.js` — every location. `_tools/` — `cli/` (transcript, tracker-watch, lookup, outcome, link-audit),
  `launcher/` (`.bat`/`.ps1` installers), `migration/` (move maps, `check-old-paths.js`). `_meta/` — `handoff/`,
  `design/specs`, `design/plans`, `PRD.md`. `_archive/` — old material and batch files.
- `data/` — live runtime data shared by every stage (see `data/README.md`). `tests/` — `node --test`
  (`data/video/*.cjs` are untracked recording scripts that fail without a server on 5181; ignore them).

## Standing facts

- Client Instagram `coach_`. Sheet `IG LEAD Tracker`:
  https://docs.google.com/spreadsheets/d/YOUR_LIVE_SHEET_ID
- Apps Script (bound): https://script.google.com/u/0/home/projects/YOUR_APPS_SCRIPT_ID/edit
  — runs Europe/Dublin; triggers `recomputeAll` (4h), `checkRecomputeRequest` (5 min), `alertCheck` (15 min).
- Dashboard: worker `crm-leads` on workers.dev (address in `_meta/handoff/phase6-setup.md`).
- Browser tab ids are per session: call `tabs_context_mcp` first and find tabs by title/URL.
- **Time:** the machine clock is Asia/Manila UTC+8, no DST. Never trust `date`/`Get-Date` for a day boundary: compute
  Dublin time with `Intl.DateTimeFormat(..., {timeZone:'Europe/Dublin'})`. Instagram shows times in the viewing
  machine's zone; API timestamps are UTC.
- **Handles from the old Meta data export are display-name slugs, not usernames.** Verify any such handle live
  (`handle-verify` skill) before trusting it.

## Hard rules (always)

- **Secrets** live only in `D:/DevCache/secrets/` (Sheets SA key `crm-sheets-sa.json` / env `CRM_SA_KEY`, Meta token
  `meta-ig-token.txt`, reader token `reader-token.txt`) and Worker secrets. Never print, copy, log, commit or ask
  Edgar to paste them. Claude never writes, prints or commits phone numbers.
- **No Facebook route of any kind** for the Meta API (Instagram Login only).
- **Stop-and-ask (Edgar):** `provision.js --apply` on live, any repair after an apply exit 3, the first live batch of a
  new kind, merges, service restarts, extension reloads, `wrangler deploy`, gate approvals. Never restart the WhatsApp
  service after 06:30 Dublin on a day with no brief yet. **Standing OK (Edgar 2026-12-11):** Claude may run
  `restart-service.js reader` and `ctl.js reload-ext` without asking, at most once each per hour; the extension's own
  tab recovery (`POST /recover`) runs unattended. WhatsApp restarts stay stop-and-ask.
- **One session at a time:** `ListAgents` first; if a peer session on this project is busy, stay off IG/Sheet/git.
- No real client names, handles or message text in docs, tests or commits.
- Coach edits the Sheet by hand. Never assume only we changed it; run `node _tools/cli/tracker-watch.js diff --log`
  at session start and `snapshot` at the end (`tracker-diff` skill).
- Git remote `origin` = private GitHub `edgarjoshua22/crm-lead-engine` (2026-12-09); commit before and after live writes, push after. `data/transcripts/` and the ledger are tracked on purpose.

## Writing to the Sheet (Phase 2)

```bash
node 03_sheet/sheets/apply.js <batch.json> [--sheet test|live] [--apply] [--force]
node 03_sheet/sheets/provision.js [--sheet test|live] [--apply]
node 03_sheet/sheets/probe.js [--sheet test|live]
```

- Defaults are safe: test sheet, dry-run. A live write needs `--sheet live --apply`. **Routine gate:** a clean
  `--sheet live` dry-run, then `--apply`. The test sheet is a frozen copy (code changes and `CRM_IT=1` tests only).
- Batch JSON `{batch_id, ops:[...]}` in `_archive/batches/batch-YYYYMMDD-HHMMSS.json` (Dublin time). Op shapes:
  `03_sheet/sheets/batch-schema.js`; allowed values: `03_sheet/sheets/schema.js` (`ALLOWED`; the API does not enforce
  sheet validation). Typed columns take JSON types (`dnc` boolean, `warmth_1_5` number, dates `"yyyy-MM-dd[ HH:mm]"`).
- Exit codes: 0 ok; 2 validation / not provisioned / already applied (nothing written); 3 conflict or failed verify
  (`<batch>.remainder.json` written). After an exit 3 never re-run the batch: check by hand, then stop-and-ask. For a
  `match.js` batch, re-run `match.js` instead of applying a remainder.
- Replay guard refuses a `batch_id` already logged `apply ok` (exit 2) unless `--force`.
- After a write: SystemLog `apply ok`, Config `recompute_requested` TRUE; wait for a newer `recompute ok` row before
  reading computed data. Never write `COMPUTED_COLS` (`why_now`, `suggested_angle`, `lead_state`, …); `notes` is
  prepend-only; `she_follows_now` is guarded (TRUE drops a lead from everything).
- A `note`/`update` on a handle inserted in the same batch fails; same for handles moved by a `rename`/`exclude_fix`
  in that batch: use a second batch. Load `sheet-pusher` and `sheet-schema` before any write.
- Apps Script code changes: edit `03_sheet/apps-script/*.js` (the editor's `.gs`) and `cd 03_sheet/apps-script && clasp push`.
  `.claspignore` must keep `!*.js` (push replaces the whole project). Neither direction merges: commit first, pull
  if anyone used the editor. If `clasp push` is denied, give Edgar the command. Old browser/Monaco fallback:
  `apps-script-push` skill.

## Templates and matching (Phase 4)

```bash
node 02_match/templates/match.js day <date> [<date> ...] [--sheet live] [--source nightly|end_shift] [--partial yes|no]
node 02_match/templates/match.js backfill --days <n> | review list | confirm|reject <send_id> --by <name> | report <date>
node 02_match/templates/seed.js candidates [--days 30] [--force] | build-batch <candidates.json> --by <name>
```

- Outbounds count **people**: one Sends row per lead per template. Counted = `match full`, or `partial` with
  `reviewed_by`. Welcome DMs / Killshots = template matches; Call Bookings = tickets whose `call_booked_at` is that
  Dublin day. Blocked sends never count. Excluded people still count; any list that could reach Coach goes through
  `03_sheet/sheets/exclusions.js` (fail-closed).
- `apply.js` refuses duplicate (handle, template) Sends rows and stale batches (`expect_sends`). Recovery for a refused,
  stale or exit-3 day/backfill/review batch: re-run the same `match.js` command.
- **Routine automatic writes** (`match`, `call_booked`, `outbox`, `review`, `posts` via `04_whatsapp/whatsapp/gate.js`,
  each after its first approved live batch): never apply on exit 3, >15 call bookings or >400 Sends in a Dublin day,
  or >50 stage changes in a batch. Gate approvals are per sheet (`data/whatsapp/gate-approved.<sheet>.json`).
- Git-ignored: `data/matching/review.json`, `data/templates/candidates.*`.

## WhatsApp service, /end-shift, 07:00 brief (Phase 5)

Runbook: `_meta/handoff/phase5-runbook.md`.

```bash
node 04_whatsapp/whatsapp/ctl.js status | pause | resume | send-test [--sheet live]
node 04_whatsapp/whatsapp/end-shift.js [--sheet live] [--apply] [--date yyyy-MM-dd]
node 04_whatsapp/whatsapp/gate.js approve <kind> --sheet live        # only after Edgar's OK
```

- Task Scheduler `CRM WhatsApp Service` (profile `D:/DevCache/wa-profile`, log `data/whatsapp/service.log`) sends only
  Outbox rows with `status=approved`; `wa_paused=TRUE` stops it; caps 6/day to Coach, 30/day to Edgar.
  Exactly-once: `sending` written before typing; a leftover `sending` becomes `check` and is never resent.
  WhatsApp Web must stay in English (selectors in `wa-web.js`).
- Brief built 06:30 Dublin (`pending`), sent ≥07:00 once approved. Any service start after 06:30 on a day with no
  brief builds it at once. Retry: Config `retry_brief_requested=TRUE`.
- Automatic end-shift (Config `auto_end_shift`): runs 60 min after each `shift_ends` time; the Outbounds row still
  waits for Edgar's approval. By hand: shift day = previous Dublin day before 04:00; dry-run, show Edgar, `--apply`.
- Bare commands default to the **test** sheet.

## Dashboard (Phases 6–9; restyled 2026-12-05)

```bash
cd 06_dashboard && npm test && npx tsc --noEmit && npm run build && npx wrangler deploy --dry-run --outdir .wrangler/dryrun
```

- Local demo for checking a change before deploy: `cd 06_dashboard && npm run demo` (build + made-up data on port
  5182, phone via the PC's LAN address); `npm run demo:posts` refreshes the real posts/templates (read-only, git-ignored).
- `wrangler deploy` only with Edgar's OK; note the live version first (`wrangler deployments list`) for
  `wrangler rollback <id>`. Secrets are put by Edgar with `wrangler secret put`; never read them.
- Shared pure modules bundled in the Worker: `03_sheet/sheets/exclusions.js`, `04_whatsapp/whatsapp/today-lists.js`,
  `02_match/templates/rules.js` (no fs, no network).
- Access via the `Users` tab: `owner` = Coach (Today, Leads, Templates, lead card), `admin` = Edgar (plus Outbox,
  Health, Match Review, Weekly). The greeting uses the signed-in user's `display_name`.
- The PC publishes tabs `LeadState`, `Following`, `TodayList`, `Prospects`, `PostStats`, `MatchReview`
  (`03_sheet/sheets/lead-state.js` after each ingest). Free-plan CPU: the Worker never reads all of Tickets.
- Worker writes: Tickets `stage`/`outcome`/`call_attended`/`notes` (re-read first, 409 on change), `Actions`, Outbox
  status/approval, Config `retry_brief_requested`/`wa_paused`/`recompute_requested`, SystemLog. Never Sends.
- Look (spec `_meta/design/specs/2026-12-05-dashboard-restyle-design.md`): Today card stack (Today, Welcome DMs and
  Killshots last 30 days, Calls booked 6 months), trend marks vs last week, Archivo display font bundled.

## Weekly Loom script (Phase 7)

`/weekly` (skill `weekly`): `node 05_reports/reports/weekly-facts.js --sheet live` then
`weekly-publish.js batch|notify <script.md> --week-end <thu>`. Counts are people from `DailyCounts` (missing day = "not
counted", never 0). `data/weekly/` is git-ignored.

## Meta API reader (Phase 8, live since 2026-12-04, `api_reader=live`)

```bash
node 01_capture/instagram/reader/ctl.js status
node 01_capture/instagram/api/posts.js [--sheet live] [--apply]
```

- Host `graph.facebook.com` v27.0 with the Instagram-login token. Every error goes through `scrub()`; paging is
  rebuilt from `cursors.after`, never `paging.next` (it holds the token).
- Pace (Edgar 2026-12-07: Meta's own rules only): one call at a time, 2 s apart, DM poll every minute, no hourly cap;
  Meta's usage meter ≥90 % pauses 10 min. Breaker: 429, other 4xx or non-JSON stops it for the Dublin day; token errors
  (190/10/200) pause 1 h. **Never reset a trip or retry around it.**
- Post numbers daily from 06:00 Dublin → batch op `posts` via gate kind `posts` (approved on live 2026-12-05); a post the 10-min listing
  sees that the last run did not write gets its run at once (at most hourly, 2026-12-10). Posts col S `video` →
  Worker `/api/postvideo` streams it (Instagram's CDN refuses other sites); no video link = "Watch on Instagram".
- Content (2026-12-10/11): a post may have several Killshots; PostStats `engaged` / `qualified` = the post's Leads
  generated (ever listed as Post Engagers, ledger `postLeads` in `data/reader/lead-state.live.json`) / Available leads.
- API captures have no `thread_fbid`, so ingest never sets/clears `thread_url` from them.

## New followers and Post Engagers (Phase 9, live 2026-12-05)

- Dashboard Today lists **New followers** (Welcome DM) and **Post Engagers** (Killshot, greyed until 3 days after her
  Welcome). Everyone passes `exclusions.js` and never had a Killshot. The VA judges fit; swipe = Exclude forever.
- Commenters from the Meta API; likers from the Chrome reader (`01_capture/instagram/reader/engage.js`); new followers from
  the Notifications side pane, "Follows" tab (heart in the left bar; no page load). New = "Follow Back" rows whose age
  ("12h", "6d", "Nov 29") is within 7 days; "Following" = she follows back = never new (Edgar 2026-12-06).
- Dashboard Instagram links open the Instagram app on phones (`06_dashboard/src/web/iglink.ts`).
- **Meta API DM check** (Edgar 2026-12-06, `01_capture/instagram/api/dm-check.js`, `data/reader/dm-check.json`): New
  followers / Post Engagers are listed at once; the API lists her inbox newest first, back to January 2024 (30 calls a
  run until done), and reads the chat of each listed person who has one, newest first, as soon as the listing covers
  their follow / like date; a later-found older chat is read too. Anyone she ever messaged with no Welcome on record then drops
  off (Prospects `sent` rows: dropped by a message today, counted at once on the Today card; page refreshes every 30 s); a Welcome 3+ days ago still makes a Killshot. The VA swipes away any miss.
  A list open with no capture retries once, then `job=reader warn engage jam <kind>` for the day (usually Instagram
  changed the page).

## Instagram limits (mandatory)

The 2026-10 lockout came from ~1,000 unpaced REST calls. The web inbox no longer uses `/api/v1/direct_v2/`. **Never call
it, never replay graphql, never spoof app-id/user-agent/headers.**

- Shared daily budget `igt2_ceiling` (280 → 380 → 480 after clean weeks), per Dublin day, 15 profile checks. The reader
  takes 200 (120 inbox + 80 followers/likers); **Claude keeps an 80-action reserve** (check `IGT.stats().budgetLeft`).
- Claude's own IG work: paste `01_capture/instagram/ig-throttle-snippet.js` (IGT v2) after every full page load;
  `IGT.open(<thread id>)` for threads (passive GraphQL capture), `IGT.pace(label)` before scrolls/clicks,
  `IGT.profile(username)`. `IGT.get` allows only media comments/likers. One IG tab, 1–2 opens per `javascript_exec`
  (45 s timeout; stash results in `window`/localStorage).
- **Breakers:** any 429/4xx/non-JSON (API) or a challenge/login redirect, "Try again later" alert or two empty panes
  (DOM) stops everything for the Dublin day. Never reset, never probe, never retry; write it in the handoff and tell
  Edgar.
- Restart a service with `node _tools/cli/restart-service.js reader|whatsapp` (a plain task start leaves the old
  node process running); check the process start time after any restart Edgar reports.
- **Pause the reader before driving the IG tab:** check `Get-ScheduledTask 'CRM Reader Service'` or `ctl.js status`
  `last contact`; `ctl.js pause [minutes]`, then `ctl.js resume` (also when aborting).
- Big crawls are split across days. Agents (`ig-thread-reader`, `priority-curator`, `post-engagement-scan`) share the
  same budget.

### The trickle reader (Phase 3)

MV3 extension `01_capture/instagram/reader-extension/` + service `01_capture/instagram/reader/service.js`
(127.0.0.1:47321, Task Scheduler `CRM Reader Service`, needs header `x-reader-token`). Does only what a person does
(reload inbox, one scroll, in-SPA open), active Dublin 06:30–07:00 and 08:00–23:30; works with Chrome minimized or
covered (Edgar 2026-12-06; PC on, Chrome open, one IG tab). Dashboard Health has an On / Auto / Off switch (Config `reader_mode`,
read once a minute): On also reads outside those hours, Off pauses; budget, caps and breakers bind in every mode. With `api_reader=live` it leaves the inbox to the Meta API and only
reads followers/likers, plus one inbox reload (≥15 min apart) when the API brings new messages from a ticket with no
`thread_url`, so ingest can set the verified link (Edgar 2026-12-06).
Exclusions fail-closed. Captures go to `data/captures/<date>/`; `node 01_capture/instagram/ingest.js [--sheet live]` (also
every 10 min) turns them into transcripts, flags gaps and sets verified `thread_url`s (conflicts listed in
`data/reader/link-review.json` + SystemLog `job=link`). Group threads are skipped.

## Transcripts, ledger, lookups

- `data/transcripts/<handle>/` (`meta.json` + `transcript.md`): `node _tools/cli/transcript-tool.js check|save|list`.
  `save` only appends. **Outbound `sender` must be exactly `"Coach"`**; inbound `"lead"`.
- Every classification decision → `data/ledger/live_sweep_ledger.jsonl`.
- `node _tools/cli/lookup-thread.js "<Display Name>" "<handle>"` checks follows/ticket matches against the Tickets
  CSV at `D:\Downloads\IG LEAD Tracker - Tickets.csv`; standing permission to re-download it any time.

## Lists that reach Coach

- **Shortlists get a live sweep** before they go out (profiles, comments incl. whether she already replied, who sent the
  last DM, bio fit): `post-engagement-scan` Step 8a.
- **Needs attention** items are live-read and every handle verified before acting (procedure in `daily-scan`);
  "no reply" splits into dead / sheet fix / needs a message.
- **Outcomes** come only from Coach (`outcome-capture` skill); a call-stage ticket needs a `next_action_due`.
- **Priority:** the `PriorityList` tab (op `priority_list`). Her stop numbers renumber on every removal: resolve to a
  handle and confirm which numbering she means.
- Tone for Coach: she is the CEO — suggest, never order; real first names, no internal machinery.

## Reports

- `/daily-scan` (skill `daily-scan`, recipients and template there) drafts the nightly email. **Draft only; never send,
  never offer to.** After each brief it applies Priority changes and live-sweeps Needs Attention.
- `/monthly-brief`: WhatsApp-format text `05_reports/output/Monthly/Stats/monthly_report_<YYYY-MM>_whatsapp.txt`, spec
  `05_reports/output/Monthly/TEMPLATE_monthly_whatsapp.md`; follower growth from Meta Business Suite "Last month".
- Technical detail goes in the newest `_meta/handoff/` month file, never in reports.
- `Start Here.bat` menu: 1 daily brief, 2 monthly brief, 3 new task.

## Agents and preferences

- Agent team in `.claude/agents/` (`ig-team` skill): `sheet-pusher` is the only one that writes the Sheet;
  `tracker-auditor` verifies and never fixes; `brief-writer` drafts and never sends. Load the reference skills
  (`sheet-schema`, `handle-verify`, `tracker-diff`, `priority-curate`) instead of working from memory.
- Subagents cost real money (one hit the monthly limit): spawn only for the job they own; continue one with
  `SendMessage`, never a new `Agent` call.
- Edgar: call out each new ticket by handle in the same message as the push; new tickets go at the top of Tickets;
  accuracy over speed.

## graphify

The knowledge graph is in `graphify-out/` (git-ignored). Before the first grep or source read for a codebase question,
run `graphify query "<question>"` (also `graphify path "<A>" "<B>"`, `graphify explain "<concept>"`,
`graphify section "<heading>"`), and put this rule in every subagent prompt that explores code. Read raw files only
for lines already located. Use `graphify-out/GRAPH_REPORT.md` only for broad architecture review. After code changes:
`graphify update .`.
