import * as api from './api.js';
import { ClashView, parseScene } from './viewer3d.js';

const STATUSES = ['New', 'Active', 'Reviewed', 'Approved', 'Resolved'];
const $ = (id) => document.getElementById(id);

const state = {
  doc: null,
  testIndex: -1,
  results: [],
  visible: [],
  selectedId: null,
  statusOn: new Set(STATUSES),
  sort: { key: null, desc: false },
  search: '',
  collapsed: new Set(),
  tab: 'clash',
  details: new Map(),
  loadToken: 0,
};

let viewer = null;

// ---------- helpers ----------

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function mm(m, digits = 0) {
  if (m == null) return '';
  const v = m * 1000;
  return `${v.toFixed(digits)} mm`;
}
function date(d) {
  if (!d) return '';
  const t = new Date(d);
  if (Number.isNaN(t.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
}
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  if (ms) toast.timer = setTimeout(() => { t.hidden = true; }, ms);
}
async function copy(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} ${text} copied`);
  } catch {
    toast(`Could not copy; select the text and press Ctrl+C`);
  }
}
function itemText(it) {
  return it.family && it.typeName ? `${it.family}: ${it.typeName}` : it.name;
}
function itemShort(it) {
  return it.typeName || it.name;
}

// ---------- screens ----------

function show(screen) {
  for (const id of ['empty', 'loading', 'error', 'workspace']) $(id).hidden = id !== screen;
  $('btnExport').disabled = screen !== 'workspace';
}

async function pollStatus() {
  const token = ++state.loadToken;
  for (;;) {
    let st;
    try { st = await api.getJson('/api/status'); } catch (e) { show('error'); $('errorText').textContent = e.message; return; }
    if (token !== state.loadToken) return;
    if (st.state === 'loading') {
      show('loading');
      $('loadName').textContent = st.name ? `Opening ${st.name}` : 'Opening…';
      $('loadStage').textContent = st.stage || '';
      $('loadBar').style.width = `${Math.round((st.fraction || 0) * 100)}%`;
      await new Promise((r) => setTimeout(r, 150));
      continue;
    }
    if (st.state === 'error') {
      show('error');
      $('errorText').textContent = st.error;
      return;
    }
    if (st.state === 'ready') { await loadDoc(); return; }
    show('empty');
    showRecent();
    $('fileInfo').innerHTML = '';
    return;
  }
}

async function showRecent() {
  const box = $('recent');
  box.innerHTML = '';
  let list = [];
  try { list = await api.getJson('/api/recent'); } catch { return; }
  if (!list.length) return;
  box.innerHTML = '<h3>Recent files</h3>';
  for (const f of list.slice(0, 6)) {
    const b = document.createElement('button');
    b.innerHTML = `${esc(f.name)}<span>${esc(f.path)}</span>`;
    b.onclick = () => api.openPath(f.path).then(pollStatus, (e) => toast(e.message));
    box.appendChild(b);
  }
}

async function loadDoc() {
  const doc = await api.getJson('/api/doc');
  state.doc = doc;
  state.details.clear();
  state.selectedId = null;
  const total = doc.tests.reduce((a, t) => a + t.total, 0);
  $('fileInfo').innerHTML = `<b title="${esc(doc.file)}">${esc(doc.name)}</b><span>${doc.tests.length} tests · ${total} clashes · ${doc.models.length} models</span>`;
  document.title = `${doc.name} - Clash Viewer`;
  show('workspace');
  if (!viewer) viewer = new ClashView($('canvas3d'));
  viewer.clear();
  viewer.render();
  renderTests();
  if (doc.warnings.length) toast(doc.warnings.join(' '), 6000);
  if (!doc.tests.length) {
    $('testName').textContent = 'No clash tests in this file';
    $('testMeta').textContent = 'Clash Detective results are only in NWD files saved after running the tests in Navisworks Manage.';
    $('resultsBody').innerHTML = '';
    return;
  }
  const first = doc.tests.findIndex((t) => t.total > 0);
  await selectTest(first >= 0 ? first : 0);
}

// ---------- tests ----------

function renderTests() {
  const ul = $('testList');
  const f = $('testFilter').value.trim().toLowerCase();
  ul.innerHTML = '';
  state.doc.tests.forEach((t, i) => {
    if (f && !t.name.toLowerCase().includes(f)) return;
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(i === state.testIndex));
    li.dataset.index = i;
    const bar = STATUSES.map((s) => t.counts[s] ? `<span class="s-${s}" style="flex:${t.counts[s]}" title="${s}: ${t.counts[s]}"></span>` : '').join('');
    const open = (t.counts.New || 0) + (t.counts.Active || 0);
    li.innerHTML = `<div class="t-name">${esc(t.name)}</div>
      <div class="t-meta"><span>${t.total} clash${t.total === 1 ? '' : 'es'}</span><span>${open} open</span></div>
      <div class="bar">${bar}</div>`;
    li.onclick = () => selectTest(i);
    ul.appendChild(li);
  });
}

async function selectTest(i) {
  state.testIndex = i;
  renderTests();
  const t = state.doc.tests[i];
  $('testName').textContent = t.name;
  const sel = (x, d) => (x || d).split('/').pop();
  $('testMeta').textContent = `${sel(t.selectionA, 'Selection A')}  vs  ${sel(t.selectionB, 'Selection B')} · tolerance ${mm(t.tolerance)} · last run ${date(t.lastRun) || 'unknown'}`;
  state.results = await api.getJson(`/api/tests/${i}/results`);
  state.collapsed.clear();
  renderChips();
  renderTable();
  const firstRow = state.visible.find((x) => x.kind === 'result');
  if (firstRow) selectResult(firstRow.r.id, false);
  else clearSelection();
}

function renderChips() {
  const box = $('statusChips');
  box.innerHTML = '';
  for (const s of STATUSES) {
    const n = state.results.filter((r) => r.status === s).length;
    if (!n) continue;
    const b = document.createElement('button');
    b.className = 'chip';
    b.setAttribute('aria-pressed', String(state.statusOn.has(s)));
    b.innerHTML = `<span class="dot s-${s}"></span>${s} <b>${n}</b>`;
    b.onclick = () => {
      if (state.statusOn.has(s)) state.statusOn.delete(s); else state.statusOn.add(s);
      renderChips();
      renderTable();
    };
    box.appendChild(b);
  }
}

// ---------- results table ----------

const SORTERS = {
  status: (r) => STATUSES.indexOf(r.status),
  name: (r) => r.name,
  level: (r) => r.level,
  distance: (r) => r.distance,
  item1: (r) => itemShort(r.item1),
  item2: (r) => itemShort(r.item2),
  assignedTo: (r) => r.assignedTo,
};

function naturalCompare(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true, sensitivity: 'base' });
}

function matches(r, q) {
  if (!q) return true;
  const hay = [r.name, r.group, r.level, r.assignedTo, r.approvedBy, r.status,
    ...['item1', 'item2'].flatMap((k) => [r[k].name, r[k].elementId, r[k].category, r[k].family, r[k].typeName, r[k].model, r[k].layer, r[k].ifcGuid])]
    .join(' ').toLowerCase();
  return q.split(/\s+/).every((w) => hay.includes(w));
}

function renderTable() {
  const q = state.search.trim().toLowerCase();
  let rows = state.results.filter((r) => state.statusOn.has(r.status) && matches(r, q));
  if (state.sort.key) {
    const f = SORTERS[state.sort.key];
    rows = rows.slice().sort((a, b) => naturalCompare(f(a), f(b)) * (state.sort.desc ? -1 : 1));
  }
  // keep Navisworks groups together, in the order their first clash appears
  const groups = new Map();
  const order = [];
  for (const r of rows) {
    const key = r.group ? `g:${r.group}` : `r:${r.id}`;
    if (!groups.has(key)) { groups.set(key, []); order.push(key); }
    groups.get(key).push(r);
  }
  const visible = [];
  for (const key of order) {
    const list = groups.get(key);
    if (key.startsWith('g:')) {
      visible.push({ kind: 'group', name: key.slice(2), count: list.length });
      if (state.collapsed.has(key.slice(2))) continue;
    }
    for (const r of list) visible.push({ kind: 'result', r, grouped: key.startsWith('g:') });
  }
  state.visible = visible;

  const html = visible.map((v) => {
    if (v.kind === 'group') {
      const closed = state.collapsed.has(v.name);
      return `<tr class="group" data-group="${esc(v.name)}"><td colspan="7"><span class="caret">${closed ? '▸' : '▾'}</span>${esc(v.name)} <span class="muted">(${v.count})</span></td></tr>`;
    }
    const r = v.r;
    const cell = (it) => `<td class="item-cell" title="${esc(`${it.label}\n${it.category}\n${it.model}`)}">${esc(itemShort(it))} <small>${esc(it.category)}</small></td>`;
    return `<tr class="row${r.id === state.selectedId ? ' selected' : ''}" data-id="${r.id}">
      <td><span class="status"><span class="dot s-${r.status}"></span>${r.status}</span></td>
      <td title="${esc(r.name)}">${esc(r.name)}${r.comments ? ' <span title="Has comments">💬</span>' : ''}</td>
      <td title="${esc(r.level)}">${esc(r.level)}</td>
      <td class="num">${mm(r.distance)}</td>
      ${cell(r.item1)}${cell(r.item2)}
      <td title="${esc(r.assignedTo)}">${esc(r.assignedTo)}</td></tr>`;
  }).join('');
  $('resultsBody').innerHTML = html;
  $('noResults').hidden = rows.length > 0;
  const hidden = state.results.length - rows.length;
  $('resultsFoot').textContent = `${rows.length} of ${state.results.length} clashes shown${hidden ? ` (${hidden} hidden by filters)` : ''}`;
  for (const th of document.querySelectorAll('#resultsTable th')) {
    th.classList.toggle('sorted', th.dataset.sort === state.sort.key);
    th.classList.toggle('desc', th.dataset.sort === state.sort.key && state.sort.desc);
  }
}

function clearSelection() {
  state.selectedId = null;
  $('tabBody').innerHTML = '<p class="muted pad">Select a clash.</p>';
  viewer?.clear();
  viewer?.render();
}

// ---------- one clash ----------

async function selectResult(id, scroll = true) {
  state.selectedId = id;
  for (const tr of document.querySelectorAll('#resultsBody tr.row')) {
    const on = Number(tr.dataset.id) === id;
    tr.classList.toggle('selected', on);
    if (on && scroll) tr.scrollIntoView({ block: 'nearest' });
  }
  const token = ++selectResult.token;
  $('viewerBusy').hidden = false;
  $('viewerMsg').hidden = true;
  try {
    let detail = state.details.get(id);
    const sceneP = state.doc.hasGeometry
      ? api.getBuffer(`/api/results/${id}/scene?margin=${$('contextMargin').value}`)
      : Promise.resolve(null);
    if (!detail) {
      detail = await api.getJson(`/api/results/${id}`);
      state.details.set(id, detail);
    }
    if (token !== selectResult.token) return;
    renderDetails(detail);
    const buf = await sceneP;
    if (token !== selectResult.token) return;
    if (buf) {
      const scene = parseScene(buf);
      viewer.show(scene, detail);
      $('btnSavedView').hidden = !viewer.hasSavedView;
      const items = scene.batches.filter((b) => b.role !== 0).length;
      if (!items) { $('viewerMsg').textContent = 'The geometry of these two items could not be found in the file.'; $('viewerMsg').hidden = false; }
    } else {
      $('viewerMsg').textContent = 'This file has no geometry to show.';
      $('viewerMsg').hidden = false;
    }
  } catch (e) {
    if (token === selectResult.token) { $('viewerMsg').textContent = e.message; $('viewerMsg').hidden = false; }
  } finally {
    if (token === selectResult.token) $('viewerBusy').hidden = true;
  }
}
selectResult.token = 0;

function idRow(label, value) {
  if (!value) return '';
  return `<dt>${label}</dt><dd><span class="id-row"><span>${esc(value)}</span><button class="copy" data-copy="${esc(value)}" data-what="${esc(label)}">Copy</button></span></dd>`;
}
function kv(label, value) {
  return value ? `<dt>${label}</dt><dd>${esc(value)}</dd>` : '';
}

function renderDetails(d) {
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === state.tab));
  const s = d.summary;
  let html = '';
  if (state.tab === 'clash') {
    const brief = (it, cls, label) => `<div class="brief ${cls}"><b>${esc(itemText(it))}</b>
      <div>${esc(it.category)}${it.level ? ` · ${esc(it.level)}` : ''}</div>
      ${it.elementId ? `<div>Element ID ${esc(it.elementId)} <button class="copy" data-copy="${esc(it.elementId)}" data-what="Element ID">Copy</button></div>` : ''}
      <div title="${esc(it.model)}">${esc(it.model)}</div></div>`;
    html += `<dl class="kv">
      <dt>Clash</dt><dd><b>${esc(s.name)}</b>${s.group ? ` <span class="muted">in group ${esc(s.group)}</span>` : ''}</dd>
      <dt>Status</dt><dd><span class="status"><span class="dot s-${s.status}"></span>${s.status}</span></dd>
      ${kv('Distance', mm(s.distance, 1))}
      ${kv('Level', s.level)}
      ${kv('Found', date(s.found))}
      ${kv('Assigned to', s.assignedTo)}
      ${kv('Approved by', s.approvedBy ? `${s.approvedBy} ${date(d.approved)}` : '')}
      ${kv('Resolved', date(d.resolved))}
      ${kv('Clash point', d.point.map((v) => v.toFixed(3)).join(', ') + ' m')}
      ${kv('Test', d.test.name)}
    </dl>
    <div class="items-brief">${brief(s.item1, 'i1')}${brief(s.item2, 'i2')}</div>`;
    if (d.comments.length) {
      html += `<div class="section-title">Comments</div><ul class="comments">${d.comments.map((c) =>
        `<li><b>${esc(c.author)}</b> <span class="muted small">${date(c.time)}</span><br>${esc(c.body)}</li>`).join('')}</ul>`;
    }
  } else {
    const it = state.tab === 'item1' ? d.item1 : d.item2;
    const m = it.summary;
    html += `<dl class="kv">
      ${kv('Name', m.name)}
      ${kv('Category', m.category)}
      ${kv('Family', m.family)}
      ${kv('Type', m.typeName)}
      ${idRow('Element ID', m.elementId)}
      ${idRow('IFC GUID', m.ifcGuid)}
      ${kv('Level', m.level)}
      ${kv('Workset', it.workset)}
      ${kv('Layer', m.layer)}
      ${idRow('Handle', it.handle)}
      ${kv('Model', m.model)}
      ${kv('Position in tree', it.path)}
    </dl>
    <input class="prop-filter" id="propFilter" type="search" placeholder="Filter properties" aria-label="Filter properties">
    <div id="propList">${propsHtml(it.properties, '')}</div>`;
  }
  $('tabBody').innerHTML = html;
  const pf = $('propFilter');
  if (pf) pf.oninput = () => { $('propList').innerHTML = propsHtml((state.tab === 'item1' ? d.item1 : d.item2).properties, pf.value); };
}

const FIRST_CATEGORIES = ['Element', 'Element ID', 'Element Properties', 'Level', 'Base Constraint', 'Reference Level', 'Type', 'Category', 'Entity Handle', 'Item', 'Document'];

function propsHtml(cats, filter) {
  const f = filter.trim().toLowerCase();
  const open = new Set(['Element', 'Element ID', 'Item', 'Entity Handle']);
  const rank = (c) => { const i = FIRST_CATEGORIES.indexOf(c.name); return i < 0 ? 99 : i; };
  cats = cats.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i).map((x) => x.c);
  return cats.map((c) => {
    const props = c.properties.filter(([k, v]) => !f || k.toLowerCase().includes(f) || String(v).toLowerCase().includes(f) || c.name.toLowerCase().includes(f));
    if (!props.length) return '';
    return `<details class="cat"${f || open.has(c.name) ? ' open' : ''}><summary>${esc(c.name)}</summary><table>${props.map(([k, v]) =>
      `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table></details>`;
  }).join('') || '<p class="muted pad">No properties.</p>';
}

