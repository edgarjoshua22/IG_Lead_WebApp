const { test } = require('node:test');
const assert = require('node:assert');
const { toCapture } = require('../01_capture/instagram/api/to-capture');

// Invented ids, names and text only.
const IG = '17841400000000001';
const conv = (parts) => ({ id: 'aWdfZAG1fake', participants: { data: parts } });
const ME = { id: IG, username: 'coach_account' };
const HER = { id: '9000000000001', username: 'Some.Lead', name: 'Some Lead' };
const msg = (o) => ({ id: 'm' + Math.random(), created_time: '2026-12-04T10:00:00+0000', from: { id: HER.id }, ...o });

test('two-person thread: the other side, direction, newest first, no thread_fbid', () => {
  const c = toCapture({ igId: IG, conversation: conv([ME, HER]), messages: [
    msg({ created_time: '2026-12-04T09:00:00+0000', from: { id: IG }, message: 'Hi there' }),
    msg({ created_time: '2026-12-04T10:00:00+0000', message: 'Hello back' }),
  ] });
  assert.strictEqual(c.username, 'some.lead');
  assert.strictEqual(c.title, 'Some Lead');
  assert.strictEqual(c.user_count, 1);
  assert.strictEqual(c.source, 'api');
  assert.strictEqual(c.conv_id, 'aWdfZAG1fake');
  assert.ok(!('thread_fbid' in c));
  assert.deepStrictEqual(c.msgs, [
    { ts: Date.UTC(2026, 11, 4, 10), out: false, type: 'text', text: 'Hello back' },
    { ts: Date.UTC(2026, 11, 4, 9), out: true, type: 'text', text: 'Hi there' },
  ]);
});

test('non-text messages get the Chrome placeholders, never undefined', () => {
  const c = toCapture({ igId: IG, conversation: conv([ME, HER]), messages: [
    msg({ story: { reply_to: { link: 'https://x' } } }),
    msg({ story: { reply_to: { link: 'https://x' } }, message: 'love this' }),
    msg({ story: { mention: { link: 'https://x' } } }),
    msg({ shares: { data: [{ link: 'https://x' }] } }),
    msg({ attachments: { data: [{ image_data: { url: 'https://x' } }] } }),
    msg({ attachments: { data: [{ video_data: { url: 'https://x' } }] } }),
    msg({ attachments: { data: [{ audio_data: { url: 'https://x' } }] } }),
    msg({ is_unsupported: true }),
    msg({}),
  ] });
  assert.deepStrictEqual(c.msgs.map((m) => [m.type, m.text]), [
    ['STORY_REPLY', '[story_reply]'],
    ['STORY_REPLY', 'love this'],
    ['STORY_MENTION', '[story_mention]'],
    ['MESSAGE_INLINE_SHARE', '[link]'],
    ['IMAGES', '[photo/video]'],
    ['VIDEOS', '[photo/video]'],
    ['AUDIOS', '[voice message]'],
    ['other', '[attachment]'],
    ['other', '[attachment]'],
  ]);
  for (const m of c.msgs) assert.strictEqual(typeof m.text, 'string');
});

test('a group thread keeps user_count > 1 (ingest skips it)', () => {
  const c = toCapture({ igId: IG, conversation: conv([ME, HER, { id: '9000000000002', username: 'other' }]), messages: [msg({ message: 'x' })] });
  assert.strictEqual(c.user_count, 2);
});

test('no usable other participant -> null', () => {
  assert.strictEqual(toCapture({ igId: IG, conversation: conv([ME, { id: '9000000000003' }]), messages: [msg({ message: 'x' })] }), null);
  assert.strictEqual(toCapture({ igId: IG, conversation: conv([ME]), messages: [] }), null);
  assert.strictEqual(toCapture({ igId: IG, conversation: { id: 'x' }, messages: [] }), null);
});

test('unreadable created_time drops that message, not the capture', () => {
  const c = toCapture({ igId: IG, conversation: conv([ME, HER]), messages: [msg({ created_time: 'bad', message: 'x' }), msg({ message: 'ok' })] });
  assert.deepStrictEqual(c.msgs.map((m) => m.text), ['ok']);
});
