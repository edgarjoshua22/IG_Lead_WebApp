// In-memory SheetsClient for tests: tabs are arrays of rows; ranges are 'Tab!A1:J' (columns ignored on read).
import type { SheetsClient, CellIn } from '../src/worker/sheets.ts';
import { signValue, SESSION_COOKIE } from '../src/worker/auth.ts';
import { toSerial } from '../src/worker/time.ts';
import schemaMod from '../../03_sheet/sheets/schema.js';

const S = schemaMod as { TICKET_COLUMNS: string[]; NEW_TABS: Record<string, string[]> };
export const SECRET = 'test-session-secret-not-real';
export const NOW = Date.parse('2026-12-02T12:00:00Z'); // Dublin 12:00 (GMT)
export const D = 86_400_000;

function colIndex(letters: string) { let n = 0; for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; }

export function fakeSheets(tabs: Record<string, unknown[][]>) {
  const calls: { op: string; range: string; values?: unknown[][] }[] = [];
  const plain = (v: CellIn) => (v && typeof v === 'object' ? v.date : v === null ? '' : v);
  const client: SheetsClient & { calls: typeof calls; tabs: typeof tabs; failNext?: boolean; blankGridRows?: number } = {
    calls, tabs,
    async batchGet(ranges) {
      calls.push({ op: 'get', range: ranges.join(',') });
      if (client.failNext) { client.failNext = false; throw new Error('boom'); }
      return ranges.map((r) => {
        const [name, a1 = ''] = r.split('!');
        const t = tabs[name];
        if (!t) throw new Error('no tab ' + r);
        // 'A1:J', 'AO1:AS', 'A5:D10': rows r1..r2 (to the end when open), columns c1..c2. Like Sheets, trailing empty
        // cells are trimmed and rows past the last value are dropped.
        const m = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+)?)?$/.exec(a1);
        const c1 = m ? colIndex(m[1]) : 0; const c2 = m && m[3] ? colIndex(m[3]) : (m ? c1 : 1e9);
        const r1 = m ? Number(m[2]) - 1 : 0; const r2 = m && m[4] ? Number(m[4]) - 1 : t.length - 1;
        const out = t.slice(r1, r2 + 1).map((row) => { const x = (row || []).slice(c1, c2 + 1); while (x.length && (x[x.length - 1] === '' || x[x.length - 1] === undefined)) x.pop(); return x; });
        while (out.length && !out[out.length - 1].length) out.pop();
        return out;
      });
    },
    async tabInfo(tab) { calls.push({ op: 'tabInfo', range: tab }); return { sheetId: Object.keys(tabs).indexOf(tab), rowCount: tabs[tab].length + (client.blankGridRows || 0) }; },
    async updateCells(tab, rowIndex, colIndex, rows) {
      calls.push({ op: 'update', range: `${tab}@${rowIndex},${colIndex}`, values: rows });
      rows.forEach((r, i) => { const target = (tabs[tab][rowIndex + i] ||= []); r.forEach((v, j) => { target[colIndex + j] = plain(v); }); });
    },
    async appendCells(tab, rows) {
      calls.push({ op: 'append', range: tab, values: rows });
      tabs[tab].push(...rows.map((r) => r.map(plain)));
    },
    async updateMany(data) {
      if (client.failNext) { client.failNext = false; throw new Error('boom'); }
      for (const d of data) await client.update(d.range, d.values);
    },
    async update(range, values) {
      calls.push({ op: 'update', range, values });
      const [tab, a1] = range.split('!');
      const m = /^([A-Z]+)(\d+)/.exec(a1)!;
      const c0 = colIndex(m[1]); const r0 = Number(m[2]) - 1;
      values.forEach((row, i) => { const target = (tabs[tab][r0 + i] ||= []); row.forEach((v, j) => { target[c0 + j] = v; }); });
    },
  };
  return client;
}

export function ticket(o: Record<string, unknown>): unknown[] {
  return S.TICKET_COLUMNS.map((c) => (o[c] === undefined ? '' : o[c]));
}

