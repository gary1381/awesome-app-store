// Store UI. Plain DOM, hash routes. Simple mode (default, simple.js):
//   #/home  #/task/<id>  #/a/<id>  #/ask/<words>  #/mine  #/welcome
// Advanced mode:
//   #/discover  #/search/<q>  #/app/<owner>/<repo>  #/library  #/studio/<owner>/<repo>
//   #/lists  #/list/<owner>/<repo>  #/running  #/settings
'use strict';

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const page = $('#page');

const state = {
  status: null,
  home: null,
  library: [],
  runs: new Map(),
  jobs: new Map(),          // appId → install progress
  details: new Map(),       // appId → details
  sel: new Map(),           // appId → chosen candidate index
  pendingOpen: new Set(),   // runIds to open in a window once ready
  studio: null,
  lists: new Map(),
  curated: null,            // the signed curated catalog, as the engine sees it for this OS
};
const simple = () => simpleState.settings?.mode !== 'advanced';

// ---------- icons (24×24 strokes) ----------
const ICONS = {
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 17-5-5-9 8"/>',
  pen: '<path d="M4 20l4-1 11-11-3-3L5 16z"/><path d="m14 6 3 3"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  note: '<path d="M5 3h10l4 4v14H5z"/><path d="M9 11h6M9 15h6M15 3v4h4"/>',
  key: '<circle cx="8" cy="14" r="4"/><path d="m11 11 9-9M17 5l2 2M15 7l2 2"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 21V5"/>',
  game: '<rect x="2" y="7" width="20" height="10" rx="5"/><path d="M7 10v4M5 12h4M15 11h.01M18 13h.01"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/>',
  stack: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
  library: '<rect x="3" y="4" width="6" height="16" rx="1"/><rect x="11" y="4" width="4" height="16" rx="1"/><path d="m17 5 3.5 14"/>',
  play: '<path d="M7 5v14l11-7z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  scale: '<path d="M12 3v18M5 7h14M5 7l-3 7a4 4 0 0 0 6 0zM19 7l-3 7a4 4 0 0 0 6 0z"/>',
  code: '<path d="m8 8-5 4 5 4M16 8l5 4-5 4"/>',
  check: '<path d="m5 12 4.5 4.5L19 7"/>',
  alert: '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/>',
  window: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  box: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.6 4.5L20 16M20 20v-4h-4"/>',
  more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  file: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
};
const icon = (n) => `<svg class="i" viewBox="0 0 24 24">${ICONS[n] || ''}</svg>`;

const KIND = { cli: 'Command line', gui: 'Desktop', web: 'Web app', static: 'Web app', auto: 'App' };
const KIND_ICON = { cli: 'terminal', gui: 'window', web: 'globe', static: 'globe', auto: 'box' };

// ---------- bridge helpers ----------
function cleanError(err) {
  const msg = String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const e = new Error(msg);
  e.log = err?.log;
  return e;
}
const api = (m, ...a) => window.aas.invoke(m, ...a).catch((err) => { throw cleanError(err); });
const native = (m, ...a) => window.aas.native(m, ...a).catch((err) => { throw cleanError(err); });

function toast(msg, kind = '', ms = 5200) {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.innerHTML = `<div style="flex:1">${msg}</div><button class="btn ghost small" style="color:inherit;padding:0 4px">${icon('x')}</button>`;
  $('button', el).onclick = () => el.remove();
  $('#toasts').append(el);
  if (ms) setTimeout(() => el.remove(), ms);
}

function modal(title, bodyHtml) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal card"><div class="mh"><b style="flex:1">${title}</b><button class="btn ghost small" data-close>${icon('x')}</button></div><div class="mb">${bodyHtml}</div></div>`;
  bg.addEventListener('click', (e) => { if (e.target === bg || e.target.closest('[data-close]')) bg.remove(); });
  document.body.append(bg);
  return bg;
}

const avatar = (owner, size = 96) => `https://github.com/${encodeURIComponent(owner)}.png?size=${size}`;
const fmtStars = (n) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n ?? ''));
const fmtSize = (n) => (n == null ? '' : n < 1e6 ? Math.max(1, Math.round(n / 1e3)) + ' KB' : (n / 1e6).toFixed(n < 1e8 ? 1 : 0) + ' MB');
function ago(iso) {
  const d = (Date.now() - Date.parse(iso)) / 86400000;
  if (d < 1) return 'today';
  if (d < 30) return `${Math.round(d)} days ago`;
  if (d < 365) return `${Math.round(d / 30)} months ago`;
  return `${(d / 365).toFixed(1)} years ago`;
}
const installedIds = () => new Set(state.library.map((a) => a.id));

// ---------- shell ----------
function renderNav() {
  const route = location.hash.split('/')[1] || 'discover';
  const running = [...state.runs.values()].filter((r) => r.status !== 'exited' && r.kind !== 'gui').length;
  const items = simple() ? [
    ['home', 'compass', t('nav.home')],
    ['mine', 'library', t('nav.mine'), state.library.length || ''],
    ['settings', 'gear', t('nav.settings')],
  ] : [
    ['discover', 'compass', 'Discover'],
    ['lists', 'stack', 'Awesome lists'],
    ['library', 'library', 'My apps', state.library.length || ''],
    ['running', 'play', 'Running', running || ''],
    ['settings', 'gear', 'Settings'],
  ];
  $('#q').placeholder = simple() ? t('home.ask') : 'Search GitHub, or paste a link like github.com/owner/repo';
  $('.brand small').textContent = t('brand.sub');
  const active = { app: 'discover', search: 'discover', list: 'lists', studio: 'library' }[route] || route;
  $('#nav').innerHTML = items.map(([r, ic, label, count]) =>
    `<a href="#/${r}" class="${active === r ? 'on' : ''}">${icon(ic)}${label}${count !== undefined && count !== '' ? `<span class="count">${count}</span>` : ''}</a>`).join('');
}

function renderFoot() {
  const s = state.status;
  if (!s) return;
  const r = s.rate;
  const low = r?.remaining != null && r.remaining < 15;
  const rate = r?.remaining == null ? 'GitHub: ready'
    : `GitHub: ${r.remaining.toLocaleString()} of ${r.limit.toLocaleString()} lookups left${low ? ` until ${new Date(r.reset).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}`;
  const tip = r?.authenticated ? 'Signed in to GitHub: 5,000 lookups an hour'
    : 'Opening a new app page uses 2–3 lookups; pages opened in the last day are free. Sign in under Settings for 5,000 an hour.';
  if (simple()) {
    $('#foot').innerHTML = `<div>${esc(s.platformLabel)}</div><div>${t('mode.simple')} · <a href="#/settings">${t('nav.settings')}</a></div>`;
    return;
  }
  $('#foot').innerHTML = `
    <div>${esc(s.platformLabel)}</div>
    <div><span class="dot ${s.sandbox ? '' : 'off'}"></span>Sandbox ${s.sandbox ? 'on' : 'off'}</div>
    <a href="#/settings" class="rate ${low ? 'low' : ''}" title="${esc(tip)}">${rate}</a>`;
}

async function refreshStatus() {
  try { state.status = await api('status'); renderFoot(); } catch { /* engine busy */ }
}

async function refreshLibrary() {
  state.library = await api('installedApps');
  for (const a of state.library) for (const r of a.running) state.runs.set(r.runId, r);
  renderNav();
}

// ---------- routing ----------
async function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  const [view, a, b] = parts;
  renderNav();
  document.body.classList.toggle('on-home', simple() && (view === 'home' || !view)); // home has its own big ask box
  if (view !== 'ask' && view !== 'search') $('#q').value = '';
  $('#main').scrollTop = 0;
  try {
    page.onclick = null;
    switch (view) {
      case 'home': page.onclick = simpleClick; return await viewHome();
      case 'task': page.onclick = simpleClick; return await viewTask(a);
      case 'a': page.onclick = simpleClick; return await viewSimpleApp(parts.slice(1).join('/'));
      case 'ask': page.onclick = simpleClick; return await viewAsk(parts.slice(1).join('/'));
      case 'mine': page.onclick = simpleClick; return await viewMine();
      case 'welcome': page.onclick = simpleClick; return await viewWelcome();
      case 'search': return await viewSearch(parts.slice(1).join('/'));
      case 'app': return await viewDetails(a, b);
      case 'library': return viewLibrary();
      case 'studio': return await viewStudio(a, b);
      case 'lists': return viewLists();
      case 'list': return await viewList(a, b);
      case 'running': return viewRunning();
      case 'settings': return await viewSettings();
      case 'discover': return viewDiscover();
      default: if (simple()) { page.onclick = simpleClick; return await viewHome(); } return viewDiscover();
    }
  } catch (err) {
    page.innerHTML = `<div class="card empty"><h3>Something went wrong</h3><p>${esc(cleanError(err).message)}</p><button class="btn" onclick="history.back()">${icon('back')} Back</button></div>`;
  }
}

$('#searchForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('#q').value.trim();
  if (!q) return;
  if (simple()) { location.hash = '#/ask/' + encodeURIComponent(q); return; }
  const m = q.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)/i) || q.match(/^([\w.-]+)\/([\w.-]+)$/);
  location.hash = m ? `#/app/${m[1]}/${m[2].replace(/\.git$/, '')}` : `#/search/${encodeURIComponent(q)}`;
});

