// Metricook web client. Plain ES modules, no build step. All user content is rendered with textContent.
const S = { me: null, brand: null, networks: [], planned: [], accounts: [], view: 'planner', cal: { mode: 'month', date: new Date() } };
const $app = document.getElementById('app');
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const INITIAL = { bluesky: 'B', mastodon: 'M', telegram: 'T', x: 'X', linkedin: 'in', facebook: 'f', instagram: 'IG', tiktok: 'TT', youtube: 'YT', pinterest: 'P', threads: '@', gbp: 'G' };

// ---------- tiny DOM helper ----------
/** replaceChildren that flattens arrays and skips null/false (plain replaceChildren would print them). */
function fill(el, ...kids) { el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false)); return el; }
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
const netInfo = (id) => S.networks.find((n) => n.id === id) || S.planned.find((n) => n.id === id) || { name: id, color: '#888' };
const netBadge = (id) => h('span', { class: 'net', style: `background:${netInfo(id).color || '#888'}`, title: netInfo(id).name }, INITIAL[id] || id[0].toUpperCase());
const initialAv = (name, net, sz) => h('span', { class: 'av', style: `width:${sz}px;height:${sz}px;font-size:${Math.round(sz / 2.6)}px;background:${netInfo(net).color}` }, (name || '?')[0].toUpperCase());
/** Profile picture with a fallback to the initial when the image fails to load. */
const pic = (url, name, net, sz = 34) => (url ? h('img', { src: url, alt: '', referrerpolicy: 'no-referrer', style: `width:${sz}px;height:${sz}px`, onerror: (e) => e.target.replaceWith(initialAv(name, net, sz)) }) : initialAv(name, net, sz));
const avatar = (a, sz = 34) => h('span', { class: 'avatar' }, pic(a.avatar, a.display_name || a.handle, a.network, sz), netBadge(a.network));
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : null);
const pill = (st) => h('span', { class: `pill st-${st}` }, st === 'pending_approval' ? 'needs approval' : st);
const fmtDT = (iso) => iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const fmtN = (n) => n == null ? '—' : Intl.NumberFormat(undefined, { notation: n > 9999 ? 'compact' : 'standard' }).format(n);
function toast(msg, bad) { const t = h('div', { class: 'toast' + (bad ? ' bad' : '') }, msg); document.getElementById('toasts').append(t); setTimeout(() => t.remove(), bad ? 7000 : 3500); }
// ---------- theme + icons ----------
const THEME_KEY = 'mc_theme';
const darkMq = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const pref = localStorage.getItem(THEME_KEY) || 'auto';
  document.documentElement.dataset.theme = pref === 'dark' || (pref === 'auto' && darkMq.matches) ? 'dark' : 'light';
}
applyTheme(); darkMq.addEventListener?.('change', applyTheme);
const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/>',
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5h13L22 12v7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-7z"/>',
  planner: '<rect x="3" y="4.5" width="18" height="16.5" rx="2"/><path d="M16 2.5v4M8 2.5v4M3 10h18"/><path d="M8 14h2M14 14h2M8 17.5h2"/>',
  posts: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
  growth: '<path d="M12 3l2.4 5.6L20 11l-5.6 2.4L12 19l-2.4-5.6L4 11l5.6-2.4z"/><path d="M19 3v4M21 5h-4"/>',
  analytics: '<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 6-7"/>',
  report: '<path d="M6 2h9l5 5v15H6z"/><path d="M15 2v5h5"/><path d="M9 17v-3M12 17v-6M15 17v-4"/>',
  accounts: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  tools: '<path d="M14.7 6.3a4 4 0 0 0 5 5l-9.4 9.4a2.1 2.1 0 0 1-3-3z"/><path d="M14.7 6.3 17 4l3 3-2.3 2.3"/>',
  team: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><circle cx="17.5" cy="9" r="2.5"/><path d="M17 14.5a5 5 0 0 1 4.5 5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  auto: '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
  sync: '<path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5M3 21v-5h5"/>',
  print: '<path d="M6 9V2h12v7"/><rect x="2" y="9" width="20" height="9" rx="2"/><path d="M6 14h12v8H6z"/>',
  sparkle: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/>',
};
function icon(name, size = 18) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'ic'); s.setAttribute('width', size); s.setAttribute('height', size); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = ICONS[name] || ''; return s;
}
function themeToggle() {
  const pref = localStorage.getItem(THEME_KEY) || 'auto';
  return h('div', { class: 'theme-seg', role: 'group', 'aria-label': 'Theme' }, [['light', 'sun', 'Light'], ['auto', 'auto', 'System'], ['dark', 'moon', 'Dark']].map(([v, ic, label]) =>
    h('button', { class: pref === v ? 'on' : '', title: `${label} theme`, 'aria-pressed': String(pref === v), onclick: (e) => {
      localStorage.setItem(THEME_KEY, v); applyTheme(); e.currentTarget.parentNode.querySelectorAll('button').forEach((b) => b.classList.remove('on')); e.currentTarget.classList.add('on');
    } }, icon(ic, 15))));
}
const pct = (cur, prev) => {
  if (!prev) return cur ? h('span', { class: 'delta up' }, 'new') : null;
  const d = Math.round(((cur - prev) / prev) * 100);
  return h('span', { class: `delta ${d > 0 ? 'up' : d < 0 ? 'down' : 'flat'}`, title: `Previous period: ${fmtN(prev)}` }, `${d > 0 ? '▲' : d < 0 ? '▼' : '•'} ${Math.abs(d)}%`);
};
const ago = (iso) => { const s = (Date.now() - Date.parse(iso)) / 1000; if (s < 60) return 'now'; if (s < 3600) return `${Math.floor(s / 60)}m`; if (s < 86400) return `${Math.floor(s / 3600)}h`; return `${Math.floor(s / 86400)}d`; };
async function refreshInboxBadge() {
  try {
    const d = await api('GET', B('/inbox?status=open'));
    const n = d.items.filter((i) => !i.is_read).length;
    const el = document.querySelector('.nav a[href="#/inbox"] .count');
    if (el) { el.textContent = n > 99 ? '99+' : String(n); el.style.display = n ? '' : 'none'; }
  } catch { /* badge is optional */ }
}

// ---------- inbox ----------
async function viewInbox(main) {
  const qs = new URLSearchParams(location.hash.split('?')[1]);
  const st = qs.get('s') || 'open'; const net = qs.get('n') || ''; const mine = qs.get('mine') === '1';
  const d = await api('GET', B(`/inbox?status=${st}${net ? `&network=${net}` : ''}${mine ? '&mine=1' : ''}`));
  const members = (await api('GET', B('/members')).catch(() => ({ members: [] }))).members;
  const go = (o) => { const p = new URLSearchParams({ s: st, n: net, mine: mine ? '1' : '', ...o }); for (const [k, v] of [...p]) if (!v) p.delete(k); location.hash = `#/inbox?${p}`; };
  const syncBtn = h('button', { class: 'btn', onclick: async (e) => { const btn = e.currentTarget;
    btn.disabled = true;
    try { const r = await api('POST', B('/inbox/sync'), {}); const added = r.results.reduce((s, x) => s + (x.added || 0), 0); const bad = r.results.filter((x) => !x.ok);
      toast(bad.length ? `${added} new · ${bad.length} error(s): ${bad[0].network}: ${bad[0].error}` : `${added} new message(s)`, !!bad.length); render(); }
    catch (x) { toast(x.message, true); btn.disabled = false; }
  } }, icon('sync', 16), 'Sync now');
  main.append(h('div', { class: 'top' }, h('h1', {}, 'Inbox'),
    h('div', { class: 'row' }, h('div', { class: 'seg' }, [['open', 'Open'], ['done', 'Done'], ['all', 'All']].map(([k, l]) => h('button', { class: st === k ? 'on' : '', onclick: () => go({ s: k }) }, l))),
      h('select', { style: 'width:auto', onchange: (e) => go({ n: e.target.value }) }, h('option', { value: '' }, 'All networks'),
        [...new Set(d.accounts.filter((a) => a.inbox).map((a) => a.network))].map((n) => h('option', { value: n, selected: n === net }, netInfo(n).name))),
      h('label', { class: 'row', style: 'margin:0;font-weight:550' }, h('input', { type: 'checkbox', checked: mine, onchange: (e) => go({ mine: e.target.checked ? '1' : '' }) }), 'Assigned to me'),
      can('contributor') && syncBtn)),
    h('p', { class: 'sub' }, 'Mentions, replies and comments from every connected network. Reply without leaving Metricook.'));
  const supported = d.accounts.filter((a) => a.inbox);
  if (!supported.length) {
    main.append(h('div', { class: 'card empty' }, h('div', { class: 'big' }, '💬'), h('b', {}, 'No inbox-ready accounts yet.'), h('p', {}, 'Connect X, Bluesky, Mastodon, Facebook, Instagram or YouTube to see your mentions and comments here.'), h('a', { class: 'btn primary', href: '#/accounts' }, 'Connect an account')));
    return;
  }
  const unsupported = d.accounts.filter((a) => !a.inbox);
  if (!d.items.length) {
    main.append(h('div', { class: 'card empty' }, h('div', { class: 'big' }, '🎉'), h('b', {}, st === 'open' ? 'Inbox zero.' : 'Nothing here.'), h('p', {}, 'New messages arrive every 10 minutes (X every 30, because X bills each read). Use Sync now to check right away.')));
  } else {
    const detail = h('div', { class: 'card thread' });
    const list = h('div', { class: 'card list' });
    let active = null;
    const show = async (it, row) => {
      active = it; list.querySelectorAll('.msg').forEach((m) => m.classList.remove('on')); row.classList.add('on'); row.classList.remove('unread');
      if (!it.is_read && can('contributor')) { it.is_read = 1; api('PATCH', `/api/inbox/${it.id}`, { is_read: true }).then(refreshInboxBadge).catch(() => {}); }
      const p = netInfo(it.network);
      const box = h('textarea', { placeholder: `Reply as ${it.account_handle}…`, style: 'min-height:110px' });
      const counter = h('span', { class: 'counter' });
      const upd = () => { const n = countText(it.network, box.value); counter.textContent = `${n}/${p.limit}`; counter.classList.toggle('over', n > p.limit); };
      box.addEventListener('input', upd); upd();
      const sugBox = h('div');
      fill(detail,
        h('div', { class: 'row between' }, h('div', { class: 'row' }, h('span', { class: 'av', style: `width:40px;height:40px;font-size:16px;background:${p.color}` }, (it.author_name || it.author_handle || '?')[0].toUpperCase()),
          h('div', {}, h('b', {}, it.author_name || it.author_handle), h('div', { class: 'small muted' }, [it.author_handle, `${p.name} ${it.kind}`, `to ${it.account_handle}`, fmtDT(it.created_at)].filter(Boolean).join(' · ')))),
          h('div', { class: 'row' }, h('span', { class: `pill st-${it.status}` }, it.status), safeUrl(it.url) && h('a', { class: 'btn sm', href: safeUrl(it.url), target: '_blank', rel: 'noopener noreferrer' }, 'Open ↗'))),
        h('div', { class: 'bubble' }, it.text || '(no text)'),
        it.replied_at && h('div', { class: 'bubble mine' }, h('div', { class: 'small muted' }, `You replied ${fmtDT(it.replied_at)}`), safeUrl(it.reply_url) && h('a', { href: safeUrl(it.reply_url), target: '_blank', rel: 'noopener noreferrer' }, 'View reply ↗')),
        can('editor') ? [box, h('div', { class: 'row between', style: 'margin-top:8px' }, counter, h('div', { class: 'row' },
          h('button', { class: 'btn sm', onclick: async (e) => { const btn = e.currentTarget;
            btn.disabled = true; fill(sugBox, h('div', { class: 'small muted', style: 'margin-top:8px' }, 'Writing suggestions…'));
            try { const r = await api('POST', `/api/inbox/${it.id}/suggest`, {});
              fill(sugBox, h('div', { class: 'ai-box' }, h('div', { class: 'small muted' }, r.source === 'claude' ? 'AI suggestions. Click one to use it.' : 'Quick replies (set ANTHROPIC_API_KEY for AI-written ones). Click to use.'),
                r.suggestions.map((s) => h('div', { class: 's', style: 'cursor:pointer', onclick: () => { box.value = s; upd(); box.focus(); } }, s)))); }
            catch (x) { fill(sugBox, h('div', { class: 'err' }, x.message)); }
            btn.disabled = false;
          } }, icon('sparkle', 14), 'Suggest replies'),
          h('button', { class: 'btn primary sm', onclick: async (e) => { const btn = e.currentTarget;
            if (!box.value.trim()) return toast('Write a reply first', true);
            btn.disabled = true;
            try { await api('POST', `/api/inbox/${it.id}/reply`, { text: box.value }); toast(`Replied on ${p.name}`); render(); }
            catch (x) { toast(x.message, true); btn.disabled = false; }
          } }, 'Send reply'))), sugBox] : h('p', { class: 'small muted' }, 'Editors and above can reply. You can still assign and close messages.'),
        can('contributor') && h('div', { class: 'row', style: 'margin-top:16px;padding-top:14px;border-top:1px solid var(--line)' },
          h('span', { class: 'small muted' }, 'Assign to'),
          h('select', { style: 'width:auto', onchange: async (e) => { await api('PATCH', `/api/inbox/${it.id}`, { assigned_to: e.target.value || null }); it.assigned_to = e.target.value; toast('Assigned'); } },
            h('option', { value: '' }, 'Nobody'), members.map((m) => h('option', { value: m.id, selected: m.id === it.assigned_to }, m.name))),
          h('button', { class: 'btn sm', onclick: async () => { await api('PATCH', `/api/inbox/${it.id}`, { status: it.status === 'done' ? 'open' : 'done' }); toast(it.status === 'done' ? 'Reopened' : 'Marked done'); render(); } }, it.status === 'done' ? 'Reopen' : '✓ Mark done')));
    };
    for (const it of d.items) {
      const p = netInfo(it.network);
      const row = h('div', { class: `msg${it.is_read ? '' : ' unread'}`, tabindex: '0', onclick: () => show(it, row), onkeydown: (e) => { if (e.key === 'Enter') show(it, row); } },
        h('span', { class: 'avatar' }, pic(it.author_avatar, it.author_name || it.author_handle, it.network), netBadge(it.network)),
        h('div', { style: 'min-width:0;flex:1' }, h('div', { class: 'row between who' }, h('b', { style: 'font-size:13px' }, it.author_name || it.author_handle), h('span', { class: 'small muted' }, ago(it.created_at))),
          h('div', { class: 'txt' }, it.text), h('div', { class: 'small muted', style: 'margin-top:3px' }, `${it.kind} · ${it.account_handle}`, it.assignee_name ? ` · → ${it.assignee_name}` : '', it.replied_at ? ' · replied' : '')));
      list.append(row);
    }
    main.append(h('div', { class: 'inbox' }, list, detail));
    show(d.items[0], list.firstChild);
  }
  if (unsupported.length) main.append(h('p', { class: 'small muted', style: 'margin-top:14px' }, `Not in the inbox: ${unsupported.map((a) => `${netInfo(a.network).name} (${a.handle})`).join(', ')}. LinkedIn and TikTok do not let third-party apps read comments without partner approval; Telegram bots only see their own chats.`));
}

