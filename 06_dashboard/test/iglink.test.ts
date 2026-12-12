// Instagram links open the Instagram app on phones (Edgar 2026-12-06). Pure.
import { test } from 'node:test';
import assert from 'node:assert';
import { igLink } from '../src/web/iglink.ts';

const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1';
const PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36';
const PROFILE = 'https://www.instagram.com/fake.user_1/';
const THREAD = 'https://www.instagram.com/direct/t/1234567890/';

test('Android: an intent that opens the Instagram app, with the web page as fallback; no new tab', () => {
  const p = igLink(PROFILE, ANDROID);
  assert.strictEqual(p.href, `intent://www.instagram.com/fake.user_1/#Intent;package=com.instagram.android;scheme=https;S.browser_fallback_url=${encodeURIComponent(PROFILE)};end`);
  assert.strictEqual(p.target, undefined);
  assert.ok(igLink(THREAD, ANDROID).href.startsWith('intent://www.instagram.com/direct/t/1234567890/#Intent;'));
});

test('iPhone: a profile opens with the app scheme; a chat link stays a same-tab universal link (iOS hands it to the app)', () => {
  assert.deepStrictEqual(igLink(PROFILE, IPHONE), { href: 'instagram://user?username=fake.user_1' });
  assert.deepStrictEqual(igLink(THREAD, IPHONE), { href: THREAD });
});

test('computer, or a link that is not Instagram: unchanged, in a new tab', () => {
  assert.deepStrictEqual(igLink(PROFILE, PC), { href: PROFILE, target: '_blank' });
  assert.deepStrictEqual(igLink('https://example.com/x', ANDROID), { href: 'https://example.com/x', target: '_blank' });
});

test('phone + a chat link + the handle: opens the profile (the app ignores chat links); computers keep the chat', () => {
  assert.deepStrictEqual(igLink(THREAD, IPHONE, 'fake.user_1'), { href: 'instagram://user?username=fake.user_1' });
  assert.ok(igLink(THREAD, ANDROID, 'fake.user_1').href.startsWith('intent://www.instagram.com/fake.user_1/#Intent;'));
  assert.deepStrictEqual(igLink(THREAD, PC, 'fake.user_1'), { href: THREAD, target: '_blank' });
  assert.deepStrictEqual(igLink(THREAD, IPHONE, 'bad handle!'), { href: THREAD }, 'no usable handle: unchanged');
});

test('dmLink (Edgar 2026-12-11): Welcome on a phone opens the chat with that person in the app; a bad handle opens nothing', async () => {
  const { dmLink } = await import('../src/web/iglink.ts');
  assert.strictEqual(dmLink('fake.user_1', ANDROID)!.href, `intent://ig.me/m/fake.user_1#Intent;package=com.instagram.android;scheme=https;S.browser_fallback_url=${encodeURIComponent('https://ig.me/m/fake.user_1')};end`);
  assert.deepStrictEqual(dmLink('fake.user_1', IPHONE), { href: 'https://ig.me/m/fake.user_1' });
  assert.deepStrictEqual(dmLink('fake.user_1', PC), { href: 'https://ig.me/m/fake.user_1', target: '_blank' });
  assert.strictEqual(dmLink('bad/handle', IPHONE), null);
});
