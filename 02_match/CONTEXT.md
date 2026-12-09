# 02_match — sends, prospects, call bookings

## Inputs

- Working (this run): `data/transcripts/`, `data/templates/`, `data/matching/review.json`, the Sheet's Templates tab.
- Reference (every run): `AGENTS.md` "Templates and matching (Phase 4)", `02_match/templates/rules.js`.

## Process

1. `node 02_match/templates/match.js day <date> [--sheet live]` (or `backfill`, `review`) builds a Sends batch.
2. `node 02_match/templates/seed.js candidates` / `build-batch` for new templates.
3. `02_match/prospects/` builds the New followers / Post Engagers lists; `02_match/calls/` finds call bookings.
4. Batches go to `03_sheet` through `03_sheet/sheets/apply.js` or the gate (`04_whatsapp/whatsapp/gate.js`).

## Outputs

- Batch JSON in `_archive/batches/`, review state in `data/matching/`, Prospects data for the dashboard.

## Check

Exit 0 from `match.js`; a refused, stale or exit-3 batch is recovered by re-running the same `match.js` command.