// ---------- report ----------
async function viewReport(main) {
  const days = Number(new URLSearchParams(location.hash.split('?')[1]).get('d')) || 30;
  const a = await api('GET', B(`/analytics?days=${days}`));
  const range = `${new Date(Date.now() - days * 864e5).toLocaleDateString(undefined, { dateStyle: 'medium' })} – ${new Date().toLocaleDateString(undefined, { dateStyle: 'medium' })}`;
  main.append(h('div', { class: 'top no-print' }, h('h1', {}, 'Report'),
    h('div', { class: 'row' }, h('div', { class: 'seg' }, [7, 30, 90].map((d) => h('button', { class: d === days ? 'on' : '', onclick: () => { location.hash = `#/report?d=${d}`; } }, `${d} days`))),
      h('button', { class: 'btn primary', onclick: () => window.print() }, icon('print', 16), 'Save as PDF / Print'))),
    h('p', { class: 'sub no-print' }, 'A client-ready summary. Use “Save as PDF” in the print dialog to send it.'));
  const eng = (x) => (x.likes || 0) + (x.reposts || 0) + (x.replies || 0);
  const rate = a.totals.views ? `${((a.totals.engagement / a.totals.views) * 100).toFixed(2)}%` : '—';
  const best = a.bestTimes[0];
  main.append(h('div', { class: 'report' },
    h('div', { class: 'head' }, h('div', {}, h('div', { class: 'small muted', style: 'text-transform:uppercase;letter-spacing:.08em;font-weight:700' }, 'Social media performance report'), h('h1', { style: 'margin:4px 0 0;font-size:28px' }, a.brand?.name || S.brand.name)),
      h('div', { style: 'text-align:right' }, h('b', {}, `Last ${days} days`), h('div', { class: 'small muted' }, range))),
    h('div', { class: 'grid g4' }, [['Posts published', a.totals.posts, a.previous?.posts], ['Engagements', a.totals.engagement, a.previous?.engagement], ['Views', a.totals.views, a.previous?.views], ['Audience', a.totals.followers]].map(([l, v, prev]) =>
      h('div', { class: 'card kpi' }, h('div', { class: 'l' }, l), h('div', { class: 'v' }, fmtN(v), prev != null && pct(v, prev))))),
    h('h2', {}, 'Highlights'),
    h('ul', {},
      h('li', {}, `${a.totals.posts} posts published across ${a.byNetwork.length} network(s), with ${fmtN(a.totals.engagement)} engagements${a.previous ? ` (previous ${days} days: ${fmtN(a.previous.engagement)})` : ''}.`),
      a.totals.views ? h('li', {}, `Engagement rate on measured views: ${rate}.`) : null,
      // With no engagement measured, "strongest network" or "top post" would be a guess, so say so instead.
      a.totals.posts && !a.totals.engagement ? h('li', {}, 'No engagement measured yet, so there is no strongest network, best time or top post to report.') : null,
      a.totals.engagement ? h('li', {}, `Strongest network: ${netInfo([...a.byNetwork].sort((x, y) => y.engagement / (y.posts || 1) - x.engagement / (x.posts || 1))[0].network).name} by engagement per post.`) : null,
      best ? h('li', {}, `Best time slot so far: ${WD[best.weekday]} ${String(best.hour).padStart(2, '0')}:00 (${a.tz}), averaging ${best.avg} engagements per post.`) : null,
      a.top[0] && eng(a.top[0]) ? h('li', {}, `Top post: “${a.top[0].body.slice(0, 90)}${a.top[0].body.length > 90 ? '…' : ''}” on ${netInfo(a.top[0].network).name} with ${eng(a.top[0])} engagements.`) : null),
    h('h2', {}, 'By network'),
    a.byNetwork.length ? h('table', {}, h('tr', {}, ['Network', 'Posts', 'Likes', 'Reposts', 'Replies', 'Views', 'Eng./post'].map((c) => h('th', {}, c))),
      a.byNetwork.map((n) => h('tr', {}, h('td', {}, h('span', { class: 'row' }, netBadge(n.network), netInfo(n.network).name)), [n.posts, n.likes, n.reposts, n.replies, n.views || '—', (n.engagement / (n.posts || 1)).toFixed(1)].map((v) => h('td', {}, typeof v === 'number' ? fmtN(v) : v))))) : h('p', { class: 'muted' }, 'No published posts in this period.'),
    h('h2', {}, 'Audience'),
    a.accounts.length ? h('table', {}, h('tr', {}, h('th', {}, 'Account'), h('th', {}, 'Followers'), h('th', {}, 'Change'), h('th', {}, 'Trend')),
      a.accounts.map((ac) => { const hst = ac.history.map((x) => x.followers); const ch = hst.length > 1 ? hst[hst.length - 1] - hst[0] : null;
        return h('tr', {}, h('td', {}, h('span', { class: 'row' }, netBadge(ac.network), ac.handle)), h('td', {}, fmtN(ac.followers)), h('td', {}, ch == null ? '—' : `${ch >= 0 ? '+' : ''}${fmtN(ch)}`), h('td', {}, sparkline(hst))); })) : h('p', { class: 'muted' }, 'No accounts.'),
    h('h2', {}, 'Top posts'),
    a.top.length ? h('table', {}, h('tr', {}, ['Post', 'Network', 'Likes', 'Reposts', 'Replies', 'Views'].map((c) => h('th', {}, c))),
      a.top.slice(0, 8).map((p) => h('tr', {}, h('td', { style: 'max-width:420px' }, p.body.slice(0, 120)), h('td', {}, netInfo(p.network).name), [p.likes, p.reposts, p.replies, p.views].map((v) => h('td', {}, fmtN(v)))))) : h('p', { class: 'muted' }, 'No data yet.'),
    h('p', { class: 'small muted', style: 'margin-top:28px' }, `Generated by Metricook on ${new Date().toLocaleString()}. Figures come from each network's API; LinkedIn and Telegram do not report per-post metrics without partner access.`)));
}

