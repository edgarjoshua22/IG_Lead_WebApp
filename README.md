# IG Lead Engine

![IG Lead Engine demo](docs/demo/ig-lead-engine-demo.gif)

[Watch the 22-second demo (MP4)](brag-output/brag-v1.1.mp4) · every person, handle and number in the demo is made up

Instagram lead ticketing, priority scoring, and reply-driver analysis for a
one-coach outbound operation. Google Sheets + Apps Script. No paid tools.

Built to the plan at `C:\Users\EDGAR\.claude\plans\mellow-stargazing-boot.md`.

## Folder map

ICM layout (Interpretable Context Methodology): `AGENTS.md` is the entry file, `CONTEXT.md` routes to a stage, and each
stage folder has its own `CONTEXT.md` contract.

- `01_capture/` — `instagram/` (reader, Meta API, ingest, throttle snippet), `post-engagement/`.
- `02_match/` — `templates/`, `prospects/`, `calls/`.
- `03_sheet/` — `sheets/` (the Sheets API write path), `apps-script/` (bound Sheet code, clasp; real code changes only). `scratch_batch*.gs` are in `_archive/batches/`, never pushed.
- `04_whatsapp/` — `whatsapp/` (service, end-shift, brief).
- `05_reports/` — `reports/` (weekly/monthly aggregates) and `output/` (see below).
- `06_dashboard/` — Cloudflare Worker + React SPA.
- `_shared/lib/paths.js` (every location is read from here); `_tools/cli/` (transcript, tracker-watch, outcome, lookup, refresh).
- `data/` — live runtime data: `transcripts/`, `ledger/`, `convos/`, `hotlist/`, `post-engagement/`, `snapshots/`, `exclusions/`. See `data/README.md`.
- `05_reports/output/` — `Daily/`, `Weekly/`, `Monthly/`, `Hotlist/`, `Post Engagement/`, `Notes/`.
- `_meta/` — `PRD.md`, `client-proposal.md`, `design/` (specs, plans), `handoff/` (one file per month; start at `_meta/handoff/README.md`).
- `Start Here.bat` (root) — the launcher menu; `_tools/launcher/run-daily-scan.bat` is a shim that calls it; icon in `_tools/launcher/assets/ig-fitness.ico`.
- `_archive/` — old snapshots, scratch batches, the pre-migration backfill material.
- `.claude/` — skills, agents, commands.
- `_tools/migration/`, `tests/` — migration tooling (including `node _tools/migration/check-old-paths.js`) and tests (`node --test`).

---

## Install (about 5 minutes)

1. Create a **new blank Google Sheet**. Name it `IG Lead Engine`.
2. **Extensions ▸ Apps Script**.
3. Delete the stub `Code.gs`.
4. Create one script file per file in `03_sheet/apps-script/` and paste the contents in.
   The names matter only for your own sanity — Apps Script shares one global scope.
   - `00_Setup.gs`
   - `01_Capture.gs`
   - `02_Scoring.gs`
   - `03_Brief.gs`
   - `04_Reports.gs`
   - `05_Menu.gs`
   - `06_SelfTest.gs`
5. **Save**, then run `setupSystem` once. Approve the permissions prompt
   (it needs Sheets access to build tabs, and Gmail to send the daily brief).
6. Reload the spreadsheet. An **IG Lead Engine** menu appears in the toolbar.
7. **Run the self test now, before any real data**:
   `IG Lead Engine ▸ Run self test`. It seeds data, asserts the scoring and
   display rules, and deletes everything it created. All checks should pass.
8. On the `Config` tab, set `brief_email` to your address.

### Tests

Two layers:

- **`tests/logic-test.js`** — runs on Node, no spreadsheet needed. Extracts the pure
  functions straight from the `.gs` files and checks handle parsing, the lead-state
  matrix, the scoring maths, warmth banding, and the small-sample guard.
  Run with `node tests/logic-test.js`. 61 checks, all passing.
- **`IG Lead Engine ▸ Run self test`** — in-sheet, covers what needs a real
  spreadsheet: fan-out, dedupe, exclusion filtering, cooldown suppression,
  the booking-leak ordering in the brief, and reply-driver ranking.

### Writing to the sheet (Phase 2, 2026-11-27)

Routine sheet writes go through a Node batch CLI over the Google Sheets API, not Apps Script. No clasp
push, no `liveSweepBatchN_` function, no Run click.

