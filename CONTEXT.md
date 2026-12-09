# CONTEXT.md — where do I go?

L1 routing. Rules and standing facts live in `AGENTS.md`; each stage's own contract is its `CONTEXT.md`.

| Task | Go to | Skill / command |
|---|---|---|
| Read Instagram (reader, Meta API, ingest, likers, followers) | `01_capture/CONTEXT.md` | `handle-verify`, `post-engagement-scan` |
| Match sends to templates, prospects, call bookings | `02_match/CONTEXT.md` | `match.js`, `seed.js` |
| Write to the Sheet, Apps Script code | `03_sheet/CONTEXT.md` | `sheet-schema`, `sheet-pusher`, `tracker-diff` |
| WhatsApp service, 07:00 brief, end of shift | `04_whatsapp/CONTEXT.md` | `end-shift`, `_meta/handoff/phase5-runbook.md` |
| Nightly email, weekly Loom script, monthly brief | `05_reports/CONTEXT.md` | `daily-scan`, `weekly`, `monthly-brief` |
| Dashboard (Worker + SPA) | `06_dashboard/CONTEXT.md` | `wrangler` |
| Session start / where we left off | `_meta/handoff/README.md` | `tracker-diff` |

## Flow

`01_capture` → `data/` (captures, transcripts) → `02_match` → `03_sheet` (batches in `_archive/batches/`) →
`04_whatsapp` / `05_reports` / `06_dashboard` read the Sheet. Every stage reads its locations from
`_shared/lib/paths.js`; runtime state is in `data/` (see `data/README.md`).

## Workspace folders

- `_shared/` — code every stage uses (`lib/paths.js`).
- `_tools/` — `cli/` (transcript-tool, tracker-watch, lookup-thread, outcome-capture, link-audit), `launcher/`,
  `migration/` (`check-old-paths.js` guards against pre-move paths).
- `_meta/` — handoff log, design specs and plans, PRD.
- `_archive/` — superseded material and applied batch files. Never edit history here.