// ---------- tools: snippets, RSS, link in bio ----------
async function viewTools(main) {
  const [snips, feeds, bioRes] = await Promise.all([api('GET', B('/snippets')), api('GET', B('/feeds')), api('GET', B('/bio'))]);
  main.append(h('div', { class: 'top' }, h('h1', {}, 'Tools')), h('p', { class: 'sub' }, 'Reusable hashtag sets, automatic drafts from your blog, and a link-in-bio page.'));
  // snippets
  const sName = h('input', { type: 'text', placeholder: 'Name, e.g. “AI hashtags”' });
  const sBody = h('textarea', { placeholder: '#ai #buildinpublic #startup', style: 'min-height:70px' });
  const snipCard = h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, '# Hashtag sets & snippets'), h('p', { class: 'small muted' }, 'Insert them from the composer with one click.'),
    snips.length ? snips.map((s) => h('div', { class: 'row between', style: 'padding:8px 0;border-bottom:1px solid var(--line)' }, h('div', { style: 'min-width:0' }, h('b', {}, s.name), h('div', { class: 'small muted', style: 'white-space:pre-wrap' }, s.body)),
      can('contributor') && h('button', { class: 'btn sm danger', onclick: async () => { await api('DELETE', `/api/snippets/${s.id}`); render(); } }, 'Delete'))) : h('div', { class: 'muted small' }, 'No snippets yet.'),
    can('contributor') && [h('label', {}, 'New snippet'), sName, h('div', { style: 'height:6px' }), sBody,
      h('button', { class: 'btn primary', style: 'margin-top:8px', onclick: async () => { try { await api('POST', B('/snippets'), { name: sName.value, body: sBody.value }); toast('Snippet saved'); render(); } catch (x) { toast(x.message, true); } } }, 'Save snippet')]);
  // feeds
  const fUrl = h('input', { type: 'url', placeholder: 'https://yourblog.com/feed.xml' });
  const fTpl = h('textarea', { style: 'min-height:64px' }, '{title}\n\n{link}');
  const feedCard = h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, '⟳ RSS to drafts'), h('p', { class: 'small muted' }, 'New articles become drafts every 30 minutes, ready for you to pick accounts and schedule. A new feed imports its 3 latest articles.'),
    feeds.length ? feeds.map((f) => h('div', { class: 'row between', style: 'padding:8px 0;border-bottom:1px solid var(--line)' }, h('div', { style: 'min-width:0' }, h('b', {}, f.title || f.url), h('div', { class: 'small muted', style: 'word-break:break-all' }, f.url),
      h('div', { class: 'small', style: `color:${f.last_error ? 'var(--bad)' : 'var(--muted)'}` }, f.last_error ? `Error: ${f.last_error}` : `Checked ${f.last_checked_at ? fmtDT(f.last_checked_at) : 'never'}`)),
      can('editor') && h('div', { class: 'row' }, h('button', { class: 'btn sm', onclick: async () => { const r = await api('POST', `/api/feeds/${f.id}/check`, {}); toast(r.ok ? `${r.created} new draft(s)` : r.error, !r.ok); render(); } }, 'Check now'),
        h('button', { class: 'btn sm danger', onclick: async () => { await api('DELETE', `/api/feeds/${f.id}`); render(); } }, 'Remove')))) : h('div', { class: 'muted small' }, 'No feeds yet.'),
    can('editor') && [h('label', {}, 'Feed URL'), fUrl, h('label', {}, 'Post template'), fTpl, h('div', { class: 'help' }, 'Use {title} and {link}.'),
      h('button', { class: 'btn primary', style: 'margin-top:8px', onclick: async (e) => { const btn = e.currentTarget; btn.disabled = true; try { const r = await api('POST', B('/feeds'), { url: fUrl.value, template: fTpl.value }); toast(`Added ${r.title || 'feed'}: ${r.created} draft(s)`); render(); } catch (x) { toast(x.message, true); btn.disabled = false; } } }, 'Add feed')]);
  // bio
  const bio = bioRes.bio || { slug: S.brand.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'my-brand', title: S.brand.name, bio: '', links: [{ label: '', url: '' }], showPosts: true, theme: 'dark' };
  const bSlug = h('input', { type: 'text', value: bio.slug }); const bTitle = h('input', { type: 'text', value: bio.title }); const bBio = h('textarea', { style: 'min-height:60px' }, bio.bio);
  const bShow = h('input', { type: 'checkbox', checked: bio.showPosts }); const bTheme = h('select', {}, h('option', { value: 'dark', selected: bio.theme !== 'light' }, 'Dark'), h('option', { value: 'light', selected: bio.theme === 'light' }, 'Light'));
  const links = bio.links.map((l) => ({ ...l })); const linkBox = h('div');
  const drawLinks = () => fill(linkBox, links.map((l, i) => h('div', { class: 'row', style: 'margin:6px 0;flex-wrap:nowrap' }, h('input', { type: 'text', placeholder: 'Label', value: l.label, oninput: (e) => { l.label = e.target.value; } }),
    h('input', { type: 'url', placeholder: 'https://…', value: l.url, oninput: (e) => { l.url = e.target.value; } }), h('button', { class: 'btn sm', title: 'Remove', onclick: () => { links.splice(i, 1); drawLinks(); } }, '×'))),
    links.length < 20 && h('button', { class: 'btn sm', onclick: () => { links.push({ label: '', url: '' }); drawLinks(); } }, '+ Add link'));
  drawLinks();
  const bioCard = h('div', { class: 'card', style: 'grid-column:1/-1' }, h('div', { class: 'row between' }, h('h3', { style: 'margin:0' }, '🔗 Link in bio'), bioRes.url && h('a', { class: 'btn sm', href: bioRes.url, target: '_blank', rel: 'noopener' }, 'Open page ↗')),
    h('p', { class: 'small muted' }, 'One public page for your Instagram, TikTok and X bios, with your links and latest posts.'),
    h('div', { class: 'grid g2' }, h('div', {}, h('label', {}, 'Address'), h('div', { class: 'row', style: 'flex-wrap:nowrap' }, h('span', { class: 'small muted', style: 'white-space:nowrap' }, `${S.me.features.publicUrl}/bio/`), bSlug),
      h('label', {}, 'Title'), bTitle, h('label', {}, 'Short bio'), bBio, h('label', {}, 'Theme'), bTheme, h('label', { class: 'row', style: 'font-weight:550' }, bShow, 'Show my latest published posts')),
      h('div', {}, h('label', {}, 'Links'), linkBox)),
    can('admin') ? h('button', { class: 'btn primary', style: 'margin-top:12px', onclick: async () => {
      try { const r = await api('PUT', B('/bio'), { slug: bSlug.value, title: bTitle.value, bio: bBio.value, links: links.filter((l) => l.label || l.url), showPosts: bShow.checked, theme: bTheme.value }); toast(`Published at ${r.url}`); render(); }
      catch (x) { toast(x.message, true); }
    } }, bioRes.bio ? 'Save page' : 'Publish page') : h('p', { class: 'small muted' }, 'Admins can edit this page.'));
  main.append(h('div', { class: 'grid g2' }, snipCard, feedCard, bioCard));
}

function countText(net, s) {
  if (net === 'bluesky') { let n = 0; for (const _ of new Intl.Segmenter().segment(s)) n++; return n; }
  if (net === 'x') return [...s.replace(/https?:\/\/\S+/g, 'x'.repeat(23))].reduce((n, ch) => n + (ch.codePointAt(0) > 0x10ff ? 2 : 1), 0);
  return [...s].length;
}

// ---------- API ----------
async function api(method, path, body, opts = {}) {
  const headers = { 'x-metricook': '1' };
  let payload = body;
  if (body !== undefined && !(body instanceof Blob)) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  Object.assign(headers, opts.headers || {});
  const res = await fetch(path, { method, headers, body: payload, credentials: 'same-origin' });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  if (res.status === 401 && path !== '/api/auth/login' && path !== '/api/me') { S.me = null; renderAuth(); }
  if (!res.ok) throw Object.assign(new Error(data?.error || `Error ${res.status}`), { data, status: res.status });
  return data;
}
const B = (p = '') => `/api/brands/${S.brand.id}${p}`;
const ROLES = ['viewer', 'contributor', 'editor', 'admin', 'owner'];
const can = (min) => ROLES.indexOf(S.brand?.role) >= ROLES.indexOf(min);
const ROLE_HELP = { owner: 'Everything, including deleting the brand and managing admins.', admin: 'Connect accounts, manage the team, queue and brand settings, plus everything editors do.',
  editor: 'Write, schedule, publish and approve posts. Cannot connect accounts or manage the team.', contributor: 'Write posts and submit them for approval. Cannot publish on their own.', viewer: 'Read-only: calendar, posts and analytics.' };

