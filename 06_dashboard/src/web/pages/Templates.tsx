// Content (was Templates; Edgar 2026-12-09): picture cards only, never a template on its own. The Welcome DM on her CRM
// mark, then her posts: swipe right for the outbound side (the Killshot's numbers and messages, Copy, Edit), left for
// the post's numbers. A post with no Killshot offers "Choose its Killshot" (Templates.post_id) or a new one for it.
// Same message rules as the PC (the server checks them).
import { useEffect, useState } from 'react';
import { load as loadCached, peek, isStale, post, type Template, type PostStats, type PostCard } from '../api.ts';
import { Banner, Icon, LargeTitle, Loading, Sheet, SheetButton, niceDate, useToast } from '../ui.tsx';
import { igLink } from '../iglink.ts';
import { BrandThumb, Carousel, PAGE, PostStats as PostNumbers, Thumb, titleOf, typeOf } from './Content.tsx';

export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* older iOS, or not allowed */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); document.body.removeChild(ta);
    return ok;
  } catch { return false; }
}

function Bubble({ text }: { text: string }) {
  return (
    <p className="flex-1 min-w-0 bg-brand-soft rounded-[18px] rounded-bl-[6px] px-3.5 py-2 text-[16px] leading-[21px] whitespace-pre-wrap break-words">
      {text.split(/(\bNAME\b)/).map((p, i) => (p === 'NAME' ? <span key={i} className="px-1 rounded bg-brand font-semibold">NAME</span> : p))}
    </p>
  );
}

function Message({ text, n, of }: { text: string; n: number; of: number }) {
  const toast = useToast();
  return (
    <div className="px-4 py-3">
      {of > 1 && <p className="text-[13px] text-muted mb-1">Message {n} of {of}</p>}
      <div className="flex items-start gap-3">
        <Bubble text={text} />
        <button type="button" onClick={async () => { const ok = await copyText(text); toast(ok ? 'Copied' : 'Could not copy: press and hold the text instead', ok ? 'ok' : 'bad'); }}
          aria-label={`Copy message ${n}`} className="shrink-0 min-w-11 min-h-11 px-3 rounded-full bg-page text-ink text-[15px] font-medium flex items-center gap-1.5 pressable cursor-pointer">
          <Icon name="copy" className="w-4 h-4" /><span className="max-[359px]:hidden">Copy</span>
        </button>
      </div>
    </div>
  );
}

// The outbound numbers for one template. Engaged / qualified come from the likers scan; '–' until it has run. The
// post's own numbers (reach, views…) are on its thumbnail.
function Stats({ s, welcome }: { s: PostStats | null; welcome: boolean }) {
  const v = (x: number | null | undefined, suffix = '') => (x === null || x === undefined ? '–' : `${x}${suffix}`);
  const tiles: [string, string][] = welcome
    ? [['Sent', v(s?.outbounds)], ['Replies', v(s?.replies)], ['Reply rate', v(s?.response_rate, '%')]]
    : [['Sent', v(s?.outbounds)], ['Replies', v(s?.replies)], ['Reply rate', v(s?.response_rate, '%')], ['Calls', v(s?.calls_booked)], ['Engaged', v(s?.engaged)], ['Qualified', v(s?.qualified)]];
  return (
    <div className="grid grid-cols-3 border-y border-line">
      {tiles.map(([label, val], i) => (
        <div key={label} className={`py-3 text-center ${i % 3 ? 'border-l border-line' : ''} ${i >= 3 ? 'border-t border-line' : ''}`}>
          <p className={`disp text-[24px] font-extrabold leading-7 ${val === '–' ? 'text-muted' : ''}`}>{val}</p>
          <p className="eyebrow !text-[10.5px] !tracking-[.08em] mt-0.5">{label}</p>
        </div>
      ))}
    </div>
  );
}

