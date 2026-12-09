# CRM IG Reader (private Chrome extension)

A paced reader for Coach's Instagram inbox. It runs in the Chrome profile that is already logged in
to Instagram. It does what a person does, one action at a time, as the local reader service tells it:

- reload `/direct/inbox/`
- one 3-5 tick scroll step on the thread list
- an in-page open of `/direct/t/<id>/`
- (Phase 9, followers and likers) load Coach's profile and click its "followers" link; one 3-5 tick scroll step
  inside that list; load a recent post's `/p/<code>/liked_by/` page. Only username, full name and (likers) whether
  they follow her are kept from the page's own replies, posted to the service's `/people`. These come from the
  reader's 80-action followers/likers share; inbox work always comes first.

It keeps the inbox's own thread replies (`IGDThreadDetailQuery`) and passes them to the service on
`127.0.0.1:47321`. It never types, never sends a message and never calls an Instagram endpoint itself.

It shares one daily budget and one breaker with the pasted IGT snippet
(`01_capture/instagram/ig-throttle-snippet.js`). They use the same `igt2` lock, the same
`localStorage['igt2_state_<Dublin day>']` counter, and the ceiling in `localStorage['igt2_ceiling']`,
which this extension writes from the service.

The budget is split (Edgar, 2026-11-28): Claude keeps a fixed 80-action reserve, and the reader acts only
while the shared count is below the ceiling minus 80. At 200 that is reader 120 / Claude 80; when the
ceiling rises to 300 or 400 the extra goes to the reader. The service sends the reader's share
(`readerCap`) with every plan, and the page checks it again inside the lock, never above
`igt2_ceiling - 80`. The reader spreads its share over the day: its gaps stretch to the time left in the
active window divided by the actions it has left. The first turn of each window is a reload, later reloads
come every max(5 min, 3 x that gap), and the turns in between scroll or open queued threads.

## Install (once)

1. Run `_tools/launcher/install-reader.ps1` in Windows PowerShell (no admin needed). It creates the token file
   `D:/DevCache/secrets/reader-token.txt` if it is missing (an existing one is never touched),
   registers the Task Scheduler task `CRM Reader Service` (starts at logon, restarts on failure,
   hidden window, log in `data/reader/service.log`, live sheet) and starts it. It never prints the token.
2. Run `node 01_capture/instagram/reader-extension/copy-core.js`. This makes sure `core.js` here matches
   `01_capture/instagram/reader/core.js`. Do this again after any change to that file.
3. Open `chrome://extensions` in the Chrome profile that is logged in to Instagram, turn on
   **Developer mode**, click **Load unpacked** and choose this folder
   (`01_capture/instagram/reader-extension`). The id is fixed by the `key` in `manifest.json`
   (`your-extension-id`), and the service expects that origin by default (see
   `01_capture/instagram/reader/ext-id.js`).
4. Open the extension's **Details**, then **Extension options**. Paste the token from
   `D:/DevCache/secrets/reader-token.txt` and click **Save**. The token is never shown again.
   **Check service** confirms that the service answers.
5. Reload the Instagram tab so the page hook is in place.

To remove the service, run `_tools/launcher/uninstall-reader.ps1`. It leaves the token, data and extension alone.
For a manual run on the test sheet: `node 01_capture/instagram/reader/service.js`.

## Running

- Keep exactly one Instagram tab open in that profile.
- **Keep the Instagram window visible.** The reader checks `document.visibilityState` before every
  action. While the tab is hidden it reports `hidden` and does nothing. Keep the window uncovered
  if it turns out that a covered window also counts as hidden (the live check settles this). One way
  is to put it on its own virtual desktop or a second monitor.
- After reloading the extension, reload the Instagram tab too, so the page hook is in place again.
- `node 01_capture/instagram/reader/ctl.js status|pause [minutes]|resume|ceiling` controls the service side.
  `pause <minutes>` lifts itself after that long. `status` always answers (it reads local files); its
  `last contact` line, or `Get-ScheduledTask 'CRM Reader Service'`, tells you whether the service runs.
- **Pause the reader before Claude drives the same tab** (`/daily-scan`, any pasted-IGT session), and
  resume it afterwards. The shared lock only covers each single action. A reader reload wipes a
  pasted IGT, and a reader open can switch the thread pane between Claude's `IGT.open` and its DOM
  read.
- Backstop if the pause is forgotten: pasting the snippet, and every pasted-IGT action, set a 10-minute lease
  (`localStorage['igt2_claude_until']`). While it is live the reader does nothing and counts nothing.
  It posts a `yield` event and tries again on later alarm ticks. The service logs a SystemLog `warn`
  (`yield-claude`) at most once an hour, never an error, and its heartbeat says `status=yield`. The
  reader never writes the lease, and a stale one lapses on its own.

## Live check list (with Edgar; at most 10 IG actions; not during `/daily-scan`)

- One reload produces about 15 capture files in `data/captures/<Dublin date>/`, and
  `igt2_state_<day>.calls` goes up by 1. Claude's pasted IGT `stats()` shows the same count.
- Record the `read_fields` found on an inbound-last thread.
- Cover the IG window with another window for 2 minutes. Record whether `visibilityState` stays `visible`,
  and whether a reload still captures. If covered windows report hidden, keep the IG window uncovered (see
  Running).
- **Group threads:** open one group thread. Its capture must carry `user_count` above 1, and the next ingest
  must skip it (`skipped_group` in the ingest output, the file in `done/`, no transcript written). A
  one-to-one thread must show `user_count: 1`.
- **Below-reload-horizon hold:** with a queued thread that has never been captured, `/plan` must not open it
  until the latest reload's captures reach back further than `reader_unread_hold_hours` (the oldest
  newest-message in that reload older than the hold). Check `data/reader/state.json` `reloadHorizon`
  against the plan.
- Look at the heartbeat rows in SystemLog: `status=active` (or `idle-hours` outside the window) and
  `ingest=ok`.

## Files

- `main.js`: page-world hook, the shared limiter, and the actions.
- `bridge.js`: the relay between the page and the service worker.
- `sw.js`: holds the token, polls `/plan` on a 30 s alarm, and posts captures and events.
- `options.html` / `options.js`: where the token is pasted.
- `core.js`: a copy of `../reader/core.js` made by `copy-core.js`. Never edit it here.