// ---------- boot ----------
async function boot() {
  const nets = await api('GET', '/api/networks'); S.networks = nets.networks; S.planned = nets.planned;
  const inviteToken = location.hash.match(/^#\/invite\/([\w-]+)/)?.[1];
  if (inviteToken) S.invite = { token: inviteToken, ...(await api('GET', `/api/invites/${inviteToken}`).catch((e) => ({ error: e.message }))) };
  try { S.me = await api('GET', '/api/me'); } catch { return renderAuth(S.invite && !S.invite.error ? 'signup' : 'login'); }
  if (S.invite) {
    const inv = S.invite; S.invite = null;
    if (inv.error) toast(inv.error, true);
    else { await api('POST', `/api/invites/${inv.token}/accept`, {}); S.me = await api('GET', '/api/me'); localStorage.setItem('mc_brand', S.me.brands.find((b) => b.name === inv.brand)?.id || ''); toast(`You joined ${inv.brand} as ${inv.role}`); }
    location.hash = '#/home';
  }
  const saved = localStorage.getItem('mc_brand');
  S.brand = S.me.brands.find((b) => b.id === saved) || S.me.brands[0];
  await loadAccounts();
  window.addEventListener('hashchange', route);
  route();
}
async function loadAccounts() { S.accounts = await api('GET', B('/accounts')); }
function route() { document.querySelectorAll('.modal-bg').forEach((m) => m.remove()); S.view = (location.hash.replace('#/', '') || 'home').split('?')[0]; render(); }

// ---------- auth ----------
function renderAuth(mode = 'login') {
  const err = h('div', { class: 'err' });
  const email = h('input', { type: 'email', autocomplete: 'email', required: true });
  const pw = h('input', { type: 'password', autocomplete: mode === 'login' ? 'current-password' : 'new-password', required: true, minlength: mode === 'login' ? 1 : 10 });
  const name = h('input', { type: 'text', autocomplete: 'name' });
  const submit = async (e) => {
    e.preventDefault(); err.textContent = '';
    try {
      await api('POST', `/api/auth/${mode}`, mode === 'login' ? { email: email.value, password: pw.value } : { email: email.value, password: pw.value, name: name.value, invite: S.invite?.token });
      if (mode === 'signup' && S.invite) { toast(`You joined ${S.invite.brand} as ${S.invite.role}`); S.invite = null; location.hash = '#/planner'; }
      boot();
    } catch (x) { err.textContent = x.message; }
  };
  fill($app, h('div', { class: 'auth' }, h('form', { class: 'card', onsubmit: submit },
    h('div', { class: 'logo', style: 'color:var(--ink);margin:0' }, h('img', { src: '/favicon.svg', alt: '' }), 'Metricook'),
    S.invite && !S.invite.error && h('div', { class: 'card', style: 'background:var(--accent-2);border-color:var(--accent-line);margin:8px 0' }, `You're invited to join `, h('b', {}, S.invite.brand), ` as `, h('b', {}, S.invite.role), '. ', mode === 'login' ? 'Sign in to accept.' : 'Create your account to accept.'),
    S.invite?.error && h('div', { class: 'err' }, S.invite.error),
    h('h1', {}, mode === 'login' ? 'Welcome back' : S.invite ? 'Join your team' : 'Create your workspace'),
    h('p', { class: 'muted' }, 'Plan, publish and measure every social account from one calendar.'),
    mode === 'signup' && [h('label', {}, 'Name'), name],
    h('label', {}, 'Email'), email, h('label', {}, 'Password'), pw,
    mode === 'signup' && h('div', { class: 'help' }, 'At least 10 characters.'),
    err,
    h('div', { class: 'row between', style: 'margin-top:16px' },
      h('button', { class: 'btn primary', type: 'submit' }, mode === 'login' ? 'Sign in' : 'Create account'),
      h('button', { class: 'btn ghost', type: 'button', onclick: () => renderAuth(mode === 'login' ? 'signup' : 'login') }, mode === 'login' ? 'Create an account' : 'I have an account')))));
  email.focus();
}

// ---------- shell ----------
function render() {
  const nav = [[null, [['home', 'Home'], ['inbox', 'Inbox'], ['planner', 'Planner'], ['posts', 'Posts']]], ['Grow', [['growth', 'Growth AI'], ['analytics', 'Analytics'], ['report', 'Reports']]], ['Manage', [['accounts', 'Accounts'], ['tools', 'Tools'], ['team', 'Team'], ['settings', 'Settings']]]];
  const main = h('main', { class: 'main' });
  fill($app, h('div', { class: 'layout' },
    h('aside', { class: 'side' },
      h('div', { class: 'logo' }, h('img', { src: '/favicon.svg', alt: '' }), 'Metricook', h('small', {}, 'PRO')),
      h('select', { class: 'brand-select', 'aria-label': 'Brand', onchange: async (e) => {
        if (e.target.value === '__new') { const n = prompt('Brand name'); if (n) { const b = await api('POST', '/api/brands', { name: n, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }); S.me.brands.push(b); S.brand = b; } }
        else S.brand = S.me.brands.find((b) => b.id === e.target.value);
        localStorage.setItem('mc_brand', S.brand.id); await loadAccounts(); render();
      } }, S.me.brands.map((b) => h('option', { value: b.id, selected: b.id === S.brand.id }, `${b.name}${b.role !== 'owner' ? ` (${b.role})` : ''}`)), h('option', { value: '__new' }, '+ New brand')),
      can('contributor') ? h('button', { class: 'btn primary', style: 'margin:10px 0;justify-content:center', onclick: () => openComposer() }, '+ Create post') : h('div', { class: 'small', style: 'margin:10px 6px' }, 'View-only access'),
      h('nav', { class: 'nav' }, nav.map(([sec, items]) => [sec && h('div', { class: 'nav-sec' }, sec), items.map(([id, label]) => h('a', { href: `#/${id}`, class: S.view === id ? 'on' : '', 'aria-current': S.view === id ? 'page' : null }, icon(id === 'report' ? 'report' : id), label, id === 'inbox' && h('span', { class: 'count', style: 'display:none' })))])),
      h('div', { class: 'grow' }),
      themeToggle(),
      h('div', { class: 'me' }, S.me.user.email, h('br'), h('a', { href: '#', style: 'color:var(--side-muted)', onclick: async (e) => { e.preventDefault(); await api('POST', '/api/auth/logout', {}); S.me = null; renderAuth(); } }, 'Sign out'))),
    main));
  const views = { inbox: viewInbox, report: viewReport, tools: viewTools, home: viewHome, growth: viewGrowth, planner: viewPlanner, posts: viewPosts, analytics: viewAnalytics, accounts: viewAccounts, team: viewTeam, settings: viewSettings };
  (views[S.view] || viewHome)(main).catch((e) => { main.append(h('div', { class: 'card err' }, e.message)); });
  refreshInboxBadge();
}

// ---------- home ----------
async function viewHome(main) {
  const d = await api('GET', B('/home'));
  const byNet = Object.fromEntries(S.networks.map((n) => [n.id, d.accounts.filter((a) => a.network === n.id)]));
  const first = S.me.user.name?.split(' ')[0] || 'there';
  main.append(h('div', { class: 'top' }, h('div', {}, h('h1', {}, `Hi ${first} 👋`), h('div', { class: 'muted' }, `${S.brand.name} · your role: ${S.brand.role}`)),
    can('contributor') && h('div', { class: 'row' }, h('a', { class: 'btn', href: '#/growth' }, '🚀 Get post ideas'), h('button', { class: 'btn primary', onclick: () => openComposer() }, '+ Create post'))));
  // setup steps
  const steps = [
    { done: d.accounts.length > 0, title: 'Connect your social accounts', text: 'X and LinkedIn first: one click with “Log in with…”.', go: '#/accounts', cta: 'Connect' },
    { done: d.profileSet, title: 'Tell the Growth AI your niche', text: 'It uses your niche, your results and live trends to suggest posts.', go: '#/growth', cta: 'Set niche' },
    { done: d.stats.scheduled > 0 || d.stats.publishedWeek > 0, title: 'Schedule your first post', text: 'Write once, adapt per network, publish now or later.', go: null, cta: 'Create post' },
  ];
  if (steps.some((x) => !x.done)) main.append(h('div', { class: 'card', style: 'margin-bottom:16px' }, h('h3', { style: 'margin-top:0' }, 'Get set up'),
    h('div', { class: 'grid', style: 'grid-template-columns:repeat(3,minmax(0,1fr))' }, steps.map((x, i) => h('div', { class: 'step' + (x.done ? ' done' : '') },
      h('div', { class: 'num' }, x.done ? '✓' : i + 1), h('b', {}, x.title), h('div', { class: 'small muted', style: 'margin:4px 0 8px' }, x.text),
      !x.done && (x.go ? h('a', { class: 'btn sm primary', href: x.go }, x.cta) : h('button', { class: 'btn sm primary', onclick: () => openComposer() }, x.cta)))))));
  // attention
  const att = [];
  if (d.attention.failed) att.push(['❌', `${d.attention.failed} post(s) failed this week`, '#/posts?s=failed']);
  if (d.attention.approvals) att.push(['🕒', `${d.attention.approvals} post(s) need approval`, '#/posts?s=approval']);
  if (d.attention.accountErrors) att.push(['🔌', `${d.attention.accountErrors} account(s) need to reconnect`, '#/accounts']);
  if (d.attention.expiring) att.push(['⏳', `${d.attention.expiring} login(s) expire within 7 days`, '#/accounts']);
  if (att.length) main.append(h('div', { class: 'card attention', style: 'margin-bottom:16px' }, h('b', {}, 'Needs your attention'), att.map(([ic, t, href]) => h('a', { class: 'row', href, style: 'padding:6px 0;color:inherit;text-decoration:none' }, ic, ' ', t, h('span', { class: 'muted' }, ' →')))));
  // stats
  main.append(h('div', { class: 'grid g4' }, [['Audience', d.stats.followers, '#/analytics'], ['Published (7 days)', d.stats.publishedWeek, '#/posts?s=published'], ['Engagement (7 days)', d.stats.engagementWeek, '#/analytics'], ['Scheduled', d.stats.scheduled, '#/planner']].map(([l, v, href]) => h('a', { class: 'card kpi', href, style: 'text-decoration:none;color:inherit' }, h('div', { class: 'l' }, l), h('div', { class: 'v' }, fmtN(v))))));
  // channels + upcoming
  const row = h('div', { class: 'grid g2', style: 'margin-top:16px' });
  row.append(h('div', { class: 'card' }, h('div', { class: 'row between' }, h('h3', { style: 'margin:0' }, 'Your channels'), h('a', { href: '#/accounts', class: 'small' }, 'Manage →')),
    S.networks.map((n) => { const accs = byNet[n.id]; return h('div', { class: 'row between', style: 'padding:8px 0;border-bottom:1px solid var(--line)' },
      h('div', { class: 'row' }, netBadge(n.id), h('b', {}, n.name), accs.length ? accs.map((a) => h('span', { class: 'small muted' }, a.handle, a.sandbox ? ' (sandbox)' : '')) : h('span', { class: 'small muted' }, 'not connected')),
      accs.length ? h('span', { class: `pill ${accs.every((a) => a.status === 'active') ? 'st-published' : 'st-failed'}` }, accs.every((a) => a.status === 'active') ? 'connected' : 'needs attention')
        : can('admin') && h('a', { class: 'btn sm', href: '#/accounts' }, 'Connect')); })));
  row.append(h('div', { class: 'card' }, h('div', { class: 'row between' }, h('h3', { style: 'margin:0' }, 'Coming up'), h('a', { href: '#/planner', class: 'small' }, 'Calendar →')),
    d.upcoming.length ? d.upcoming.map((p) => h('div', { class: 'row', style: 'padding:8px 0;border-bottom:1px solid var(--line);cursor:pointer', onclick: () => openComposer(p) }, h('span', { class: 'small', style: 'width:130px' }, fmtDT(p.scheduled_at)), h('span', { class: 'dots' }, p.targets.map((t) => h('i', { style: `background:${netInfo(t.network).color}` }))), h('span', { class: 'small', style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:300px' }, p.body)))
      : h('div', { class: 'muted', style: 'padding:12px 0' }, 'Nothing scheduled. ', can('contributor') && h('a', { href: '#/growth' }, 'Get ideas from the Growth AI →'))));
  main.append(row);
}

// ---------- growth strategist ----------
async function viewGrowth(main) {
  const [prof, latest] = await Promise.all([api('GET', B('/growth/profile')), api('GET', B('/growth/strategy/latest'))]);
  main.append(h('div', { class: 'top' }, h('div', {}, h('h1', {}, '🚀 Growth AI'), h('div', { class: 'muted' }, 'Your niche + your real results + live trends → the posts most likely to grow your audience.'))));
  // profile
  const f = {
    niche: h('input', { type: 'text', value: prof.niche, placeholder: 'e.g. AI tools for small business marketing' }),
    audience: h('input', { type: 'text', value: prof.audience, placeholder: 'e.g. founders and marketers at small companies' }),
    goals: h('input', { type: 'text', value: prof.goals }), tone: h('input', { type: 'text', value: prof.tone }),
    keywords: h('input', { type: 'text', value: prof.keywords.join(', '), placeholder: 'ai, marketing, automation' }),
    geo: h('input', { type: 'text', value: prof.geo, maxlength: 2, style: 'width:70px' }), language: h('input', { type: 'text', value: prof.language, style: 'width:140px' }),
  };
  const sandbox = h('input', { type: 'checkbox', checked: prof.sandboxTrends });
  const saveProfile = async () => api('PUT', B('/growth/profile'), { niche: f.niche.value, audience: f.audience.value, goals: f.goals.value, tone: f.tone.value, keywords: f.keywords.value, geo: f.geo.value.toUpperCase(), language: f.language.value, sandboxTrends: sandbox.checked });
  main.append(h('details', { class: 'card', open: !prof.niche }, h('summary', { style: 'cursor:pointer;font-weight:700' }, prof.niche ? `Your niche: ${prof.niche}` : 'Step 1: describe your niche'),
    h('div', { class: 'grid g2' }, h('div', {}, h('label', {}, 'Niche'), f.niche, h('label', {}, 'Audience'), f.audience, h('label', {}, 'Keywords (comma separated)'), f.keywords, h('div', { class: 'help' }, 'Trends that mention these get highlighted.')),
      h('div', {}, h('label', {}, 'Goal'), f.goals, h('label', {}, 'Tone of voice'), f.tone, h('div', { class: 'row' }, h('div', {}, h('label', {}, 'Country'), f.geo), h('div', {}, h('label', {}, 'Language'), f.language)),
        S.me.features.sandbox && h('label', { class: 'row', style: 'font-weight:500;margin-top:12px' }, sandbox, 'Use sandbox trend data (for demos)'))),
    can('editor') && h('button', { class: 'btn primary', style: 'margin-top:12px', onclick: async () => { try { await saveProfile(); toast('Niche saved'); render(); } catch (x) { toast(x.message, true); } } }, 'Save niche')));
  const body = h('div');
  main.append(body);
  const out = h('div');
  const runBtn = can('contributor') && h('button', { class: 'btn primary', onclick: async (e) => {
    e.target.disabled = true; e.target.textContent = 'Analysing your posts and today\'s trends…';
    try { if (can('editor')) await saveProfile(); const r = await api('POST', B('/growth/strategy'), {}); drawPlan(out, r); toast(`${r.ideas.length} post ideas ready`); }
    catch (x) { toast(x.message, true); } finally { e.target.disabled = false; e.target.textContent = '✨ Generate my growth plan'; }
  } }, '✨ Generate my growth plan');
  body.append(h('div', { class: 'row between', style: 'margin:18px 0 8px' }, h('h2', { style: 'margin:0' }, 'Growth plan'), runBtn), out);
  if (latest) drawPlan(out, latest); else out.append(h('div', { class: 'card empty' }, prof.niche ? 'Click “Generate my growth plan”.' : 'Describe your niche above, then generate your plan.'));
  // live sections
  const perfBox = h('div', { class: 'card' }, h('div', { class: 'muted' }, 'Loading your performance…'));
  const trendBox = h('div', { class: 'card' }, h('div', { class: 'muted' }, 'Fetching live trends…'));
  body.append(h('div', { class: 'grid g2', style: 'margin-top:16px;align-items:start' }, perfBox, trendBox));
  api('GET', B('/growth/analysis')).then((a) => fill(perfBox, h('h3', { style: 'margin-top:0' }, 'What works for you'),
    h('div', { class: 'small muted' }, `Based on ${a.measured} measured posts of ${a.posts} in the last ${a.days} days · confidence: ${a.confidence}`),
    a.insights.map((i) => h('div', { class: 'insight' }, h('b', {}, i.title), h('div', { class: 'small muted' }, i.evidence))),
    a.top.length ? [h('h4', {}, 'Your top posts'), a.top.slice(0, 3).map((p) => h('div', { class: 'small', style: 'padding:6px 0;border-bottom:1px solid var(--line)' }, netBadge(p.network), ' ', p.text.slice(0, 120), h('div', { class: 'muted' }, `♥ ${fmtN(p.likes)} · ↻ ${fmtN(p.reposts)} · 💬 ${fmtN(p.replies)}`, safeUrl(p.url) && [' · ', h('a', { href: safeUrl(p.url), target: '_blank', rel: 'noopener noreferrer' }, 'open ↗')])))] : null))
    .catch((x) => fill(perfBox, h('div', { class: 'err' }, x.message)));
  api('GET', B('/growth/trends')).then((t) => fill(trendBox, h('div', { class: 'row between' }, h('h3', { style: 'margin:0' }, t.relevant.length ? 'Trending in your niche' : 'Trending now'), t.sandbox ? h('span', { class: 'badge-sandbox' }, 'SANDBOX DATA') : h('span', { class: 'pill st-published' }, 'LIVE')),
    h('div', { class: 'small muted', style: 'margin:4px 0 8px' }, t.sources.map((s) => `${s.ok ? '✓' : '✗'} ${s.name}${s.ok ? ` (${s.count})` : `: ${s.error}`}`).join(' · ')),
    (t.relevant.length ? t.relevant : t.items).slice(0, 12).map((i) => h('div', { class: 'trend' },
      h('div', { class: 'row between' }, h('a', { href: i.url, target: '_blank', rel: 'noopener noreferrer', style: 'font-weight:600;color:inherit' }, i.title.slice(0, 140)), h('span', { class: 'pill' }, i.sourceName.split(' ')[0])),
      h('div', { class: 'small muted' }, [i.metric ? `${fmtN(Number(String(i.metric).replace(/\D/g, '')) || i.metric)}${String(i.metric).includes('+') ? '+' : ''} ${i.metricLabel}` : null, i.context, i.matched?.length ? `matches: ${i.matched.join(', ')}` : null].filter(Boolean).join(' · ')),
      can('contributor') && h('button', { class: 'btn ghost sm', onclick: () => openComposer({ body: `${i.title}\n\n` }) }, 'Write about this →'))),
    !t.items.length && h('div', { class: 'muted' }, 'No trend source answered. If this server has no internet access, enable sandbox data above or deploy it.')))
    .catch((x) => fill(trendBox, h('div', { class: 'err' }, x.message)));
}
function drawPlan(out, r) {
  const accountsFor = (net) => S.accounts.filter((a) => a.network === net && a.status === 'active');
  fill(out, 
    h('div', { class: 'card plan-head' },
      h('div', { class: 'row between' }, h('b', {}, r.source === 'claude' ? '✨ AI strategy (Claude)' : '⚙️ Rules-based strategy'), h('span', { class: 'small muted' }, `${fmtDT(r.generatedAt)} · from ${r.basedOn.posts} of your posts and ${r.basedOn.trends} trends${r.basedOn.sandboxTrends ? ' (sandbox)' : ''}`)),
      h('p', {}, r.summary), r.positioning && h('p', { class: 'small' }, h('b', {}, 'Positioning: '), r.positioning),
      r.pillars?.length ? h('div', { class: 'row' }, r.pillars.map((p) => h('span', { class: 'pill', title: p.why }, p.name))) : null),
    h('div', { class: 'ideas' }, r.ideas.map((i, idx) => h('div', { class: 'card idea' },
      h('div', { class: 'row between' }, h('span', { class: 'row' }, netBadge(i.network), h('b', {}, i.title)), h('span', { class: 'score', title: 'Expected organic reach (1–100)' }, i.score)),
      h('div', { class: 'small muted', style: 'margin:4px 0' }, [i.format, i.best_time].filter(Boolean).join(' · ')),
      i.why_now && h('div', { class: 'small' }, h('b', {}, 'Why now: '), i.why_now),
      i.trend && h('div', { class: 'small' }, '📈 ', h('a', { href: safeUrl(i.trend.url), target: '_blank', rel: 'noopener noreferrer' }, i.trend.title.slice(0, 80)), ` · ${i.trend.source}`, i.trend.sandbox ? ' (sandbox)' : ''),
      h('div', { class: 'draft' }, i.draft), i.trimmed && h('div', { class: 'small', style: 'color:var(--warn)' }, 'Shortened to fit the network limit.'),
      i.hashtags?.length ? h('div', { class: 'small muted' }, i.hashtags.join(' ')) : null,
      can('contributor') && h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { class: 'btn sm primary', onclick: () => openComposer({ body: i.draft + (i.hashtags?.length && !i.draft.includes(i.hashtags[0]) ? `\n\n${i.hashtags.join(' ')}` : ''), targets: accountsFor(i.network).map((a) => ({ account_id: a.id })) }) }, 'Use this draft'),
        h('button', { class: 'btn sm', onclick: () => { navigator.clipboard?.writeText(i.draft); toast('Copied'); } }, 'Copy'))))),
    r.next_7_days?.length ? h('div', { class: 'card', style: 'margin-top:12px' }, h('b', {}, 'Next 7 days'), r.next_7_days.map((d) => h('div', { class: 'row small', style: 'padding:3px 0' }, h('b', { style: 'width:100px' }, d.day), netBadge(r.ideas[d.idea].network), r.ideas[d.idea].title))) : null);
}

// ---------- planner (calendar) ----------
async function viewPlanner(main) {
  const c = S.cal; const d = new Date(c.date);
  let start, end;
  if (c.mode === 'month') { start = new Date(d.getFullYear(), d.getMonth(), 1); start.setDate(start.getDate() - ((start.getDay() + 6) % 7)); end = new Date(start); end.setDate(end.getDate() + 42); }
  else { start = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)); end = new Date(start); end.setDate(end.getDate() + 7); }
  const posts = await api('GET', B(`/posts?from=${start.toISOString()}&to=${end.toISOString()}`));
  const title = c.mode === 'month' ? d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : `Week of ${start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
  const shift = (n) => { const x = new Date(c.date); if (c.mode === 'month') x.setMonth(x.getMonth() + n); else x.setDate(x.getDate() + 7 * n); c.date = x; render(); };
  main.append(h('div', { class: 'top' },
    h('div', { class: 'row' }, h('h1', {}, title), h('button', { class: 'btn sm', onclick: () => shift(-1) }, '‹'), h('button', { class: 'btn sm', onclick: () => { c.date = new Date(); render(); } }, 'Today'), h('button', { class: 'btn sm', onclick: () => shift(1) }, '›')),
    h('div', { class: 'row' }, h('div', { class: 'seg' }, ['month', 'week'].map((m) => h('button', { class: c.mode === m ? 'on' : '', onclick: () => { c.mode = m; render(); } }, m[0].toUpperCase() + m.slice(1)))))));
  if (!S.accounts.length) main.append(h('div', { class: 'card', style: 'margin-bottom:14px' }, h('b', {}, 'Start by connecting an account. '), h('a', { href: '#/accounts' }, 'Connect Bluesky, Mastodon, Telegram, X, LinkedIn, Facebook or Instagram →')));
  main.append(h('div', { class: 'cal-head' }, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((x) => h('div', {}, x))));
  const grid = h('div', { class: 'cal' });
  const today = new Date().toDateString();
  for (let i = 0; i < (c.mode === 'month' ? 42 : 7); i++) {
    const day = new Date(start); day.setDate(start.getDate() + i);
    const dayPosts = posts.filter((p) => new Date(p.scheduled_at || p.created_at).toDateString() === day.toDateString()).sort((a, b) => (a.scheduled_at || '').localeCompare(b.scheduled_at || ''));
    const cell = h('div', { class: `day${c.mode === 'month' && day.getMonth() !== d.getMonth() ? ' out' : ''}${day.toDateString() === today ? ' today' : ''}`, style: c.mode === 'week' ? 'min-height:420px' : '' },
      h('div', { class: 'n' }, day.getDate(), h('button', { class: 'add', title: 'New post this day', onclick: () => { const t = new Date(day); t.setHours(10, 0, 0, 0); if (t < new Date()) t.setTime(Date.now() + 3600e3); openComposer({ scheduled_at: t.toISOString() }); } }, '+')),
      dayPosts.map((p) => {
        const movable = ['draft', 'scheduled'].includes(p.status);
        return h('div', { class: `chip ${p.status}`, draggable: movable ? 'true' : null, title: `${p.status} · ${fmtDT(p.scheduled_at)}\n${p.body}`,
          ondragstart: (e) => e.dataTransfer.setData('text/plain', p.id), onclick: () => openComposer(p) },
        h('span', { class: 'dots' }, p.targets.map((t) => h('i', { style: `background:${netInfo(t.network).color}` }))),
        h('b', {}, p.scheduled_at ? new Date(p.scheduled_at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : 'draft'),
        h('span', { class: 't' }, p.body || '(media)'));
      }));
    cell.addEventListener('dragover', (e) => { e.preventDefault(); cell.classList.add('drop'); });
    cell.addEventListener('dragleave', () => cell.classList.remove('drop'));
    cell.addEventListener('drop', async (e) => {
      e.preventDefault(); cell.classList.remove('drop');
      const p = posts.find((x) => x.id === e.dataTransfer.getData('text/plain')); if (!p) return;
      const old = new Date(p.scheduled_at || Date.now() + 3600e3); const t = new Date(day); t.setHours(old.getHours(), old.getMinutes(), 0, 0);
      try { await api('PATCH', `/api/posts/${p.id}/reschedule`, { scheduled_at: t.toISOString() }); toast(`Moved to ${fmtDT(t.toISOString())}`); render(); } catch (x) { toast(x.message, true); }
    });
    grid.append(cell);
  }
  main.append(grid);
}

// ---------- posts list ----------
async function viewPosts(main) {
  const map = { approval: 'pending_approval', scheduled: 'scheduled,publishing', drafts: 'draft', published: 'published,partial', failed: 'failed,partial' };
  const askedTab = new URLSearchParams(location.hash.split('?')[1]).get('s');
  const tab = map[askedTab] ? askedTab : askedTab === 'draft' ? 'drafts' : 'scheduled';
  const approvals = (await api('GET', B('/posts?status=pending_approval'))).length;
  const tabLabel = { approval: `Needs approval${approvals ? ` (${approvals})` : ''}` };
  const [posts, activity] = await Promise.all([api('GET', B(`/posts?status=${map[tab]}`)), api('GET', B('/activity'))]);
  if (tab === 'scheduled') posts.reverse();
  main.append(h('div', { class: 'top' }, h('h1', {}, 'Posts'),
    h('div', { class: 'seg' }, Object.keys(map).map((k) => h('button', { class: tab === k ? 'on' : '', onclick: () => { location.hash = `#/posts?s=${k}`; } }, tabLabel[k] || k[0].toUpperCase() + k.slice(1))))));
  const table = h('table', {}, h('tr', {}, h('th', {}, 'When'), h('th', {}, 'Post'), h('th', {}, 'Channels'), h('th', {}, 'Results'), h('th', {})));
  for (const p of posts) {
    table.append(h('tr', { class: 'post-row' },
      h('td', { class: 'small' }, pill(p.status), h('div', { style: 'margin-top:4px' }, fmtDT(p.published_at || p.scheduled_at))),
      h('td', {}, h('div', { class: 'body' }, p.body.length > 280 ? p.body.slice(0, 280) + '…' : p.body), p.review_note && h('div', { class: 'small', style: 'color:var(--warn)' }, `Reviewer: ${p.review_note}`), p.requested_action && p.status === 'pending_approval' && h('div', { class: 'small muted' }, `Requested: ${p.requested_action}${p.scheduled_at ? ' · ' + fmtDT(p.scheduled_at) : ''}`), p.media.length ? h('div', { class: 'small muted' }, `📎 ${p.media.length} media`) : null),
      h('td', {}, p.targets.map((t) => h('div', { class: 'row small', style: 'margin-bottom:4px' }, netBadge(t.network), t.handle, pill(t.status),
        safeUrl(t.remote_url) && h('a', { href: safeUrl(t.remote_url), target: '_blank', rel: 'noopener noreferrer' }, 'open ↗'),
        t.error && h('div', { class: 'small', style: 'color:var(--bad);width:100%' }, t.error)))),
      h('td', { class: 'small', style: 'white-space:nowrap;min-width:190px' }, p.targets.filter((t) => t.metrics_at).map((t) => h('div', {}, `${INITIAL[t.network]}: ♥ ${fmtN(t.likes)} · ↻ ${fmtN(t.reposts)} · 💬 ${fmtN(t.replies)}${t.views != null ? ` · 👁 ${fmtN(t.views)}` : ''}`))),
      h('td', { class: 'actions' },
        p.status === 'pending_approval' && can('editor') && h('button', { class: 'btn sm primary', onclick: async () => { try { const r = await api('POST', `/api/posts/${p.id}/approve`, {}); toast(r.status === 'scheduled' ? `Approved, scheduled for ${fmtDT(r.scheduled_at)}` : 'Approved'); if (r.status === 'publishing') pollPost(r.id); render(); } catch (x) { toast(x.message, true); } } }, 'Approve'),
        p.status === 'pending_approval' && can('editor') && h('button', { class: 'btn sm', onclick: async () => { const note = prompt('What should change? (sent back as a draft)'); if (note === null) return; await api('POST', `/api/posts/${p.id}/reject`, { note }); toast('Sent back to draft'); render(); } }, 'Send back'),
        ['draft', 'scheduled', 'failed', 'pending_approval'].includes(p.status) && (can('editor') || p.created_by === S.me.user.id) && can('contributor') && h('button', { class: 'btn sm', onclick: () => openComposer(p) }, 'Edit'),
        ['failed', 'partial'].includes(p.status) && can('editor') && h('button', { class: 'btn sm', onclick: async () => { try { await api('POST', `/api/posts/${p.id}/retry`, {}); toast('Retrying failed channels'); setTimeout(render, 1500); } catch (x) { toast(x.message, true); } } }, 'Retry'),
        can('contributor') && h('button', { class: 'btn sm', onclick: async () => { const d = await api('POST', `/api/posts/${p.id}/duplicate`, {}); openComposer(d); } }, 'Duplicate'),
        p.status !== 'publishing' && (can('editor') || (p.created_by === S.me.user.id && ['draft', 'pending_approval'].includes(p.status))) && h('button', { class: 'btn sm danger', onclick: async () => { if (!confirm('Delete this post from Metricook?')) return; const r = await api('DELETE', `/api/posts/${p.id}`); if (r.note) toast(r.note); render(); } }, 'Delete'))));
  }
  main.append(h('div', { class: 'card' }, posts.length ? table : h('div', { class: 'empty' }, 'Nothing here yet.')));
  main.append(h('div', { class: 'card', style: 'margin-top:16px' }, h('h3', { style: 'margin-top:0' }, 'Activity'),
    activity.length ? activity.map((a) => h('div', { class: 'row small', style: 'padding:4px 0;border-bottom:1px solid var(--line)' }, h('span', { class: 'muted', style: 'width:150px' }, fmtDT(a.at)), pill(a.kind), a.user_name && h('b', {}, a.user_name), a.detail)) : h('div', { class: 'muted' }, 'No activity yet.')));
}

// ---------- composer ----------
function openComposer(post = {}) {
  const editable = can('contributor') && (!post.id || ['draft', 'scheduled', 'failed', 'pending_approval'].includes(post.status));
  const reviewer = can('editor');
  const st = {
    body: post.body || '', media: [...(post.media || [])],
    selected: new Set((post.targets || []).map((t) => t.account_id)),
    overrides: Object.fromEntries((post.targets || []).filter((t) => t.body_override).map((t) => [t.account_id, t.body_override])),
    tab: 'all', errors: [], when: post.scheduled_at ? toLocalInput(post.scheduled_at) : toLocalInput(new Date(Date.now() + 3600e3).toISOString()),
  };
  if (!post.id && S.accounts.length && !st.selected.size) S.accounts.filter((a) => a.status === 'active').forEach((a) => st.selected.add(a.id));
  const bg = h('div', { class: 'modal-bg', onclick: (e) => { if (e.target === bg) close(); } });
  const close = () => { bg.remove(); document.removeEventListener('keydown', esc); };
  const esc = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', esc);
  const left = h('div'); const right = h('div'); const footer = h('div', { class: 'modal-f' });
  let vtimer;
  const payload = (action) => ({ body: st.body, media_ids: st.media.map((m) => m.id), action, scheduled_at: (action === 'schedule' || action === 'draft') && st.when && !Number.isNaN(Date.parse(st.when)) ? new Date(st.when).toISOString() : undefined,
    targets: [...st.selected].map((id) => ({ account_id: id, body_override: st.overrides[id] || null })) });
  const validate = () => { clearTimeout(vtimer); vtimer = setTimeout(async () => { try { st.errors = (await api('POST', B('/validate'), payload('draft'))).errors; } catch (e) { st.errors = [{ message: e.message }]; } draw(false); }, 250); };

  function draw(full = true) {
    const sel = S.accounts.filter((a) => st.selected.has(a.id));
    if (full) {
      fill(left, 
        h('label', { style: 'margin-top:0' }, 'Publish to'),
        S.accounts.length ? h('div', { class: 'acct-pick' }, S.accounts.map((a) => h('button', { type: 'button', class: st.selected.has(a.id) ? 'on' : '', title: `${netInfo(a.network).name} ${a.handle}${a.status !== 'active' ? ' (needs reconnect)' : ''}`,
          onclick: () => { st.selected.has(a.id) ? st.selected.delete(a.id) : st.selected.add(a.id); draw(); validate(); } }, avatar(a, 24), h('span', { class: 'small' }, a.handle), a.sandbox && h('span', { class: 'badge-sandbox' }, 'sandbox'))))
          : h('div', { class: 'muted' }, 'No accounts yet. ', h('a', { href: '#/accounts', onclick: close }, 'Connect one')),
        h('div', { class: 'tabs' }, h('button', { class: st.tab === 'all' ? 'on' : '', onclick: () => { st.tab = 'all'; draw(); } }, 'Main text'),
          sel.map((a) => h('button', { class: st.tab === a.id ? 'on' : '', onclick: () => { st.tab = a.id; draw(); } }, netBadge(a.network), ' ', a.handle, st.overrides[a.id] ? ' ✎' : ''))),
        editorFor(st.tab),
        S.snippets?.length ? h('div', { class: 'snips' }, h('span', { class: 'small muted' }, 'Insert:'), S.snippets.map((sn) => h('button', { type: 'button', title: sn.body, onclick: (e) => {
          const ta = e.currentTarget.closest('.modal').querySelector('textarea'); if (!ta) return;
          // On a per-account tab with no custom text yet, start from the main text so it isn't replaced by the snippet alone.
          if (st.tab !== 'all' && !ta.value && st.body) { ta.value = st.body; ta.selectionStart = ta.selectionEnd = ta.value.length; }
          const a0 = ta.selectionStart ?? ta.value.length; const sep = a0 && !/\s$/.test(ta.value.slice(0, a0)) ? ' ' : '';
          ta.value = ta.value.slice(0, a0) + sep + sn.body + ta.value.slice(ta.selectionEnd ?? a0); ta.dispatchEvent(new Event('input', { bubbles: true })); ta.focus();
        } }, sn.name))) : null,
        h('label', {}, 'Media'),
        h('div', { class: 'row' }, h('label', { class: 'btn sm', style: 'margin:0;font-weight:600' }, '📎 Add images or video', h('input', { type: 'file', accept: 'image/jpeg,image/png,image/gif,image/webp,video/mp4', multiple: true, style: 'display:none', onchange: upload })), h('span', { class: 'small muted' }, 'The first file is the cover. Add alt text for accessibility.')),
        h('div', { class: 'thumbs' }, st.media.map((m, i) => h('div', { class: 'thumb' },
          m.mime.startsWith('video') ? h('video', { src: `/m/${m.id}`, muted: true, preload: 'metadata' }) : h('img', { src: `/m/${m.id}`, alt: m.alt || '' }),
          h('button', { title: 'Remove', onclick: () => { st.media.splice(i, 1); draw(); validate(); } }, '×'),
          h('input', { placeholder: 'Alt text', value: m.alt || '', onchange: async (e) => { m.alt = e.target.value; await api('PATCH', `/api/media/${m.id}`, { alt: m.alt }); } })))),
        aiBox());
    }
    // problems + previews refresh on every validation
    const probs = left.querySelector('.problems'); if (probs) probs.remove();
    if (st.errors.length) left.append(h('ul', { class: 'problems' }, st.errors.map((e) => h('li', {}, e.message))));
    fill(right, h('div', { class: 'row between' }, h('b', {}, 'Preview'), h('span', { class: 'small muted' }, 'Approximate look')),
      ...(sel.length ? sel.map((a) => { const text = st.overrides[a.id] || st.body; const n = netInfo(a.network); const limit = st.media.length && n.captionLimit ? n.captionLimit : n.limit; const cnt = countText(a.network, text);
        return h('div', { class: 'preview', style: `border-top:3px solid ${n.color}` }, h('div', { class: 'who' }, avatar(a), h('div', {}, h('b', {}, a.display_name || a.handle), h('div', { class: 'small muted' }, `${n.name} · ${a.handle}`)), h('span', { class: `counter ${cnt > limit ? 'over' : ''}`, style: 'margin-left:auto' }, `${cnt}/${limit}`)),
          h('div', { class: 'txt' }, text || h('span', { class: 'muted' }, 'Your text appears here')),
          st.media.length && n.media.max ? h('div', { class: 'imgs' }, st.media.slice(0, n.media.max).map((m) => m.mime.startsWith('video') ? h('div', { style: 'background:#222;border-radius:8px;aspect-ratio:1' }) : h('img', { src: `/m/${m.id}`, alt: '' }))) : null,
          st.media.length && !n.media.max ? h('div', { class: 'small', style: 'color:var(--warn)' }, `${n.name}: media not supported yet, remove it or unselect this account.`) : null,
          n.costNote ? h('div', { class: 'small muted', style: 'margin-top:6px' }, '💲 ' + n.costNote) : null); })
        : [h('div', { class: 'empty' }, 'Pick at least one account.')]));
    fill(footer, 
      h('div', { class: 'row' }, post.id && h('span', { class: 'small muted' }, 'Status: ', pill(post.status)), post.review_note && h('span', { class: 'small', style: 'color:var(--warn)' }, `Reviewer: ${post.review_note}`), !reviewer && can('contributor') && h('span', { class: 'small muted' }, 'An editor approves your posts before they go out.')),
      editable ? h('div', { class: 'row' },
        h('input', { type: 'datetime-local', value: st.when, style: 'width:auto', onchange: (e) => { st.when = e.target.value; } }),
        h('button', { class: 'btn', onclick: () => save('draft') }, 'Save draft'),
        h('button', { class: 'btn', onclick: () => save('queue') }, reviewer ? 'Add to queue' : 'Request: queue'),
        h('button', { class: 'btn', onclick: () => save('schedule') }, reviewer ? 'Schedule' : 'Request: this time'),
        h('button', { class: 'btn primary', onclick: () => save('now') }, reviewer ? 'Publish now' : 'Submit for approval'))
        : h('div', { class: 'row' }, h('span', { class: 'small muted' }, 'Published posts cannot be edited.'), h('button', { class: 'btn', onclick: async () => { close(); openComposer(await api('POST', `/api/posts/${post.id}/duplicate`, {})); } }, 'Duplicate as new')));
  }
  function editorFor(tab) {
    if (tab === 'all') {
      const ta = h('textarea', { placeholder: 'What do you want to share?', rows: 7, value: st.body, oninput: (e) => { st.body = e.target.value; draw(false); validate(); } });
      setTimeout(() => ta.focus(), 0);
      return ta;
    }
    const a = S.accounts.find((x) => x.id === tab);
    return h('div', {}, h('div', { class: 'help' }, `Custom text for ${a.handle} only. Leave empty to use the main text.`),
      h('textarea', { rows: 7, placeholder: st.body, value: st.overrides[a.id] || '', oninput: (e) => { if (e.target.value) st.overrides[a.id] = e.target.value; else delete st.overrides[a.id]; draw(false); validate(); } }));
  }
  function aiBox() {
    const box = h('div', { class: 'ai-box' });
    const nets = [...new Set(S.accounts.filter((a) => st.selected.has(a.id)).map((a) => a.network))];
    box.append(h('div', { class: 'row between' }, h('b', {}, '✨ Adapt with AI'), h('span', { class: 'small muted' }, S.me.features.ai ? 'Claude rewrites your text per network' : 'Rules mode: set ANTHROPIC_API_KEY for AI')),
      h('div', { class: 'row', style: 'margin-top:6px' }, nets.map((n) => h('button', { class: 'btn sm', onclick: async () => {
        if (!st.body.trim()) return toast('Write the main text first', true);
        box.querySelectorAll('.s,.ai-note').forEach((x) => x.remove());
        box.append(h('div', { class: 'ai-note small muted' }, 'Thinking…'));
        try {
          const r = await api('POST', '/api/ai/rewrite', { text: st.body, network: n });
          box.querySelectorAll('.ai-note').forEach((x) => x.remove());
          if (r.note) box.append(h('div', { class: 'ai-note small muted' }, r.note));
          r.suggestions.forEach((s) => box.append(h('div', { class: 's' }, s, h('div', { class: 'row', style: 'margin-top:6px' }, h('button', { class: 'btn sm', onclick: () => {
            for (const a of S.accounts.filter((x) => x.network === n && st.selected.has(x.id))) st.overrides[a.id] = s;
            draw(); validate(); toast(`Applied to ${netInfo(n).name}`);
          } }, `Use for ${netInfo(n).name}`)))));
        } catch (e) { box.querySelectorAll('.ai-note').forEach((x) => x.remove()); toast(e.message, true); }
      } }, netBadge(n), ' ', netInfo(n).name))));
    return box;
  }
  async function upload(e) {
    for (const f of e.target.files) {
      try { const m = await api('POST', B('/media'), f, { headers: { 'content-type': 'application/octet-stream', 'x-filename': f.name.replace(/[^\w.\- ]/g, '_') } }); st.media.push(m); }
      catch (x) { toast(`${f.name}: ${x.message}`, true); }
    }
    draw(); validate();
  }
  async function save(action) {
    try {
      const body = payload(action);
      if (action === 'schedule' && !body.scheduled_at) { toast('Pick a date and time first', true); return; }
      const p = post.id ? await api('PUT', `/api/posts/${post.id}`, body) : await api('POST', B('/posts'), body);
      const msg = p.status === 'pending_approval' ? 'Sent to an editor for approval' : { draft: 'Draft saved', queue: `Queued for ${fmtDT(p.scheduled_at)}`, schedule: `Scheduled for ${fmtDT(p.scheduled_at)}`, now: 'Publishing now…' }[action];
      toast(msg); close(); render();
      if (action === 'now' && p.status !== 'pending_approval') pollPost(p.id);
    } catch (x) {
      if (x.data?.errors) { st.errors = x.data.errors; draw(false); }
      toast(x.message, true);
    }
  }
  bg.append(h('div', { class: 'modal', role: 'dialog', 'aria-label': 'Composer' },
    h('div', { class: 'modal-h' }, h('b', {}, post.id ? (editable ? 'Edit post' : 'Post details') : 'Create post'), h('button', { class: 'btn ghost', onclick: close, 'aria-label': 'Close' }, '✕')),
    h('div', { class: 'modal-b' }, left, right), footer));
  document.body.append(bg);
  draw(); if (st.selected.size || st.body) validate();
    api('GET', B('/snippets')).then((x) => { const had = S.snippets?.length; S.snippets = x; if ((x.length || had) && document.body.contains(bg)) draw(); }).catch(() => {});
}
function toLocalInput(iso) { const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); }
async function pollPost(id, n = 0) {
  const p = await api('GET', `/api/posts/${id}`).catch(() => null);
  if (!p) return;
  if (p.status === 'publishing' && n < 40) return setTimeout(() => pollPost(id, n + 1), 1500);
  if (p.status === 'published') toast('✅ Published to ' + p.targets.map((t) => netInfo(t.network).name).join(', '));
  else if (p.status !== 'publishing') toast(`Post ${p.status}: ` + p.targets.filter((t) => t.error).map((t) => `${netInfo(t.network).name}: ${t.error}`).join('; '), true);
  if (['planner', 'posts'].includes(S.view)) render();
}

