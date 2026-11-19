// Simple mode: curated, verified apps for people who don't know GitHub.
//   #/home  #/task/<id>  #/a/<id…>  #/ask/<words>  #/mine  #/welcome
// Loaded before app.js; uses its helpers ($, esc, icon, api, page, state…) at call time.
'use strict';

const simpleState = { settings: null, vd: null };
const osName = () => t('os.' + (state.curated?.os || 'linux'));
const taskById = (id) => (state.curated?.tasks || []).find((x) => x.id === id);
const shownApps = () => (state.curated?.apps || []).filter((a) => a.shown && (a.kind !== 'cli' || a.card));
const appHash = (id) => `#/a/${id}`;

async function loadCurated(force = false) {
  if (!state.curated || force) state.curated = await api('curated');
  return state.curated;
}

function appIcon(a, cls = 'sicon') {
  return a.icon ? `<img class="${cls}" src="${esc(a.icon)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<div class="${cls} ph">${icon('box')}</div>`;
}

function usageChip(a) {
  return a.usage ? `<span class="chip ${a.usage === 'very-high' || a.usage === 'high' ? 'good' : ''}">${icon('star').replace('class="i"', 'class="i" style="width:13px;height:13px"')} ${esc(t('usage.' + a.usage))}</span>` : '';
}

// The one button an app shows, from its state: installing, failed, installed, or not yet.
function simpleCta(a, big = false) {
  const job = state.jobs.get(a.id);
  const lib = state.library.find((x) => x.id === a.id);
  const b = big ? 'big' : '';
  if (job && !job.done) {
    const pct = job.totalBytes ? Math.round((job.received / job.totalBytes) * 100) : null;
    return `<div class="sprog"><div class="bar ${pct == null ? 'indet' : ''}"><div style="width:${pct ?? 30}%"></div></div>
      <div class="row" style="justify-content:space-between"><span class="faint">${esc(job.retry ? t('app.trying', { title: job.retry }) : t('btn.installing'))}${pct != null ? ' ' + pct + '%' : ''}</span>
      <button class="btn small ghost" data-act="cancel" data-id="${esc(a.id)}">${t('btn.cancel')}</button></div></div>`;
  }
  if (job?.error) {
    return `<div class="serr">${icon('alert')} <span>${esc(t('err.' + (job.code || 'unknown')))}</span></div>
      <div class="row"><button class="btn primary ${b}" data-act="sinstall" data-id="${esc(a.id)}">${icon('refresh')} ${t('btn.retry')}</button>
      <button class="btn small ghost" data-act="report" data-id="${esc(a.id)}">${icon('copy')} ${t('btn.report')}</button></div>`;
  }
  if (lib) {
    return `<div class="row"><button class="btn primary ${b}" data-act="sopen" data-id="${esc(a.id)}">${icon('play')} ${t('btn.open')}</button>
      ${a.update ? `<button class="btn ${b}" data-act="sinstall" data-id="${esc(a.id)}">${icon('refresh')} ${t('btn.update')}</button>` : ''}</div>`;
  }
  if (!a.available) return `<button class="btn ${b}" disabled>${esc(t('badge.notHere', { os: osName() }))}</button>`;
  return `<button class="btn primary ${b}" data-act="sinstall" data-id="${esc(a.id)}">${icon('download')} ${t('btn.install')}</button>`;
}

function refreshSimpleCta(id) {
  const a = (state.curated?.apps || []).find((x) => x.id === id);
  if (!a) return;
  for (const el of $$(`[data-cta="${CSS.escape(id)}"]`)) el.innerHTML = simpleCta(a, el.dataset.big === '1');
}

function simpleTile(a) {
  return `<div class="card stile" data-go="${appHash(a.id)}">
    ${appIcon(a)}
    <div class="sbody">
      <div class="sname">${esc(L(a, 'name'))}</div>
      <div class="ssum">${esc(L(a, 'summary'))}</div>
      <div class="row smeta">${usageChip(a)}${a.verified ? `<span class="chip good">${icon('check').replace('class="i"', 'class="i" style="width:13px;height:13px"')} ${esc(t('badge.verified', { os: osName() }))}</span>` : ''}</div>
    </div>
    <div class="scta" data-cta="${esc(a.id)}">${simpleCta(a)}</div>
  </div>`;
}