// The editor for an existing template (slots) or a new Killshot (name + slots).
function Editor({ initial, welcome, isNew, onCancel, onSave }: { initial: string[]; welcome: boolean; isNew?: boolean; onCancel: () => void; onSave: (name: string, msgs: string[]) => Promise<void> }) {
  const n = welcome ? 2 : 3;
  const [name, setName] = useState('');
  const [msgs, setMsgs] = useState(() => Array.from({ length: n }, (_, i) => initial[i] || ''));
  const [busy, setBusy] = useState(false);
  const set = (i: number, v: string) => setMsgs((m) => m.map((x, j) => (j === i ? v : x)));
  return (
    <div className="p-3 flex flex-col gap-2">
      {isNew && (
        <>
          <label htmlFor="tpl-name" className="text-[13px] text-muted px-1">Post name</label>
          <input id="tpl-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="e.g. Christmas cookies post"
            className="w-full min-h-11 rounded-[10px] bg-page px-3 text-[17px] outline-none focus-visible:ring-2 focus-visible:ring-ink" />
        </>
      )}
      {msgs.map((m, i) => (
        <div key={i}>
          <label htmlFor={`tpl-m${i}`} className="text-[13px] text-muted px-1">Message {i + 1}{i === 2 ? ' (optional)' : ''}</label>
          <textarea id={`tpl-m${i}`} value={m} maxLength={1000} rows={3} onChange={(e) => set(i, e.target.value)}
            className="w-full mt-1 resize-none rounded-[10px] bg-page px-3 py-2 text-[16px] leading-[21px] outline-none focus-visible:ring-2 focus-visible:ring-ink" />
        </div>
      ))}
      <p className="text-[13px] text-muted px-1">Write NAME where her first name goes (once per message). New wording counts from the next morning or end-of-shift run.</p>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={onCancel} disabled={busy} className="min-h-11 rounded-[10px] bg-page text-ink font-medium pressable cursor-pointer">Cancel</button>
        <button type="button" disabled={busy || (isNew && !name.trim())} onClick={async () => { setBusy(true); try { await onSave(name, msgs); } finally { setBusy(false); } }}
          className="min-h-11 rounded-[10px] bg-brand text-ink font-semibold pressable cursor-pointer disabled:opacity-40">{isNew ? 'Add template' : 'Save'}</button>
      </div>
    </div>
  );
}

// The outbound side of a card: the template's numbers and messages (scrolls inside the card), or the way to link one.
function Outbound({ x, onEdit, children }: { x?: Template; onEdit?: () => void; children?: React.ReactNode }) {
  return (
    <div className="relative bg-white pb-12">
      <div className="flex items-center gap-2 px-4 pt-3.5 pb-2.5">
        <span className={`h-7 px-2.5 rounded-full text-[12px] font-bold flex items-center gap-1 shrink-0 ${x?.kind === 'welcome' ? 'bg-brand text-ink' : 'bg-ink text-brand'}`}>
          <Icon name={x?.kind === 'welcome' ? 'send' : 'crosshair'} className="w-[13px] h-[13px]" />{x?.kind === 'welcome' ? 'Welcome DM' : 'Killshot'}
        </span>
        <span className="text-[14px] font-semibold truncate flex-1 min-w-0">{x?.template_id || 'Outbound'}</span>
        {x && onEdit && (
          <button type="button" onClick={onEdit} className="shrink-0 min-h-9 px-2.5 -mr-1 rounded-full text-[14px] font-semibold flex items-center gap-1 pressable cursor-pointer">
            <Icon name="pencil" className="w-4 h-4" />Edit
          </button>
        )}
      </div>
      {x ? (
        <>
          <Stats s={x.stats} welcome={x.kind === 'welcome'} />
          <div className="divide-y divide-line">{x.messages.map((m, i) => <Message key={i} text={m} n={i + 1} of={x.messages.length} />)}</div>
          {x.stats && x.stats.engagement_at && <p className="px-4 pb-2 text-[13px] text-muted">Likers scanned {niceDate(x.stats.engagement_at)}.</p>}
        </>
      ) : null}
      {children}
    </div>
  );
}