// ---------- analytics ----------
async function viewAnalytics(main) {
  const days = Number(new URLSearchParams(location.hash.split('?')[1]).get('d')) || 30;
  const a = await api('GET', B(`/analytics?days=${days}`));
  main.append(h('div', { class: 'top' }, h('h1', {}, 'Analytics'),
    h('div', { class: 'row' }, h('div', { class: 'seg' }, [7, 30, 90].map((d) => h('button', { class: d === days ? 'on' : '', onclick: () => { location.hash = `#/analytics?d=${d}`; } }, `${d} days`))),
      h('button', { class: 'btn', onclick: async (e) => { e.target.disabled = true; try { const r = await api('POST', B('/metrics/refresh'), {}); const bad = r.results.filter((x) => !x.ok); toast(bad.length ? `Refreshed with ${bad.length} error(s): ${bad[0].error}` : 'Metrics refreshed', !!bad.length); render(); } catch (x) { toast(x.message, true); e.target.disabled = false; } } }, '↻ Refresh'),
      h('a', { class: 'btn', href: B('/export.csv') }, '⬇ CSV'),
      h('a', { class: 'btn primary', href: `#/report?d=${days}` }, icon('report', 16), 'Client report'))));
  main.append(h('div', { class: 'grid g4' }, [['Posts published', a.totals.posts, a.previous?.posts], ['Engagements', a.totals.engagement, a.previous?.engagement], ['Views', a.totals.views, a.previous?.views], ['Audience (all accounts)', a.totals.followers]].map(([l, v, prev]) => h('div', { class: 'card kpi' }, h('div', { class: 'l' }, l), h('div', { class: 'v' }, fmtN(v), prev != null && pct(v, prev))))));
  main.append(h('p', { class: 'small muted', style: 'margin:8px 2px 0' }, `▲▼ compare with the previous ${days} days.`));
  const row = h('div', { class: 'grid g2', style: 'margin-top:16px' });
  // followers
  row.append(h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, 'Audience by account'),
    a.accounts.length ? a.accounts.map((ac) => h('div', { class: 'row', style: 'margin:8px 0' }, netBadge(ac.network), h('span', { style: 'width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, ac.handle), h('b', { style: 'width:70px' }, fmtN(ac.followers)), sparkline(ac.history.map((x) => x.followers)))) : h('div', { class: 'muted' }, 'Connect accounts to track followers.')));
  // engagement by network
  const maxE = Math.max(1, ...a.byNetwork.map((n) => n.engagement));
  row.append(h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, 'Engagement by network'),
    a.byNetwork.length ? a.byNetwork.sort((x, y) => y.engagement - x.engagement).map((n) => h('div', { style: 'margin:10px 0' },
      h('div', { class: 'row between small' }, h('span', { class: 'row' }, netBadge(n.network), netInfo(n.network).name), h('span', { class: 'muted' }, `${n.posts} posts · ♥ ${fmtN(n.likes)} · ↻ ${fmtN(n.reposts)} · 💬 ${fmtN(n.replies)}${n.views ? ` · 👁 ${fmtN(n.views)}` : ''}`)),
      h('div', { class: 'bar', style: `width:${Math.max(2, (n.engagement / maxE) * 100)}%;background:${netInfo(n.network).color};margin-top:4px` }))) : h('div', { class: 'muted' }, 'No published posts in this period.')));
  main.append(row);
  // best time heatmap
  const vals = a.heatmap.flat().filter((v) => v != null); const max = Math.max(1, ...vals);
  const heat = h('div', { class: 'heat' }, h('div', { class: 'lbl' }), Array.from({ length: 24 }, (_, i) => h('div', { class: 'lbl' }, i % 3 === 0 ? i : '')));
  [1, 2, 3, 4, 5, 6, 0].forEach((wd) => { heat.append(h('div', { class: 'lbl' }, WD[wd])); a.heatmap[wd].forEach((v, hr) => heat.append(h('div', { title: v == null ? 'No posts' : `${WD[wd]} ${hr}:00 · avg ${v} engagements`, style: v == null ? '' : `background:color-mix(in srgb,var(--accent) ${Math.round(15 + 85 * (v / max))}%,transparent)` }))); });
  main.append(h('div', { class: 'card', style: 'margin-top:16px' }, h('div', { class: 'row between' }, h('h3', { style: 'margin:0' }, 'Best time to post'), h('span', { class: 'small muted' }, `Average engagement per post, ${a.tz} time. Built from your own results.`)),
    a.bestTimes.length ? h('p', {}, 'Top slots: ', a.bestTimes.slice(0, 3).map((b, i) => h('b', {}, `${i ? ', ' : ''}${WD[b.weekday]} ${String(b.hour).padStart(2, '0')}:00 (${b.avg})`))) : h('p', { class: 'muted' }, 'Publish a few posts and refresh metrics to learn your best times.'), heat));
  // top posts
  const t = h('table', {}, h('tr', {}, h('th', {}, 'Post'), h('th', {}, 'Network'), h('th', {}, '♥'), h('th', {}, '↻'), h('th', {}, '💬'), h('th', {}, '👁'), h('th', {})));
  a.top.forEach((p) => t.append(h('tr', {}, h('td', { style: 'max-width:420px' }, p.body.slice(0, 140)), h('td', {}, netBadge(p.network), ' ', p.handle), h('td', {}, fmtN(p.likes)), h('td', {}, fmtN(p.reposts)), h('td', {}, fmtN(p.replies)), h('td', {}, fmtN(p.views)), h('td', {}, safeUrl(p.url) && h('a', { href: safeUrl(p.url), target: '_blank', rel: 'noopener noreferrer' }, 'open ↗')))));
  main.append(h('div', { class: 'card', style: 'margin-top:16px' }, h('h3', { style: 'margin-top:0' }, 'Top posts'), a.top.length ? t : h('div', { class: 'muted' }, 'No data yet.')));
  main.append(h('p', { class: 'small muted' }, 'Telegram and LinkedIn do not give per-post metrics through the APIs available without review. X metrics refresh at most every 6 hours because X bills each read.'));
}
function sparkline(vals) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('width', '120'); svg.setAttribute('height', '28');
  if (vals.length < 2) { svg.setAttribute('height', '0'); return svg; }
  const mn = Math.min(...vals); const mx = Math.max(...vals); const span = mx - mn || 1;
  const pts = vals.map((v, i) => `${(i / (vals.length - 1)) * 118 + 1},${27 - ((v - mn) / span) * 25}`).join(' ');
  const pl = document.createElementNS('http://www.w3.org/2000/svg', 'polyline'); pl.setAttribute('points', pts); pl.setAttribute('fill', 'none'); pl.setAttribute('stroke', 'var(--accent)'); pl.setAttribute('stroke-width', '2');
  svg.append(pl); return svg;
}

// ---------- accounts ----------
async function viewAccounts(main) {
  await loadAccounts();
  const qs = new URLSearchParams(location.hash.split('?')[1]);
  if (qs.get('connected')) { toast(`Connected ${qs.get('connected')}`); history.replaceState(null, '', '#/accounts'); }
  if (qs.get('error')) { toast(qs.get('error'), true); history.replaceState(null, '', '#/accounts'); }
  main.append(h('div', { class: 'top' }, h('h1', {}, 'Accounts')));
  const list = h('div', { class: 'card' });
  if (!S.accounts.length) list.append(h('div', { class: 'empty' }, can('admin') ? 'No accounts connected yet. Pick a network below.' : 'No accounts connected yet. Ask an admin to connect one.'));
  for (const a of S.accounts) {
    const days = a.token_expires_at && !['x', 'youtube', 'tiktok'].includes(a.network) ? Math.floor((Date.parse(a.token_expires_at) - Date.now()) / 864e5) : null;
    list.append(h('div', { class: 'row between', style: 'padding:10px 0;border-bottom:1px solid var(--line)' },
      h('div', { class: 'row' }, avatar(a), h('div', {}, h('b', {}, a.display_name || a.handle), ' ', a.sandbox && h('span', { class: 'badge-sandbox' }, 'sandbox'), h('div', { class: 'small muted' }, `${netInfo(a.network).name} · ${a.handle} · ${fmtN(a.followers)} followers · ${a.auth_type === 'oauth' ? 'logged in' : 'API keys'}`),
        days != null && h('div', { class: 'small', style: `color:${days < 7 ? 'var(--bad)' : 'var(--muted)'}` }, days < 0 ? 'Login expired: log in again' : `Login valid for ${days} more days`),
        a.status !== 'active' && h('div', { class: 'small', style: 'color:var(--bad)' }, `Needs reconnect: ${a.last_error || ''}`))),
      h('div', { class: 'row' }, h('span', { class: `pill ${a.status === 'active' ? 'st-published' : 'st-failed'}` }, a.status === 'active' ? 'connected' : 'error'),
        can('admin') && netInfo(a.network).oauth && a.auth_type === 'oauth' && h('button', { class: 'btn sm', onclick: () => startOAuth(a.network, a.sandbox) }, 'Log in again'),
        can('admin') && h('button', { class: 'btn sm danger', onclick: async () => { if (!confirm(`Disconnect ${a.handle}? Its scheduled posts will no longer go to this account.`)) return; await api('DELETE', `/api/accounts/${a.id}`); render(); } }, 'Disconnect'))));
  }
  main.append(list);
  if (!can('admin')) return;
  const form = h('div');
  const focus = ['x', 'linkedin', 'youtube', 'tiktok'];
  const ordered = [...S.networks].sort((a, b) => (focus.includes(b.id) ? 1 : 0) - (focus.includes(a.id) ? 1 : 0));
  main.append(h('div', { class: 'card', style: 'margin-top:16px' }, h('h3', { style: 'margin-top:0' }, 'Connect a network'),
    h('div', { class: 'net-grid' }, ordered.map((n) => h('button', { onclick: (e) => { main.querySelectorAll('.net-grid button').forEach((b) => b.classList.remove('on')); e.currentTarget.classList.add('on'); connectForm(form, n); } }, netBadge(n.id), h('span', {}, n.name, h('div', { class: 'small muted' }, n.oauth ? (n.fields.length ? 'Log in or API keys' : 'Log in') : 'API keys')))),
      S.planned.map((n) => h('button', { class: 'soon', title: n.reason, disabled: true }, netBadge(n.id), h('span', {}, n.name, h('div', { class: 'small muted' }, 'needs platform review'))))),
    form));
}
async function startOAuth(network, sandbox) {
  try { const { url } = await api('GET', B(`/oauth/${network}/start${sandbox ? '?sandbox=1' : ''}`)); location.href = url; }
  catch (x) { toast(x.message, true); }
}
async function connectForm(box, n) {
  const sandbox = h('input', { type: 'checkbox', checked: false });
  const inputs = Object.fromEntries(n.fields.map((f) => [f.key, h('input', { type: f.secret ? 'password' : 'text', placeholder: f.placeholder || '', autocomplete: 'off' })]));
  const err = h('div', { class: 'err' });
  let demo = null;
  const oauthBlock = n.oauth && h('div', { class: 'card', style: 'background:var(--panel-2);margin:10px 0' },
    h('b', {}, `Recommended: log in with ${n.name}`),
    n.oauth.live
      ? h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { class: 'btn primary', onclick: () => startOAuth(n.id) }, `Log in with ${n.name}`), h('span', { class: 'small muted' }, `Asks for: ${n.oauth.scopes.join(', ')}`))
      : h('div', { class: 'small', style: 'margin-top:6px' }, 'Not set up on this server yet. In your developer app, add this callback URL: ', h('code', {}, n.oauth.redirectUri), `. Then set ${n.oauth.env.join(' and ')} on the server and restart.`),
    S.me.features.sandbox && h('div', { style: 'margin-top:8px' }, h('button', { class: 'btn sm', onclick: () => startOAuth(n.id, true) }, `Try the login with the sandbox`)));
  fill(box, h('div', { style: 'margin-top:16px;max-width:620px' },
    h('h3', {}, `Connect ${n.name}`),
    oauthBlock,
    n.needsPublicUrl && h('p', { class: 'small', style: 'color:var(--warn)' }, `Instagram downloads your images from ${S.me.features.publicUrl}. That address must be public HTTPS on a real deployment.`),
    n.costNote && h('p', { class: 'small', style: 'color:var(--warn)' }, n.costNote),
    n.fields.length ? [n.oauth && h('b', {}, 'Or paste keys from your developer portal'),
    n.fields.map((f) => [h('label', {}, f.label), inputs[f.key], f.help && h('div', { class: 'help' }, f.help)]),
    S.me.features.sandbox && h('label', { class: 'row', style: 'font-weight:500' }, sandbox, 'Use the sandbox (mock server) instead of the real network', h('button', { class: 'btn sm', type: 'button', onclick: async () => {
      demo = demo || await api('GET', '/api/sandbox-demo').catch(() => null);
      sandbox.checked = true; for (const [k, v] of Object.entries(demo?.[n.id] || {})) if (inputs[k]) inputs[k].value = v;
    } }, 'Fill demo credentials')),
    err,
    h('button', { class: 'btn primary', style: 'margin-top:12px', onclick: async (e) => {
      err.textContent = ''; e.target.disabled = true;
      try {
        const credentials = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value]));
        const a = await api('POST', B('/accounts'), { network: n.id, credentials, sandbox: sandbox.checked });
        toast(`Connected ${a.handle}`); render();
      } catch (x) { err.textContent = x.message; e.target.disabled = false; }
    } }, 'Connect with keys')] : null));
}

