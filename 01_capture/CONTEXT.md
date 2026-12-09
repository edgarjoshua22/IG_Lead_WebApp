# 01_capture — read Instagram

## Inputs

- Working (this run): the IG tab (Chrome reader extension), the Meta API (`D:/DevCache/secrets/meta-ig-token.txt`,
  never printed), `data/reader/` state.
- Reference (every run): `AGENTS.md` "Instagram limits" and "Meta API reader", `01_capture/instagram/ig-throttle-snippet.js`,
  `01_capture/instagram/reader-extension/README.md`.

## Process

1. Pause the reader before driving the IG tab: `node 01_capture/instagram/reader/ctl.js pause [minutes]`.
2. Reader service (`01_capture/instagram/reader/service.js`, Task Scheduler `CRM Reader Service`) and Meta API
   (`01_capture/instagram/api/`) write captures to `data/captures/<date>/`.
3. `node 01_capture/instagram/ingest.js [--sheet live]` turns captures into `data/transcripts/` and verified `thread_url`s.
4. Post engagers: `01_capture/instagram/reader/engage.js`, `01_capture/post-engagement/` (`post-engagement-scan` skill).

## Outputs

- `data/captures/`, `data/transcripts/<handle>/`, `data/reader/` (link-review, dm-check, engage), SystemLog `job=reader`.

## Check

`node 01_capture/instagram/reader/ctl.js status` shows `last contact` recent and no breaker tripped. A trip is never
reset or retried: write it in the handoff and tell Edgar.
