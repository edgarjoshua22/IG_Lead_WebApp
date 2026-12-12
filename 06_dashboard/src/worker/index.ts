// Worker entry: /api/*, /auth/* and /hook/* go to the Hono app (wrangler.toml run_worker_first); everything else is the
// SPA from static assets. One app per isolate, so the 60 s Sheet cache and the access token are reused across requests.
import { createApp, type LiveStore } from './app.ts';
import { createSheets, type ServiceAccount } from './sheets.ts';
export { LiveHub } from './hub.ts';

export interface Env {
  ASSETS: { fetch(req: Request): Promise<Response> };
  SA_KEY_JSON: string; SHEET_ID: string; GOOGLE_CLIENT_ID: string; GOOGLE_CLIENT_SECRET: string; SESSION_SECRET: string;
  // Meta webhooks + the PC bridge (2026-12-09): one live hub object, and three secrets (any unset -> that part refuses).
  LIVE: DurableObjectNamespace;
  META_VERIFY_TOKEN?: string; META_APP_SECRET?: string; HOOK_TOKEN?: string;
}

let app: ReturnType<typeof createApp> | null = null;

// A Durable Object stub belongs to the request that made it (reusing one across requests fails with "Cannot perform
// I/O on behalf of a different request", live 2026-12-09), so every call gets a fresh stub; the app itself is shared.
function liveStore(env: Env): LiveStore {
  const hub = () => env.LIVE.get(env.LIVE.idFromName('live')) as unknown as LiveStore;
  return {
    add: (evs, now) => hub().add(evs, now),
    resolve: (igsid, username) => hub().resolve(igsid, username),
    list: (after) => hub().list(after),
    seq: () => hub().seq(),
    sent: (fromMs) => hub().sent(fromMs),
    signOut: (email, at) => hub().signOut(email, at),
    signedOutAt: (email) => hub().signedOutAt(email),
  };
}

export default {
  async fetch(req: Request, env: Env, ctx: unknown): Promise<Response> {
    const path = new URL(req.url).pathname;
    if (!path.startsWith('/api/') && !path.startsWith('/auth/') && !path.startsWith('/hook/')) return env.ASSETS.fetch(req);
    if (!app) {
      const sa = JSON.parse(env.SA_KEY_JSON) as ServiceAccount;
      app = createApp({
        sheets: createSheets({ sa, sheetId: env.SHEET_ID }),
        secrets: { GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET, SESSION_SECRET: env.SESSION_SECRET,
          META_VERIFY_TOKEN: env.META_VERIFY_TOKEN, META_APP_SECRET: env.META_APP_SECRET, HOOK_TOKEN: env.HOOK_TOKEN },
        live: liveStore(env),
      });
    }
    return app.fetch(req, env, ctx as never);
  },
};