const byScore = (a, b) => (b.available - a.available) || ((b.score || 0) - (a.score || 0));

function noCatalog() {
  page.innerHTML = `<div class="card empty"><h3>${t('home.noCatalog')}</h3>
    <p class="faint">${esc(state.curated?.error || '')}</p>
    <button class="btn primary" data-act="toadvanced">${t('mode.toAdvanced')}</button></div>`;
}

// ---------- home ----------
async function viewHome() {
  await loadCurated();
  if (!state.curated.ok) return noCatalog();
  if (!simpleState.settings?.onboarded && !state.library.length) { location.hash = '#/welcome'; return; }
  const apps = shownApps();
  const count = (id) => apps.filter((a) => a.tasks.includes(id)).length;
  page.innerHTML = `
    <section class="shero">
      <h1>${t('home.title')}</h1>
      <form class="askform" id="askForm" autocomplete="off">
        ${icon('search')}<input id="ask" placeholder="${esc(t('home.ask'))}"><button class="btn primary">${icon('search')}</button>
      </form>
    </section>
    <h2>${t('home.tasks')}</h2>
    <div class="tasks">${state.curated.tasks.filter((x) => count(x.id)).map((x) => `
      <a class="card task" href="#/task/${esc(x.id)}">${icon(x.icon)}<span>${esc(taskLabel(x))}</span><small>${count(x.id)}</small></a>`).join('')}</div>
    <h2>${t('home.popular')}</h2>
    <div class="sgrid">${apps.filter((a) => a.kind !== 'cli').sort(byScore).slice(0, 12).map(simpleTile).join('')}</div>`;
  $('#askForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('#ask').value.trim();
    if (q) location.hash = '#/ask/' + encodeURIComponent(q);
  });
}

// ---------- one task ----------
async function viewTask(id) {
  await loadCurated();
  if (!state.curated.ok) return noCatalog();
  const task = taskById(id);
  const apps = shownApps().filter((a) => a.tasks.includes(id) && a.kind !== 'cli').sort(byScore);
  page.innerHTML = `<a class="back" href="#/home">${icon('back')} ${t('btn.back')}</a>
    <h1>${icon(task?.icon || 'box')} ${esc(taskLabel(task) || id)}</h1>
    ${id === 'video-download' ? videoCard() : ''}
    <div class="sgrid">${apps.map(simpleTile).join('')}</div>`;
  if (id === 'video-download') wireVideoCard();
}

// ---------- "what do you want to do?" ----------
async function viewAsk(q) {
  await loadCurated();
  if (!state.curated.ok) return noCatalog();
  $('#q').value = q;
  const res = await api('assistant', q);
  const apps = res.apps.map((id) => state.curated.apps.find((a) => a.id === id)).filter(Boolean);
  const cards = apps.filter((a) => a.card);
  page.innerHTML = `<a class="back" href="#/home">${icon('back')} ${t('btn.back')}</a>
    <h1>${t('ask.title')}</h1><p class="sub">“${esc(q)}”</p>
    ${res.tasks.length ? `<div class="row" style="margin-bottom:14px">${res.tasks.map((id) => `<a class="chip big" href="#/task/${esc(id)}">${icon(taskById(id)?.icon || 'box')} ${esc(taskLabel(taskById(id)))}</a>`).join('')}</div>` : ''}
    ${cards.some((a) => a.card === 'video-download') || res.tasks[0] === 'video-download' ? videoCard() : ''}
    ${apps.filter((a) => !a.card).length ? `<div class="sgrid">${apps.filter((a) => !a.card).map(simpleTile).join('')}</div>` : (res.tasks.length ? '' : `<div class="card empty"><p>${t('ask.none')}</p><a class="btn" href="#/home">${t('nav.home')}</a></div>`)}`;
  if ($('.vcard')) wireVideoCard();
}