function move(delta) {
  const rows = state.visible.filter((v) => v.kind === 'result');
  if (!rows.length) return;
  let i = rows.findIndex((v) => v.r.id === state.selectedId);
  i = i < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, i + delta));
  selectResult(rows[i].r.id);
}

// ---------- export ----------

async function runExport(format) {
  closeMenu();
  const currentOnly = $('exportCurrentTest').checked && (format === 'html' || format === 'bcf');
  const pictures = $('exportPictures').checked && (format === 'html' || format === 'bcf');
  const request = {};
  try {
    if (currentOnly) {
      request.ids = state.results.map((r) => r.id);
    }
    if (pictures) {
      let ids = request.ids;
      if (!ids) {
        ids = [];
        for (let i = 0; i < state.doc.tests.length; i++) ids.push(...(await api.getJson(`/api/tests/${i}/results`)).map((r) => r.id));
      }
      request.snapshots = await renderPictures(ids);
      if (!request.snapshots) return;
    }
    toast('Preparing the report…', 0);
    const name = await api.exportReport(format, request);
    toast(api.inHost ? `Choose where to save ${name}` : `Saved ${name}`);
  } catch (e) {
    toast(`Export failed: ${e.message}`, 6000);
  }
}

async function renderPictures(ids) {
  const canvas = document.createElement('canvas');
  const off = new ClashView(canvas, { interactive: false });
  off.setGhost($('ghostContext').checked);
  const shots = {};
  let cancelled = false;
  const onKey = (e) => { if (e.key === 'Escape') cancelled = true; };
  window.addEventListener('keydown', onKey);
  try {
    for (let i = 0; i < ids.length; i++) {
      if (cancelled) { toast('Export cancelled'); return null; }
      toast(`Drawing pictures: ${i + 1} of ${ids.length} (Esc to cancel)`, 0);
      const id = ids[i];
      const detail = state.details.get(id) || await api.getJson(`/api/results/${id}`);
      const buf = await api.getBuffer(`/api/results/${id}/scene?margin=${$('contextMargin').value}`);
      off.show(parseScene(buf), detail);
      shots[id] = off.snapshot(640, 400);
    }
  } finally {
    window.removeEventListener('keydown', onKey);
    off.clear();
    off.renderer.dispose();
  }
  return shots;
}

