const P = require('../../_shared/lib/paths');
const fs = require('fs');
const path = require('path');
const merged = JSON.parse(fs.readFileSync(path.join(P.POST_ENGAGEMENT, 'merged.json'), 'utf8'));
const csv = fs.readFileSync(P.TICKETS_CSV, 'utf8');
const multi = merged.filter(r => r.posts_engaged >= 2);

function esc(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const qualified = multi.filter(r => {
  const pattern = '^"?' + esc(r.handle) + '"?,';
  const re = new RegExp(pattern, 'im');
  return re.test(csv);
});

qualified.sort((a, b) => b.posts_engaged - a.posts_engaged);
console.log('Multi-post engagers WITH a ticket:', qualified.length);
const top15 = qualified.slice(0, 15);
top15.forEach((r, i) => console.log((i + 1) + '.', r.handle, '-', r.display_name || '(no display name)', '-', r.posts_engaged, 'posts'));