// Synthetic people only. need_a/need_b wrote last (needs), fu_a is ours and silent 4 days, ex_a is on Exclude,
// unc_a is gender unclear, fol_a is on the following list, call_a has a call today.
export function baseTabs(): Record<string, unknown[][]> {
  const st = (msAgo: number) => toSerial(NOW - msAgo);
  return {
    Tickets: [S.TICKET_COLUMNS.slice(),
      ticket({ handle: 'need_a', stage: '3-Replied', notes: 'likes running', thread_url: 'https://www.instagram.com/direct/t/1234567890/', link_verified_at: st(D) }),
      ticket({ handle: 'need_b', stage: '3-Replied', thread_url: 'https://www.instagram.com/direct/t/999/' }),
      ticket({ handle: 'fu_a', stage: '4-In Talks' }),
      ticket({ handle: 'ex_a' }), ticket({ handle: 'unc_a', gender: 'unclear' }), ticket({ handle: 'fol_a' }),
      ticket({ handle: 'call_a', call_datetime: toSerial(NOW + 3 * 3600_000) }),
      ticket({ handle: 'dnc_a', dnc: true }),
    ],
    LeadState: [S.NEW_TABS.LeadState.slice(),
      ['need_a', 'them', st(2 * D), st(2 * D), st(3 * D), 'Alpha Person', JSON.stringify([{ from: 'them', at: '2026-11-30 12:00:00', text: 'hello there' }])],
      ['need_b', 'them', st(1 * D), st(1 * D), '', 'Beta', ''],
      ['fu_a', 'us', st(4 * D), st(5 * D), st(4 * D), 'Gamma', ''],
      ['ex_a', 'them', st(1 * D), st(1 * D), '', 'Excluded One', JSON.stringify([{ from: 'them', at: 'x', text: 'secret' }])],
      ['unc_a', 'them', st(1 * D), st(1 * D), '', 'Unclear', ''],
      ['fol_a', 'them', st(1 * D), st(1 * D), '', 'Followed', ''],
    ],
    // What the PC publishes. ex_a and fol_a are on it as if Exclude / Following changed after the last PC sync:
    // the Worker must still hide them. dnc_a turned dnc on its ticket after the sync: its lead page must 404.
    TodayList: [S.NEW_TABS.TodayList.slice(),
      ['needs', 'need_a', 'Alpha', 2, '', '', 'Alpha (@need_a) - waiting 2 days', 'Alpha Person', JSON.stringify([{ from: 'them', at: '2026-11-30 12:00:00', text: 'hello there' }])],
      ['needs', 'ex_a', 'Excluded', 1, '', '', 'Excluded (@ex_a) - waiting 1 day', 'Excluded One', JSON.stringify([{ from: 'them', at: 'x', text: 'secret' }])],
      ['needs', 'need_b', 'Beta', 1, '', '', 'Beta (@need_b) - waiting 1 day', 'Beta', ''],
      ['needs', 'fol_a', 'Followed', 1, '', '', 'Followed (@fol_a) - waiting 1 day', 'Followed', ''],
      ['needs', 'dnc_a', 'Delta', 1, '', '', 'Delta (@dnc_a) - waiting 1 day', 'Delta', ''],
      ['followUps', 'fu_a', 'Gamma', 4, '', '', 'Gamma (@fu_a) - 4 days since your last message', 'Gamma', ''],
      ['calls', 'call_a', '', '', 'today', '15:00', 'Today 15:00 - @call_a', '', ''],
    ],
    Exclude: [['handle', 'reason', 'added_on'], ['ex_a', 'manual', '2026-11-01']],
    Following: [S.NEW_TABS.Following.slice(), ['fol_a', st(D)], ['someone_else', st(D)]],
    Users: [S.NEW_TABS.Users.slice(), ['owner@example.com', 'Owner', 'owner', true], ['admin@example.com', 'Admin', 'admin', true], ['gone@example.com', 'Gone', 'admin', false]],
    Config: [['SETTING', 'VALUE', 'NOTES'], ['wa_paused', false, ''], ['retry_brief_requested', false, ''], ['lead_state_synced_at', '2026-12-02 11:55:00', ''], ['brief_last_good_at', '', ''], ['recompute_requested', false, ''], ['actions_seen_rows', '', ''], ['scan_requested', '', ''], ['scan_done', '', ''], ['reader_mode', 'auto', ''], ['reader_read', '', '']],
    Outbox: [S.NEW_TABS.Outbox.slice(),
      ['brief-2026-12-02-063000', st(5.5 * 3600_000), 'brief', 'coach', 'Good morning Coach!', 'pending', '', '', '', ''],
      ['outbounds-2026-12-01-230000', st(13 * 3600_000), 'outbounds', 'coach', 'Outbounds text', 'sending', '', '', '', ''],
      ['notice-2026-12-02-063500-ab12', st(5.4 * 3600_000), 'notice', 'self', 'Brief ready', 'sent', 'auto', '', st(5.3 * 3600_000), ''],
    ],
    Actions: [S.NEW_TABS.Actions.slice()],
    // Phase 9: New followers / Post Engagers the PC publishes. ex_a / fol_a must still be hidden by the Worker;
    // eng_grey's Killshot opens tomorrow (the Sheet turns 'yyyy-mm-dd' into a date serial); need_a also has a ticket.
    Prospects: [S.NEW_TABS.Prospects.slice(),
      ['followers', 'new_f', 'Nora', 'Nora Fake', 'welcome', '', 'followed Tue 1 Dec', '2026-12-01 09:00'],
      ['engagers', 'eng_a', 'Ann', 'Ann Fake', 'killshot', '', 'liked "Protein swaps"', '2026-12-02 10:00'],
      ['engagers', 'eng_ready', '', '', 'killshot', toSerial(Date.UTC(2026, 11, 2)), 'liked "Protein swaps" · follows you', '2026-12-02 09:00'],
      ['engagers', 'eng_grey', 'Gina', 'Gina Fake', 'killshot', toSerial(Date.UTC(2026, 11, 3)), 'commented on "Cookies" · follows you', '2026-12-02 08:00'],
      ['engagers', 'ex_a', 'Ex', 'Ex', 'killshot', '', 'liked "Protein swaps"', '2026-12-02 08:00'],
      ['engagers', 'fol_a', 'Fol', 'Fol', 'killshot', '', 'liked "Protein swaps"', '2026-12-02 08:00'],
    ],
    // 2026-12-02 is a Wednesday: the week is 11-30..12-02. 12-01 has an end_shift and a nightly row (nightly wins).
    DailyCounts: [['date', 'welcome_dms', 'killshots', 'call_bookings', 'source', 'computed_at', 'partial'],
      ['2026-11-29', 50, 50, 50, 'nightly', '', 'no'],
      ['2026-11-30', 4, 2, 1, 'nightly', '', 'no'],
      ['2026-12-01', 9, 0, 0, 'end_shift', '', 'yes'],
      ['2026-12-01', 7, 3, 1, 'nightly', '', 'no'],
      ['2026-12-02', 1, 0, 0, 'nightly', '', 'no']],
    PostStats: [['template_id', 'kind', 'outbounds', 'replies', 'response_rate', 'calls_booked', 'engaged', 'qualified', 'engagement_at'],
      ['Test killshot post', 'killshot', 40, 10, 25, 2, '', '', '']],
    Templates: [['template_id', 'kind', 'post_id', 'msg_1', 'msg_2', 'msg_3', 'active', 'created_at', 'created_by'],
      ['Test killshot post', 'killshot', '', 'Hey NAME! Saw you liked the post', 'Want the recipe?', '', true, '', 'Edgar'],
      ['Old killshot', 'killshot', '', 'old', '', '', false, '', 'Edgar'],
      ['Test welcome', 'welcome', '', 'Thanks for the follow NAME', '', '', 'TRUE', '', 'Edgar']],
    SystemLog: [S.NEW_TABS.SystemLog.slice(), [st(600_000), 'wa', 'heartbeat', 'state=ready sent_today=0 self_today=1'], [st(300_000), 'reader', 'heartbeat', 'status=active used=3']],
  };
}

export async function cookie(email: string, exp = NOW + D): Promise<string> {
  return `${SESSION_COOKIE}=${await signValue(SECRET, { email, exp })}`;
}