// ---------- one app ----------
async function viewSimpleApp(id) {
  await loadCurated();
  const a = await api('curatedApp', id);
  const here = a.platforms?.[state.curated.os];
  const badge = !a.available ? `<span class="chip">${esc(t('badge.notHere', { os: osName() }))}</span>`
    : a.verified ? `<span class="chip good">${icon('check').replace('class="i"', 'class="i" style="width:13px;height:13px"')} ${esc(t('badge.verified', { os: osName() }))}</span>`
      : `<span class="chip warn">${esc(t('badge.unverified', { os: osName() }))}</span>`;
  const note = L(a, 'note');
  page.innerHTML = `<a class="back" href="javascript:history.back()">${icon('back')} ${t('btn.back')}</a>
    <section class="card sapp">
      ${appIcon(a, 'sicon big')}
      <div style="min-width:0;flex:1">
        <h1>${esc(L(a, 'name'))}</h1>
        <p class="desc">${esc(L(a, 'summary'))}</p>
        <div class="row">${usageChip(a)}${badge}<span class="chip">${esc(t('app.free'))}</span>${a.size ? `<span class="chip">${esc(t('app.size', { size: fmtSize(a.size) }))}</span>` : ''}</div>
      </div>
      <div class="scta big" data-cta="${esc(a.id)}" data-big="1">${simpleCta(a, true)}</div>
    </section>
    ${note ? `<div class="card panel"><h3>${t('app.why')}</h3><p>${esc(note)}</p>${a.note_source === 'draft' ? `<p class="faint" style="font-size:12px">${t('badge.draft')}</p>` : ''}</div>` : ''}
    ${(a.screenshots || []).length ? `<div class="shots">${a.screenshots.slice(0, 4).map((s) => `<img src="${esc(s)}" alt="" loading="lazy" referrerpolicy="no-referrer">`).join('')}</div>` : ''}
    <div class="card panel">
      <div class="row" style="gap:16px">
        ${a.license ? `<span class="faint">${esc(t('app.license', { license: a.license }))}</span>` : ''}
        ${a.homepage ? `<a href="${esc(a.homepage)}">${icon('globe')} ${t('btn.website')}</a>` : ''}
        ${a.github ? `<a href="https://github.com/${esc(a.github)}">${icon('external')} GitHub</a>` : ''}
      </div>
      <div class="row" style="margin-top:8px">${['windows', 'mac', 'linux'].map((os) => a.platforms?.[os] ? `<span class="chip ${a.platforms[os].verified ? 'good' : ''}">${t('os.' + os)} ${esc(a.platforms[os].version || '')}${a.platforms[os].verified ? ' ✓' : ''}</span>` : '').join('')}</div>
      ${here ? `<details style="margin-top:10px"><summary>${t('btn.steps')}</summary><ol class="plan">${a.plan.map((p) => `<li>${esc(p)}</li>`).join('')}</ol></details>` : ''}
    </div>`;
}