// ---------- tiles ----------
function tile(item, installed) {
  const id = `${item.owner}/${item.repo}`.toLowerCase();
  const isIn = installed.has(id);
  if (isIn) item = { ...item, name: state.library.find((a) => a.id === id)?.name || item.name };
  return `<div class="card tile" data-go="#/${item.list ? 'list' : 'app'}/${esc(item.owner)}/${esc(item.repo)}">
    <img class="av" src="${avatar(item.owner, 88)}" alt="" loading="lazy" referrerpolicy="no-referrer">
    <div style="min-width:0;flex:1">
      <div class="t"><span>${esc(item.name || item.repo)}</span>${isIn ? '<span class="tag-installed">INSTALLED</span>' : ''}${item.list ? '<span class="tag-list">LIST</span>' : ''}</div>
      <div class="o">${esc(item.owner)}</div>
      <div class="d">${esc(item.blurb || item.description || '')}</div>
      ${item.stars != null ? `<div class="meta"><span>${icon('star').replace('class="i"', 'class="i" style="width:13px;height:13px;vertical-align:-2px"')} ${fmtStars(item.stars)}</span>${item.language ? `<span>${esc(item.language)}</span>` : ''}${item.pushedAt ? `<span>${ago(item.pushedAt)}</span>` : ''}</div>` : ''}
    </div>
  </div>`;
}