```bash
node 03_sheet/sheets/apply.js <batch.json> [--sheet test|live] [--apply] [--force]
node 03_sheet/sheets/provision.js [--sheet test|live] [--apply]   # idempotent: tabs, Tickets AN1:AS1 headers, Config keys, PriorityList seed
node 03_sheet/sheets/probe.js [--sheet test|live]                 # read-only: tab/gid list + validation lists -> data/tmp/probe-<sheet>.json
```

- **Defaults are safe.** Every CLI defaults to the **test** sheet and a dry-run. A live write needs both
  `--sheet live` and `--apply`.
- **Who may write live.** Routine sheet-pusher batches are authorised after a clean `--sheet live` dry-run. `provision.js --apply` on live, and any repair after an exit 3, stay stop-and-ask (ask Edgar).
- **The routine gate** is `node 03_sheet/sheets/apply.js <batch> --sheet live` (a read-only dry-run), then
  `--sheet live --apply`. The test sheet is a frozen copy: use it only for code changes and integration
  tests, never as a gate for a real batch (its handles are out of date, so it reports false
  UnknownHandle and Conflict errors).
- **Batch JSON** is `{batch_id, ops:[...]}`, saved in `_archive/batches/batch-YYYYMMDD-HHMMSS.json` (Dublin
  time, with seconds; one file and one `batch_id` per apply). Ops: `update` (optional `expect`), `note`,
  `insert`, `rename` (`from`, `to`, optional `expect`), `exclude`, `exclude_fix` (`from`, `to`),
  `priority_list`, `daily_counts`, `sends`. Exact shapes: `03_sheet/sheets/batch-schema.js`. Allowed
  values: `03_sheet/sheets/schema.js` (`ALLOWED`, probed from the live rules - the Sheets API does **not**
  enforce sheet validation, so this is the only guard). Typed columns take JSON types: `dnc` and
  `zoom_link_sent` a boolean (`true`, never `"TRUE"`), `warmth_1_5` a number from 0 to 5, the date
  columns `"yyyy-MM-dd"` or `"yyyy-MM-dd HH:mm[:ss]"` (Dublin). `null` clears a typed cell.
- **Exit codes:** 0 OK; 2 validation error, not provisioned, or `batch_id` already applied (nothing
  written); 3 conflict, failure or verify mismatch (every op is reported as landed / failed verification /
  partial-or-unknown / not landed, and `<batch>.remainder.json` is written next to the batch holding only
  the not-landed ops). After an exit 3, never re-run the batch: check the partial/unknown ops by hand,
  then dry-run and apply the remainder (stop-and-ask, see above).
- **Replay guard:** `--apply` refuses a `batch_id` that already has a SystemLog `apply ok` row (exit 2)
  unless `--force` is given. The remainder file keeps the original `batch_id`, so once it lands the
  original batch can no longer be replayed either.
- **After a successful write** a SystemLog `apply ok` row is added (the CLI prints its timestamp) and
  Config `recompute_requested` is set TRUE. A 5-minute Apps Script trigger (`checkRecomputeRequest`) then
  runs `recomputeAll` and logs a SystemLog `recompute` row: `ok` (with its run time), `warn` (skipped or
  re-requested; it retries itself) or `error` (the flag is set TRUE again and the next tick retries).
  **After an apply, wait for a SystemLog `recompute ok` row newer than your apply row before reading
  post-recompute data** (procedure: `sheet-pusher`, "Waiting for the recompute"). A clasp push is needed
  only for real Apps Script code changes.
- **Key:** the service-account key lives outside the repo at `D:/DevCache/secrets/crm-sheets-sa.json`
  (override with env `CRM_SA_KEY`). Never print, copy or commit it.
- **Test sheet:** the copy's id comes from env `CRM_TEST_SHEET_ID` (in `.claude/settings.local.json`, git-ignored).
- **Tests:** plain `node --test` never touches the network. Integration tests run only with `CRM_IT=1` (and
  `CRM_TEST_SHEET_ID` set).
- **Never written:** the computed columns (`why_now`, `suggested_angle`, `lead_state`, the rest of
  `COMPUTED_COLS`). `she_follows_now` is guarded and `notes` is prepend-only.
- **Known limit:** a `note` or `update` on a handle inserted in the same batch fails with UnknownHandle.
  Put the fields in the insert's `ticket`, or use a second batch. Likewise, no other op in a batch may touch
  a handle that a `rename` or `exclude_fix` in it moves: do that in a second batch once the rename lands.