// ---------- team ----------
async function viewTeam(main) {
  const t = await api('GET', B('/members'));
  main.append(h('div', { class: 'top' }, h('h1', {}, 'Team'), h('span', { class: 'muted' }, `Your role in ${S.brand.name}: `, h('b', {}, t.myRole))));
  const table = h('table', {}, h('tr', {}, h('th', {}, 'Member'), h('th', {}, 'Role'), h('th', {})));
  for (const m of t.members) {
    const self = m.id === S.me.user.id;
    const canEdit = !self && can('admin') && (S.brand.role === 'owner' || !['admin', 'owner'].includes(m.role));
    const opts = S.brand.role === 'owner' ? ROLES : ROLES.filter((r) => !['admin', 'owner'].includes(r));
    table.append(h('tr', {}, h('td', {}, h('b', {}, m.name), self && ' (you)', h('div', { class: 'small muted' }, m.email)),
      h('td', {}, canEdit ? h('select', { style: 'width:auto', onchange: async (e) => { try { await api('PATCH', B(`/members/${m.id}`), { role: e.target.value }); toast('Role updated'); } catch (x) { toast(x.message, true); } render(); } }, opts.map((r) => h('option', { value: r, selected: r === m.role }, r))) : pill(m.role)),
      h('td', {}, (canEdit || self) && h('button', { class: 'btn sm danger', onclick: async () => { if (!confirm(self ? 'Leave this brand?' : `Remove ${m.name}?`)) return; try { await api('DELETE', B(`/members/${m.id}`)); if (self) { localStorage.removeItem('mc_brand'); return boot(); } render(); } catch (x) { toast(x.message, true); } } }, self ? 'Leave' : 'Remove'))));
  }
  main.append(h('div', { class: 'card' }, table));
  const roleList = h('div', { class: 'card', style: 'margin-top:16px' }, h('h3', { style: 'margin-top:0' }, 'What each role can do'), ROLES.slice().reverse().map((r) => h('div', { class: 'row', style: 'padding:4px 0' }, h('span', { style: 'width:110px' }, pill(r)), h('span', { class: 'small' }, ROLE_HELP[r]))));
  if (can('admin')) {
    const role = h('select', { style: 'width:auto' }, (S.brand.role === 'owner' ? ['admin', 'editor', 'contributor', 'viewer'] : ['editor', 'contributor', 'viewer']).map((r) => h('option', { value: r, selected: r === 'editor' }, r)));
    const email = h('input', { type: 'email', placeholder: 'Email (optional, for your records)', style: 'max-width:280px' });
    const out = h('div');
    main.append(h('div', { class: 'card', style: 'margin-top:16px' }, h('h3', { style: 'margin-top:0' }, 'Invite someone'),
      h('div', { class: 'row' }, email, role, h('button', { class: 'btn primary', onclick: async () => {
        try {
          const r = await api('POST', B('/invites'), { role: role.value, email: email.value || undefined });
          const link = h('input', { type: 'text', value: r.link, readonly: true, onclick: (e) => e.target.select() });
          fill(out, h('p', { class: 'small' }, `Send this link to them. It works once and expires in ${r.expires_in_days} days. Metricook does not send emails yet.`), link, h('button', { class: 'btn sm', style: 'margin-top:6px', onclick: () => { navigator.clipboard?.writeText(r.link); toast('Link copied'); } }, 'Copy link'));
        } catch (x) { toast(x.message, true); }
      } }, 'Create invite link')), out,
      t.invites.length ? h('div', { style: 'margin-top:12px' }, h('b', { class: 'small' }, 'Open invites'), t.invites.map((i) => h('div', { class: 'row small', style: 'padding:4px 0' }, pill(i.role), i.email || 'no email', h('span', { class: 'muted' }, `expires ${fmtDT(i.expires_at)}`), h('button', { class: 'btn ghost sm', onclick: async () => { await api('DELETE', B(`/invites/${i.id}`)); render(); } }, 'Revoke')))) : null));
  }
  main.append(roleList);
}

