# 03_sheet — write the Sheet, Apps Script

## Inputs

- Working (this run): a batch `_archive/batches/batch-YYYYMMDD-HHMMSS.json` (Dublin time).
- Reference (every run): `AGENTS.md` "Writing to the Sheet (Phase 2)", skills `sheet-schema` and `sheet-pusher`,
  `03_sheet/sheets/batch-schema.js`, `03_sheet/sheets/schema.js`.

## Process

1. `node _tools/cli/tracker-watch.js diff --log` (Coach edits by hand).
2. `node 03_sheet/sheets/apply.js <batch.json> --sheet live` (dry-run), then add `--apply`.
3. Apps Script code only: edit `03_sheet/apps-script/*.js`, then `cd 03_sheet/apps-script && clasp push`.

## Outputs

- Sheet rows, SystemLog `apply ok`, Config `recompute_requested` TRUE.

## Check

Exit code of `apply.js` (0 ok, 2 nothing written, 3 stop and ask Edgar), then a newer `recompute ok` row before
reading computed columns.
