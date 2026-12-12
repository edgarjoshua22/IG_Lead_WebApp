'use strict';
// New followers and Post Engagers (Phase 9, spec 2026-12-05). Pure: no fs, no network, no clock (`now` is passed in).
// Rules (Edgar 12-05): everyone passes the exclusion rule and has never had a Killshot. A new follower (first seen in
// the last 7 days) with no Welcome -> Welcome DM. An engager (liked or commented on a post of the last 14 days): not a
// follower -> Killshot; a follower with no Welcome -> Welcome DM, listed once under New followers; Welcome 3+ days ago
// -> Killshot; less -> Killshot from <date> (greyed by the dashboard). A Sends row counts as sent unless rejected
// (unreviewed partials are usually real sends: no double DM). Any outbound message newer than the follow / engagement
// (and after the Welcome day) also takes a person off, so the lists shrink before the next template match.
// Edgar 2026-12-06: anyone she has ever messaged with no Welcome on record is off too; the Meta API check
// (api/dm-check.js) reads their recent DM history into the transcripts, so they drop off as it finds a message.
const { dublinStamp, dublinDate } = require('../../03_sheet/sheets/time');
const { looseStamp } = require('../../03_sheet/sheets/cell-date');
const { dublinToUtc, addDays } = require('../../04_whatsapp/whatsapp/shift');
const { firstName } = require('../../04_whatsapp/whatsapp/today-lists');

const PROSPECTS_HEADER = require('../../03_sheet/sheets/schema').NEW_TABS.Prospects;
const MAX_FOLLOWERS = 100;
const MAX_ENGAGERS = 150;
const NEW_DAYS = 7;
const POST_DAYS = 14;
const KILLSHOT_AFTER_DAYS = 3;
const DAY = 86400000;

const norm = (h) => String(h == null ? '' : h).trim().toLowerCase().replace(/^@/, '');
const stampMs = (v) => {
  const s = looseStamp(v);
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})/.exec(s || '');
  return m ? dublinToUtc(m[1], Number(m[2]) * 60 + Number(m[3])) : NaN;
};
const minute = (ms) => dublinStamp(new Date(ms)).slice(0, 16);
const dayLabel = (ms) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Dublin', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(ms)).replace(',', '');