The old `liveSweepBatchN_` / clasp route is kept only as a first-live-cycle fallback (see the
`apps-script-push` skill). Load `sheet-pusher` and `sheet-schema` before any write.

### Template matching (Phase 4)

Outbound DMs are matched against the `Templates` tab so "No. of Outbounds" counts people, not messages.

```bash
node 02_match/templates/match.js day <yyyy-MM-dd> [<yyyy-MM-dd> ...] [--sheet test|live] [--source nightly|end_shift]   # nightly: day <yesterday> <today>
node 02_match/templates/match.js backfill --days <n> [--sheet test|live]
node 02_match/templates/match.js review list | confirm <send_id> --by <name> | reject <send_id> --by <name>
node 02_match/templates/match.js report <yyyy-MM-dd> [--sheet test|live]   # run after the day batch is applied
node 02_match/templates/seed.js candidates [--days 30] [--force]           # draft templates from past sends
node 02_match/templates/seed.js build-batch <candidates.json> --by <name>  # a templates batch for apply.js
```

Each writes a batch under `_archive/batches/` that lands through `apply.js` (dry-run first); nothing here writes
to the sheet directly. Default is the test sheet. `apply.js` refuses a second Sends row for the same person and
template, and a day, backfill or review batch planned against a Sends tab that has changed since (`expect_sends`).
The recovery for such a refusal, or an exit 3, is to re-run the same `match.js` command, not to apply the
remainder. Apply the first `backfill` before any nightly `day` batch. See CLAUDE.md, "Templates and matching".

---

## Instagram reader (Phase 3, live and installed 2026-11-28)

A paced background reader keeps the transcript store fresh so the nightly scan opens only targeted threads.

- **Extension** `01_capture/instagram/reader-extension/` (private MV3, load unpacked in the Chrome profile logged
  in to Instagram; install guide in its README). It reloads the inbox, scrolls the list one step and opens
  threads in-page, one action at a time, 30-60 s apart, Dublin 06:30-07:00 and 08:00-23:30. It never types or sends.
- **Service** `01_capture/instagram/reader/service.js` on 127.0.0.1:47321 (token file outside the repo), run by
  the Task Scheduler task `CRM Reader Service` (`_tools/launcher/install-reader.ps1` / `uninstall-reader.ps1`).
  It plans the work queue (exclusions fail closed), stores captures under `data/captures/` and runs
  `01_capture/instagram/ingest.js` every 10 minutes.
- **ctl** `node 01_capture/instagram/reader/ctl.js status | pause | resume | ceiling`. Pause it before Claude
  drives the Instagram tab and resume after.
- **Shared budget.** The reader and the pasted IGT snippet share one lock and one counter. The daily ceiling
  is `igt2_ceiling` (200, then 300, then 400 after each clean Dublin week; 120 if unset). A breaker trip stops
  the day, steps the ceiling down and raises a SystemLog error.
- **Verified links.** `thread_url` and `link_verified_at` are set only when a capture proves the username
  matches the ticket. Conflicts go to `data/reader/link-review.json`. One-off audit:
  `node _tools/cli/link-audit.js [--sheet test|live]`.
- Not running yet: the extension live check and the scheduled-task install are still to do.

---

## Daily loop (~30 min)

**Morning — capture**

1. Log her posts from the last 24h into `Content` (two dropdowns, 30 seconds).
2. Open her story insights. Copy the story likers.
3. On `Capture`: pick type `story_like`, pick which story, paste handles into
   B8 downward, then `IG Lead Engine ▸ Run Capture`.
4. Repeat for `poll_vote`, `comment`, `dm_in`, `follow`.

**This is the step that cannot slip.** Story likers and poll voters are deleted
by Instagram after 24 hours. Everything else can be caught up later; this can't.

**Morning — prep**

5. Open `Priority`. Fill in ticket details for any of the top 10 that are still blank.
6. `IG Lead Engine ▸ Show daily brief`, copy, send to the client.

**Evening — close the loop**

7. For each message she sent: select the lead's row, then
   `Logging ▸ Log a message I sent`. Pick the angle used.
   **The angle field is what makes the Reply Drivers report work.** Blank angles
   mean no report.
8. For each reply she got: select the row, `Logging ▸ Mark selected lead as replied`.
   This updates the stage and starts the 12-hour response clock.

---

## Weekly / monthly

- **Weekly:** `IG Lead Engine ▸ Weekly summary`. Review angle performance, sweep
  stalled leads whose cooldown has elapsed.