// ---------- settings ----------
async function viewSettings(main) {
  const q = await api('GET', B('/queue'));
  const slots = q.slots.map((s) => ({ ...s }));
  const tzs = Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : [S.brand.tz];
  const name = h('input', { type: 'text', value: S.brand.name });
  const tz = h('select', {}, tzs.map((z) => h('option', { value: z, selected: z === S.brand.tz }, z)));
  const color = h('input', { type: 'color', value: S.brand.color });
  const slotBox = h('div');
  const drawSlots = () => fill(slotBox, h('div', { class: 'grid', style: 'grid-template-columns:repeat(7,1fr);gap:8px' }, [1, 2, 3, 4, 5, 6, 0].map((wd) => h('div', {},
    h('b', { class: 'small' }, WD[wd]),
    slots.filter((s) => s.weekday === wd).sort((a, b) => a.minute_of_day - b.minute_of_day).map((s) => h('div', { class: 'row small', style: 'margin:4px 0' }, `${String(Math.floor(s.minute_of_day / 60)).padStart(2, '0')}:${String(s.minute_of_day % 60).padStart(2, '0')}`, h('button', { class: 'btn ghost sm', onclick: () => { slots.splice(slots.indexOf(s), 1); drawSlots(); } }, '×'))),
    h('input', { type: 'time', style: 'font-size:12px;padding:4px', onchange: (e) => { const [hh, mm] = e.target.value.split(':').map(Number); if (!slots.some((s) => s.weekday === wd && s.minute_of_day === hh * 60 + mm)) slots.push({ weekday: wd, minute_of_day: hh * 60 + mm }); drawSlots(); } })))));
  drawSlots();
  main.append(h('div', { class: 'top' }, h('h1', {}, 'Settings')),
    h('div', { class: 'grid g2' },
      h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, 'Brand'), h('label', {}, 'Name'), name, h('label', {}, 'Time zone'), tz, h('div', { class: 'help' }, 'Queue slots and best-time analytics use this time zone.'), h('label', {}, 'Color'), color,
        h('div', { class: 'row', style: 'margin-top:14px' }, h('button', { class: 'btn primary', onclick: async () => { const b = await api('PATCH', B(''), { name: name.value, tz: tz.value, color: color.value }); Object.assign(S.brand, b); toast('Brand saved'); render(); } }, 'Save'),
          S.me.brands.length > 1 && h('button', { class: 'btn danger', onclick: async () => { if (!confirm(`Delete brand ${S.brand.name} with all its accounts and posts?`)) return; await api('DELETE', B('')); localStorage.removeItem('mc_brand'); boot(); } }, 'Delete brand'))),
      h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, 'Posting queue'), h('p', { class: 'small muted' }, `“Add to queue” puts a post in the next free slot. Next free slot: ${fmtDT(q.next)}.`), slotBox,
        h('button', { class: 'btn primary', style: 'margin-top:12px', onclick: async () => { await api('PUT', B('/queue'), { slots }); toast('Queue saved'); render(); } }, 'Save queue'))));
}

boot().catch((e) => { fill($app, h('div', { class: 'boot' }, `Could not start: ${e.message}`)); });
