# 06_dashboard — Cloudflare Worker + React SPA

## Inputs

- Working (this run): `06_dashboard/src/` (`worker/`, `web/`), `06_dashboard/test/`.
- Reference (every run): `AGENTS.md` "Dashboard (Phases 6–9)", shared pure modules it bundles:
  `03_sheet/sheets/exclusions.js`, `03_sheet/sheets/schema.js`, `04_whatsapp/whatsapp/today-lists.js`,
  `02_match/templates/rules.js`.

## Process

1. `cd 06_dashboard && npm test && npx tsc --noEmit && npm run build && npx wrangler deploy --dry-run --outdir .wrangler/dryrun`.
2. `wrangler deploy` only with Edgar's OK; note the live version first (`wrangler deployments list`).

## Outputs

- The `crm-leads` Worker (address in `_meta/handoff/phase6-setup.md`).

## Check

The command in step 1 exits 0.