- **Monthly:** re-export her following list and re-run
  `Exclusions ▸ Import following list` — she follows new people constantly, and
  a stale list is how the no-no rule gets breached. Then
  `IG Lead Engine ▸ Build Reply Drivers report` and walk her through it.

---

## How the scoring works

```
priority_score = engagement_pressure × consistency_multiplier × stage_multiplier

engagement_pressure    = Σ over last 30d of ( type_weight × 0.93 ^ days_ago )
consistency_multiplier = min( 2.5 , 1 + 0.25 × (active_days_30d − 1) )
```

`consistency_multiplier` is the piece that surfaces **consistent engagers** —
someone who showed up on six separate days outranks someone who liked six things
in one sitting. That was the core requirement.

**Warmth (the fire rating) is deliberately excluded from the score.** It is a gut read. The
`Priority` tab sorts by the objective score and displays the fire rating beside
it, so:

- Top of the list with a low fire rating → the data says hot and she's underrating them.
- A high fire rating far down the list → she likes them, but they aren't actually engaging.
  Often a friend or existing client who belongs in `Exclude`.

`priority_score` is not shown on the `Priority` tab. A raw number next to fire
emojis just invites arguing with the algorithm.

---

## Lead states

Two independent axes — DM responsiveness and content engagement — rather than one
"last contact" field. Collapsing them is what loses the warm-but-unresponsive lead.

| | Engaging, last 7d | Quiet 7d+ |
|---|---|---|
| **Never replied** | `Lurker-Warm` | `Cold` |
| **Replied, silent 5d+** | **`Stalled-Engaged`** | `Stalled-Cold` |
| **Actively replying** | `Live` | `Live-Lapsing` |

`Stalled-Engaged` — replied once, went quiet in DMs, still watching every story.
Scored at 1.4× (well above Nurture's 0.3×), with a 7-day cooldown between
re-opens and a hard cap of 3 attempts. The generated `why_now` tells her to
**open on a new angle and not bump the dead thread** — bumping an abandoned
conversation is the fastest way to turn a warm lurker into a block.

---

## Tabs

| Tab | What it is |
|---|---|
| `Tickets` | One row per lead. Grey columns are script-owned — **never type in them** |
| `Engagement` | Append-only event log. The engine |
| `Capture` | Daily bulk-paste input |
| `Content` | Her posts, tagged by topic and hook |
| `Exclude` | Never-contact list. Filtered out of `Priority` entirely |
| `Touches` | Outbound messages + angle used |
| `Priority` | The client-facing queue, rendered from `PriorityList` |
| `PriorityList` | The curated, ranked list (`rank, handle, cat, why, updated_at`) that drives `Priority` |
| `Posts`, `Templates`, `Sends`, `Actions`, `DailyCounts`, `Weekly`, `Users`, `SystemLog`, `Outbox` | Phase 2 tabs; headers in `03_sheet/sheets/schema.js`. Written through `apply.js` |
| `Reply Drivers` | Monthly reflection report |
| `Config` | Weights, thresholds, dropdown vocabularies |

---

## Things worth knowing

**Grey columns on `Tickets` are overwritten** by every `recomputeAll()`. Anything
you type there is lost. Manual fields are the white ones.

**Recompute runs** on every capture, on every logging action, and every 4 hours
on a trigger. `IG Lead Engine ▸ Recompute scores` forces it.

**The daily brief emails at 07:00 Europe/Dublin.** Free Gmail quota is 100
sends/day — irrelevant at one per day.

**Account safety.** Cap new conversations at 20–30/day. An action block ends the
channel entirely, which is a far worse outcome than a slow week.

**Reply Drivers stays quiet until it has volume** — 50 logged messages and 20
tagged posts, with per-row rates suppressed below a sample of 5. A 100% reply
rate on two messages is noise that looks exactly like insight, and acting on it
would send her content strategy sideways.

**GDPR.** Irish client, EU data subjects, and fitness goals can shade into health
data. Keep the sheet shared with you and her only — never link-sharing. Record
what people volunteer in their own words; don't infer or transcribe medical
detail. Purge `10-Lost` rows after 12 months. Delete on request.

---

## What this can't do

Story likers and poll voters are visible for **24 hours only**. They are not in
Meta's data export, not in Business Suite, and not in the Graph API. There is no
tool, paid or free, that recovers them afterwards — so the last 3 months of that
signal is permanently gone, and the daily capture habit is the entire mitigation.

Recoverable for backfill: DM inbox (story replies land here — the best historical
signal), comments on posts, follower and following lists.