// ---------- my apps ----------
async function viewMine() {
  await Promise.all([loadCurated(true), refreshLibrary()]);
  const apps = state.library;
  const now = Date.now();
  const askFor = apps.find((x) => !x.rating && x.installedAt && now - x.installedAt > 7 * 86_400_000 && (!x.rateAfter || x.rateAfter < now));
  const cur = (id) => (state.curated?.apps || []).find((x) => x.id === id);
  // Installs still running (or just failed) show first, with their progress.
  const busy = [...state.jobs.keys()].filter((id) => !apps.some((x) => x.id === id)).map(cur).filter(Boolean);
  page.innerHTML = `<div class="row" style="justify-content:space-between"><h1>${t('mine.title')}</h1>
      ${apps.length ? `<button class="btn" data-act="updateall">${icon('refresh')} ${t('mine.updateAll')}</button>` : ''}</div>
    ${askFor ? `<div class="card rate"><span>${esc(t('mine.ask', { name: L(askFor, 'name') }))}</span>
      <button class="btn small" data-act="rate" data-v="good" data-id="${esc(askFor.id)}">👍 ${t('mine.good')}</button>
      <button class="btn small" data-act="rate" data-v="bad" data-id="${esc(askFor.id)}">👎 ${t('mine.bad')}</button>
      <button class="btn small ghost" data-act="rate" data-v="later" data-id="${esc(askFor.id)}">${t('mine.later')}</button></div>` : ''}
    ${busy.length ? `<div class="sgrid">${busy.map(simpleTile).join('')}</div>` : ''}
    ${apps.length ? `<div class="sgrid">${apps.map((x) => {
      const c = cur(x.id) || { id: x.id, name: x.name, summary: x.description, icon: x.avatar, available: true };
      return `<div class="card stile" ${cur(x.id) ? `data-go="${appHash(x.id)}"` : ''}>
        ${appIcon(c)}
        <div class="sbody"><div class="sname">${esc(L(x, 'name') || c.name)}</div><div class="ssum">${esc(L(c, 'summary'))}</div>
          <div class="row smeta"><span class="chip">${esc(x.version || '')}</span><span class="chip">${fmtSize(x.sizeBytes)}</span></div></div>
        <div class="scta"><div data-cta="${esc(x.id)}">${simpleCta(c)}</div>
          <button class="btn small ghost danger" data-act="suninstall" data-id="${esc(x.id)}">${icon('trash')} ${t('btn.uninstall')}</button></div>
      </div>`;
    }).join('')}</div>` : busy.length ? '' : `<div class="card empty"><p>${t('mine.empty')}</p><a class="btn primary" href="#/home">${t('nav.home')}</a></div>`}`;
}

// ---------- first run ----------
async function viewWelcome(step = 1, picked = new Set()) {
  await loadCurated();
  if (!state.curated.ok) return noCatalog();
  const apps = shownApps().filter((a) => a.kind !== 'cli');
  if (step === 1) {
    const tasks = state.curated.tasks.filter((x) => apps.some((a) => a.tasks.includes(x.id)));
    page.innerHTML = `<section class="shero"><h1>${t('welcome.title')}</h1><p class="sub">${t('welcome.sub')}</p></section>
      <div class="tasks pick">${tasks.map((x) => `<button class="card task ${picked.has(x.id) ? 'sel' : ''}" data-task="${esc(x.id)}">${icon(x.icon)}<span>${esc(taskLabel(x))}</span></button>`).join('')}</div>
      <div class="row" style="justify-content:flex-end;margin-top:18px"><button class="btn ghost" data-act="wskip">${t('welcome.skip')}</button>
      <button class="btn primary big" data-act="wnext">${t('welcome.next')}</button></div>`;
    $$('[data-task]', page).forEach((b) => b.addEventListener('click', () => {
      picked.has(b.dataset.task) ? picked.delete(b.dataset.task) : picked.add(b.dataset.task);
      b.classList.toggle('sel');
    }));
    simpleState.picked = picked;
    return;
  }
  const recs = [];
  for (const id of picked) {
    const best = apps.filter((a) => a.tasks.includes(id) && a.available && !a.installed && !recs.includes(a)).sort(byScore)[0];
    if (best) recs.push(best);
  }
  if (!recs.length) {
    page.innerHTML = `<section class="shero"><h1>${t('welcome.rec')}</h1><p class="sub">${t(picked.size ? 'welcome.allSet' : 'welcome.nonePicked')}</p></section>
      <div class="row" style="justify-content:center;margin-top:18px">${picked.size ? '' : `<button class="btn" data-act="wback">${t('btn.back')}</button>`}
      <button class="btn primary big" data-act="wskip">${t('welcome.toHome')}</button></div>`;
    return;
  }
  page.innerHTML = `<section class="shero"><h1>${t('welcome.rec')}</h1><p class="sub">${t('welcome.recSub')}</p></section>
    <div class="sgrid">${recs.map((a) => `<label class="card stile pickapp">
      <input type="checkbox" checked data-rec="${esc(a.id)}">${appIcon(a)}
      <div class="sbody"><div class="sname">${esc(L(a, 'name'))}</div><div class="ssum">${esc(L(a, 'summary'))}</div><div class="row smeta">${usageChip(a)}</div></div></label>`).join('')}</div>
    <div class="row" style="justify-content:flex-end;margin-top:18px"><button class="btn ghost" data-act="wskip">${t('welcome.skip')}</button>
    <button class="btn primary big" data-act="winstall">${t('welcome.install', { n: recs.length })}</button></div>`;
  const label = () => {
    const n = $$('[data-rec]:checked').length;
    Object.assign($('[data-act="winstall"]'), { textContent: t('welcome.install', { n }), disabled: !n });
  };
  $$('[data-rec]', page).forEach((c) => c.addEventListener('change', label));
}

