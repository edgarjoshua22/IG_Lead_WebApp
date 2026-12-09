'use strict';
// Per-template numbers for the dashboard Templates page (Edgar 2026-12-02). Pure: no fs, no network, no clock.
//   outbounds     counted Sends rows of the template (people, as everywhere: match full, or partial + reviewed)
//   replies       of those, the people who wrote back after that send and before the next counted send to them
//                 (any template): "any reply after the Killshot"
//   response_rate replies / outbounds, a percentage with one decimal ('' when nothing was sent)
//   calls_booked  tickets whose call_booked_at comes after a counted Killshot: the call is credited to the LAST
//                 Killshot before the booking (one post per call). Welcome templates get no call credit.
//   engaged / qualified / engagement_at
//                 from the post-engagement scan (likers + commenters, pre-qualified with the ICP rules), keyed by
//                 template_id; blank until a scan has run for that post.
//   reach / views / saves / shares / metrics_updated_at
//                 Phase 8: from the Posts tab (Meta API), joined on Templates.post_id = Posts.post_id or Posts.shortcode.
const { isCounted } = require('./plan.js');
const S = require('../../03_sheet/sheets/schema');
const { dublinStamp, serialToStamp } = require('../../03_sheet/sheets/time');

const POST_STATS_HEADER = S.NEW_TABS.PostStats;

const txt = (v) => (v == null ? '' : String(v).trim());
// A Sheet cell or a stamp string -> 'yyyy-mm-dd hh:mm:ss' (Dublin), '' when unreadable.
function full(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return serialToStamp(v);
  const m = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2})(?::(\d{2}))?)?$/.exec(txt(v));
  return m ? `${m[1]} ${m[2] || '00:00'}:${m[3] || '00'}` : '';
}
const byTime = (a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);

// templates: [{template_id, kind}] (sheet-io loadTemplates). sends: sheet-io loadSends rows. tickets: {header, rows}.
// readMessages(handle) -> [{sender, ts ISO}] ('Coach' = hers). engagement: {template_id: {engaged, qualified, scanned_at}}.
// -> one row per template (POST_STATS_HEADER order as an object), templates order first, then any template only
// seen in Sends.
function postStats({ templates = [], sends = [], tickets = { header: [], rows: [] }, readMessages = () => [], engagement = {}, posts = [] } = {}) {
  const postBy = new Map();
  for (const p of posts) for (const k of [txt(p.post_id), txt(p.shortcode)]) if (k) postBy.set(k, p);
  const postOf = new Map(templates.map((t) => [t.template_id, postBy.get(txt(t.post_id)) || null]));
  const stats = new Map();
  const stat = (id, kind) => {
    if (!stats.has(id)) stats.set(id, { template_id: id, kind: kind || '', outbounds: 0, replies: 0, calls_booked: 0 });
    return stats.get(id);
  };
  for (const t of templates) stat(t.template_id, t.kind);

  const byHandle = new Map();
  for (const s of sends) {
    if (!isCounted(s) || !txt(s.template_id)) continue;
    const at = full(s.sent_at);
    const h = S.normHandle(s.handle);
    if (!at || !h) continue;
    if (!byHandle.has(h)) byHandle.set(h, []);
    byHandle.get(h).push({ at, template_id: txt(s.template_id), kind: txt(s.kind) });
  }

  for (const [h, list] of byHandle) {
    list.sort(byTime);
    let inbound = null;
    const ins = () => {
      if (inbound) return inbound;
      inbound = [];
      for (const m of readMessages(h) || []) {
        if (!m || m.sender === 'Coach') continue;
        const ms = Date.parse(m.ts);
        if (Number.isFinite(ms)) inbound.push(dublinStamp(new Date(ms)));
      }
      inbound.sort();
      return inbound;
    };
    list.forEach((s, i) => {
      const st = stat(s.template_id, s.kind);
      st.outbounds++;
      const end = list[i + 1] ? list[i + 1].at : null;
      if (ins().some((x) => x > s.at && (!end || x < end))) st.replies++;
    });
  }

  const hi = (tickets.header || []).map(txt).indexOf('handle');
  const bi = (tickets.header || []).map(txt).indexOf('call_booked_at');
  if (hi >= 0 && bi >= 0) {
    const done = new Set();
    for (const r of tickets.rows || []) {
      const h = S.normHandle(r[hi]);
      const booked = full(r[bi]);
      if (!h || !booked || done.has(h)) continue;
      done.add(h);
      const kills = (byHandle.get(h) || []).filter((s) => s.kind === 'killshot' && s.at < booked);
      if (kills.length) stat(kills[kills.length - 1].template_id, 'killshot').calls_booked++;
    }
  }

  return [...stats.values()].map((s) => {
    const e = engagement[s.template_id] || {};
    const num = (v) => (Number.isFinite(Number(v)) && txt(v) !== '' ? Number(v) : '');
    return {
      ...s,
      response_rate: s.outbounds ? Math.round((s.replies / s.outbounds) * 1000) / 10 : '',
      calls_booked: s.kind === 'welcome' ? '' : s.calls_booked,
      engaged: num(e.engaged), qualified: num(e.qualified), engagement_at: txt(e.scanned_at),
      ...((p) => ({ reach: num(p.reach), views: num(p.views), saves: num(p.saves), shares: num(p.shares), metrics_updated_at: p.metrics_updated_at == null ? '' : full(p.metrics_updated_at).slice(0, 16) }))(postOf.get(s.template_id) || {}),
    };
  });
}

module.exports = { postStats, POST_STATS_HEADER };