// welcomed: handle -> ms of a dashboard swipe "Welcome already sent" (Edgar 2026-12-09): treated as a Welcome at that
// time (off New followers for good; a Killshot 3 days on), never counted (only Sends count).
function buildProspects({ posts = [], newFollowers = [], followerSet = new Set(), likers = [], sends = [], welcomed = new Map(), lastOutAt = () => null, isExcluded, now }) {
  const today = dublinDate(new Date(now));
  const killshot = new Set();
  const welcomeAt = new Map();
  for (const r of sends || []) {
    if (!r || r.match === 'rejected') continue;
    const h = norm(r.handle);
    if (!h) continue;
    if (r.kind === 'killshot') killshot.add(h);
    if (r.kind === 'welcome') {
      const t = stampMs(r.sent_at);
      if (Number.isFinite(t) && !(welcomeAt.get(h) <= t)) welcomeAt.set(h, t);
    }
  }
  for (const [hIn, t] of welcomed || []) {
    const h = norm(hIn);
    if (h && Number.isFinite(t) && !(welcomeAt.get(h) <= t)) welcomeAt.set(h, t);
  }
  const follows = new Set(Array.from(followerSet || [], norm));
  for (const l of likers) if (l && l.follows === true) follows.add(norm(l.username));
  const eligible = (h) => h && !killshot.has(h) && !isExcluded(h).excluded;
  const outAfter = (h, t) => { const o = Number(lastOutAt(h)); return Number.isFinite(o) && o > t; };
  const contacted = (h) => { const o = lastOutAt(h); return o != null && Number.isFinite(Number(o)); }; // any message she ever sent
  // Edgar 2026-12-07: whoever a message from her today took off the lists is a 'sent' row, so the dashboard counts
  // today's Welcome DMs / Killshots at once (the nightly template match stays the real count).
  const midnight = dublinToUtc(today, 0);
  const sent = new Map();
  const markSent = (h, action, after) => { const o = Number(lastOutAt(h)); if (o >= midnight && o > after && !sent.has(h)) sent.set(h, row('sent', h, names.get(h), action, '', '', o)); };

  // Engagements per person on posts of the last 14 days: [{kind, shortcode, at}].
  const recent = new Map();
  for (const p of posts) {
    const t = stampMs(p.posted_at);
    if (p.shortcode && Number.isFinite(t) && now - t <= POST_DAYS * DAY) recent.set(p.shortcode, { ...p, t });
  }
  const names = new Map();
  const pics = new Map(); // handle -> profile picture link (the reader's newest)
  for (const x of [...newFollowers, ...likers]) { const h = norm(x && x.username); if (h && x.pic) pics.set(h, x.pic); }
  const eng = new Map();
  const add = (h, e) => { if (!eng.has(h)) eng.set(h, []); eng.get(h).push(e); };
  for (const l of likers) {
    const h = norm(l && l.username);
    if (!h || !recent.has(l.shortcode)) continue;
    if (l.full_name && !names.has(h)) names.set(h, l.full_name);
    add(h, { kind: 'liked', shortcode: l.shortcode, at: Number(l.first_seen) || recent.get(l.shortcode).t });
  }
  for (const p of recent.values()) {
    for (const c of p.commenters || []) {
      const h = norm(c && c.username);
      if (h) add(h, { kind: 'commented', shortcode: p.shortcode, at: Number(c.ts) || p.t });
    }
  }
  const reasonOf = (list) => {
    const byPost = new Map();
    for (const e of list) {
      const x = byPost.get(e.shortcode) || { at: 0, kinds: new Set() };
      x.at = Math.max(x.at, e.at);
      x.kinds.add(e.kind);
      byPost.set(e.shortcode, x);
    }
    return Array.from(byPost.entries()).sort((a, b) => b[1].at - a[1].at).slice(0, 2)
      .map(([sc, x]) => {
        const k = ['liked', 'commented'].filter((n) => x.kinds.has(n)).map((n) => (n === 'commented' ? 'commented on' : n)).join(' + ');
        return `${k} "${recent.get(sc).title || sc}"`;
      }).join('; ');
  };
  // The post engaged with last (the first one the reason names).
  const lastPost = (list) => list.reduce((a, e) => (e.at > a.at ? e : a)).shortcode;
  const row = (section, h, name, action, from, reason, at, list = null) => ({ section, handle: h, first: firstName(name), display_name: name || '', action, from, reason, at: minute(at),
    shortcode: list ? lastPost(list) : '', posts: list ? new Set(list.map((e) => e.shortcode)).size : '', pic: pics.get(h) || '', _at: at, _posts: list ? [...new Set(list.map((e) => e.shortcode))] : [] });

  const followers = new Map();
  for (const f of newFollowers) {
    const h = norm(f && f.username);
    const seen = Number(f && f.first_seen);
    if (!eligible(h) || welcomeAt.has(h) || !Number.isFinite(seen) || now - seen > NEW_DAYS * DAY) continue;
    if (contacted(h)) { markSent(h, 'welcome', seen); continue; }
    if (f.full_name) names.set(h, f.full_name);
    // from = the Dublin day they followed (Edgar 2026-12-10: the list says how long ago); blank = an older follower
    followers.set(h, row('followers', h, names.get(h), 'welcome', dublinDate(new Date(seen)), `followed ${dayLabel(seen)}`, seen));
  }
  const engagers = [];
  for (const [h, list] of eng) {
    if (!eligible(h)) continue;
    const at = Math.max(...list.map((e) => e.at));
    const reason = reasonOf(list);
    const isFollower = follows.has(h) || welcomeAt.has(h);
    if (isFollower && !welcomeAt.has(h)) {
      if (followers.has(h)) { followers.get(h).reason += ` · ${reason}`; continue; }
      if (contacted(h)) { markSent(h, 'welcome', at); continue; }
      followers.set(h, row('followers', h, names.get(h), 'welcome', '', `${reason} · follows you`, at));
      continue;
    }
    if (isFollower) {
      const w = welcomeAt.get(h);
      const wDay = dublinDate(new Date(w));
      const after = Math.max(at, dublinToUtc(addDays(wDay, 1), 0));
      if (outAfter(h, after)) { markSent(h, 'killshot', after); continue; }
      const ready = addDays(wDay, KILLSHOT_AFTER_DAYS);
      engagers.push(row('engagers', h, names.get(h), 'killshot', ready > today ? ready : '', `${reason} · follows you`, at, list));
      continue;
    }
    if (contacted(h)) { markSent(h, 'killshot', at); continue; }
    engagers.push(row('engagers', h, names.get(h), 'killshot', '', reason, at, list));
  }
  const f = Array.from(followers.values()).sort((a, b) => b._at - a._at).slice(0, MAX_FOLLOWERS);
  const e = engagers.sort((a, b) => (!!a.from - !!b.from) || (a.from ? a.from.localeCompare(b.from) : b._at - a._at)).slice(0, MAX_ENGAGERS);
  const out = [...f, ...e, ...sent.values()].map(({ _at, _posts, ...r }) => r);
  // Edgar 2026-12-11: per post, the Post Engagers listed now (before the 150 cap), for its Available leads number.
  const byPost = {};
  for (const r of engagers) for (const sc of r._posts) (byPost[sc] = byPost[sc] || []).push(r.handle);
  Object.defineProperty(out, 'byPost', { value: byPost }); // not enumerable: the rows stay a plain list
  return out;
}

module.exports = { buildProspects, PROSPECTS_HEADER, MAX_FOLLOWERS, MAX_ENGAGERS };