export function TemplatesPage() {
  const [t, setT] = useState<Template[] | null>(() => peek<{ templates: Template[] }>('/api/templates')?.templates ?? null);
  const [posts, setPosts] = useState<PostCard[] | null>(() => peek<{ posts: PostCard[] }>('/api/posts')?.posts ?? null);
  const [postsErr, setPostsErr] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [err, setErr] = useState('');
  const [editing, setEditing] = useState<Template | null>(null);
  const [adding, setAdding] = useState<PostCard | null>(null); // a new Killshot for this post
  const [choosing, setChoosing] = useState<PostCard | null>(null);
  const toast = useToast();
  const load = () => loadCached<{ templates: Template[] }>('/api/templates').then((x) => setT(x.templates)).catch((e) => { if (!isStale(e)) setErr(String(e.message)); });
  useEffect(() => {
    void load();
    loadCached<{ posts: PostCard[] }>('/api/posts').then((x) => setPosts(x.posts)).catch((e) => { if (!isStale(e)) setPostsErr(true); });
  }, []);
  if (err) return <div className="px-safe pt-safe pt-6"><Banner tone="bad">{err}</Banner></div>;
  if (!t) return <Loading />;

  const save = async (x: Template, msgs: string[]) => {
    try {
      await post(`/api/templates/${encodeURIComponent(x.template_id)}/edit`, { messages: msgs, seen: x.slots });
      toast('Template saved'); setEditing(null); await load();
    } catch (e) { toast(String((e as Error).message), 'bad'); }
  };
  // Link (or unlink, post_id '') a Killshot and a post: on screen at once, saved in the background.
  const link = async (x: Template, postId: string) => {
    setT((cur) => cur && cur.map((y) => (y.template_id === x.template_id ? { ...y, post_id: postId } : y)));
    toast(postId ? `Linked · ${x.template_id}` : `Unlinked · ${x.template_id}`);
    try { await post(`/api/templates/${encodeURIComponent(x.template_id)}/post`, { post_id: postId, seen: x.post_id }); await load(); } catch (e) { toast(`Not saved: ${String((e as Error).message)}`, 'bad'); await load(); }
  };
  // A new Killshot, made from a post's card and linked to that post.
  const add = async (p: PostCard, name: string, msgs: string[]) => {
    try {
      await post('/api/templates/new', { name: name.trim(), messages: msgs });
      await post(`/api/templates/${encodeURIComponent(name.trim())}/post`, { post_id: p.post_id, seen: '' });
      toast('Killshot added'); setAdding(null); await load();
    } catch (e) { toast(String((e as Error).message), 'bad'); await load(); }
  };

  const welcome = t.filter((x) => x.kind === 'welcome');
  const kill = t.filter((x) => x.kind !== 'welcome');
  const postIds = new Set((posts || []).map((p) => p.post_id));
  const unlinked = kill.filter((x) => !x.post_id || (posts && !postIds.has(x.post_id)));
  const caption = (title: string, sub: string, right?: React.ReactNode) => (
    <div className="flex items-center gap-3 px-4 pt-3.5 pb-3.5">
      <div className="min-w-0 flex-1">
        <p className="text-[16px] leading-[21px] font-bold truncate">{title}</p>
        <p className="text-[13px] text-muted">{sub}</p>
      </div>
      {right}
    </div>
  );
  const welcomeCard = (x: Template) => (
    <section key={x.template_id} className="mb-7">
      <div className="card overflow-hidden">
        <Carousel start={1} labels={['Outbound', 'Welcome DM']} slides={[<Outbound x={x} onEdit={() => setEditing(x)} />, <BrandThumb />]} />
        {caption(x.template_id, 'Welcome DM · swipe right for its numbers and messages')}
      </div>
    </section>
  );
  const postCard = (p: PostCard) => {
    const k = kill.find((x) => x.post_id === p.post_id);
    const open = igLink(p.permalink);
    const outbound = k
      ? <Outbound x={k} onEdit={() => setEditing(k)}><button type="button" onClick={() => void link(k, '')} className="w-full min-h-11 border-t border-line text-[14px] text-muted pressable cursor-pointer">Not this post's Killshot? Unlink it</button></Outbound>
      : (
        <Outbound>
          <div className="px-4 pt-6 text-center">
            <p className="text-[15px] text-muted">No Killshot for this post yet.</p>
            <button type="button" onClick={() => setChoosing(p)} className="mt-4 min-h-11 px-4 rounded-full bg-brand text-ink text-[15px] font-bold inline-flex items-center gap-1.5 pressable cursor-pointer">
              <Icon name="link" className="w-4 h-4" />Choose its Killshot
            </button>
          </div>
        </Outbound>
      );
    return (
      <section key={p.post_id} className="mb-7">
        <div className="card overflow-hidden">
          <Carousel start={1} labels={['Outbound', 'Post', 'Stats']} slides={[outbound, <Thumb p={p} />, <PostNumbers p={p} />]} />
          {caption(titleOf(p), `${niceDate(p.posted_at)} · ${typeOf(p)}${k ? ` · Killshot: ${k.template_id}` : ''}`,
            <a href={open.href} target={open.target} rel="noopener noreferrer" aria-label="Open in Instagram" className="w-10 h-10 rounded-full bg-fill grid place-items-center shrink-0 pressable"><Icon name="external" className="w-[18px] h-[18px]" /></a>)}
        </div>
      </section>
    );
  };
  const head = (title: string, sub: string) => (
    <div className="mt-2 mb-3">
      <div className="flex items-center gap-2.5">
        <span aria-hidden="true" className="w-1.5 h-[18px] rounded-full bg-brand" />
        <h2 className="disp flex-1 text-[22px] leading-[24px] font-extrabold uppercase tracking-[.02em]">{title}</h2>
      </div>
      <p className="text-[14px] text-muted mt-1">{sub}</p>
    </div>
  );
  return (
    <div className="pb-28">
      <LargeTitle title="Content" sub="Her posts and the messages that go with them" />
      <div className="px-safe">
        <p className="text-[15px] text-muted mb-5">Swipe right on a picture for the outbound messages and their numbers, left for the post's own numbers. Swap <span className="px-1 rounded bg-brand text-ink font-semibold">NAME</span> for her first name before sending.</p>
        {welcome.map(welcomeCard)}
        {head('Her posts', 'Each Killshot is for people who liked that post.')}
        {postsErr ? <p className="text-[15px] text-muted mb-6">Her posts could not be loaded just now.</p>
          : !posts ? <p className="text-[15px] text-muted mb-6">Loading her posts…</p>
            : !posts.length ? <p className="text-[15px] text-muted mb-6">No posts yet. They appear after the morning post numbers run.</p>
              : (
                <>
                  {posts.slice(0, shown).map(postCard)}
                  {shown < posts.length && (
                    <button type="button" onClick={() => setShown((n) => n + PAGE)} className="w-full min-h-11 mb-8 rounded-full bg-white text-ink text-[15px] font-semibold pressable cursor-pointer">Load more posts</button>
                  )}
                </>
              )}
      </div>
      <Sheet open={!!choosing} onClose={() => setChoosing(null)} title="Which Killshot is for this post?" message={choosing ? titleOf(choosing) : ''}>
        {unlinked.map((x) => <SheetButton key={x.template_id} onClick={() => { const p = choosing; setChoosing(null); if (p) void link(x, p.post_id); }}>{x.template_id}</SheetButton>)}
        <SheetButton tone="accent" onClick={() => { const p = choosing; setChoosing(null); setAdding(p); }}><Icon name="plus" className="w-4 h-4" />New Killshot for this post</SheetButton>
      </Sheet>
      <Sheet open={!!editing} onClose={() => setEditing(null)} title={editing ? `Edit · ${editing.template_id}` : ''}>
        {editing && <Editor initial={editing.slots} welcome={editing.kind === 'welcome'} onCancel={() => setEditing(null)} onSave={(_, m) => save(editing, m)} />}
      </Sheet>
      <Sheet open={!!adding} onClose={() => setAdding(null)} title="New Killshot" message={adding ? titleOf(adding) : ''}>
        {adding && <Editor initial={[]} welcome={false} isNew onCancel={() => setAdding(null)} onSave={(name, m) => add(adding, name, m)} />}
      </Sheet>
    </div>
  );
}
