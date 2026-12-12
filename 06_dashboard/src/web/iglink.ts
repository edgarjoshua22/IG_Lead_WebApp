// Instagram links open the Instagram app on phones (Edgar 2026-12-06); computers keep a new browser tab. Pure.
const IG = /^https:\/\/www\.instagram\.com\/(.+)$/;
// handle: the lead's username. The phone app does not open chat links (direct/t/...: it lands on its home screen, Edgar
// 2026-12-09), so on a phone a chat link with a known handle opens the profile instead (Message is one tap from there).
export function igLink(url: string, ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent, handle?: string): { href: string; target?: string } {
  const phone = /Android|iPhone|iPad|iPod/i.test(ua);
  if (phone && /^https:\/\/www\.instagram\.com\/direct\//.test(url) && handle && /^[A-Za-z0-9._]{1,30}$/.test(handle)) url = `https://www.instagram.com/${handle}/`;
  const m = IG.exec(url);
  if (m && /Android/i.test(ua)) return { href: `intent://www.instagram.com/${m[1]}#Intent;package=com.instagram.android;scheme=https;S.browser_fallback_url=${encodeURIComponent(url)};end` };
  if (m && /iPhone|iPad|iPod/i.test(ua)) {
    const user = /^([A-Za-z0-9._]{1,30})\/?$/.exec(m[1]);
    return { href: user ? `instagram://user?username=${user[1]}` : url }; // a chat link: same-tab universal link
  }
  return { href: url, target: '_blank' };
}

// Instagram's public embed page for a post or reel (Content section, 2026-12-09): the picture, or the reel playing in
// place, with no token and no API call.
export const embedUrl = (shortcode: string) => `https://www.instagram.com/p/${encodeURIComponent(shortcode)}/embed/`;

// The chat with one person (Edgar 2026-12-11: Welcome on a phone goes straight to her inbox with that person). Meta's
// ig.me/m/<username> link; Android gets the app intent like igLink, iPhone the same-tab universal link.
export function dmLink(handle: string, ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): { href: string; target?: string } | null {
  if (!/^[A-Za-z0-9._]{1,30}$/.test(handle)) return null;
  const url = `https://ig.me/m/${handle}`;
  if (/Android/i.test(ua)) return { href: `intent://ig.me/m/${handle}#Intent;package=com.instagram.android;scheme=https;S.browser_fallback_url=${encodeURIComponent(url)};end` };
  if (/iPhone|iPad|iPod/i.test(ua)) return { href: url };
  return { href: url, target: '_blank' };
}