function closeMenu() {
  $('exportMenu').querySelector('.menu-list').hidden = true;
  $('btnExport').setAttribute('aria-expanded', 'false');
}

// ---------- wiring ----------

function bind() {
  for (const id of ['btnOpen', 'btnOpen2', 'btnOpen3']) $(id).onclick = () => api.chooseFile().then(pollStatus, (e) => toast(e.message, 6000));
  $('btnHelp').onclick = () => $('helpDialog').showModal();
  $('testFilter').oninput = renderTests;
  $('resultFilter').oninput = (e) => { state.search = e.target.value; renderTable(); };
  $('resultsBody').onclick = (e) => {
    const g = e.target.closest('tr.group');
    if (g) {
      const name = g.dataset.group;
      if (state.collapsed.has(name)) state.collapsed.delete(name); else state.collapsed.add(name);
      renderTable();
      return;
    }
    const tr = e.target.closest('tr.row');
    if (tr) selectResult(Number(tr.dataset.id), false);
  };
  for (const th of document.querySelectorAll('#resultsTable th')) {
    th.onclick = () => {
      const k = th.dataset.sort;
      if (state.sort.key === k) {
        if (state.sort.desc) state.sort = { key: null, desc: false }; else state.sort.desc = true;
      } else state.sort = { key: k, desc: false };
      renderTable();
    };
  }
  for (const b of document.querySelectorAll('.tabs button')) {
    b.onclick = () => {
      state.tab = b.dataset.tab;
      const d = state.details.get(state.selectedId);
      if (d) renderDetails(d);
    };
  }
  $('tabBody').onclick = (e) => {
    const b = e.target.closest('button.copy');
    if (b) copy(b.dataset.copy, b.dataset.what);
  };
  $('btnClashView').onclick = () => viewer?.clashView();
  $('btnSavedView').onclick = () => viewer?.savedView();
  $('btnFit').onclick = () => viewer?.fitItems();
  $('ghostContext').onchange = (e) => viewer?.setGhost(e.target.checked);
  $('contextMargin').onchange = () => { if (state.selectedId != null) selectResult(state.selectedId, false); };

  const menu = $('exportMenu').querySelector('.menu-list');
  $('btnExport').onclick = (e) => {
    e.stopPropagation();
    menu.hidden = !menu.hidden;
    $('btnExport').setAttribute('aria-expanded', String(!menu.hidden));
  };
  menu.onclick = (e) => {
    e.stopPropagation();
    const b = e.target.closest('button[data-export]');
    if (b) runExport(b.dataset.export);
  };
  document.addEventListener('click', closeMenu);

  document.addEventListener('keydown', (e) => {
    const typing = e.target.closest('input[type=search], input[type=text], select, textarea');
    if (e.key === 'Escape') closeMenu();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); $('btnOpen').click(); return; }
    if (e.key === 'F1') { e.preventDefault(); $('helpDialog').showModal(); return; }
    if (typing || $('workspace').hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key.toLowerCase() === 'c' && !e.ctrlKey) viewer?.clashView();
    else if (e.key.toLowerCase() === 'v' && !e.ctrlKey) viewer?.savedView();
    else if (e.key.toLowerCase() === 'f' && !e.ctrlKey) viewer?.fitItems();
  });

  // drag and drop an NWD file
  let depth = 0;
  window.addEventListener('dragenter', (e) => { e.preventDefault(); if (++depth === 1) document.body.classList.add('drop-hint'); });
  window.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('drop-hint'); } });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    document.body.classList.remove('drop-hint');
    const files = e.dataTransfer?.files;
    if (!files?.length) return;
    if (!api.sendDroppedFiles(files)) toast('Use the Open button to choose the file.');
  });

  // resize viewer / details
  const split = $('splitter');
  split.onpointerdown = (e) => {
    const pane = split.parentElement;
    const viewerEl = $('viewer');
    split.setPointerCapture(e.pointerId);
    split.onpointermove = (m) => {
      const r = pane.getBoundingClientRect();
      const h = Math.min(r.height - 120, Math.max(160, m.clientY - r.top));
      viewerEl.style.flex = `0 0 ${h}px`;
    };
    split.onpointerup = () => { split.onpointermove = null; };
  };

  api.onHostMessage((msg) => {
    if (msg?.type === 'opening') pollStatus();
    else if (msg?.type === 'saved') toast(`Saved ${msg.path}`, 5000);
    else if (msg?.type === 'error') toast(msg.message, 6000);
  });
}

bind();
pollStatus();
window.__appStarted = true;