document.addEventListener('click', (e) => {
  const go = e.target.closest('[data-go]');
  if (go && !e.target.closest('button, a')) { location.hash = go.dataset.go; return; }
  const a = e.target.closest('a[href]');
  if (!a) return;
  const href = a.getAttribute('href');
  if (href.startsWith('#/')) return;
  e.preventDefault();
  if (href.startsWith('#')) {
    const target = document.getElementById(href.slice(1)) || document.getElementById('user-content-' + href.slice(1));
    target?.scrollIntoView({ behavior: 'smooth' });
    return;
  }
  const m = href.match(/^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  if (m && !['sponsors', 'orgs', 'topics', 'features', 'marketplace', 'apps'].includes(m[1])) { location.hash = `#/app/${m[1]}/${m[2]}`; return; }
  if (/^https?:\/\//.test(href)) native('openExternal', href);
});

// ---------- discover ----------
function viewDiscover() {
  const installed = installedIds();
  const shelves = state.home?.catalog?.shelves || [];
  page.innerHTML = `
    <section class="card hero">
      <div>
        <h1>Any GitHub project, one click away</h1>
        <p class="sub" style="margin:6px 0 0">The store reads a project, picks the best way to run it on <b>${esc(state.status?.platformLabel || 'this computer')}</b>, keeps it in its own folder, and checks that it works. You never need a terminal.</p>
      </div>
      <div class="steps">
        <div class="step"><i>1 · PROBE</i><b>Read the repo</b><span>releases, manifests and README, without cloning</span></div>
        <div class="step"><i>2 · PLAN</i><b>Pick a way</b><span>a ready-made build, a package or a container, best first</span></div>
        <div class="step"><i>3 · PROVE</i><b>Check it runs</b><span>a smoke test on this computer before it says done</span></div>
        <div class="step"><i>4 · USE</i><b>Open it</b><span>a window, a web window, or a form for command-line tools</span></div>
      </div>
    </section>
    ${shelves.map((s) => `
      <h2>${esc(s.title)}</h2><p class="sub">${esc(s.subtitle || '')}</p>
      <div class="grid">${s.items.map((it) => { const [owner, repo] = it.repo.split('/'); return tile({ owner, repo, blurb: it.blurb }, installed); }).join('')}</div>`).join('')}
    <h2>Shelves from awesome lists</h2><p class="sub">Every awesome-* list on GitHub can become a shelf.</p>
    <div class="lists">${(state.home?.catalog?.awesome || []).slice(0, 3).map(listCard).join('')}</div>`;
}

// ---------- search ----------
async function viewSearch(q) {
  $('#q').value = q;
  page.innerHTML = `<h1>Results for “${esc(q)}”</h1><p class="sub"><span class="spinner"></span> Searching GitHub…</p>`;
  const res = await api('search', q);
  refreshStatus();
  if (res.direct) { location.hash = `#/app/${res.direct.owner}/${res.direct.repo}`; return; }
  const installed = installedIds();
  page.innerHTML = `<h1>Results for “${esc(q)}”</h1><p class="sub">${res.total.toLocaleString()} repositories, most stars first. Archived ones are hidden.</p>
    ${res.items.length ? `<div class="grid">${res.items.map((i) => tile(i, installed)).join('')}</div>` : '<div class="card empty">Nothing found. Try other words.</div>'}`;
}

// ---------- details ----------
async function viewDetails(owner, repo) {
  const id = `${owner}/${repo}`.toLowerCase();
  page.innerHTML = `<div class="card dhead"><div class="av skeleton"></div><div><div class="skeleton" style="height:28px;width:40%"></div><div class="skeleton" style="height:16px;width:70%;margin-top:10px"></div></div></div>
    <p class="sub" style="margin-top:14px"><span class="spinner"></span> Reading ${esc(owner)}/${esc(repo)} and working out how to install it…</p>`;
  const d = await api('details', `${owner}/${repo}`);
  state.details.set(d.id, d);
  if (!state.sel.has(d.id)) state.sel.set(d.id, Math.max(0, d.candidates.findIndex((c) => c.available)));
  refreshStatus();
  if (location.hash.toLowerCase() !== `#/app/${id}` && !location.hash.toLowerCase().startsWith(`#/app/${d.id}`)) return;
  renderDetails(d.id);
}

function renderDetails(id) {
  const d = state.details.get(id);
  if (!d) return;
  const app = state.library.find((a) => a.id === d.id);
  const i = d.info;
  const sel = state.sel.get(d.id) ?? 0;
  const c = d.candidates[sel];
  page.innerHTML = `
    <section class="card dhead">
      <img class="av" src="${esc(i.avatar)}&s=168" alt="" referrerpolicy="no-referrer">
      <div style="min-width:0">
        <div class="faint" style="font-size:13px">${esc(d.owner)}</div>
        <h1>${esc(app?.name || d.repo)}</h1>
        <p class="desc">${esc(i.description)}</p>
        <div class="facts">
          <span>${icon('star')} ${fmtStars(i.stars)} stars</span>
          ${i.language ? `<span>${icon('code')} ${esc(i.language)}</span>` : ''}
          ${i.license ? `<span>${icon('scale')} ${esc(i.license)}</span>` : ''}
          <span>${icon('clock')} updated ${ago(i.pushedAt)}</span>
          ${d.latestRelease ? `<span>${icon('box')} ${esc(d.latestRelease.tag)}</span>` : ''}
          <a href="${esc(i.htmlUrl)}">${icon('external')} GitHub</a>
          ${i.homepage ? `<a href="${esc(i.homepage)}">${icon('globe')} Website</a>` : ''}
        </div>
      </div>
      <div class="cta" id="cta">${ctaHtml(d, app, c)}</div>
    </section>
    <div class="dgrid">
      <div class="card readme" id="readme">${renderReadme(d)}</div>
      <div>
        <div class="card panel">
          <h3>How it will be installed</h3>
          ${d.list ? `<p class="muted">This repo is a list of ${d.list.count.toLocaleString()} GitHub projects, not an app. Open it as a shelf and install any of them.</p>
            <a class="btn primary" href="#/list/${esc(d.owner)}/${esc(d.repo)}">${icon('stack')} Browse the list</a>` : ''}
          ${d.list && !d.candidates.length ? '' : d.candidates.length ? `<div class="ways">${d.candidates.map((x) => wayHtml(x, sel)).join('')}</div>
          ${c ? `<ol class="plan">${c.plan.map((p) => `<li>${esc(p)}</li>`).join('')}<li class="then">${esc(c.then)}</li></ol>` : ''}
          <p class="faint" style="font-size:12px;margin:10px 0 0">Everything goes into this app's own folder. Nothing needs admin rights. Uninstalling removes the folder.</p>`
            : `<p class="muted">No install route was found. The repo has no ready-made download for ${esc(state.status?.platformLabel || 'this computer')}, and its files don't match a route the store can run safely. It may be a library, a docs site, or need manual steps.</p>
               <div class="row" id="noway">${i.homepage ? `<a class="btn" href="${esc(i.homepage)}">${icon('globe')} Open its website</a>` : ''}</div>`}
        </div>
        <div class="card panel">
          <div class="row" style="justify-content:space-between"><h3 style="margin:0">Trust</h3>${trustBadge((c || d).trust || d.trust)}</div>
          <div class="trust">${((c || d).trust || d.trust).signals.map((s) => `<div class="sig ${s.level}">${icon(s.level === 'good' ? 'check' : s.level === 'warn' ? 'alert' : 'info')}<span>${esc(s.text)}</span></div>`).join('')}</div>
        </div>
      </div>
    </div>`;
  // no route: point at the README's own install steps
  const noway = $('#noway', page);
  const howto = noway && $$('#readme h1, #readme h2, #readme h3', page).find((h) => /install|getting started|quick ?start|download|setup|usage/i.test(h.textContent));
  if (howto) {
    const b = document.createElement('button');
    b.className = 'btn';
    b.innerHTML = `${icon('file')} Read its install steps`;
    b.onclick = () => howto.scrollIntoView({ behavior: 'smooth', block: 'start' });
    noway.prepend(b);
  }
  $$('.way', page).forEach((el) => el.addEventListener('click', () => {
    const idx = Number(el.dataset.idx);
    if (!d.candidates[idx].available) return;
    state.sel.set(d.id, idx);
    renderDetails(d.id);
  }));
  wireCta(d);
}

function trustBadge(t) {
  return `<span class="trustbadge ${t.level}">${icon(t.level === 'care' ? 'alert' : 'shield')}${esc(t.label)}</span>`;
}

function wayHtml(x, sel) {
  return `<label class="way ${x.index === sel ? 'sel' : ''} ${x.available ? '' : 'off'}" data-idx="${x.index}">
    <input type="radio" name="way" ${x.index === sel ? 'checked' : ''} ${x.available ? '' : 'disabled'}>
    <div><div class="wt">${esc(x.title)} ${x.shared ? '<span class="chip accent">shared recipe</span>' : ''}</div>
      <div class="wd">${esc(x.detail)}</div>
      <div class="row" style="gap:6px;margin-top:4px"><span class="chip">${icon(KIND_ICON[x.kind] || 'box').replace('class="i"', 'class="i" style="width:13px;height:13px"')} ${KIND[x.kind] || 'App'}</span>${x.download ? `<span class="chip">${fmtSize(x.download)}</span>` : ''}${x.reason ? `<span class="chip warn">${esc(x.reason)}</span>` : ''}</div>
    </div></label>`;
}

function ctaHtml(d, app, c) {
  const job = state.jobs.get(d.id);
  if (job && !job.done) {
    const pct = job.totalBytes ? Math.round((job.received / job.totalBytes) * 100) : null;
    return `<div class="progress">
      <div class="ptext">Step ${Math.min(job.index + 1, job.total + 1)} of ${job.total + 1} · ${esc(job.text || 'Starting…')}</div>
      <div class="bar ${pct == null ? 'indet' : ''}"><div style="width:${pct ?? 30}%"></div></div>
      <div class="row" style="justify-content:space-between"><span class="faint" style="font-size:12px">${pct != null ? `${fmtSize(job.received)} of ${fmtSize(job.totalBytes)}` : ''}</span>
      <span><button class="btn small ghost" data-act="joblog">Details</button><button class="btn small" data-act="cancel">Cancel</button></span></div>
    </div>`;
  }
  if (job?.error) {
    return `<div class="note" style="color:var(--bad)">${icon('alert')} ${esc(job.error)}</div>
      <div class="row"><button class="btn small" data-act="joblog">Show log</button>${nextWay(d) != null ? '<button class="btn small primary" data-act="nextway">Try another way</button>' : ''}</div>`;
  }
  if (app) {
    const running = [...state.runs.values()].find((r) => r.appId === app.id && r.status !== 'exited' && r.kind !== 'cli');
    return `<div class="row">
        ${running ? `<button class="btn" data-act="stop" data-run="${running.runId}">${icon('stop')} Stop</button>` : ''}
        <button class="btn primary big" data-act="open">${icon(app.kind === 'cli' ? 'terminal' : 'play')} ${app.kind === 'cli' ? 'Open in CLI Studio' : 'Open'}</button></div>
      <div class="note">${app.verified?.ok ? `${icon('check').replace('class="i"', 'class="i" style="color:var(--good);width:14px;height:14px;vertical-align:-2px"')} Verified on this computer` : 'Installed (not verified)'} · ${esc(app.version || '')} · ${fmtSize(app.sizeBytes)}</div>
      <div class="row"><button class="btn small ghost" data-act="install">${icon('refresh')} Reinstall</button><button class="btn small ghost danger" data-act="uninstall">${icon('trash')} Uninstall</button></div>`;
  }
  if (d.list) return `<a class="btn primary big" href="#/list/${esc(d.owner)}/${esc(d.repo)}">${icon('stack')} Browse the list</a>
    <div class="note">A list of ${d.list.count.toLocaleString()} projects, not an app</div>`;
  if (!c) return `<div class="note">No install route found</div>
    <a class="btn small" href="${esc(d.info.htmlUrl)}">${icon('external')} Open on GitHub</a>`;
  return `<button class="btn primary big" data-act="install" ${c.available ? '' : 'disabled'}>${icon('download')} Install</button>
    <div class="note">${esc(c.title)}${c.download ? ` · ${fmtSize(c.download)}` : ''}</div>`;
}

function nextWay(d) {
  const cur = state.sel.get(d.id) ?? 0;
  const n = d.candidates.findIndex((c, i) => i > cur && c.available);
  return n >= 0 ? n : null;
}

function wireCta(d) {
  const cta = $('#cta');
  if (!cta) return;
  cta.onclick = async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const app = state.library.find((a) => a.id === d.id);
    switch (btn.dataset.act) {
      case 'install': return startInstall(d);
      case 'cancel': return api('cancel', d.id);
      case 'joblog': return showJobLog(d.id);
      case 'nextway': state.sel.set(d.id, nextWay(d)); state.jobs.delete(d.id); renderDetails(d.id); return startInstall(d);
      case 'open': return openApp(app);
      case 'stop': await api('stop', btn.dataset.run); return;
      case 'uninstall': return uninstall(app);
    }
  };
}

async function startInstall(d) {
  const idx = state.sel.get(d.id) ?? 0;
  state.jobs.set(d.id, { index: 0, total: d.candidates[idx].plan.length, text: 'Starting…', log: [], received: 0, totalBytes: 0 });
  updateCta(d.id);
  try {
    await api('install', `${d.owner}/${d.repo}`, idx);
  } catch (err) {
    const job = state.jobs.get(d.id) || { log: [] };
    job.error = err.message.split('\n')[0];
    job.done = true;
    if (err.log) job.log.push(err.log);
    state.jobs.set(d.id, job);
    updateCta(d.id);
  }
}

function updateCta(id) {
  const d = state.details.get(id);
  const el = $('#cta');
  if (!d || !el || !location.hash.toLowerCase().startsWith(`#/app/${id}`)) return;
  const app = state.library.find((a) => a.id === id);
  el.innerHTML = ctaHtml(d, app, d.candidates[state.sel.get(id) ?? 0]);
}

function showJobLog(id) {
  const job = state.jobs.get(id);
  const m = modal('Install log', `<div class="console" id="joblog">${esc((job?.log || []).join('\n'))}</div>`);
  const c = $('#joblog', m);
  c.scrollTop = c.scrollHeight;
}

function renderReadme(d) {
  if (!d.readme) return '<p class="muted">This repo has no README.</p>';
  const isMd = !d.readmeName || /\.(md|markdown)$/i.test(d.readmeName) || !/\./.test(d.readmeName);
  let html = isMd ? window.marked.parse(d.readme, { gfm: true, async: false }) : `<pre>${esc(d.readme)}</pre>`;
  html = window.DOMPurify.sanitize(html, { ADD_ATTR: ['align'], FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe', 'video', 'audio'] });
  const div = document.createElement('div');
  div.innerHTML = html;
  const rawBase = `https://raw.githubusercontent.com/${d.owner}/${d.repo}/${d.ref}/`;
  const blobBase = `https://github.com/${d.owner}/${d.repo}/blob/${d.ref}/`;
  for (const img of div.querySelectorAll('img')) {
    const s = img.getAttribute('src') || '';
    if (s && !/^(https?:|data:)/i.test(s)) img.setAttribute('src', new URL(s.replace(/^\.?\//, ''), rawBase).href);
    else if (/^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\//.test(s)) img.setAttribute('src', s.replace('/blob/', '/raw/'));
    img.setAttribute('loading', 'lazy');
    img.setAttribute('referrerpolicy', 'no-referrer');
  }
  for (const a of div.querySelectorAll('a[href]')) {
    const h = a.getAttribute('href');
    if (!h.startsWith('#') && !/^(https?:|mailto:)/i.test(h)) a.setAttribute('href', new URL(h.replace(/^\.?\//, ''), blobBase).href);
  }
  // GitHub-style heading ids, so "#installation" links inside the README work
  const used = new Map();
  for (const hEl of div.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    let slug = hEl.textContent.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-');
    const n = used.get(slug) || 0;
    used.set(slug, n + 1);
    if (n) slug += '-' + n;
    hEl.id = 'user-content-' + slug;
  }
  return div.innerHTML;
}

// ---------- open / stop ----------
async function openApp(app) {
  if (!app) return;
  if (app.kind === 'cli') { location.hash = `#/studio/${app.owner}/${app.repo}`; return; }
  try {
    const r = await api('launch', app.id);
    state.runs.set(r.runId, r);
    if (app.kind === 'gui') { toast(`Started ${esc(app.name)}`); return; }
    if (r.status === 'ready' && r.url) showWebApp(r, app);
    else { state.pendingOpen.add(r.runId); toast(`Starting ${esc(app.name)}… it opens in its own window when ready.`); }
    renderNav();
    if (location.hash.startsWith('#/app/')) updateCta(app.id);
    if (location.hash.startsWith('#/library')) viewLibrary();
  } catch (err) {
    toast(`Could not start ${esc(app.name)}: ${esc(err.message)}`, 'bad', 9000);
  }
}

async function showWebApp(run, app) {
  const ok = await native('openAppWindow', { url: run.url, title: app?.name || run.name, appId: run.appId, runId: run.runId });
  if (!ok && !window.aas.desktop) toast(`${esc(app?.name || run.name)} is ready: <a href="${esc(run.url)}" target="_blank" style="color:inherit;text-decoration:underline">open it</a>`, 'good', 0);
}

async function uninstall(app) {
  if (!app || !confirm(`Uninstall ${app.name}? Its folder (${fmtSize(app.sizeBytes)}), settings and data are deleted.`)) return;
  await api('uninstall', app.id);
  toast(`Uninstalled ${esc(app.name)}`);
  await refreshLibrary();
  route();
}

// ---------- library ----------
function viewLibrary() {
  const apps = state.library;
  page.innerHTML = `<h1>My apps</h1><p class="sub">Each app lives in its own folder with its own runtime. Uninstalling removes everything.</p>
    ${apps.length ? `<div class="lib">${apps.map(appRow).join('')}</div>` : `<div class="card empty"><h3>No apps yet</h3><p>Find something on the <a href="#/discover">Discover</a> page, or paste a GitHub link in the search box.</p></div>`}`;
  for (const a of apps) if (a.icon && window.aas.desktop) native('iconData', a.id).then((src) => { const img = $(`img[data-icon="${a.id}"]`); if (src && img) img.src = src; });
  page.onclick = async (e) => {
    const btn = e.target.closest('[data-act]');
    const menu = e.target.closest('.menu');
    $$('.menu.open').forEach((m) => { if (m !== menu) m.classList.remove('open'); });
    if (!btn) return;
    const app = state.library.find((a) => a.id === btn.dataset.id);
    switch (btn.dataset.act) {
      case 'open': return openApp(app);
      case 'menu': return btn.closest('.menu').classList.toggle('open');
      case 'stop': for (const r of state.runs.values()) if (r.appId === app.id && r.status !== 'exited') await api('stop', r.runId); return;
      case 'details': location.hash = `#/app/${app.owner}/${app.repo}`; return;
      case 'update': {
        toast(`Checking ${esc(app.name)} for updates…`, '', 2500);
        const u = await api('checkUpdate', app.id).catch((err) => ({ error: err.message }));
        if (u?.error) toast(esc(u.error), 'bad');
        else if (u.update) toast(`${esc(app.name)} ${esc(u.latest)} is out (you have ${esc(u.current)}). <a href="#/app/${app.owner}/${app.repo}" style="color:inherit;text-decoration:underline">Reinstall to update</a>`, 'good', 10000);
        else toast(`${esc(app.name)} is up to date (${esc(u.current)})`, 'good');
        return;
      }
      case 'log': { const text = await api('logs', app.id); const m = modal(`${esc(app.name)} log`, `<div class="console">${esc(text)}</div>`); const c = $('.console', m); c.scrollTop = c.scrollHeight; return; }
      case 'folder': { const t = await api('terminalCommand', app.id); return native('showFolder', t.bin.replace(/[/\\]bin$/, '')); }
      case 'terminal': return openTerminal(app);
      case 'recipe': {
        const r = await api('exportRecipe', app.id);
        const text = JSON.stringify(r, null, 2);
        const m = modal('Recipe', `<p class="muted" style="margin-top:0">The exact steps that installed ${esc(app.name)} on this computer. Share it, and another copy of the store can use it instead of guessing.</p><div class="console">${esc(text)}</div><div class="row" style="margin-top:10px"><button class="btn" data-copy>${icon('copy')} Copy</button></div>`);
        $('[data-copy]', m).onclick = () => { navigator.clipboard.writeText(text); toast('Recipe copied'); };
        return;
      }
      case 'sandbox': {
        await api('setAppOptions', app.id, { sandbox: app.sandbox === false });
        await refreshLibrary();
        toast(`Sandbox ${app.sandbox === false ? 'on' : 'off'} for ${esc(app.name)}`);
        return viewLibrary();
      }
      case 'uninstall': return uninstall(app);
    }
  };
}

function appRow(a) {
  const running = [...state.runs.values()].filter((r) => r.appId === a.id && r.status !== 'exited' && r.kind !== 'cli');
  const starting = running.some((r) => r.status !== 'ready');
  const sandboxable = a.kind === 'cli' || (a.kind === 'web' && !a.launch?.container);
  return `<div class="card app-row">
    <img class="av" data-icon="${esc(a.id)}" src="${avatar(a.owner, 96)}" alt="" referrerpolicy="no-referrer">
    <div style="min-width:0">
      <div class="n" data-act="details" data-id="${esc(a.id)}">${esc(a.name)} <span class="faint" style="font-weight:400;font-size:12.5px">${esc(a.owner)}/${esc(a.repo)}</span></div>
      <div class="m">
        <span class="chip">${icon(KIND_ICON[a.kind]).replace('class="i"', 'class="i" style="width:13px;height:13px"')} ${KIND[a.kind]}</span>
        <span>${esc(a.version || '')}</span><span>${fmtSize(a.sizeBytes)}</span>
        ${a.verified?.ok ? `<span class="chip good" title="${esc(a.verified.check)}: ${esc(a.verified.output)}">${icon('check').replace('class="i"', 'class="i" style="width:13px;height:13px"')} verified</span>` : '<span class="chip warn">not verified</span>'}
        ${running.length ? `<span class="chip accent">${starting ? '<span class="spinner" style="width:11px;height:11px"></span> starting' : 'running'}</span>` : ''}
        ${sandboxable && a.sandbox === false ? '<span class="chip warn">sandbox off</span>' : ''}
      </div>
    </div>
    <div class="row">
      ${running.length ? `<button class="btn" data-act="stop" data-id="${esc(a.id)}">${icon('stop')} Stop</button>` : ''}
      <button class="btn primary" data-act="open" data-id="${esc(a.id)}">${icon(a.kind === 'cli' ? 'terminal' : 'play')} Open</button>
      <div class="menu"><button class="btn ghost" data-act="menu" data-id="${esc(a.id)}" title="More">${icon('more')}</button>
        <div class="menu-pop card">
          <button data-act="update" data-id="${esc(a.id)}">${icon('refresh')} Check for update</button>
          ${a.kind === 'cli' ? `<button data-act="terminal" data-id="${esc(a.id)}">${icon('terminal')} Open a terminal with it</button>` : ''}
          <button data-act="log" data-id="${esc(a.id)}">${icon('file')} Show log</button>
          ${window.aas.desktop ? `<button data-act="folder" data-id="${esc(a.id)}">${icon('folder')} Show its folder</button>` : ''}
          <button data-act="recipe" data-id="${esc(a.id)}">${icon('code')} Recipe</button>
          ${sandboxable ? `<button data-act="sandbox" data-id="${esc(a.id)}">${icon('shield')} Sandbox: ${a.sandbox === false ? 'off → turn on' : 'on → turn off'}</button>` : ''}
          <hr><button data-act="uninstall" data-id="${esc(a.id)}" style="color:var(--bad)">${icon('trash')} Uninstall</button>
        </div></div>
    </div></div>`;
}

async function openTerminal(app) {
  const t = await api('terminalCommand', app.id);
  if (window.aas.desktop) {
    try { await native('openTerminal', { bin: t.bin }); toast(`Terminal opened. Type <code>${esc(t.command || '')}</code> to use ${esc(app.name)}.`); return; } catch (err) { toast(esc(err.message), 'bad'); }
  }
  const m = modal('Use it in a terminal', `<p class="muted" style="margin-top:0">Paste this into a terminal first:</p><div class="cmdline">${esc(t.shell)}</div><p class="muted">Then run <code>${esc(t.command || '')}</code>.</p><button class="btn" data-copy>${icon('copy')} Copy</button>`);
  $('[data-copy]', m).onclick = () => { navigator.clipboard.writeText(t.shell); toast('Copied'); };
}

// ---------- CLI Studio ----------
async function viewStudio(owner, repo, { subcommand = [], command = null } = {}) {
  const id = `${owner}/${repo}`.toLowerCase();
  const app = state.library.find((a) => a.id === id);
  if (!app) { page.innerHTML = '<div class="card empty">This app is not installed.</div>'; return; }
  page.innerHTML = `<h1>${esc(app.name)} <span class="faint" style="font-size:16px;font-weight:400">CLI Studio</span></h1><p class="sub"><span class="spinner"></span> Reading its --help…</p>`;
  const help = await api('cliHelp', id, subcommand, command);
  const prev = state.studio?.appId === id ? state.studio : null;
  state.studio = {
    appId: id, app, help, schema: help.schema, subcommand, command: help.command,
    values: { options: {}, positionals: [] }, raw: false, rawText: '', filter: '',
    runId: prev?.runId || null, output: prev?.output || '',
  };
  renderStudio();
}

function cmdName() {
  const s = state.studio;
  return s.help.command.split('/').pop();
}

function currentArgv() {
  const s = state.studio;
  if (s.raw) return shellSplit(s.rawText);
  const argv = [...s.subcommand];
  for (const o of s.schema.options) {
    const key = o.long || o.short;
    const v = s.values.options[key];
    if (v == null || v === false || v === '') continue;
    if (!o.takesValue || (v === true && o.optionalValue)) argv.push(key);
    else if (o.long) argv.push(`${o.long}=${v}`);
    else argv.push(o.short, String(v));
  }
  s.schema.positionals.forEach((p, i) => {
    const v = s.values.positionals[i];
    if (v == null || v === '') return;
    if (p.variadic) argv.push(...shellSplit(v));
    else argv.push(v);
  });
  return argv;
}

function quote(a) {
  return /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`;
}

function shellSplit(s) {
  const out = [];
  let cur = '', q = null, any = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === q) q = null; else if (ch === '\\' && q === '"' && i + 1 < s.length) cur += s[++i]; else cur += ch; }
    else if (ch === '"' || ch === "'") { q = ch; any = true; }
    else if (/\s/.test(ch)) { if (cur || any) out.push(cur); cur = ''; any = false; }
    else if (ch === '\\' && i + 1 < s.length) cur += s[++i];
    else cur += ch;
  }
  if (cur || any) out.push(cur);
  return out;
}

function fieldHtml(o, kind, index) {
  const key = kind === 'pos' ? `p${index}` : (o.long || o.short);
  const val = kind === 'pos' ? (state.studio.values.positionals[index] ?? '') : (state.studio.values.options[key] ?? '');
  const label = kind === 'pos'
    ? `${esc(o.name)}${o.optional ? ' <span class="faint">(optional)</span>' : ''}${o.variadic ? ' <span class="faint">(one or more)</span>' : ''}`
    : `<code>${esc(o.flags.join(', '))}</code>`;
  const help = esc(o.description || '');
  const attrs = `data-kind="${kind}" data-key="${esc(key)}" data-index="${index}"`;
  if (kind === 'opt' && o.type === 'flag') {
    return `<div class="field flag"><label><input type="checkbox" ${attrs} ${val ? 'checked' : ''}> <code>${esc(o.flags.join(', '))}</code></label>${help ? `<div class="help">${help}</div>` : ''}</div>`;
  }
  let input;
  if (o.type === 'choice') {
    input = `<select ${attrs}><option value="">${o.default ? `default (${esc(o.default)})` : '—'}</option>${o.choices.map((c) => `<option ${val === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>`;
  } else if (o.type === 'path' || o.type === 'dir') {
    input = `<div class="pick"><input type="text" ${attrs} value="${esc(val)}" placeholder="${o.variadic ? (o.type === 'dir' ? 'folders' : 'files') + ', separated by spaces' : (o.type === 'dir' ? 'a folder' : 'a file')}">${window.aas.desktop ? `<button class="btn small" data-pick="${o.type}" ${attrs}>${icon('folder')} Choose</button>` : ''}</div>`;
  } else {
    input = `<input type="${o.type === 'number' ? 'number' : 'text'}" ${attrs} value="${esc(val)}" placeholder="${esc(o.default ? 'default: ' + o.default : (o.valueName || ''))}">`;
  }
  return `<div class="field"><label>${label}${kind === 'opt' && o.valueName ? ` <span class="faint" style="font-weight:400">${esc(o.valueName)}</span>` : ''}</label>${input}${help ? `<div class="help">${help}</div>` : ''}</div>`;
}

function renderStudio() {
  const s = state.studio;
  const { schema, app } = s;
  const f = s.filter.toLowerCase();
  const opts = schema.options.filter((o) => !f || (o.flags.join(' ') + ' ' + o.description).toLowerCase().includes(f));
  const groups = [];
  for (const o of opts) {
    let g = groups.find((x) => x.name === o.group);
    if (!g) groups.push((g = { name: o.group, items: [] }));
    g.items.push(o);
  }
  const commands = s.help.commands || [];
  page.innerHTML = `
    <div class="row" style="justify-content:space-between">
      <div><h1>${esc(app.name)} <span class="faint" style="font-size:16px;font-weight:400">CLI Studio</span></h1>
        <p class="sub" style="margin:0">${esc(schema.description || app.description || '')}</p></div>
      <div class="row">
        <button class="btn" data-act="fullhelp">${icon('file')} Full help</button>
        <button class="btn" data-act="terminal">${icon('terminal')} Terminal</button>
      </div>
    </div>
    <div class="studio">
      <div class="card form">
        ${commands.length > 1 ? `<div class="field"><label>Program</label><select data-act="command">${commands.map((c) => `<option value="${esc(c)}" ${c === s.command ? 'selected' : ''}>${esc(c.split('/').pop())}</option>`).join('')}</select></div>` : ''}
        <div class="crumbs"><a href="#" data-sub="-1">${esc(cmdName())}</a>${s.subcommand.map((x, i) => ` › <a href="#" data-sub="${i}">${esc(x)}</a>`).join('')}</div>
        ${schema.commands.length ? `<div class="group-title">Commands</div><div class="subcmds">${schema.commands.slice(0, 40).map((c) => `<button class="btn small" data-subcmd="${esc(c.name)}" title="${esc(c.description)}">${esc(c.name)}</button>`).join('')}</div>` : ''}
        ${schema.positionals.length ? `<div class="group-title">Inputs</div>${schema.positionals.map((p, i) => fieldHtml(p, 'pos', i)).join('')}` : ''}
        ${schema.options.length > 12 ? `<div class="field"><input type="text" id="optfilter" placeholder="Filter ${schema.options.length} options…" value="${esc(s.filter)}"></div>` : ''}
        ${groups.map((g, gi) => `<details ${gi < 2 || f ? 'open' : ''}><summary class="group-title" style="cursor:pointer">${esc(g.name)} (${g.items.length})</summary>${g.items.map((o) => fieldHtml(o, 'opt', 0)).join('')}</details>`).join('')}
        ${!schema.options.length && !schema.positionals.length && !schema.commands.length ? '<p class="muted">Its --help could not be read as a form. Type the arguments on the right instead.</p>' : ''}
      </div>
      <div>
        <div class="card panel">
          <div class="row" style="justify-content:space-between;margin-bottom:8px"><h3 style="margin:0">Command</h3>
            <label class="faint" style="font-size:12.5px"><input type="checkbox" id="rawmode" ${s.raw ? 'checked' : ''}> type it myself</label></div>
          ${s.raw ? `<div class="raw"><input id="rawtext" value="${esc(s.rawText)}" placeholder="arguments, e.g. --version"><span></span></div>` : `<div class="cmdline" id="preview"></div>`}
          <div class="row" style="margin-top:10px">
            <button class="btn primary" data-act="run">${icon('play')} Run</button>
            <button class="btn" data-act="stoprun" ${s.runId && state.runs.get(s.runId)?.status !== 'exited' ? '' : 'disabled'}>${icon('stop')} Stop</button>
            <span class="spacer"></span>
            <span class="faint" style="font-size:12px">${s.help.sandbox ? `${icon('shield').replace('class="i"', 'class="i" style="width:14px;height:14px;vertical-align:-2px"')} Sandboxed: it sees only its own folder and the files you choose` : 'Runs with your normal user rights'}</span>
          </div>
        </div>
        <div class="card panel">
          <div class="row" style="justify-content:space-between;margin-bottom:8px"><h3 style="margin:0">Output</h3><span id="runstate" class="faint" style="font-size:12.5px"></span></div>
          <div class="console" id="out"></div>
          <div id="urlbar"></div>
          <div class="stdin"><input id="stdin" placeholder="Send text to the program (stdin)"><button class="btn small" data-act="send">Send</button><button class="btn small" data-act="eof" title="End of input">End input</button></div>
        </div>
      </div>
    </div>`;
  updatePreview();
  renderOutput();

  const form = $('.form', page);
  form.addEventListener('input', onFieldInput);
  form.addEventListener('change', onFieldInput);
  $('#optfilter')?.addEventListener('input', (e) => { s.filter = e.target.value; const pos = e.target.selectionStart; renderStudio(); const el = $('#optfilter'); el.focus(); el.setSelectionRange(pos, pos); });
  $('#rawmode').addEventListener('change', (e) => { s.rawText = currentArgv().map(quote).join(' '); s.raw = e.target.checked; renderStudio(); });
  $('#rawtext')?.addEventListener('input', (e) => { s.rawText = e.target.value; });
  $('#rawtext')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') runStudio(); });
  $('#stdin').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendStdin(); });
  page.onclick = async (e) => {
    const sub = e.target.closest('[data-sub]');
    if (sub) { e.preventDefault(); const i = Number(sub.dataset.sub); return viewStudio(app.owner, app.repo, { subcommand: s.subcommand.slice(0, i + 1), command: s.command }); }
    const sc = e.target.closest('[data-subcmd]');
    if (sc) return viewStudio(app.owner, app.repo, { subcommand: [...s.subcommand, sc.dataset.subcmd], command: s.command });
    const pick = e.target.closest('[data-pick]');
    if (pick) {
      const p = await native('pickPath', { dir: pick.dataset.pick === 'dir' });
      if (!p) return;
      const input = pick.previousElementSibling;
      const list = shellSplit(input.value);
      const isVar = pick.dataset.kind === 'pos' && s.schema.positionals[Number(pick.dataset.index)]?.variadic;
      input.value = isVar ? [...list, p].map(quote).join(' ') : p;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    const btn = e.target.closest('[data-act]');
    if (!btn || btn.tagName === 'SELECT') return;
    switch (btn.dataset.act) {
      case 'run': return runStudio();
      case 'stoprun': return api('stop', s.runId);
      case 'send': return sendStdin();
      case 'eof': return api('input', s.runId, null);
      case 'fullhelp': return modal(`${esc(cmdName())} --help`, `<div class="console" style="max-height:none">${esc(s.help.helpText)}</div>`);
      case 'terminal': return openTerminal(app);
      case 'openurl': return showWebApp({ url: btn.dataset.url, runId: s.runId, appId: app.id, name: app.name }, app);
    }
  };
  $('[data-act="command"]')?.addEventListener('change', (e) => viewStudio(app.owner, app.repo, { command: e.target.value }));
}

function onFieldInput(e) {
  const el = e.target;
  if (!el.dataset.kind) return;
  const s = state.studio;
  const v = el.type === 'checkbox' ? el.checked : el.value;
  if (el.dataset.kind === 'pos') s.values.positionals[Number(el.dataset.index)] = v;
  else s.values.options[el.dataset.key] = v;
  updatePreview();
}

function updatePreview() {
  const el = $('#preview');
  if (el) el.textContent = [cmdName(), ...currentArgv()].map(quote).join(' ');
}

async function runStudio() {
  const s = state.studio;
  const missing = s.raw ? [] : s.schema.positionals.filter((p, i) => !p.optional && !s.values.positionals[i] && s.schema.positionals.length <= 3 && !s.schema.usage.includes('[' + p.name));
  if (missing.length && !confirm(`${missing.map((m) => m.name).join(', ')} looks required. Run anyway?`)) return;
  const values = { options: { ...s.values.options }, positionals: s.schema.positionals.map((p, i) => (p.variadic ? shellSplit(s.values.positionals[i] || '') : s.values.positionals[i])) };
  s.output = '';
  try {
    const r = s.raw
      ? await api('cliRun', s.appId, { raw: shellSplit(s.rawText), command: s.command })
      : await api('cliRun', s.appId, { schema: s.schema, values, subcommand: s.subcommand, command: s.command });
    s.runId = r.runId;
    state.runs.set(r.runId, r);
    s.output = `$ ${[cmdName(), ...currentArgv()].map(quote).join(' ')}${r.sandboxed ? '   [sandboxed]' : ''}\n`;
    renderOutput();
    const stop = $('[data-act="stoprun"]'); if (stop) stop.disabled = false;
  } catch (err) {
    toast(esc(err.message), 'bad');
  }
}

function sendStdin() {
  const s = state.studio;
  const el = $('#stdin');
  if (!s.runId || !el.value) return;
  api('input', s.runId, el.value + '\n');
  s.output += el.value + '\n';
  el.value = '';
  renderOutput();
}

function renderOutput() {
  const s = state.studio;
  const out = $('#out');
  if (!out || !s) return;
  out.innerHTML = s.output ? ansiToHtml(s.output) : '<span class="dim">Press Run. The output shows up here.</span>';
  out.scrollTop = out.scrollHeight;
  const run = s.runId && state.runs.get(s.runId);
  const st = $('#runstate');
  if (st) st.innerHTML = !run ? '' : run.status === 'exited' ? `finished · exit code ${run.exitCode}` : '<span class="spinner" style="width:12px;height:12px"></span> running';
  const urls = [...new Set((s.output.match(/https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0):\d{2,5}[^\s'"<>)]*/g) || []))].slice(0, 3);
  const bar = $('#urlbar');
  if (bar) bar.innerHTML = urls.length && run?.status !== 'exited' ? `<div class="row" style="margin-top:8px">${urls.map((u) => { const url = u.replace(/(localhost|0\.0\.0\.0)/, '127.0.0.1').replace(/\/?$/, '/'); return `<button class="btn small primary" data-act="openurl" data-url="${esc(url)}">${icon('window')} Open ${esc(u)} in a window</button>`; }).join('')}</div>` : '';
}

function ansiToHtml(text) {
  let open = 0;
  const html = esc(text).replace(/\x1b\[([0-9;]*)m/g, (_, codes) => {
    let s = '';
    for (const c of (codes || '0').split(';').map(Number)) {
      if (c === 0) { s += '</span>'.repeat(open); open = 0; }
      else if (c === 1) { s += '<span class="ansi-b">'; open++; }
      else if ((c >= 30 && c <= 37) || (c >= 90 && c <= 97)) { s += `<span class="a${c >= 90 ? c - 60 : c}">`; open++; }
    }
    return s;
  }).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r(?!\n)/g, '\n');
  return html + '</span>'.repeat(open);
}

// ---------- awesome lists ----------
function listCard(l) {
  const [owner, repo] = l.repo.split('/');
  return `<div class="card list-card" data-go="#/list/${esc(owner)}/${esc(repo)}">
    <div class="row" style="gap:12px;flex-wrap:nowrap"><img src="${avatar(owner, 64)}" style="width:36px;height:36px;border-radius:8px" alt="" referrerpolicy="no-referrer">
    <div><b>${esc(l.title || repo)}</b><span class="faint" style="font-size:12px">${esc(l.repo)}</span></div></div>
    <p class="muted" style="margin:8px 0 0;font-size:13px">${esc(l.blurb || '')}</p></div>`;
}

function viewLists() {
  const builtIn = state.home?.catalog?.awesome || [];
  const mine = (state.home?.awesomeLists || []).map((r) => ({ repo: r, title: r.split('/')[1], blurb: 'Added by you' }));
  page.innerHTML = `<h1>Awesome lists</h1>
    <p class="sub">People curate “awesome” lists of the best projects on almost any topic. Open one and it becomes a shelf you can install from.</p>
    <form class="row" id="addlist"><input id="listref" class="card" style="padding:8px 12px;min-width:320px;border-radius:9px" placeholder="Any list, e.g. vinta/awesome-python"><button class="btn primary">Open</button></form>
    <div class="lists">${[...builtIn, ...mine].map(listCard).join('')}</div>`;
  $('#addlist').addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = $('#listref').value.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, '');
    if (!/^[\w.-]+\/[\w.-]+$/.test(v)) { toast('Use the form owner/repo', 'bad'); return; }
    if (!builtIn.some((l) => l.repo.toLowerCase() === v.toLowerCase())) {
      const lists = [...new Set([...(state.home.awesomeLists || []), v])];
      await api('setSettings', { awesomeLists: lists });
      state.home.awesomeLists = lists;
    }
    location.hash = `#/list/${v}`;
  });
}

async function viewList(owner, repo) {
  const key = `${owner}/${repo}`.toLowerCase();
  page.innerHTML = `<h1>${esc(repo)}</h1><p class="sub"><span class="spinner"></span> Reading the list…</p>`;
  let list = state.lists.get(key);
  if (!list) { list = await api('awesomeList', `${owner}/${repo}`); state.lists.set(key, list); }
  refreshStatus();
  const installed = installedIds();
  const draw = (f = '') => {
    const q = f.toLowerCase();
    const sections = list.sections.map((s, i) => ({ ...s, i, items: s.items.filter((it) => !q || `${it.name} ${it.description} ${it.owner}/${it.repo}`.toLowerCase().includes(q)) })).filter((s) => s.items.length);
    $('#listbody').innerHTML = `
      <nav class="toc">${sections.map((s) => `<a href="#sec-${s.i}">${esc(s.title)}<span>${s.items.length}</span></a>`).join('')}</nav>
      <div>${sections.map((s) => `<h2 id="sec-${s.i}" style="margin-top:6px">${esc(s.title)}</h2><div class="grid compact">${s.items.slice(0, 60).map((it) => tile(it, installed)).join('')}</div>${s.items.length > 60 ? `<p class="faint">…and ${s.items.length - 60} more</p>` : ''}`).join('') || '<div class="card empty">No match.</div>'}</div>`;
  };
  page.innerHTML = `<div class="row" style="justify-content:space-between"><div><h1>${esc(list.repo)}</h1>
      <p class="sub" style="margin:0">${esc(list.description || '')} · ${list.count} GitHub projects in ${list.sections.length} sections · <a href="https://github.com/${esc(list.owner)}/${esc(list.repo)}">the list on GitHub</a></p></div>
      <input id="listfilter" class="card" style="padding:8px 12px;border-radius:9px;min-width:240px" placeholder="Filter this list"></div>
    <div class="awesome" id="listbody"></div>`;
  draw();
  $('#listfilter').addEventListener('input', (e) => draw(e.target.value));
}

// ---------- running ----------
function viewRunning() {
  const runs = [...state.runs.values()].filter((r) => r.status !== 'exited' || (r.kind === 'cli' && Date.now() - r.startedAt < 600000));
  page.innerHTML = `<h1>Running</h1><p class="sub">Web apps and command-line runs started from the store. Desktop programs run on their own.</p>
    ${runs.length ? `<div class="lib">${runs.map((r) => `<div class="card app-row" style="grid-template-columns:40px minmax(0,1fr) auto">
      <div style="display:grid;place-items:center">${icon(KIND_ICON[r.kind] || 'box')}</div>
      <div><div class="n">${esc(r.name || r.appId)} <span class="faint" style="font-weight:400;font-size:12.5px">${esc(r.argv ? r.argv.join(' ') : KIND[r.kind])}</span></div>
        <div class="m"><span class="chip ${r.status === 'ready' || r.status === 'running' ? 'accent' : ''}">${esc(r.status === 'exited' ? `exited (${r.exitCode})` : r.status)}</span>${r.url ? `<span>${esc(r.url)}</span>` : ''}${r.sandboxed ? '<span class="chip good">sandboxed</span>' : ''}</div></div>
      <div class="row">${r.url && r.status !== 'exited' ? `<button class="btn" data-act="win" data-run="${r.runId}">${icon('window')} Open window</button>` : ''}${r.status !== 'exited' && r.kind !== 'gui' ? `<button class="btn" data-act="stop" data-run="${r.runId}">${icon('stop')} Stop</button>` : ''}</div>
    </div>`).join('')}</div>` : '<div class="card empty">Nothing is running.</div>'}`;
  page.onclick = async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const r = state.runs.get(btn.dataset.run);
    if (btn.dataset.act === 'stop') await api('stop', r.runId);
    if (btn.dataset.act === 'win') showWebApp(r, state.library.find((a) => a.id === r.appId));
  };
}

// ---------- settings ----------
async function viewSettings() {
  const s = await api('getSettings');
  const st = state.status || await api('status');
  const toolNames = { uv: 'uv (Python)', npm: 'npm (Node)', podman: 'Podman', docker: 'Docker', cargo: 'Rust', go: 'Go', bwrap: 'bubblewrap sandbox' };
  const cur = state.curated || await loadCurated();
  page.innerHTML = `<h1>${t('nav.settings')}</h1>
    <div class="card panel">
      <div class="set"><div class="k">${t('set.language')}</div>
        <div class="row"><select id="lang">${[['auto', t('set.lang.auto')], ['zh', '中文'], ['en', 'English']].map(([v, n]) => `<option value="${v}" ${s.lang === v ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div></div>
      <div class="set"><div class="k">${t('set.mode')}</div>
        <div><button class="btn" data-act="mode">${esc(simple() ? t('mode.toAdvanced') : t('mode.toSimple'))}</button></div></div>
      <div class="set"><div class="k">${t('set.catalog')}<small>${t('set.catalogHelp')}</small></div>
        <div><p style="margin:0 0 8px">${cur?.ok ? esc(t('set.catalogFrom', { source: t('set.catalog.' + cur.source), date: new Date(cur.generatedAt).toLocaleDateString() })) + ' · ' + esc(t('set.catalogApps', { n: cur.apps.length })) : esc(cur?.error || '')}</p>
          <div class="row"><input id="catalogUrl" placeholder="https://…/curated.json" value="${esc(s.catalogUrl || '')}" style="flex:1"><button class="btn" data-act="catalog">${t('set.refresh')}</button></div></div></div>
      <div class="set"><div class="k">${t('set.mirrors')}<small>${t('set.mirrorsHelp')}</small></div>
        <div><textarea id="mirrors" rows="2" placeholder="https://mirror.example.cn/aas" style="width:100%">${esc((s.mirrors || []).join('\n'))}</textarea>
          <button class="btn small" data-act="mirrors">${t('set.save')}</button></div></div>
      <div class="set"><div class="k">${t('set.batch')}<small>${t('set.batchHelp')}</small></div>
        <div class="row"><button class="btn" data-act="exportlist">${icon('download')} ${t('set.export')}</button>
          <label class="btn">${icon('file')} ${t('set.import')}<input type="file" id="importList" accept=".json,application/json" hidden></label></div></div>
    </div>
    <div class="card panel" id="agentPanel"></div>
    ${simple() ? `<details class="card panel more"><summary>${t('set.more')}</summary>` : '<div class="card panel">'}
      <div class="set"><div class="k">GitHub lookups<small>Without signing in, GitHub allows 60 lookups an hour. A new app page uses 2–3, so that is about 20–30 new pages; pages opened in the last day are free. Signed in, the limit is 5,000.</small></div>
        <div>
          ${s.ghAvailable ? `<div class="row"><label class="row"><input type="checkbox" id="ghlogin" ${s.useGhLogin ? 'checked' : ''}> Use my GitHub CLI login</label></div>
          <p class="faint" style="font-size:12px;margin:4px 0 12px">Asks <code>gh</code> for its token each time the store starts. The store keeps it in memory, uses it only to read public repo info from api.github.com, and never saves it.</p>` : ''}
          <div class="row"><input type="password" id="token" placeholder="${s.githubToken ? esc(s.githubToken) : 'or paste a token: github_pat_… (no scopes needed)'}"><button class="btn" data-act="token">Save</button>${s.githubToken ? '<button class="btn ghost" data-act="cleartoken">Remove</button>' : ''}</div>
          <p class="faint" style="font-size:12px;margin:6px 0 0">${{ settings: 'Using the token saved here.', env: 'Using the token from GITHUB_TOKEN / GH_TOKEN.', gh: 'Using your GitHub CLI login.' }[s.tokenSource] || 'Not signed in: using the shared limit.'} ${st.rate?.remaining != null ? `${st.rate.remaining.toLocaleString()} of ${st.rate.limit.toLocaleString()} lookups left this hour.` : ''}</p>
        </div></div>
      <div class="set"><div class="k">CPU cores for installs<small>Builds and installs use at most this many cores at low priority, so the computer stays responsive.</small></div>
        <div class="row"><input type="range" id="cores" min="1" max="${s.cores}" value="${s.cpuCores}"><b id="coresv">${s.cpuCores}</b><span class="faint">of ${s.cores}</span></div></div>
      <div class="set"><div class="k">Sandbox<small>Command-line and web apps see only their own folder, read-only system files, and the files you pick.</small></div>
        <div><label class="row"><input type="checkbox" id="sandbox" ${s.sandbox ? 'checked' : ''} ${st.tools.bwrap ? '' : 'disabled'}> Run apps sandboxed</label>${st.tools.bwrap ? '' : '<p class="faint" style="font-size:12px">Needs bubblewrap (Linux). Not found on this computer.</p>'}</div></div>
      <div class="set"><div class="k">Found on this computer<small>Some install routes need these. The store fetches uv and Node by itself when needed.</small></div>
        <div class="tools">${Object.entries(toolNames).map(([k, n]) => `<span class="chip ${st.tools[k] ? 'good' : ''}">${st.tools[k] ? icon('check').replace('class="i"', 'class="i" style="width:13px;height:13px"') : ''} ${n}</span>`).join('')}</div></div>
      <div class="set"><div class="k">Data folder<small>Apps, runtimes and the download cache.</small></div><div class="row"><code>${esc(st.dataDir)}</code>${window.aas.desktop ? `<button class="btn small" data-act="data">${icon('folder')} Show</button>` : ''}</div></div>
    ${simple() ? '</details>' : '</div>'}`;
  page.onclick = async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    if (btn.dataset.act === 'token') { await api('setSettings', { githubToken: $('#token').value }); toast('Token saved', 'good'); viewSettings(); }
    if (btn.dataset.act === 'cleartoken') { await api('setSettings', { githubToken: '' }); toast('Token removed'); viewSettings(); }
    if (btn.dataset.act === 'data') native('showFolder', st.dataDir);
    if (btn.dataset.act === 'mode') {
      simpleState.settings = await api('setSettings', { mode: simple() ? 'advanced' : 'simple' });
      renderFoot();
      location.hash = simple() ? '#/home' : '#/discover';
    }
    if (btn.dataset.act === 'catalog') {
      try {
        await api('setSettings', { catalogUrl: $('#catalogUrl').value.trim() });
        const r = await api('refreshCatalog');
        if (r.ok) toast(esc(t('set.catalogFrom', { source: t('set.catalog.' + r.source), date: new Date(r.generatedAt).toLocaleDateString() })), 'good');
        else toast(esc(r.reason));
        await loadCurated(true);
        viewSettings();
      } catch (err) { toast(esc(err.message), 'bad', 9000); }
    }
    if (btn.dataset.act === 'mirrors') {
      const saved = await api('setSettings', { mirrors: $('#mirrors').value.split(/\s+/).filter(Boolean) });
      toast(esc(`${t('set.mirrors')}: ${saved.mirrors.length}`), 'good');
      viewSettings();
    }
    if (btn.dataset.act === 'exportlist') {
      const list = await api('exportList');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(list, null, 2)], { type: 'application/json' }));
      a.download = 'my-apps.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
  };
  $('#lang').addEventListener('change', async (e) => {
    simpleState.settings = await api('setSettings', { lang: e.target.value });
    setLang(simpleState.settings.lang);
    renderNav();
    renderFoot();
    viewSettings();
  });
  $('#importList').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const list = JSON.parse(await f.text());
      toast(esc(t('welcome.installing')), '', 6000);
      const res = await api('installList', list);
      const ok = res.filter((r) => r.ok).length;
      toast(esc(t('welcome.done', { ok, failed: res.length - ok ? t('welcome.failedPart', { n: res.length - ok }) : '' })), ok === res.length ? 'good' : '', 9000);
      await refreshLibrary();
    } catch (err) { toast(esc(err.message), 'bad', 9000); }
  });
  $('#ghlogin')?.addEventListener('change', async (e) => {
    try {
      await api('setSettings', { useGhLogin: e.target.checked });
      toast(e.target.checked ? 'Signed in with your GitHub CLI login' : 'GitHub CLI login no longer used', 'good');
    } catch (err) { toast(esc(err.message), 'bad'); }
    await refreshStatus();
    viewSettings();
  });
  renderAgentPanel();
  $('#cores').addEventListener('input', (e) => { $('#coresv').textContent = e.target.value; });
  $('#cores').addEventListener('change', (e) => api('setSettings', { cpuCores: Number(e.target.value) }));
  $('#sandbox').addEventListener('change', async (e) => { await api('setSettings', { sandbox: e.target.checked }); await refreshStatus(); toast(`Sandbox ${e.target.checked ? 'on' : 'off'}`); });
}

// ---------- AI agents (engine/agent-hub.js) ----------
// Copying can be refused (older app views); then select the text instead.
async function copyText(text, el) {
  try { await navigator.clipboard.writeText(text); toast(esc(t('ag.copied')), 'good'); } catch {
    if (el) { const r = document.createRange(); r.selectNodeContents(el); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }
    toast('Ctrl+C / ⌘C');
  }
}

const CONNECT = [['Claude Code', 'Terminal'], ['Codex', '~/.codex/config.toml'], ['Cursor · Claude Desktop', 'JSON: mcpServers']];
let agentTab = 0;

async function renderAgentPanel() {
  const box = $('#agentPanel');
  if (!box) return;
  const a = await api('agentStatus');
  const c = a.connect;
  const texts = [c.claudeCode, c.codex, c.json];
  const when = (x) => new Date(x).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const appName = (id) => state.library.find((x) => x.id === id)?.name || id;
  box.innerHTML = `
    <h3 style="margin-top:0">${icon('spark')} ${t('ag.title')}</h3>
    <p class="muted" style="margin-top:-4px">${esc(t('ag.help'))}</p>
    <div class="set"><div class="k">${t('ag.on')}</div>
      <div><label class="row"><input type="checkbox" data-ag="enabled" ${a.enabled ? 'checked' : ''}> ${t('ag.onShort')}</label>${a.sandbox ? '' : `<p class="faint" style="font-size:12px">${esc(t('ag.noSandbox'))}</p>`}</div></div>
    <div class="set"><div class="k">${t('ag.workspace')}<small>${esc(t('ag.workspaceHelp'))}</small></div>
      <div class="row"><code>${esc(a.workspace)}</code>${window.aas.desktop ? `<button class="btn small" data-ag="showws">${icon('folder')}</button>` : ''}</div></div>
    <div class="set"><div class="k">${t('ag.install')}</div>
      <div><select data-ag="install">${['ask', 'catalog', 'off'].map((v) => `<option value="${v}" ${a.install === v ? 'selected' : ''}>${esc(t('ag.install.' + v))}</option>`).join('')}</select></div></div>
    ${a.sensitiveApps.length ? `<div class="set"><div class="k">${t('ag.sensitive')}<small>${esc(t('ag.sensitiveHelp'))}</small></div>
      <div>${a.sensitiveApps.map((s) => `<p style="margin:0 0 4px"><b>${esc(s.name)}</b></p>${s.verbs.map((v) => `<label style="display:flex;gap:8px;align-items:flex-start;margin:0 0 6px 2px"><input type="checkbox" style="margin-top:3px" data-ag="allow" data-app="${esc(s.app)}" data-verb="${esc(v.name)}" ${v.on ? 'checked' : ''}><span>${esc(L(v, 'summary'))}</span></label>`).join('')}`).join('')}</div></div>` : ''}
    <div class="set"><div class="k">${t('ag.connect')}<small>${esc(t('ag.connectHelp'))}</small></div>
      <div><div class="row" style="gap:6px;margin-bottom:8px">${CONNECT.map(([name], i) => `<button class="btn small ${i === agentTab ? 'primary' : ''}" data-ag="tab" data-i="${i}">${esc(name)}</button>`).join('')}</div>
        <p class="faint" style="margin:0 0 4px;font-size:12px">${esc(CONNECT[agentTab][1])}</p>
        <div class="row" style="align-items:flex-start"><pre class="cmdline" data-agtext style="flex:1;margin:0;white-space:pre-wrap;word-break:break-all">${esc(texts[agentTab])}</pre><button class="btn small" data-ag="copy">${icon('copy')} ${t('ag.copy')}</button></div></div></div>
    <div class="set"><div class="k">${t('ag.activity')}</div>
      <div>${a.activity.length ? `<table class="agentlog">${a.activity.slice(0, 8).map((x) => `<tr><td class="faint">${esc(when(x.at))}</td><td>${esc(x.client || '')}</td><td>${esc(appName(x.app))} · <code>${esc(x.verb)}</code></td><td class="${x.ok ? 'good' : 'bad'}">${esc(x.ok ? t('ag.ok') : t('ag.failed'))}</td></tr>`).join('')}</table>` : `<p class="faint" style="margin:0">${esc(t('ag.none'))}</p>`}</div></div>`;
  box.onclick = (e) => {
    const b = e.target.closest('[data-ag]');
    if (b?.dataset.ag === 'copy') copyText(texts[agentTab], $('[data-agtext]', box));
    if (b?.dataset.ag === 'tab') { agentTab = Number(b.dataset.i); renderAgentPanel(); }
    if (b?.dataset.ag === 'showws') native('showFolder', a.workspace);
  };
  box.onchange = async (e) => {
    const el = e.target.closest('[data-ag]');
    if (!el) return;
    try {
      if (el.dataset.ag === 'enabled') await api('setAgentSettings', { enabled: el.checked });
      if (el.dataset.ag === 'install') await api('setAgentSettings', { install: el.value });
      if (el.dataset.ag === 'allow') await api('setAgentSettings', { allow: { app: el.dataset.app, verb: el.dataset.verb, on: el.checked } });
    } catch (err) { toast(esc(err.message), 'bad'); }
    renderAgentPanel();
  };
}

// An agent waiting for the person's yes: a banner on every page until answered.
let agentTimer = null;
function agentEvent() {
  clearTimeout(agentTimer);
  agentTimer = setTimeout(async () => {
    let a;
    try { a = await api('agentStatus'); } catch { return; }
    let bar = $('#agentAsk');
    if (!a.requests.length) { bar?.remove(); }
    else {
      if (!bar) { bar = document.createElement('div'); bar.id = 'agentAsk'; document.body.append(bar); }
      bar.innerHTML = a.requests.map((r) => `<div class="ask">${icon('spark')}<span>${esc(t('ag.ask', { client: r.client, app: r.appName }))}</span>
        <button class="btn small primary" data-req="${esc(r.id)}" data-allow="1">${t('ag.allow')}</button><button class="btn small" data-req="${esc(r.id)}" data-allow="0">${t('ag.deny')}</button></div>`).join('');
      bar.onclick = async (e) => {
        const b = e.target.closest('[data-req]');
        if (!b) return;
        const r = await api('answerAgentRequest', b.dataset.req, b.dataset.allow === '1');
        if (r.status === 'allowed') toast(esc(t('ag.allowed', { client: r.client })), 'good');
        agentEvent();
      };
    }
    if (location.hash.startsWith('#/settings')) renderAgentPanel();
  }, 150);
}

// ---------- self-update (packaged builds; src/main/updater.js) ----------
// Downloads happen quietly; the user hears about it once it is ready.
function updateEvent(e) {
  if (e.type === 'downloaded') {
    toast(`${esc(t('upd.ready', { version: e.version || '' }))} <button class="btn small primary" data-upd>${t('upd.restart')}</button>`, 'good', 0);
    const b = $$('[data-upd]').at(-1);
    if (b) b.onclick = () => native('quitAndInstall').catch((err) => toast(esc(err.message), 'bad'));
  }
  if (e.type === 'error') toast(esc(t('upd.failed', { message: e.message || '' })), 'bad', 9000);
}

// ---------- engine events ----------
function onEvent(e) {
  if (e.channel === 'job') {
    const job = state.jobs.get(e.appId) || { index: 0, total: 1, log: [], received: 0, totalBytes: 0 };
    if (e.type === 'step') { job.index = e.index; job.total = e.total; job.text = e.text; job.received = 0; job.totalBytes = 0; }
    if (e.type === 'progress') { job.received = e.received; job.totalBytes = e.total; }
    if (e.type === 'log') { job.log.push(e.line); if (job.log.length > 3000) job.log.splice(0, 1000); const c = $('#joblog'); if (c) { c.textContent += e.line + '\n'; c.scrollTop = c.scrollHeight; } }
    if (simple()) simpleJobEvent(e, job);
    if (e.type === 'done' && simple()) { state.jobs.delete(e.appId); return; }
    if (e.type === 'done') {
      job.done = true;
      state.jobs.delete(e.appId);
      const v = e.app.verified;
      toast(`Installed <b>${esc(e.app.name)}</b>${v?.ok ? ' and verified it runs on this computer' : ' (the smoke test did not pass, see the log)'}`, v?.ok ? 'good' : '');
      refreshLibrary().then(() => { updateCta(e.appId); if (location.hash.startsWith('#/app/')) renderDetails(e.appId); });
      return;
    }
    if (e.type === 'error') { job.error = e.message.split('\n')[0]; job.done = true; if (e.log) job.log.push(e.log); }
    state.jobs.set(e.appId, job);
    if (e.type !== 'log') { updateCta(e.appId); refreshSimpleCta(e.appId); }
    return;
  }
  if (e.channel === 'update') return updateEvent(e);
  if (e.channel === 'agent') return agentEvent();
  if (e.channel === 'run') {
    videoEvent(e);
    const r = state.runs.get(e.runId) || { runId: e.runId, appId: e.appId, status: 'starting', output: '' };
    if (e.type === 'ready') { r.status = 'ready'; r.url = e.url || r.url; if (state.pendingOpen.delete(e.runId) && r.url) showWebApp(r, state.library.find((a) => a.id === e.appId)); }
    if (e.type === 'start') r.status = r.kind === 'static' ? 'ready' : 'running';
    if (e.type === 'exit') { r.status = 'exited'; r.exitCode = e.code; }
    state.runs.set(e.runId, r);
    const s = state.studio;
    if (s && s.runId === e.runId && location.hash.startsWith('#/studio/')) {
      if (e.type === 'out') s.output += e.text;
      if (e.type === 'exit') { s.output += `\n[finished, exit code ${e.code}]\n`; const stop = $('[data-act="stoprun"]'); if (stop) stop.disabled = true; }
      renderOutput();
    }
    if (e.type !== 'out') {
      renderNav();
      if (location.hash.startsWith('#/running')) viewRunning();
      if (location.hash.startsWith('#/library')) viewLibrary();
      if (location.hash.startsWith('#/app/')) updateCta(e.appId);
    }
  }
}

// ---------- start ----------
(async function start() {
  window.aas.onEvent(onEvent);
  try {
    [state.status, state.home, simpleState.settings] = await Promise.all([api('status'), api('home'), api('getSettings')]);
    setLang(simpleState.settings.lang);
    await refreshLibrary();
    for (const r of await api('runs')) state.runs.set(r.runId, r);
  } catch (err) {
    page.innerHTML = `<div class="card empty"><h3>The store engine did not answer</h3><p>${esc(cleanError(err).message)}</p></div>`;
    return;
  }
  renderFoot();
  agentEvent();
  // An update downloaded before this page (re)loaded still gets its banner.
  if (window.aas.desktop) native('updateStatus').then((u) => u?.downloaded && updateEvent({ type: 'downloaded', version: u.downloaded })).catch(() => {});
  window.addEventListener('hashchange', route);
  if (!location.hash || location.hash === '#') location.hash = simple() ? '#/home' : '#/discover';
  else route();
})();
