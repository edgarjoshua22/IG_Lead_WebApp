// The one Durable Object that holds the live Meta events (live.ts has the logic). Every Worker instance, wherever it
// runs, talks to this same object, so a webhook stored here is seen by the dashboard and the PC at once.
import { DurableObject } from 'cloudflare:workers';
import { addEvents, after, empty, resolve, sentSince, type LiveState, type NewEvent } from './live.ts';

export class LiveHub extends DurableObject {
  private async load(): Promise<LiveState> { return (await this.ctx.storage.get<LiveState>('s')) || empty(); }
  private async save(s: LiveState) { await this.ctx.storage.put('s', s); }

  async add(evs: NewEvent[], now: number) { const s = await this.load(); const n = addEvents(s, evs, now); if (n !== s) await this.save(n); return n.seq; }
  async resolve(igsid: string, username: string) { const s = await this.load(); const n = resolve(s, igsid, username); if (n !== s) await this.save(n); return n.seq; }
  async list(n: number) { const s = await this.load(); return { seq: s.seq, events: after(s, n) }; }
  async seq() { return (await this.load()).seq; }
  async sent(fromMs: number) { return sentSince(await this.load(), fromMs); }
  // Sign-out times per email (app.ts /auth/logout): sessions issued at or before it are refused.
  async signOut(email: string, at: number) { await this.ctx.storage.put(`out:${email}`, at); }
  async signedOutAt(email: string) { return (await this.ctx.storage.get<number>(`out:${email}`)) || 0; }
}