// ---------- the "download a video" card (yt-dlp underneath) ----------
function videoCard() {
  const dir = simpleState.vdDir || state.status?.downloadsDir || '';
  return `<div class="card vcard">
    <h3>${icon('download')} ${t('card.vd.title')}</h3>
    <input id="vdUrl" type="url" placeholder="${esc(t('card.vd.link'))}">
    <div class="row"><span class="faint">${t('card.vd.folder')}</span><input id="vdDir" value="${esc(dir)}" style="flex:1">
      ${window.aas.desktop ? `<button class="btn small" data-act="vdchoose">${icon('folder')} ${t('card.vd.choose')}</button>` : ''}</div>
    <div class="row"><button class="btn primary" data-act="vdstart">${icon('download')} ${t('card.vd.start')}</button><span id="vdMsg" class="faint"></span></div>
    <div class="bar" id="vdBar" hidden><div style="width:0%"></div></div>
    <p class="faint" style="font-size:12px;margin:0">${t('card.vd.note')}</p>
  </div>`;
}

function wireVideoCard() {
  $('#vdDir')?.addEventListener('change', (e) => { simpleState.vdDir = e.target.value.trim(); });
}

async function startVideo() {
  const url = $('#vdUrl').value.trim();
  const dir = $('#vdDir').value.trim();
  if (!/^https?:\/\/\S+$/.test(url) || !dir) { $('#vdUrl').focus(); return; }
  const tool = (state.curated?.apps || []).find((a) => a.card === 'video-download');
  if (!tool) return;
  const msg = $('#vdMsg');
  if (!state.library.some((x) => x.id === tool.id)) {
    msg.textContent = t('card.vd.preparing');
    try { await api('installCurated', tool.id); await refreshLibrary(); } catch (err) { msg.textContent = t('err.' + (err.code || 'unknown')); return; }
  }
  msg.textContent = '';
  $('#vdBar').hidden = false;
  const run = await api('cliRun', tool.id, { raw: ['--newline', '-f', 'b/bv*+ba', '-P', dir, '-o', '%(title)s.%(ext)s', url] });
  simpleState.vd = { runId: run.runId, dir, out: '' };
}

function videoEvent(e) {
  const v = simpleState.vd;
  if (!v || e.runId !== v.runId) return;
  if (e.type === 'out') {
    v.out += e.text;
    const m = [...v.out.matchAll(/\[download\]\s+([\d.]+)%/g)].pop();
    const bar = $('#vdBar div');
    if (m && bar) bar.style.width = m[1] + '%';
  }
  if (e.type === 'exit') {
    const msg = $('#vdMsg');
    if (!msg) return;
    if (e.code === 0) {
      msg.innerHTML = `${esc(t('card.vd.done'))} ${window.aas.desktop ? `<button class="btn small" data-act="vdshow">${icon('folder')} ${t('card.vd.show')}</button>` : ''}`;
      $('#vdBar div').style.width = '100%';
    } else msg.textContent = t('card.vd.failed');
  }
}

// ---------- clicks shared by all simple views ----------
async function simpleClick(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return false;
  const id = btn.dataset.id;
  switch (btn.dataset.act) {
    case 'sinstall':
      e.stopPropagation();
      state.jobs.set(id, { index: 0, total: 1, log: [], received: 0, totalBytes: 0 });
      refreshSimpleCta(id);
      api('installCurated', id).catch(() => {});
      return true;
    case 'sopen': e.stopPropagation(); openApp(state.library.find((x) => x.id === id)); return true;
    case 'cancel': e.stopPropagation(); api('cancel', id); return true;
    case 'report': {
      e.stopPropagation();
      const text = await api('report', id);
      try { await navigator.clipboard.writeText(text); toast(esc(t('err.reportCopied')), 'good'); } catch { modal(t('btn.report'), `<pre class="console" style="max-height:50vh">${esc(text)}</pre>`); }
      return true;
    }
    case 'suninstall': {
      e.stopPropagation();
      const x = state.library.find((a) => a.id === id);
      if (!x || !confirm(t('mine.confirmUninstall', { name: L(x, 'name') }))) return true;
      await api('uninstall', id);
      state.jobs.delete(id);
      await loadCurated(true);
      viewMine();
      return true;
    }
    case 'updateall': {
      btn.disabled = true;
      btn.textContent = t('mine.updating');
      const res = await api('updateAll');
      const n = res.filter((r) => r.status === 'updated').length;
      const bad = res.filter((r) => r.status === 'failed').length;
      toast(esc([n ? t('mine.updated', { n }) : t('mine.current'), bad ? t('mine.failed', { n: bad }) : ''].join(' ')), bad ? '' : 'good', 8000);
      viewMine();
      return true;
    }
    case 'rate':
      await api('rate', id, btn.dataset.v);
      if (btn.dataset.v !== 'later') toast(esc(t('mine.thanks')), 'good');
      viewMine();
      return true;
    case 'wnext':
      await api('setSettings', { onboarded: true });
      simpleState.settings.onboarded = true;
      viewWelcome(2, simpleState.picked || new Set());
      return true;
    case 'wback':
      viewWelcome(1, simpleState.picked || new Set());
      return true;
    case 'wskip':
      await api('setSettings', { onboarded: true });
      simpleState.settings.onboarded = true;
      location.hash = '#/home';
      return true;
    case 'winstall': {
      const ids = $$('[data-rec]:checked').map((c) => c.dataset.rec);
      if (!ids.length) { location.hash = '#/home'; return true; }
      toast(esc(t('welcome.installing')), '', 6000);
      location.hash = '#/mine';
      api('installMany', ids).then((res) => {
        const ok = res.filter((r) => r.ok).length;
        const bad = res.length - ok;
        toast(esc(t('welcome.done', { ok, failed: bad ? t('welcome.failedPart', { n: bad }) : '' })), bad ? '' : 'good', 9000);
        if (location.hash.startsWith('#/mine')) viewMine();
      });
      return true;
    }
    case 'vdchoose': {
      const p = await native('pickPath', { dir: true });
      if (p) { $('#vdDir').value = p; simpleState.vdDir = p; }
      return true;
    }
    case 'vdstart': startVideo(); return true;
    case 'vdshow': native('showFolder', simpleState.vd?.dir); return true;
    case 'toadvanced':
      await api('setSettings', { mode: 'advanced' });
      simpleState.settings.mode = 'advanced';
      location.hash = '#/discover';
      return true;
    default: return false;
  }
}

// Job events, worded for simple mode.
function simpleJobEvent(e, job) {
  if (e.type === 'retry') { job.retry = e.title; }
  if (e.type === 'error') job.code = e.code || 'unknown';
  if (e.type === 'done') {
    const a = (state.curated?.apps || []).find((x) => x.id === e.appId);
    const name = a ? L(a, 'name') : e.app.name;
    toast(esc(t(e.app.verified?.ok ? 'app.installedOk' : 'app.installedNoCheck', { name })), e.app.verified?.ok ? 'good' : '');
    Promise.all([loadCurated(true), refreshLibrary()]).then(() => {
      if (location.hash.startsWith('#/mine')) viewMine(); else refreshSimpleCta(e.appId);
    });
  }
}
