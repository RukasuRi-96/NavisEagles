import * as api from './api.js';
import { Viewer3D, parseScene, clashCameras, setFileBackground, linkViews, sameOrigin, boxExtent } from './viewer3d.js';
import { SectionTool } from './section.js';
import { ViewLoader, showSceneStatus, bindDetailSelect, detailLevel, DETAIL, showBusy } from './loader.js';
import { ViewsScreen } from './views.js';
import { ReviewScreen } from './review.js';
import { UpdateDialog } from './update.js';
import { propsHtml } from './props.js';
import * as progress from './session.js';
import { UndoStack } from './undo.js';
import { AppendPanel } from './append.js';
import { MeasureTool } from './measure.js';
import { bindContextMenus } from './ctxmenu.js';

const STATUSES = ['New', 'Active', 'Reviewed', 'Approved', 'Resolved'];
// what became of a clash in the newer models
const NOW = ['Resolved', 'UnderTolerance', 'Clashing', 'Deleted', 'NotChecked', 'Pending'];
const NOW_LABEL = { Resolved: 'Resolved', Clashing: 'Still clashing', UnderTolerance: 'Under tolerance', Deleted: 'Deleted', NotChecked: 'Not checked', Pending: 'Checking…' };
const NOW_TIP = {
  Resolved: 'The two items no longer touch in the newer file',
  Clashing: 'The two items still overlap in the newer file',
  UnderTolerance: "The items still meet, but by less than the test's tolerance: the test would likely no longer report it",
  Deleted: 'An item is no longer in its model',
  NotChecked: 'Could not be checked: see the clash details',
  Pending: 'Not checked yet',
};
const ALL = -1;
const FOLDER = -2;   // a test folder (Navisworks 2027) is shown: state.folder holds its path
// the list shows clashes of more than one test
const multiTest = () => state.testIndex < 0;
const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem(`cv.${k}`); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`cv.${k}`, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

// the columns chosen last time; a column added in a newer version is shown once, then left to the user
function shownAtStart() {
  const cols = new Set(store.get('columns', ['status', 'name', 'priority', 'level', 'distance', 'item1', 'item2', 'assignedTo']));
  if (!store.get('priorityColumnAdded', false)) {
    cols.add('priority');
    store.set('priorityColumnAdded', true);
  }
  return cols;
}

const state = {
  doc: null,
  screen: 'clashes',
  testIndex: -1,
  folder: null,              // the path of the shown folder, e.g. ['S03S', 'MEP']
  closedFolders: new Set(),  // folders folded up in the test list, by path
  results: [],
  visible: [],
  shownIds: [],
  shownAll: [],
  selectedId: null,
  selectedPos: null,   // which row of the list is selected: grouped by model file, a clash is listed under both its files
  byId: new Map(),     // the listed clashes by id
  // several clashes shown together in the 3D view (selectedId is the one picked out among them)
  picked: [],
  pickedSet: new Set(),
  pickLabel: '',       // what they are, e.g. "Clash group: Duct"
  anchorPos: null,     // the row Shift+click picks from
  groupIds: new Map(), // the clashes under each heading of the list
  statusOn: new Set(STATUSES),
  filters: { assigned: '', file: '', level: '', priority: '' },
  // 0.2.1 and earlier grouped by the Item 1 or the Item 2 file; both are now one "Model file" grouping
  groupBy: ((g) => (g === 'file1' || g === 'file2' ? 'file' : g))(store.get('groupBy', 'group')),
  columns: shownAtStart(),
  sort: { key: null, desc: false },
  colWidths: store.get('colWidths', {}),   // widths the user dragged, by column
  search: '',
  // headings of the list: folded when "Fold all" was used, unless unfolded one by one (and the other way round)
  foldAll: store.get('foldAll', false),
  flipped: new Set(),
  groupsFirst: store.get('groupsFirst', true),   // grouped by clash group: the groups, then the clashes in none
  tab: 'clash',
  details: new Map(),
  loadToken: 0,
  viewMode: store.get('viewMode', 'clash'),
  current: null,
  pivotSet: false,
  // see-through, for one clash and for several shown together (where the items are often inside the building)
  ghost: { one: false, many: true },
  // the newer models ("After"): open on every screen once added; what became of each clash in them
  compareView: store.get('compareView', 'both'),   // Clashes and Viewpoints: 'before' alone, or 'both' side by side
  compare: {
    status: null,           // the last /api/compare/status
    results: new Map(),     // clash id → its outcome
    details: new Map(),     // clash id → the items found in the newer file
    nowOn: new Set(NOW),    // the outcomes the list shows
  },
  markerRadius: 0.05,       // the size of the clash point's dot
};

// the clash list and its 3D view are on screen
const onClashScreen = () => state.screen === 'clashes';
// model units per metre (3.28 in a file in feet)
const units = () => state.doc?.unitsPerMetre || 1;
const compareState = () => state.compare.status?.state || 'none';
// newer models are open (or opening): the list says what became of each clash
const hasAfter = () => !['none', 'error'].includes(compareState());
// Clashes shows the newer models' view next to the clash report's
const comparing = () => onClashScreen() && hasAfter() && state.compareView === 'both';
// the clashes can be looked at in the newer file (it is open and lined up)
const afterReady = () => compareState() === 'ready' || compareState() === 'checking';
function nowOf(r) {
  const c = state.compare.results.get(r.id);
  return c ? c.status : compareState() === 'ready' ? 'NotChecked' : 'Pending';
}

let viewer = null;
let navLoader = null;
let views = null;
let review = null;   // the Review screen: comments, section cuts and markups
let afterViewer = null;   // the newer models, next to the clash report
let afterLoader = null;
let clashSection = null;   // the section planes or box of the clash view (and of the newer models next to it)

// ---------- helpers ----------

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function mm(m, digits = 0) {
  if (m == null) return '';
  return `${(m * 1000).toFixed(digits)} mm`;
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
    toast('Could not copy; select the text and press Ctrl+C');
  }
}
function itemText(it) {
  return it.family && it.typeName ? `${it.family}: ${it.typeName}` : it.name;
}
function itemShort(it) {
  return it.typeName || it.name;
}
// a status name typed in Navisworks, shown beside the built-in one
function customStatus(r) {
  return r.customStatus || '';
}

function idNum(id) {
  const n = Number(id);
  return id === '' || id == null || Number.isNaN(n) ? String(id ?? '') : n;
}

// ---------- screens ----------

function show(screen) {
  for (const id of ['empty', 'loading', 'error', 'workspace', 'viewsWorkspace', 'reviewWorkspace']) $(id).hidden = true;
  if (screen === 'workspace') $({ views: 'viewsWorkspace', review: 'reviewWorkspace' }[state.screen] || 'workspace').hidden = false;
  else $(screen).hidden = false;
  const open = screen === 'workspace';
  $('btnExport').disabled = !open;
  $('modes').hidden = !open;
}

function setScreen(name) {
  const was = state.screen;
  state.screen = name;
  for (const b of document.querySelectorAll('#modes button')) b.setAttribute('aria-selected', String(b.dataset.mode === name));
  if (!state.doc) return;
  $('workspace').hidden = name === 'views' || name === 'review';
  $('viewsWorkspace').hidden = name !== 'views';
  $('reviewWorkspace').hidden = name !== 'review';
  setCompareLayout(comparing());
  if (name === 'views') {
    navLoader?.stop();
    afterLoader?.stop();
    review?.hide();
    views.show().catch((e) => toast(e.message, 5000));
  } else if (name === 'review') {
    navLoader?.stop();
    afterLoader?.stop();
    views.hide();
    review.show().catch((e) => toast(e.message, 5000));
  } else {
    views.hide();
    review?.hide();
    viewer?.resize();
    if (isMulti()) showMulti();
    else if (state.viewMode === 'navis' && state.current) showNavisworksView();
    // the clash was picked while another screen showed (a progress file opened there)
    else if (state.current && state.sceneOf !== state.current) showClashScene();
    else {
      syncAfter();
      // the view stopped loading while another screen showed (and let go of All objects): it carries on
      if (state.current && !navLoader.active) navLoader.start();
    }
  }
  renderLabels();
}

/** Clashes, Before & after: the newer models' 3D view next to the clash report's. */
function setCompareLayout(on) {
  const was = !$('viewerAfter').hidden;
  $('workspace').classList.toggle('compare', on);
  $('viewers').classList.toggle('compare', on);
  $('viewerAfter').hidden = !on;
  $('beforeCaption').hidden = !on;
  if (on) ensureAfterViewer();
  else {
    afterLoader?.stop();
    afterViewer?.clear();
    afterViewer?.render();
  }
  clashSection?.render();
  return was !== on;
}

/** Show the clash report's model alone, or the newer models next to it ('before' or 'both'), in Clashes and Viewpoints. */
function setCompareView(v) {
  state.compareView = v === 'before' ? 'before' : 'both';
  store.set('compareView', state.compareView);
  renderCompareSwitches();
  if (onClashScreen() && setCompareLayout(comparing())) {
    viewer?.resize();
    afterViewer?.resize();
    if (comparing()) syncAfter();
  }
  views?.afterChanged();
}

/** The Before / Before & after switches of Clashes and Viewpoints, shown once there are newer models. */
function renderCompareSwitches() {
  for (const seg of document.querySelectorAll('.cmp-seg')) {
    seg.hidden = !hasAfter();
    for (const b of seg.querySelectorAll('[data-cmp]')) b.setAttribute('aria-pressed', String(b.dataset.cmp === state.compareView));
  }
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
    if (st.state === 'ready') { await loadDoc(); await applyPendingProgress(); return; }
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
  setFileBackground(doc.background);
  state.doc = doc;
  Viewer3D.unit = doc.unitsPerMetre || 1;
  // a newer file stays open: its clashes are checked again against this report
  state.compare.results.clear();
  state.compare.details.clear();
  clashSection?.reset();
  restoreClashSectionMode();
  state.details.clear();
  resetPick();
  state.selectedId = null;
  state.selectedPos = null;
  state.current = null;
  state.filters = { assigned: '', file: '', level: '', priority: '' };
  state.closedFolders.clear();
  state.folder = null;
  const total = doc.tests.reduce((a, t) => a + t.total, 0);
  const notes = doc.warnings.length
    ? ` · <button type="button" class="file-warn" title="${esc(doc.warnings.join('\n'))}">⚠ ${doc.warnings.length === 1 ? '1 note' : `${doc.warnings.length} notes`}</button>`
    : '';
  $('fileInfo').innerHTML = `<b title="${esc(doc.file)}">${esc(doc.name)}</b><span>${doc.tests.length} tests · ${total} clashes · ${doc.views} viewpoints${notes}</span>`;
  // what could not be read stays one click away after the message has gone
  $('fileInfo').querySelector('.file-warn')?.addEventListener('click', () => toast(doc.warnings.join(' '), 15000));
  $('viewCount').textContent = doc.views;
  document.title = `${doc.name} - NavisEagles`;
  if (!doc.tests.length && doc.views) state.screen = 'views';
  show('workspace');
  if (!viewer) initViewer();
  navLoader.stop();
  afterLoader?.stop();
  viewer.clear();
  viewer.render();
  clashUndo.clear();   // the steps of the file opened before
  clashMeasure.reset();
  afterViewer?.clear();
  afterViewer?.render();
  await views.reset(doc.views);
  review.reset(doc);
  appendPanel.reset();
  appendPanel.poll();   // files appended before the page was loaded again stay appended
  $('appendMenu').hidden = false;
  setScreen(state.screen);
  renderAfterSlot();
  // newer models may be open already (kept from the clash report opened before): checked again against this one
  pollCompare();
  renderTests();
  // not every clash could be read: say so where the tests are listed, not only in the note at the top
  const clashWarn = $('clashWarn');
  clashWarn.hidden = !doc.clashWarning || !doc.tests.length;
  clashWarn.innerHTML = doc.clashWarning
    ? `<b>⚠ This file's clash list may be incomplete</b>${esc(doc.clashWarning)} Check Navisworks for these tests, and please report the file.`
    : '';
  if (doc.warnings.length) toast(doc.warnings.join(' '), 10000);
  if (!doc.tests.length) {
    $('testName').textContent = doc.clashWarning ? 'The clash tests could not be read' : 'No clash tests in this file';
    $('testMeta').textContent = doc.clashWarning
      ? `${doc.clashWarning} Check for a newer version with Update.`
      : doc.views
        ? 'This file has saved viewpoints: see Viewpoints at the top.'
        : 'Clash Detective results are only in NWD files saved after running the tests in Navisworks Manage.';
    $('resultsBody').innerHTML = '';
    state.results = [];
    renderFilters();
    return;
  }
  const first = doc.tests.findIndex((t) => t.total > 0);
  await selectTest(first >= 0 ? first : 0);
}

// ---------- tests ----------

const pathKey = (path) => path.join('\u0001');
const inFolder = (t, path) => path.length <= t.folders.length && path.every((n, k) => t.folders[k] === n);
const testsIn = (path) => state.doc.tests.filter((t) => inFolder(t, path));

function totals(tests) {
  const counts = {};
  for (const s of STATUSES) counts[s] = tests.reduce((a, t) => a + (t.counts[s] || 0), 0);
  return { total: tests.reduce((a, t) => a + t.total, 0), counts };
}

// Tests in the order of the file, with a heading for each test folder (Navisworks 2027) before its
// first test. A folder heading shows the totals of everything in it; its caret folds it up.
// Navisworks' Clashes column counts each clash group once, so it can show fewer than the clashes listed here
function countTitle(e, t) {
  if (e.kind !== 'test' || t.navisworks == null || t.navisworks === t.total) return '';
  return ` title="${t.total} clash${t.total === 1 ? '' : 'es'} in all. Navisworks' Clashes column shows ${t.navisworks}: it counts each clash group as one."`;
}

function renderTests() {
  const ul = $('testList');
  const f = $('testFilter').value.trim().toLowerCase();
  ul.innerHTML = '';
  const tests = state.doc.tests;
  const entries = [];
  if (tests.length > 1) entries.push({ kind: 'all', t: { name: 'All tests', ...totals(tests) }, depth: 0 });
  const matches = (t) => !f || t.name.toLowerCase().includes(f) || t.folders.some((n) => n.toLowerCase().includes(f));
  let prev = [];
  tests.forEach((t, i) => {
    if (!matches(t)) return;
    // headings for the folders this test opens
    let same = 0;
    while (same < prev.length && same < t.folders.length && prev[same] === t.folders[same]) same++;
    for (let d = same; d < t.folders.length; d++) {
      const path = t.folders.slice(0, d + 1);
      const inside = testsIn(path);
      entries.push({ kind: 'folder', path, depth: d, t: { name: path[d], ...totals(inside), tests: inside.length } });
    }
    prev = t.folders;
    entries.push({ kind: 'test', i, t, depth: t.folders.length, path: t.folders });
  });
  // a folded folder hides what is in it (not while searching)
  const hidden = (path, own) => !f && path.some((_, k) => (k < path.length - (own ? 1 : 0)) && state.closedFolders.has(pathKey(path.slice(0, k + 1))));
  for (const e of entries) {
    if (e.kind === 'folder' && hidden(e.path, true)) continue;
    if (e.kind === 'test' && hidden(e.path, false)) continue;
    const { t } = e;
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    const selected = e.kind === 'all' ? state.testIndex === ALL
      : e.kind === 'folder' ? state.testIndex === FOLDER && pathKey(state.folder) === pathKey(e.path)
        : state.testIndex === e.i;
    li.setAttribute('aria-selected', String(selected));
    if (e.kind === 'all') li.className = 'all-tests';
    if (e.kind === 'folder') li.className = 'folder';
    if (e.depth) li.style.marginLeft = `${e.depth * 14}px`;
    const bar = STATUSES.map((s) => t.counts[s] ? `<span class="s-${s}" style="flex:${t.counts[s]}" title="${s}: ${t.counts[s]}"></span>` : '').join('');
    const open = (t.counts.New || 0) + (t.counts.Active || 0);
    const closed = e.kind === 'folder' && !f && state.closedFolders.has(pathKey(e.path));
    const name = e.kind === 'folder'
      ? `<span class="caret" title="${closed ? 'Show' : 'Hide'} the tests in this folder">${closed ? '▸' : '▾'}</span><span class="folder-icon" aria-hidden="true"></span>${esc(t.name)}`
      : esc(t.name);
    li.innerHTML = `<div class="t-name">${name}</div>
      <div class="t-meta"><span${countTitle(e, t)}>${e.kind === 'folder' ? `${t.tests} test${t.tests === 1 ? '' : 's'} · ` : ''}${t.total} clash${t.total === 1 ? '' : 'es'}</span><span>${open} open</span></div>
      <div class="bar">${bar}</div>`;
    li.onclick = (ev) => {
      if (e.kind === 'folder' && ev.target.closest('.caret')) {
        const k = pathKey(e.path);
        if (state.closedFolders.has(k)) state.closedFolders.delete(k); else state.closedFolders.add(k);
        renderTests();
        return;
      }
      if (e.kind === 'folder') selectFolder(e.path);
      else selectTest(e.kind === 'all' ? ALL : e.i);
    };
    ul.appendChild(li);
  }
}

function selectFolder(path) {
  state.folder = path;
  return selectTest(FOLDER);
}

async function selectTest(i) {
  state.testIndex = i;
  if (i !== FOLDER) state.folder = null;
  renderTests();
  if (i === ALL) {
    $('testName').textContent = 'All tests';
    $('testMeta').textContent = `${state.doc.tests.length} tests in this file`;
    state.results = await api.getJson('/api/results');
  } else if (i === FOLDER) {
    const inside = new Set(testsIn(state.folder).map((t) => t.index));
    $('testName').textContent = state.folder.join(' / ');
    $('testMeta').textContent = `Test folder · ${inside.size} test${inside.size === 1 ? '' : 's'}`;
    state.results = (await api.getJson('/api/results')).filter((r) => inside.has(r.testIndex));
  } else {
    const t = state.doc.tests[i];
    $('testName').textContent = t.folders.length ? `${t.folders.join(' / ')} / ${t.name}` : t.name;
    const sel = (x, d) => (x || d).split('/').pop();
    $('testMeta').textContent = `${sel(t.selectionA, 'Selection A')}  vs  ${sel(t.selectionB, 'Selection B')} · tolerance ${mm(t.tolerance)} · last run ${date(t.lastRun) || 'unknown'}`;
    state.results = await api.getJson(`/api/tests/${i}/results`);
  }
  state.byId = new Map(state.results.map((r) => [r.id, r]));
  resetPick();
  state.flipped.clear();
  renderChips();
  renderFilters();
  renderTable();
  const firstRow = state.visible.find((x) => x.kind === 'result');
  // with every heading folded, the first clash of the first heading
  if (firstRow) selectResult(firstRow.r.id, false, 0); else if (state.shownAll.length) selectResult(state.shownAll[0], false);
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

// ---------- filters, grouping and columns ----------

const NONE = '\u0001none';
const filterValue = (v) => (v === NONE ? '' : v);

const FILTERS = [['assigned', 'fAssigned'], ['file', 'fFile'], ['level', 'fLevel'], ['priority', 'fPriority']];

// High, Medium, Low, then any other value, then none (priorities are kept on clash groups in Navisworks 2026 and later)
const PRIORITIES = ['High', 'Medium', 'Low'];
const priorityRank = (p) => (!p ? 9 : PRIORITIES.includes(p) ? PRIORITIES.indexOf(p) : 5);
const priorityOrder = (a, b) => priorityRank(a) - priorityRank(b) || String(a).localeCompare(String(b));

function fillSelect(sel, label, values, current, order = null) {
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
  const keys = [...counts.keys()].sort(order || ((a, b) => (a === '' ? 1 : b === '' ? -1 : String(a).localeCompare(String(b), undefined, { numeric: true }))));
  sel.innerHTML = `<option value="">${label}: all</option>` + keys.map((k) =>
    `<option value="${esc(k === '' ? NONE : k)}">${esc(k === '' ? '(none)' : k)} (${counts.get(k)})</option>`).join('');
  sel.value = current && [...sel.options].some((o) => o.value === current) ? current : '';
  sel.classList.toggle('active', !!sel.value);
}

function renderFilters() {
  const rs = state.results;
  fillSelect($('fAssigned'), 'Assigned to', rs.map((r) => r.assignedTo || ''), state.filters.assigned);
  fillSelect($('fFile'), 'Model file', rs.flatMap((r) => [...new Set([r.item1.model, r.item2.model])]), state.filters.file);
  fillSelect($('fLevel'), 'Level', rs.map((r) => r.level || ''), state.filters.level);
  fillSelect($('fPriority'), 'Priority', rs.map((r) => r.priority || ''), state.filters.priority, priorityOrder);
  for (const [k, id] of FILTERS) state.filters[k] = $(id).value;
  $('groupBy').value = groupKey();
  renderNowChips();
}

// grouped by Now only in Compare (the clash group elsewhere)
const groupKey = () => (state.groupBy === 'now' && !hasAfter() ? 'group' : state.groupBy);

const COLUMNS = [
  { key: 'now', label: 'Now', width: 118, compare: true, sort: (r) => NOW.indexOf(nowOf(r)) },
  { key: 'status', label: 'Status', width: 84, sort: (r) => STATUSES.indexOf(r.status) },
  { key: 'name', label: 'Clash', width: 92, sort: (r) => r.name },
  { key: 'test', label: 'Test', width: 150, sort: (r) => (r.folder ? `${r.folder} / ${r.test}` : r.test) },
  { key: 'group', label: 'Group', width: 120, sort: (r) => r.group || '' },
  { key: 'level', label: 'Level', width: 100, sort: (r) => r.level },
  { key: 'priority', label: 'Priority', width: 78, sort: (r) => priorityRank(r.priority) },
  { key: 'distance', label: 'Distance', width: 72, num: true, sort: (r) => r.distance },
  { key: 'item1', label: 'Item 1', sort: (r) => itemShort(r.item1) },
  { key: 'file1', label: 'Item 1 file', width: 170, sort: (r) => r.item1.model },
  { key: 'id1', label: 'Item 1 ID', width: 84, num: true, sort: (r) => idNum(r.item1.elementId) },
  { key: 'item2', label: 'Item 2', sort: (r) => itemShort(r.item2) },
  { key: 'file2', label: 'Item 2 file', width: 170, sort: (r) => r.item2.model },
  { key: 'id2', label: 'Item 2 ID', width: 84, num: true, sort: (r) => idNum(r.item2.elementId) },
  { key: 'assignedTo', label: 'Assigned', width: 90, sort: (r) => r.assignedTo },
  { key: 'found', label: 'Found', width: 120, sort: (r) => r.found || '' },
  { key: 'approvedBy', label: 'Approved by', width: 100, sort: (r) => r.approvedBy },
];

const GROUPS = {
  // across all tests, groups of the same name in different tests stay apart
  group: { label: (r) => (r.group ? (multiTest() ? `${r.group} · ${testLabel(r)}` : r.group) : null) },
  // a clash is listed under each of its two files, Item 1 or Item 2 alike (only under the file chosen in
  // the Model file filter, when one is), in the Element ID order of that file's elements
  file: {
    labels: (r) => {
      if (state.filters.file) return [filterValue(state.filters.file) || NO_FILE];
      const a = r.item1.model || NO_FILE;
      const b = r.item2.model || NO_FILE;
      return a === b ? [a] : [a, b];
    },
    sortIn: (file) => (r) => [idNum(ownItem(r, file).elementId), idNum(otherItem(r, file).elementId)],
  },
  assigned: { label: (r) => r.assignedTo || '(not assigned)' },
  level: { label: (r) => r.level || '(no level)' },
  priority: { label: (r) => r.priority || '(no priority)', order: (a, b) => priorityOrder(a === '(no priority)' ? '' : a, b === '(no priority)' ? '' : b) },
  status: { label: (r) => r.status, order: (a, b) => STATUSES.indexOf(a) - STATUSES.indexOf(b) },
  now: { label: (r) => NOW_LABEL[nowOf(r)], order: (a, b) => NOW.findIndex((k) => NOW_LABEL[k] === a) - NOW.findIndex((k) => NOW_LABEL[k] === b) },
  test: { label: (r) => testLabel(r) },
  none: { label: () => null },
};

const NO_FILE = '(no file)';
const ownItem = (r, file) => ((r.item1.model || NO_FILE) === file ? r.item1 : r.item2);
const otherItem = (r, file) => (ownItem(r, file) === r.item1 ? r.item2 : r.item1);

function compareKeys(a, b) {
  for (let i = 0; i < a.length; i++) {
    const c = naturalCompare(a[i], b[i]);
    if (c) return c;
  }
  return 0;
}

// the folders of a clash's test below the folder being shown ("" if none), and with its test name:
// tests in different folders can have the same name
function testFolderLabel(r) {
  const t = state.doc.tests[r.testIndex];
  return t ? t.folders.slice(state.testIndex === FOLDER ? state.folder.length : 0).join(' / ') : '';
}
const testLabel = (r) => (testFolderLabel(r) ? `${testFolderLabel(r)} / ${r.test}` : r.test);

function shownColumns() {
  const cols = COLUMNS.filter((c) => !c.compare && state.columns.has(c.key));
  if (multiTest() && !state.columns.has('test')) cols.splice(Math.min(2, cols.length), 0, COLUMNS.find((c) => c.key === 'test'));
  // Compare: what became of each clash comes first
  if (hasAfter()) cols.unshift(COLUMNS.find((c) => c.key === 'now'));
  return cols;
}

const isFolded = (name) => state.foldAll !== state.flipped.has(name);

/** Sorting a column: blanks last either way, as in Excel. */
function columnCompare(a, b, desc) {
  const blank = (x) => x == null || x === '';
  if (blank(a) || blank(b)) return blank(a) - blank(b);
  return naturalCompare(a, b) * (desc ? -1 : 1);
}

function naturalCompare(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'number') return -1;
  if (typeof b === 'number') return 1;
  return String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true, sensitivity: 'base' });
}

function matches(r, q) {
  if (!q) return true;
  const hay = [r.name, r.group, r.level, r.assignedTo, r.approvedBy, r.description, r.status, r.customStatus, r.groupStatus, r.priority, r.test, r.folder,
    ...['item1', 'item2'].flatMap((k) => [r[k].name, r[k].elementId, r[k].category, r[k].family, r[k].typeName, r[k].model, r[k].layer, r[k].ifcGuid]),
    hasAfter() ? NOW_LABEL[nowOf(r)] : '']
    .join(' ').toLowerCase();
  return q.split(/\s+/).every((w) => hay.includes(w));
}

function filteredRows() {
  const q = state.search.trim().toLowerCase();
  const f = state.filters;
  const now = hasAfter() && state.compare.nowOn.size < NOW.length;
  return state.results.filter((r) => state.statusOn.has(r.status)
    && (!now || state.compare.nowOn.has(nowOf(r)))
    && (!f.assigned || (r.assignedTo || '') === filterValue(f.assigned))
    && (!f.file || r.item1.model === filterValue(f.file) || r.item2.model === filterValue(f.file))
    && (!f.level || (r.level || '') === filterValue(f.level))
    && (!f.priority || (r.priority || '') === filterValue(f.priority))
    && matches(r, q));
}

function filtersActive() {
  return !!(state.filters.assigned || state.filters.file || state.filters.level || state.filters.priority || state.search.trim() || state.statusOn.size < STATUSES.length
    || (hasAfter() && state.compare.nowOn.size < NOW.length));
}

function renderTable() {
  let rows = filteredRows();
  const gb = groupKey();
  const grouping = GROUPS[gb] || GROUPS.group;
  if (state.sort.key) {
    const c = COLUMNS.find((x) => x.key === state.sort.key);
    rows = rows.slice().sort((a, b) => columnCompare(c.sort(a), c.sort(b), state.sort.desc));
  }
  const groups = new Map();
  for (const r of rows) {
    for (const name of grouping.labels ? grouping.labels(r) : [grouping.label(r)]) {
      const key = name == null ? `r:${r.id}` : `g:${name}`;
      if (!groups.has(key)) groups.set(key, { name, list: [] });
      groups.get(key).list.push(r);
    }
  }
  if (!state.sort.key && grouping.sortIn) {
    // grouped by model file: that file's elements in Element ID order
    for (const g of groups.values()) {
      const key = grouping.sortIn(g.name);
      g.list = g.list.map((r) => ({ r, k: key(r) })).sort((a, b) => compareKeys(a.k, b.k)).map((x) => x.r);
    }
  }
  let order = [...groups.keys()];
  if (gb !== 'group' && gb !== 'none') {
    order.sort((a, b) => (grouping.order ? grouping.order(groups.get(a).name, groups.get(b).name) : naturalCompare(groups.get(a).name, groups.get(b).name)));
  } else if (gb === 'group' && state.groupsFirst) {
    // the clash groups, then the clashes in no group (each in the order of the list)
    order = [...order.filter((k) => groups.get(k).name != null), ...order.filter((k) => groups.get(k).name == null)];
  }
  const visible = [];
  state.groupIds = new Map();
  const all = new Set();   // each clash once, in list order, even when it is listed under both its files
  const byFile = !!grouping.labels;
  // the element of the file a row is listed under, or of the file chosen in the filter, is marked in the row
  const filterFile = state.filters.file ? filterValue(state.filters.file) : null;
  for (const key of order) {
    const g = groups.get(key);
    if (g.name != null) {
      const open = g.list.filter((r) => r.status === 'New' || r.status === 'Active').length;
      const clashGroup = gb === 'group';
      visible.push({ kind: 'group', name: g.name, count: g.list.length, open, status: clashGroup ? g.list[0].groupStatus : '', priority: clashGroup ? g.list[0].priority : '' });
      state.groupIds.set(g.name, [...new Set(g.list.map((r) => r.id))]);
    }
    for (const r of g.list) {
      all.add(r.id);
      if (g.name == null || !isFolded(g.name)) visible.push({ kind: 'result', r, file: byFile ? g.name : filterFile });
    }
  }
  state.visible = visible;
  state.shownAll = [...all];

  const cols = shownColumns();
  sizeTable(cols);
  $('resultsHead').innerHTML = `<tr>${cols.map((c) => {
    const w = colWidth(c);
    return `<th data-sort="${c.key}" class="${c.num ? 'num' : ''}${state.sort.key === c.key ? ` sorted${state.sort.desc ? ' desc' : ''}` : ''}"${w ? ` style="width:${w}px"` : ''} title="Sort by ${esc(c.label)}">${esc(c.label)}<span class="col-resize" data-col="${c.key}" title="Drag to change the width · double-click for the usual width"></span></th>`;
  }).join('')}</tr>`;
  // own: the item is in the file the row is listed under (or chosen in the Model file filter)
  const own = (it, file) => (file != null && (it.model || NO_FILE) === file ? ' this-file' : '');
  const itemCell = (it, file) => `<td class="item-cell${own(it, file)}" title="${esc(`${it.label}\n${it.category}\n${it.model}`)}"><div>${esc(itemShort(it))}${it.elementId ? ` <span class="eid">${esc(it.elementId)}</span>` : ''}</div><small>${esc(it.model)}</small></td>`;
  const CELLS = {
    now: (r) => {
      const n = nowOf(r);
      const c = state.compare.results.get(r.id);
      return `<td title="${esc(c?.note || NOW_TIP[n])}"><span class="now"><span class="dot n-${n}"></span>${NOW_LABEL[n]}</span></td>`;
    },
    status: (r) => `<td title="${esc(customStatus(r) ? `${r.status} · ${customStatus(r)}` : r.status)}"><span class="status"><span class="dot s-${r.status}"></span>${r.status}</span>${customStatus(r) ? ` <span class="custom-status">${esc(customStatus(r))}</span>` : ''}</td>`,
    name: (r) => `<td title="${esc(r.name)}">${esc(r.name)}${r.comments ? ' <span title="Has comments">💬</span>' : ''}</td>`,
    test: (r) => {
      const folder = testFolderLabel(r);
      return `<td title="${esc(r.folder ? `${r.folder} / ${r.test}` : r.test)}">${folder ? `<span class="muted">${esc(folder)} / </span>` : ''}${esc(r.test)}</td>`;
    },
    group: (r) => `<td title="${esc(r.group)}">${esc(r.group)}</td>`,
    level: (r) => `<td title="${esc(r.level)}">${esc(r.level)}</td>`,
    priority: (r) => `<td>${r.priority ? `<span class="priority p-${esc(r.priority)}">${esc(r.priority)}</span>` : ''}</td>`,
    distance: (r) => `<td class="num">${mm(r.distance)}</td>`,
    item1: (r, f) => itemCell(r.item1, f),
    item2: (r, f) => itemCell(r.item2, f),
    file1: (r, f) => `<td class="${own(r.item1, f)}" title="${esc(r.item1.model)}">${esc(r.item1.model)}</td>`,
    file2: (r, f) => `<td class="${own(r.item2, f)}" title="${esc(r.item2.model)}">${esc(r.item2.model)}</td>`,
    id1: (r, f) => `<td class="num${own(r.item1, f)}">${esc(r.item1.elementId)}</td>`,
    id2: (r, f) => `<td class="num${own(r.item2, f)}">${esc(r.item2.elementId)}</td>`,
    assignedTo: (r) => `<td title="${esc(r.assignedTo)}">${esc(r.assignedTo)}</td>`,
    found: (r) => `<td>${date(r.found)}</td>`,
    approvedBy: (r) => `<td title="${esc(r.approvedBy)}">${esc(r.approvedBy)}</td>`,
  };
  let pos = 0;
  $('resultsBody').innerHTML = visible.map((v) => {
    if (v.kind === 'group') {
      const closed = isFolded(v.name);
      const tip = v.count > 1 ? `Click to see all ${v.count} clashes of this heading together in the 3D view. The arrow folds the heading.` : 'The arrow folds the heading.';
      return `<tr class="group" data-group="${esc(v.name)}" title="${tip}"><td colspan="${cols.length}"><span class="caret" title="${closed ? 'Unfold' : 'Fold'}">${closed ? '▸' : '▾'}</span>${esc(v.name)}${v.priority ? ` <span class="priority p-${esc(v.priority)}">${esc(v.priority)}</span>` : ''}${v.status ? ` <span class="custom-status">${esc(v.status)}</span>` : ''} <span class="muted">(${v.count}${v.open && v.open !== v.count ? `, ${v.open} open` : ''})</span></td></tr>`;
    }
    const r = v.r;
    return `<tr class="row${r.id === state.selectedId ? ' selected' : ''}${state.pickedSet.has(r.id) ? ' picked' : ''}" data-id="${r.id}" data-pos="${pos++}">${cols.map((c) => CELLS[c.key](r, v.file)).join('')}</tr>`;
  }).join('');
  $('noResults').hidden = rows.length > 0;
  const hidden = state.results.length - rows.length;
  const n = state.shownAll.length;
  $('resultsFoot').innerHTML = `<span>${rows.length} of ${state.results.length} clashes shown${hidden ? ` (${hidden} hidden by filters)` : ''}</span>`
    + (n > 1 ? `<button class="link-btn" id="btnShowAll" title="See where all ${n} clashes are, together in the 3D view (Ctrl+A)">Show all ${n} in 3D</button>` : '');
  $('btnClearFilters').hidden = !filtersActive();
  renderFoldButton();
}

/** "Fold all" while any heading is open, "Unfold all" once they are all folded. */
function renderFoldButton() {
  const names = [...state.groupIds.keys()];
  const b = $('btnFoldAll');
  b.hidden = !names.length;
  const fold = names.some((n) => !isFolded(n));
  b.textContent = fold ? '▸ Fold all' : '▾ Unfold all';
  b.title = fold ? 'Fold every heading, to see just the headings' : 'Unfold every heading';
  b.dataset.fold = fold ? '1' : '';
  $('groupsFirstLabel').hidden = groupKey() !== 'group';
}

const colWidth = (c) => state.colWidths[c.key] || c.width;

// Columns without a width (the items, until dragged) share what is left, but never less than 170px
// each: past that the list scrolls sideways. When every column has a width, the table is exactly as
// wide as they add up to, so dragging one edge moves only that edge.
function sizeTable(cols) {
  const t = $('resultsTable');
  const sum = cols.reduce((a, c) => a + (colWidth(c) || 170), 0);
  const fixed = cols.every((c) => colWidth(c));
  t.style.width = fixed ? `${sum}px` : '';
  t.style.minWidth = fixed ? '' : `${sum}px`;
}

// drag the right edge of a column heading to change its width; double-click it for the usual width
function bindColumnResize() {
  const head = $('resultsHead');
  head.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('.col-resize');
    if (!grip || e.button !== 0) return;
    e.preventDefault();
    const th = grip.parentElement;
    const key = grip.dataset.col;
    const cols = shownColumns();
    const startX = e.clientX;
    const startW = th.getBoundingClientRect().width;
    grip.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing-col');
    let w = startW;
    const moveTo = (ev) => {
      w = Math.round(Math.max(40, Math.min(1200, startW + ev.clientX - startX)));
      th.style.width = `${w}px`;
      state.colWidths[key] = w;
      sizeTable(cols);
    };
    const done = () => {
      grip.removeEventListener('pointermove', moveTo);
      document.body.classList.remove('resizing-col');
      store.set('colWidths', state.colWidths);
    };
    grip.addEventListener('pointermove', moveTo);
    grip.addEventListener('pointerup', done, { once: true });
    grip.addEventListener('pointercancel', done, { once: true });
  });
  head.addEventListener('dblclick', (e) => {
    const grip = e.target.closest('.col-resize');
    if (!grip) return;
    delete state.colWidths[grip.dataset.col];
    store.set('colWidths', state.colWidths);
    renderTable();
  });
}

function resetColumnWidths() {
  state.colWidths = {};
  store.set('colWidths', state.colWidths);
  renderTable();
}

function renderColumnMenu() {
  // the clash name is always shown, and so is the test when all tests are listed together
  const fixed = (k) => k === 'name' || (k === 'test' && multiTest());
  $('columnList').innerHTML = COLUMNS.filter((c) => !c.compare).map((c) => `<label class="menu-check"${fixed(c.key) && c.key === 'test' ? ' title="Always shown for All tests"' : ''}><input type="checkbox" data-col="${c.key}"${state.columns.has(c.key) || fixed(c.key) ? ' checked' : ''}${fixed(c.key) ? ' disabled' : ''}> ${esc(c.label)}</label>`).join('');
}

function clearFilters() {
  state.filters = { assigned: '', file: '', level: '', priority: '' };
  state.search = '';
  $('resultFilter').value = '';
  state.statusOn = new Set(STATUSES);
  state.compare.nowOn = new Set(NOW);
  renderChips();
  renderFilters();
  renderTable();
}

function clearSelection() {
  resetPick();
  state.selectedId = null;
  state.selectedPos = null;
  state.current = null;
  $('tabBody').innerHTML = '<p class="muted pad">Select a clash.</p>';
  navLoader?.stop();
  viewer?.clear();
  viewer?.render();
  syncAfter();
}

// ---------- the 3D view of one clash ----------

function initViewer() {
  // one Detail setting for every 3D view
  for (const s of document.querySelectorAll('select.detail-level')) bindDetailSelect(s);
  viewer = new Viewer3D($('canvas3d'));
  viewer.useUndo(clashUndo);
  makeClashSection();
  clashMeasure = new MeasureTool({
    viewer: () => viewer, host: $('viewer'), button: $('btnClashMeasure'), unit: units, toast,
    below: () => document.querySelector('#viewers > .viewer-tools'),
    onStart: () => clashSection.stopPicking(),
  });
  navLoader = new ViewLoader(viewer, 'clash', () => {
    const sec = clashSection.sceneExtra();
    if (isMulti()) return { clashes: state.picked, ...sec };
    const d = state.current;
    if (!d) return {};
    return { clash: d.summary.id, ...sec };
  });
  navLoader.onScene = (scene, full) => {
    const n = isMulti() ? `${state.picked.length} clashes together · ` : '';
    showSceneStatus($('viewerStatus'), scene.info, n);
    if (full && !state.pivotSet && !state.current?.viewpoint && scene.info.focus > 0) { viewer.setPivotDistance(scene.info.focus); state.pivotSet = true; }
  };
  navLoader.onBusy = (b) => showBusy($('viewerBusy'), navLoader.viewer, b);
  navLoader.onError = (e) => { $('viewerMsg').textContent = e.message; $('viewerMsg').hidden = false; };
  applyViewOptions();
  const compareHooks = {
    shown: () => hasAfter() && state.compareView === 'both',
    has: hasAfter,
    ready: afterReady,
    state: compareState,
    afterName: () => state.compare.status?.name || '',
    afterFile: () => state.compare.status?.file || '',
    beforeName: () => state.doc?.name || '',
    conflict: () => pollCompare(),
  };
  views = new ViewsScreen({
    toast, compare: compareHooks, doc: () => state.doc,
    toReview: () => commentOnViewpoint().catch((e) => toast(e.message, 5000)),
    copyAllToReview: (list, name) => {
      review.importViews(list, name).then(() => setScreen('review')).catch((e) => toast(e.message, 5000));
    },
  });
  review = new ReviewScreen({ toast, toggleFull, compare: compareHooks, onCount: (n) => { $('reviewCount').textContent = n ? String(n) : ''; } });
  updateModeButtons();
  viewer.on('render', renderLabels);
  bindMarkerPicking(viewer, $('canvas3d'), $('markerTip'));
  clashSection.attach(viewer);
  window.__viewer = viewer;   // for the built-in self-test and browser checks
  window.__views = views;
  window.__review = review;
}

// ---------- files appended to the open one ----------

let appendPanel = null;
let clashMeasure = null;

/** A file appended to the open one became ready, was taken away, or changed: the views that draw it load again. */
function appendedChanged() {
  if (!viewer) return;
  if (navLoader.active) navLoader.load({ quick: false });
  views.appendedChanged();
  review.appendedChanged();
}

// ---------- undo ----------

/** The steps to undo of the Clashes screen (moves of the view and section changes); Viewpoints and Review keep their own. */
const clashUndo = new UndoStack();

/** Undo the last step of the screen shown (redo: do the last undone step again). */
function undoStep(redo) {
  if (state.screen === 'review') { if (redo) review.redo(); else review.undo(); return; }
  const stack = state.screen === 'views' ? views.history : clashUndo;
  const s = redo ? stack.redo() : stack.undo();
  if (!s) toast(redo ? 'Nothing to redo' : 'Nothing to undo');
  else if (!s.view) toast(`${redo ? 'Done again' : 'Undone'}: ${s.label}`, 1500);
}

// ---------- full screen and comments ----------

/** Full screen: the 3D view alone, the window covering the screen (F11 or the ⛶ buttons; Esc leaves). */
function toggleFull(on = !document.body.classList.contains('full-view')) {
  document.body.classList.toggle('full-view', on);
  if (on && !document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
  if (!on && document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
}

/** The camera of a view, as a review viewpoint keeps it. */
function reviewCamera(v) {
  const c = v.cameraRequest();
  return {
    position: c.position, direction: c.direction, up: c.up, orthographic: c.orthographic,
    fov: c.fov, height: c.height, aspect: c.aspect, focal: v.lookAt().distance,
  };
}

/** Comment on the clash (or clashes) shown: open the same view in Review, cut to its section box. */
async function commentOnClash() {
  if (!viewer || !state.doc) return;
  const d = state.current;
  let section = clashSection.capture();
  let name, source;
  if (isMulti()) {
    name = `${state.picked.length} clashes`;
    source = `${state.picked.length} clashes shown together`;
  } else if (d) {
    const s = d.summary;
    name = `${s.name} · ${s.test}`;
    source = `${s.name} of ${s.test}${s.group ? `, group ${s.group}` : ''}`;
    // the clash view shows only what is around the items: cut the whole model to a box around them
    if (!section && state.viewMode !== 'navis') {
      const b = sectionBox(d, 2);
      section = { mode: 'box', boxMin: b.min, boxMax: b.max };
    }
  } else {
    toast('Choose a clash first.');
    return;
  }
  await review.showDraft({ name, source, camera: reviewCamera(viewer), section });
  setScreen('review');
  toast('Look around if you like, then save the view, draw a markup or write a comment to keep it.', 5000);
}

/** Comment on a viewpoint of the NWD: copy it, with its section and markups, into Review. */
async function commentOnViewpoint() {
  const v = views.current;
  if (!v) { toast('Choose a viewpoint first.'); return; }
  const moved = views.moved;
  await review.showDraft({
    name: v.name,
    // a loaded XML file's viewpoint keeps its folders in that file, not the file's name
    folder: (v.xml ? v.folders.slice(1) : v.folders || []).join(' / '),
    source: v.xml ? `the viewpoint "${v.name}" of ${v.xml.name}` : `the viewpoint "${v.name}" of the NWD`,
    camera: moved ? reviewCamera(views.viewer) : { ...v.camera },
    section: views.section.capture(),
    // the markups only fit the saved camera
    redlines: moved ? [] : v.redlines.map((r) => ({ kind: r.kind, points: r.points.slice(), text: r.text, color: r.color, thickness: r.thickness })),
    // a loaded XML file's comments come along, to reply to them (an NWD's own have no status that is known)
    comments: v.xml ? v.comments.map((c) => ({ author: c.author, body: c.body, status: c.status || 'new', time: c.time })) : [],
  });
  setScreen('review');
  toast('Look around if you like, then save the view, draw a markup or write a comment to keep it.', 5000);
}

/** A box around one clash: its two items and its point, this far (metres) around them. */
function sectionBox(d, metres) {
  const m = metres * units();
  const min = [0, 1, 2].map((k) => Math.min(d.boxMin[k], d.point[k]) - m);
  const max = [0, 1, 2].map((k) => Math.max(d.boxMax[k], d.point[k]) + m);
  return { min, max };
}

function applyViewOptions() {
  const navis = state.viewMode === 'navis';
  const ghost = state.ghost[isMulti() ? 'many' : 'one'];
  $('ghostContext').checked = ghost;
  const opts = { ghost, highlight: $('highlightItems').checked, colours: navis };
  viewer.setOptions(opts);
  afterViewer?.setOptions(opts);
  $('legend').hidden = !$('highlightItems').checked;
}

function updateModeButtons() {
  const navis = state.viewMode === 'navis';
  $('btnClashView').setAttribute('aria-pressed', String(!navis));
  $('btnSavedView').setAttribute('aria-pressed', String(navis));
  const multi = isMulti();
  $('aroundTool').hidden = navis || multi;
  $('btnFit').textContent = multi ? 'Fit all' : 'Fit items';
  $('btnFit').title = multi ? 'Zoom to all the clashes shown (F)' : 'Zoom to the two items (F)';
  $('legendDots').hidden = !multi;
  $('viewerStatus').textContent = '';
}

function setViewMode(mode) {
  if (state.viewMode !== mode) {
    state.viewMode = mode;
    store.set('viewMode', mode);
    updateModeButtons();
    applyViewOptions();
  }
  // pressing the button again also goes back to its starting camera
  if (isMulti()) showMulti();
  else if (state.current) (mode === 'navis' ? showNavisworksView : showClashScene)();
}

async function selectResult(id, scroll = true, pos = null) {
  resetPick();
  state.selectedId = id;
  state.selectedPos = pos;
  let scrolled = false;
  for (const tr of document.querySelectorAll('#resultsBody tr.row')) {
    const on = Number(tr.dataset.id) === id;
    tr.classList.toggle('selected', on);
    if (on && scroll && !scrolled && (pos == null || Number(tr.dataset.pos) === pos)) { revealRow(tr); scrolled = true; }
  }
  const token = ++selectResult.token;
  $('viewerMsg').hidden = true;
  try {
    let detail = state.details.get(id);
    if (!detail) {
      detail = await api.getJson(`/api/results/${id}`);
      state.details.set(id, detail);
    }
    if (token !== selectResult.token) return;
    state.current = detail;
    sectionFollowsClash();
    renderDetails(detail);
    if (!onClashScreen()) return;
    if (state.viewMode === 'navis') await showNavisworksView();
    else await showClashScene();
  } catch (e) {
    if (token === selectResult.token) { $('viewerMsg').textContent = e.message; $('viewerMsg').hidden = false; }
  }
}
selectResult.token = 0;

function noGeometry() {
  viewer.clear();
  viewer.render();
  $('viewerMsg').textContent = 'This file has no geometry to show.';
  $('viewerMsg').hidden = false;
}

/** Clash view: the two items and the model around them, from the clash's own scene. */
async function showClashScene() {
  const d = state.current;
  navLoader.stop();
  $('viewerStatus').textContent = '';
  $('viewerMsg').hidden = true;
  if (!state.doc.hasGeometry) { noGeometry(); return; }
  const token = ++showClashScene.token;
  showBusy($('viewerBusy'), viewer, true);
  try {
    // as much of what is around as the Detail setting loads in the other views
    const level = detailLevel();
    const more = level === 'all' ? '&all=1' : `&budget=${DETAIL[level]}`;
    // with a section box, the box says how much of the model to show: it is loaded as the view moves (below)
    const box = clashSection.box;
    const buf = await api.getBuffer(`/api/results/${d.summary.id}/scene?margin=${box ? 0 : $('contextMargin').value}${more}`);
    if (token !== showClashScene.token || state.current !== d || state.viewMode !== 'clash') return;
    const scene = parseScene(buf);
    viewer.clear();
    newSubject(`clash:${d.summary.id}`);
    viewer.setScene(scene);
    state.markerRadius = markerSize();
    viewer.marker(d.point, state.markerRadius);
    viewer.setCamera(clashCameras(viewer, d).focus);
    clashSection.applyTo(viewer);
    clashSection.updateGizmo();
    state.sceneOf = d;
    takePendingCamera();
    syncAfter();
    if (box) { state.pivotSet = true; navLoader.start(); }
    if (!scene.batches.some((b) => b.role !== 0)) { $('viewerMsg').textContent = 'The geometry of these two items could not be found in the file.'; $('viewerMsg').hidden = false; }
    // the nearest objects fill the close-up first: say so when some around the clash did not fit
    if (!box && scene.info.shown < scene.info.inView) showSceneStatus($('viewerStatus'), { ...scene.info, near: true });
  } catch (e) {
    if (token === showClashScene.token) { $('viewerMsg').textContent = e.message; $('viewerMsg').hidden = false; }
  } finally {
    if (token === showClashScene.token) showBusy($('viewerBusy'), viewer, false);
  }
}
showClashScene.token = 0;

/** A camera from a progress file, waiting for its clash (or clashes) to show. */
function takePendingCamera() {
  const p = state.pendingCamera;
  if (!p) return;
  const subject = isMulti() ? `multi:${state.picked.join(',')}` : `clash:${state.current?.summary.id}`;
  if (p.subject !== subject) return;
  state.pendingCamera = null;
  viewer.restoreCamera(p.camera);
}

/** The clash view shows something else now: views kept for going back belonged to the last one. */
function newSubject(key) {
  if (viewer.historySubject === key) return;
  viewer.historySubject = key;
  viewer.resetHistory();
}

function markerSize() {
  const box = viewer.itemsBox();
  const u = units();
  const s = box.isEmpty() ? u : box.getSize(box.min.clone()).length();
  return Math.min(0.08 * u, Math.max(0.02 * u, s * 0.01));
}

/** Navisworks view: the saved camera, the whole model in its own colours, and an optional section box. */
async function showNavisworksView() {
  const d = state.current;
  ++showClashScene.token;
  $('viewerMsg').hidden = true;
  if (!state.doc.hasGeometry) { noGeometry(); return; }
  navLoader.stop();
  viewer.clear();
  newSubject(`clash:${d.summary.id}`);
  const cams = clashCameras(viewer, d);
  const cam = cams.saved || { ...cams.focus, fov: Math.PI / 3 };
  viewer.setCamera(cam);
  const box = clashSection.box;
  clashSection.applyTo(viewer);
  clashSection.updateGizmo();
  const u = units();
  const size = cam.orthographic ? cam.height * 0.006 : 0.05 * u;
  state.markerRadius = Math.min(0.3 * u, Math.max(0.03 * u, size));
  viewer.marker(d.point, state.markerRadius);
  state.pivotSet = !!box;
  if (box) withoutReload(() => viewer.fitModelBox(boxExtent(box)));
  if (!cams.saved) toast('This clash has no saved Navisworks viewpoint; showing it from the side.');
  withoutReload(takePendingCamera);
  syncAfter();
  await navLoader.start();
}

/** Move the camera without the move starting a reload (the caller loads afterwards). */
function withoutReload(fn) {
  const active = navLoader.active;
  navLoader.active = false;
  try { fn(); } finally { navLoader.active = active; }
}

function fitItems() {
  if (isMulti()) {
    withoutReload(() => viewer.setCamera(viewer.overviewCamera(pickedRows().map((r) => r.point))));
    followBefore();
    navLoader.load({ quick: false });
    return;
  }
  if (!state.current) return;
  const box = viewer.itemsBox();
  if (box.isEmpty()) {
    const p = viewer.local(state.current.point);
    box.setFromCenterAndSize(p, p.clone().set(2, 2, 2));
  }
  viewer.fitBox(box);
}

// ---------- several clashes shown together ----------

const STATUS_COLORS = { New: '#d32f2f', Active: '#ef6c00', Reviewed: '#1976d2', Approved: '#2e7d32', Resolved: '#7b8a99' };
const NOW_COLORS = { Resolved: '#2e7d32', Clashing: '#d32f2f', UnderTolerance: '#f9a825', Deleted: '#7b8a99', NotChecked: '#ffffff', Pending: '#c9d2dc' };
// a clash's dot: coloured by its status, or in Compare by what became of it
const markerColor = (r) => (hasAfter() ? NOW_COLORS[nowOf(r)] : STATUS_COLORS[r.status]) || '#ffd600';
const MAX_LABELS = 60;   // more clashes than this: only the one picked out is named in the 3D view
const isMulti = () => state.picked.length > 1;
const pickedRows = () => state.picked.map((id) => state.byId.get(id)).filter(Boolean);

/** Clash ids in the order the list shows them. */
function listOrder(ids) {
  const at = new Map();
  state.visible.forEach((v, i) => { if (v.kind === 'result' && !at.has(v.r.id)) at.set(v.r.id, i); });
  return [...ids].sort((a, b) => (at.get(a) ?? 1e9) - (at.get(b) ?? 1e9));
}

function resetPick() {
  if (!state.picked.length) return;
  state.picked = [];
  state.pickedSet = new Set();
  state.pickLabel = '';
  for (const tr of document.querySelectorAll('#resultsBody tr.picked')) tr.classList.remove('picked');
  $('details').classList.remove('multi');
  hideTip();
  renderLabels();
  updateModeButtons();
  applyViewOptions();
}

/** Show these clashes together in the 3D view, with one of them picked out. */
function pickClashes(ids, { focus = null, label = '' } = {}) {
  ids = [...new Set(ids)].filter((id) => state.byId.has(id));
  if (ids.length < 2) {
    if (ids.length) selectResult(ids[0], true);
    return;
  }
  ++selectResult.token;
  state.picked = ids;
  state.pickedSet = new Set(ids);
  state.pickLabel = label;
  state.selectedId = ids.includes(focus) ? focus : ids[0];
  state.selectedPos = null;
  state.current = null;
  markRows(true);
  $('details').classList.add('multi');
  renderMultiDetails();
  updateModeButtons();
  applyViewOptions();
  sectionFollowsClash();
  if (onClashScreen()) return showMulti();
}

function pickAllShown() {
  if (state.shownAll.length < 2) return;
  state.anchorPos = null;
  const filtered = filtersActive() || state.search.trim();
  pickClashes(state.shownAll, { focus: state.selectedId, label: filtered ? 'all clashes the list shows' : 'all clashes in the list' });
}

function openAlone(id) {
  if (id == null) return;
  const rows = state.visible.filter((v) => v.kind === 'result');
  const pos = rows.findIndex((v) => v.r.id === id);
  state.anchorPos = pos >= 0 ? pos : null;
  selectResult(id, true, pos >= 0 ? pos : null);
}

/** Scroll the list up or down to a row, but not sideways (a list wider than its pane stays where it was). */
function revealRow(tr) {
  const wrap = $('tableWrap');
  const left = wrap.scrollLeft;
  tr.scrollIntoView({ block: 'nearest' });
  wrap.scrollLeft = left;
}

function markRows(scroll) {
  let scrolled = false;
  for (const tr of document.querySelectorAll('#resultsBody tr.row')) {
    const id = Number(tr.dataset.id);
    const on = id === state.selectedId;
    tr.classList.toggle('selected', on);
    tr.classList.toggle('picked', state.pickedSet.has(id));
    if (on && scroll && !scrolled) { revealRow(tr); scrolled = true; }
  }
}

/** Pick out one of the clashes shown together: ringed in the 3D view, marked in both lists. */
function focusPicked(id, scroll = true) {
  if (!state.pickedSet.has(id)) return;
  state.selectedId = id;
  markRows(scroll);
  for (const li of document.querySelectorAll('#multiList li')) {
    const on = Number(li.dataset.id) === id;
    li.classList.toggle('focus', on);
    if (on && scroll) li.scrollIntoView({ block: 'nearest' });
  }
  viewer.setMarkerFocus(state.picked.indexOf(id));
  afterViewer?.setMarkerFocus(state.picked.indexOf(id));
  // and turn around it from now on
  const r = state.byId.get(id);
  if (r && onClashScreen()) viewer.setPivot(r.point);
  if (comparing()) renderDetailsNow();
}

/** A box around all the clashes shown, this far (metres) around their points. */
function multiBox(metres) {
  const m = metres * units();
  const pts = pickedRows().map((r) => r.point);
  return {
    min: [0, 1, 2].map((k) => pts.reduce((a, p) => Math.min(a, p[k]), Infinity) - m),
    max: [0, 1, 2].map((k) => pts.reduce((a, p) => Math.max(a, p[k]), -Infinity) + m),
  };
}

/** The 3D view of several clashes: the model in view, all their items, and a dot at each clash point. */
async function showMulti() {
  ++showClashScene.token;
  $('viewerMsg').hidden = true;
  if (!state.doc.hasGeometry) { noGeometry(); return; }
  navLoader.stop();
  viewer.clear();
  newSubject(`multi:${state.picked.join(',')}`);
  const rows = pickedRows();
  viewer.setCamera(viewer.overviewCamera(rows.map((r) => r.point)));
  clashSection.applyTo(viewer);
  clashSection.updateGizmo();
  viewer.setMarkers(rows.map((r) => ({ point: r.point, color: markerColor(r) })), state.picked.indexOf(state.selectedId));
  state.pivotSet = true;   // orbit around the middle of the clashes
  withoutReload(takePendingCamera);
  syncAfter();
  await navLoader.start();
}

function renderMultiDetails() {
  const rows = pickedRows();
  const counts = STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length]).filter(([, n]) => n);
  const nows = hasAfter() ? NOW.map((k) => [k, rows.filter((r) => nowOf(r) === k).length]).filter(([, n]) => n) : [];
  $('tabBody').innerHTML = `<div class="multi-head">
      <div class="multi-title"><b>${rows.length} clashes shown together</b>${state.pickLabel ? ` <span class="muted">· ${esc(state.pickLabel)}</span>` : ''}
        <button class="btn small-btn" id="btnBackToOne" title="Show only the clash picked out (Esc)">Back to one clash</button></div>
      <div class="multi-counts">${counts.map(([s, n]) => `<span class="status"><span class="dot s-${s}"></span>${s} ${n}</span>`).join('')}</div>
      ${nows.length ? `<div class="multi-counts">Now: ${nows.map(([k, n]) => `<span class="now"><span class="dot n-${k}"></span>${NOW_LABEL[k]} ${n}</span>`).join('')}</div>` : ''}
      <div class="muted small">Each dot in the 3D view is a clash point, coloured by ${hasAfter() ? 'what became of it in the newer file' : 'its status'}. Click a dot or a clash below to pick it out (↑ / ↓ step through them); the view then turns around the dot clicked. Double-click, or press Enter, to open it on its own.</div>
    </div>
    <ol class="multi-list${hasAfter() ? ' with-now' : ''}" id="multiList">${rows.map((r) => `<li data-id="${r.id}"${r.id === state.selectedId ? ' class="focus"' : ''}>
      <span class="dot s-${r.status}" title="${r.status}"></span><b>${esc(r.name)}</b><span class="num">${mm(r.distance)}</span>${hasAfter() ? `<span class="now" title="${esc(state.compare.results.get(r.id)?.note || '')}"><span class="dot n-${nowOf(r)}"></span>${NOW_LABEL[nowOf(r)]}</span>` : ''}
      <span class="ml-items" title="${esc(`${r.item1.label}\n${r.item2.label}`)}">${esc(itemShort(r.item1))} ↔ ${esc(itemShort(r.item2))}</span>
      <span class="ml-where muted">${esc([r.group, multiTest() ? testLabel(r) : ''].filter(Boolean).join(' · '))}</span></li>`).join('')}</ol>`;
}

/** Name the clash points in the 3D view: all of them when there are few, else the one picked out. */
function renderLabels() {
  const el = $('markerLabels');
  const list = viewer?.markerList || [];
  const fi = state.picked.indexOf(state.selectedId);
  const show = !isMulti() || !onClashScreen() || !list.length ? []
    : list.length <= MAX_LABELS ? list.map((_, i) => i) : fi >= 0 ? [fi] : [];
  const key = show.join(',');
  if (el.dataset.key !== key) {
    const rows = pickedRows();
    el.innerHTML = show.map((i) => `<span class="mlabel" data-i="${i}">${esc(rows[i]?.name ?? '')}</span>`).join('');
    el.dataset.key = key;
  }
  // place the picked-out clash's name first, then the others where they do not cover one already placed
  const labels = [...el.children].sort((a, b) => (Number(b.dataset.i) === fi) - (Number(a.dataset.i) === fi));
  const placed = [];
  for (const s of labels) {
    const i = Number(s.dataset.i);
    const p = list[i] && viewer.toScreen(list[i].point);
    s.classList.toggle('focus', i === fi);
    if (p) {
      const w = Number(s.dataset.w) || (s.dataset.w = s.offsetWidth || 50);
      const r = { x: Math.round(p.x + 10), y: Math.round(p.y - 9), w: Number(w), h: 16 };
      const clear = !placed.some((q) => r.x < q.x + q.w + 2 && q.x < r.x + r.w + 2 && r.y < q.y + q.h && q.y < r.y + r.h);
      s.hidden = !clear;
      if (clear) {
        placed.push(r);
        s.style.transform = `translate(${r.x}px, ${r.y}px)`;
      }
    } else s.hidden = true;
  }
}

function hideTip() { $('markerTip').hidden = true; $('markerTipAfter').hidden = true; }

/**
 * Clicking a dot picks that clash out (and the view then turns around it: see Viewer3D.click);
 * double-clicking opens it on its own; hovering names it. (Both views of Compare.)
 */
function bindMarkerPicking(v, canvas, tip) {
  let frame = 0;
  const at = (e) => {
    const r = canvas.getBoundingClientRect();
    return v.pickMarker(e.clientX - r.left, e.clientY - r.top);
  };
  v.on('markerclick', (i) => { if (isMulti()) focusPicked(state.picked[i]); });
  canvas.addEventListener('pointerdown', hideTip);
  canvas.addEventListener('dblclick', (e) => {
    if (!isMulti()) return;
    const i = at(e);
    if (i >= 0) openAlone(state.picked[i]);
  });
  canvas.addEventListener('pointerleave', hideTip);
  canvas.addEventListener('pointermove', (e) => {
    if (e.buttons || !isMulti()) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const i = at(e);
      const r = i >= 0 ? state.byId.get(state.picked[i]) : null;
      canvas.style.cursor = r ? 'pointer' : '';
      if (!r) { tip.hidden = true; return; }
      const n = hasAfter() ? nowOf(r) : null;
      tip.innerHTML = `<b>${esc(r.name)}</b> <span class="status"><span class="dot s-${r.status}"></span>${r.status}</span> ${mm(r.distance)}
        ${n ? `<div><span class="now"><span class="dot n-${n}"></span>Now: ${NOW_LABEL[n]}</span></div>` : ''}
        <div>${esc(itemShort(r.item1))} ↔ ${esc(itemShort(r.item2))}</div>
        <div class="muted">${esc([r.group, testLabel(r)].filter(Boolean).join(' · '))}</div>`;
      const box = canvas.getBoundingClientRect();
      tip.style.left = `${Math.min(e.clientX - box.left + 14, box.width - 260)}px`;
      tip.style.top = `${e.clientY - box.top + 14}px`;
      tip.hidden = false;
    });
  });
}

// ---------- details of one clash ----------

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
    const brief = (it, cls) => `<div class="brief ${cls}"><b>${esc(itemText(it))}</b>
      <div>${esc(it.category)}${it.level ? ` · ${esc(it.level)}` : ''}</div>
      ${it.elementId ? `<div>Element ID ${esc(it.elementId)} <button class="copy" data-copy="${esc(it.elementId)}" data-what="Element ID">Copy</button></div>` : ''}
      <div title="${esc(it.model)}">${esc(it.model)}</div></div>`;
    html += `<dl class="kv">
      <dt>Clash</dt><dd><b>${esc(s.name)}</b>${s.group ? ` <span class="muted">in group ${esc(s.group)}</span>` : ''}</dd>
      <dt>Status</dt><dd><span class="status"><span class="dot s-${s.status}"></span>${s.status}</span>${s.customStatus ? ` <span class="custom-status">${esc(s.customStatus)}</span>` : ''}</dd>
      ${kv('Group status', s.groupStatus)}
      ${kv('Description', s.description)}
      ${s.priority ? `<dt>Priority</dt><dd><span class="priority p-${esc(s.priority)}">${esc(s.priority)}</span>${s.group ? ' <span class="muted">(set on the group)</span>' : ''}</dd>` : ''}
      ${kv('Distance', mm(s.distance, 1))}
      ${kv('Level', s.level)}
      ${kv('Found', date(s.found))}
      ${kv('Assigned to', s.assignedTo)}
      ${kv('Approved by', s.approvedBy ? `${s.approvedBy} ${date(d.approved)}` : '')}
      ${kv('Resolved', date(d.resolved))}
      ${kv('Clash point', d.point.map((v) => (v / units()).toFixed(3)).join(', ') + ' m')}
      ${kv('Test', s.folder ? `${s.folder} / ${d.test.name}` : d.test.name)}
    </dl>
    <div class="items-brief">${brief(s.item1, 'i1')}${brief(s.item2, 'i2')}</div>`;
    if (hasAfter()) html = nowHtml(s.id) + html;
    if (d.comments.length) {
      html += `<div class="section-title">Comments</div><ul class="comments">${d.comments.map((c) =>
        `<li><b>${esc(c.author)}</b> <span class="muted small">${date(c.time)}</span><br>${esc(c.body)}</li>`).join('')}</ul>`;
    }
  } else {
    const it = state.tab === 'item1' ? d.item1 : d.item2;
    const m = it.summary;
    if (hasAfter()) html += afterItemHtml(s.id, state.tab);
    html += `${hasAfter() ? '<div class="section-title">In the clash report</div>' : ''}<dl class="kv">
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

/** Compare: what became of a clash in the newer file. */
function nowHtml(id) {
  const st = compareState();
  const c = state.compare.results.get(id);
  if (!c) {
    const why = st === 'error' ? 'The newer file could not be used: see the bar above.'
      : st === 'ready' ? 'This clash could not be checked.' : 'Checking the clashes in the newer file…';
    return `<div class="now-box"><span class="now"><span class="dot n-Pending"></span>Now: ${st === 'ready' ? 'Not checked' : 'not known yet'}</span><p class="muted">${why}</p></div>`;
  }
  const changes = [c.change1 ? `Item 1 ${c.change1}` : 'Item 1 unchanged', c.change2 ? `Item 2 ${c.change2}` : 'Item 2 unchanged'];
  const deleted = c.status === 'Deleted' || c.status === 'NotChecked' && /could not be found/.test(c.note);
  return `<div class="now-box ${c.status}" title="${esc(NOW_TIP[c.status])}"><span class="now"><span class="dot n-${c.status}"></span>Now: ${NOW_LABEL[c.status]}</span>
    <p>${esc(c.note)}</p>
    ${deleted ? '' : `<p class="small muted">${changes.join(' · ')}${c.approximate ? ' · part of an item is drawn as its box, so the check is rough' : ''}</p>`}
    <p class="small muted">Checked by this program against the newer file, not by a Navisworks test run.</p></div>`;
}

/** Compare: one clash item as found in the newer file, with its properties there. */
function afterItemHtml(id, tab) {
  const cd = state.compare.details.get(id);
  if (!afterReady()) return '';
  if (!cd) { loadCompareDetail(id); return '<div class="after-item muted">Looking for it in the newer file…</div>'; }
  const it = cd[tab];
  if (!it) return '';
  if (!it.found) return `<div class="section-title">In the newer file</div><div class="after-item">Not found: ${esc(it.why)}.</div>`;
  const m = it.summary;
  return `<div class="section-title">In the newer file</div><dl class="kv">
      ${kv('Name', m.name)}
      ${kv('Type', m.family && m.typeName ? `${m.family}: ${m.typeName}` : m.typeName)}
      ${idRow('Element ID', m.elementId)}
      ${kv('Level', m.level)}
      ${kv('Model', m.model)}
    </dl>
    <details class="cat after-props"><summary>Its properties in the newer file</summary><div>${propsHtml(it.properties, '')}</div></details>`;
}

async function loadCompareDetail(id) {
  if (loadCompareDetail.busy.has(id)) return;
  loadCompareDetail.busy.add(id);
  try {
    const cd = await api.getJson(`/api/compare/results/${id}`);
    state.compare.details.set(id, cd);
    if (cd.result) state.compare.results.set(id, cd.result);
    if (state.selectedId === id) renderDetailsNow();
  } catch { /* the newer file was closed */ } finally {
    loadCompareDetail.busy.delete(id);
  }
}
loadCompareDetail.busy = new Set();

/** Show the details again (when what is known of the newer file has changed). */
function renderDetailsNow() {
  if (isMulti()) { renderMultiDetails(); return; }
  const d = state.details.get(state.selectedId);
  if (d && state.current === d) renderDetails(d);
}

function move(delta) {
  if (isMulti()) {
    const i = state.picked.indexOf(state.selectedId);
    focusPicked(state.picked[Math.min(state.picked.length - 1, Math.max(0, i + delta))]);
    return;
  }
  const rows = state.visible.filter((v) => v.kind === 'result');
  if (!rows.length) return;
  // a clash can be listed twice (under both its files): carry on from the row that was picked
  let i = rows[state.selectedPos]?.r.id === state.selectedId ? state.selectedPos : rows.findIndex((v) => v.r.id === state.selectedId);
  i = i < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, i + delta));
  selectResult(rows[i].r.id, true, i);
}

// ---------- Compare: the clashes in a newer file ----------

/** The newer file's 3D view: made the first time Compare is shown; it follows the clash report's view. */
function ensureAfterViewer() {
  if (afterViewer) return;
  afterViewer = new Viewer3D($('canvasAfter'));
  afterViewer.noFly = true;   // flying moves the clash report's view, and this one follows
  afterViewer.historyBar.hidden = true;   // so does going back to an earlier view
  afterLoader = new ViewLoader(afterViewer, 'after', afterRequest, '/api/compare/scene');
  afterLoader.onScene = (scene) => {
    showSceneStatus($('afterStatus'), scene.info);
    $('afterMsg').hidden = true;
    // the clash items (role 1 and 2) among the objects drawn
    if (!isMulti() && state.current && !scene.objects.role.some((r) => r !== 0) && afterMissing()) {
      $('afterMsg').textContent = afterMissing();
      $('afterMsg').hidden = false;
    }
  };
  afterLoader.onBusy = (b) => showBusy($('afterBusy'), afterLoader.viewer, b);
  afterLoader.onError = (e) => {
    // the newer file was changed or closed a moment ago: catch up with the comparison, which shows it again once ready
    if (e.status === 409 && !/geometry|3D/.test(e.message)) { pollCompare(); return; }
    $('afterMsg').textContent = e.message;
    $('afterMsg').hidden = false;
  };
  linkViews(viewer, afterViewer, comparing);
  bindMarkerPicking(afterViewer, $('canvasAfter'), $('markerTipAfter'));
  clashSection.attach(afterViewer);
  applyViewOptions();
  window.__afterViewer = afterViewer;   // for browser checks
}

/** Why a clash's items are not in the newer file's view, when the check found them missing. */
function afterMissing() {
  const c = state.current && state.compare.results.get(state.current.summary.id);
  if (!c) return '';
  if (c.status === 'Deleted') return 'An item of this clash is no longer in its model.';
  if (c.status === 'NotChecked' && /could not be found|no geometry/.test(c.note)) return c.note;
  return '';
}

/** What the newer file's view loads: the same clash or clashes, box and part of the model as the clash report's. */
function afterRequest() {
  if (!comparing() || !afterReady()) return null;
  const sec = clashSection.sceneExtra();
  if (isMulti()) return { clashes: state.picked, ...sec };
  const d = state.current;
  if (!d) return null;
  // the Navisworks view, or a section box (which says how much of the model to show), as on the left
  if (state.viewMode === 'navis' || clashSection.box) return { clash: d.summary.id, ...sec };
  // clash view: the two items and the model this far around them, as on the left
  const m = Number($('contextMargin').value);
  if (!(m > 0)) return { clash: d.summary.id, ...sec, itemsOnly: true };
  const around = sectionBox(d, m);
  return { clash: d.summary.id, ...sec, aroundMin: around.min, aroundMax: around.max };
}


/** The newer file's view looks where the clash report's does (after the latter moved without telling). */
function followBefore() {
  if (comparing() && afterViewer && sameOrigin(viewer, afterViewer)) afterViewer.copyView(viewer);
}

/** Show in the newer file's view what the clash report's view shows: camera, clash points and box. */
function syncAfter() {
  if (!afterViewer) return;
  afterLoader.stop();
  afterViewer.clear();
  $('afterMsg').hidden = true;
  $('afterStatus').textContent = '';
  if (!comparing() || (!state.current && !isMulti()) || !viewer.hasOrigin) { afterViewer.render(); return; }
  afterViewer.shareOrigin(viewer);
  afterViewer.copyView(viewer);
  clashSection.applyTo(afterViewer);
  if (isMulti()) afterViewer.setMarkers(viewer.markerList.slice(), state.picked.indexOf(state.selectedId));
  else afterViewer.marker(state.current.point, state.markerRadius);
  if (afterReady()) afterLoader.start(); else afterViewer.render();
}

/** The newer models in the top bar (with their progress), the switches and the outcome counts. */
function renderAfterSlot() {
  const st = state.compare.status || { state: 'none' };
  const has = st.state !== 'none';
  $('afterSlot').hidden = !state.doc;
  $('btnAfterAdd').hidden = has;
  $('afterFile').hidden = !has;
  $('afterName').textContent = has ? st.name : '';
  $('afterName').title = st.file || '';
  const note = {
    none: '',
    loading: 'Opening…',
    waiting: 'Waiting for the clash report',
    checking: 'Checking the clashes…',
    ready: st.total ? `${st.total} clash${st.total === 1 ? '' : 'es'} checked` : 'Newer models',
    error: st.error || 'Could not be read',
  }[st.state] || '';
  $('afterNote').textContent = note;
  $('afterNote').title = st.state === 'ready' && st.alignmentItems
    ? `The two files were lined up on ${st.aligned} of the ${st.alignmentItems} clash items found in both.${st.superseded ? ` ${st.superseded} older cop${st.superseded === 1 ? 'y' : 'ies'} of a model in the newer file ${st.superseded === 1 ? 'is' : 'are'} left out.` : ''}`
    : note;
  $('afterNote').classList.toggle('error-text', st.state === 'error');
  // what could not be read in the newer file, one click away (as for the clash report's file)
  const warns = has && st.state !== 'error' ? st.warnings || [] : [];
  if (warns.length) {
    const w = document.createElement('button');
    w.type = 'button';
    w.className = 'slot-warn';
    w.textContent = `⚠ ${warns.length === 1 ? '1 note' : `${warns.length} notes`}`;
    w.title = warns.join('\n');
    w.onclick = () => toast(warns.join(' '), 15000);
    $('afterNote').append(' · ', w);
    if (state.compare.warnedFile !== st.file) { state.compare.warnedFile = st.file; toast(warns.join(' '), 10000); }
  }
  const busy = st.state === 'loading' || st.state === 'checking';
  $('cmpProgress').hidden = !busy;
  if (busy) {
    $('cmpBar').style.width = `${Math.round((st.fraction || 0) * 100)}%`;
    $('cmpProgress').title = st.state === 'checking' && st.total ? `${st.done} of ${st.total} clashes checked` : st.stage || '';
  }
  $('afterCaption').textContent = has ? st.name : 'newer models';
  $('groupNow').hidden = !hasAfter();
  renderCompareSwitches();
  renderNowChips();
  // the Clashes layout follows: the newer models' view appears next to the clash report's, or goes
  if (onClashScreen() && state.doc && setCompareLayout(comparing())) {
    viewer?.resize();
    if (comparing()) syncAfter();
  }
}

/** Counts of each outcome among the clashes listed; clicking one shows or hides those clashes. */
function renderNowChips() {
  const box = $('cmpCounts');
  if (!box) return;
  const st = state.compare.status;
  box.innerHTML = '';
  box.hidden = !hasAfter() || st?.state !== 'ready';
  if (box.hidden) return;
  box.insertAdjacentHTML('beforeend', '<span class="label" title="What became of each clash in the newer models; click to show or hide them">Now:</span>');
  for (const k of NOW) {
    const n = state.results.filter((r) => nowOf(r) === k).length;
    if (!n) continue;
    const b = document.createElement('button');
    b.className = 'chip';
    b.title = NOW_TIP[k];
    b.setAttribute('aria-pressed', String(state.compare.nowOn.has(k)));
    b.innerHTML = `<span class="ndot n-${k}"></span>${NOW_LABEL[k]} <b>${n}</b>`;
    b.onclick = () => {
      if (state.compare.nowOn.has(k)) state.compare.nowOn.delete(k); else state.compare.nowOn.add(k);
      renderNowChips();
      renderTable();
    };
    box.appendChild(b);
  }
  if (st.warning) {
    const w = document.createElement('span');
    w.className = 'warn';
    w.textContent = '⚠ Check the line-up';
    w.title = st.warning;
    box.appendChild(w);
  }
}

/** Follow the newer file while it opens and its clashes are checked. */
async function pollCompare() {
  if (pollCompare.running) return;
  pollCompare.running = true;
  try {
    for (;;) {
      let st;
      try { st = await api.getJson('/api/compare/status'); } catch { return; }
      const prev = state.compare.status;
      state.compare.status = st;
      const was = prev?.state || 'none';
      const fileChanged = (st.file || '') !== (prev?.file || '');
      // another newer file, or the clash report opened again: what was found no longer holds
      if (fileChanged || (st.state !== was && !['checking', 'ready'].includes(st.state))) {
        state.compare.results.clear();
        state.compare.details.clear();
      }
      // newer models just added: show them (side by side, where the screen can)
      if (st.file && fileChanged && st.state !== 'none') {
        state.compareView = state.restoreCompareView || 'both';
        state.restoreCompareView = null;
        store.set('compareView', state.compareView);
      }
      if (st.state === 'error' && was !== 'error') toast(st.error, 8000);
      if ((was === 'none') !== (st.state === 'none') || fileChanged) { renderFilters(); renderTable(); }
      renderAfterSlot();
      const opened = afterReady() && !['checking', 'ready'].includes(was);
      // the other screens can show the newer models once they are lined up with the clash report's
      if (opened || st.state !== was || fileChanged) { views?.afterChanged(); review?.afterChanged(); }
      if (st.state === 'ready') {
        await loadCompareResults();
        redrawMarkers();
        // (also when a view of the newer models was refused or dropped while they were opened again: it is
        // asked for once more now that they are ready)
        if (opened || (comparing() && afterViewer && !afterViewer.model.children.length)) syncAfter();
        views?.afterChanged();
        return;
      }
      if (opened) syncAfter();
      if (st.state !== 'loading' && st.state !== 'checking' && st.state !== 'waiting') {
        if (st.state !== was) { renderTable(); renderDetailsNow(); syncAfter(); }
        return;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  } finally {
    pollCompare.running = false;
  }
}

/** What became of every clash: into the list, its filters and the details. */
async function loadCompareResults() {
  const list = await api.getJson('/api/compare/results');
  state.compare.results = new Map(list.map((c) => [c.id, c]));
  renderAfterSlot();
  renderTable();
  renderDetailsNow();
}

/** Several clashes shown together: colour their dots by what became of them. */
function redrawMarkers() {
  if (!isMulti()) return;
  const rows = pickedRows();
  const list = rows.map((r) => ({ point: r.point, color: markerColor(r) }));
  const focus = state.picked.indexOf(state.selectedId);
  viewer.setMarkers(list, focus);
  if (comparing() && afterViewer && sameOrigin(viewer, afterViewer)) afterViewer.setMarkers(list.slice(), focus);
}

function chooseAfter() {
  api.chooseAfterFile().then(() => { if (!api.inHost) pollCompare(); }, (e) => toast(e.message, 6000));
}

async function closeAfter() {
  try { state.compare.status = await api.postJson('/api/compare/close', {}); } catch (e) { toast(e.message); return; }
  state.compare.results.clear();
  state.compare.details.clear();
  if (state.groupBy === 'now') state.groupBy = 'group';
  renderAfterSlot();
  renderFilters();
  renderTable();
  renderDetailsNow();
  syncAfter();
  views?.afterChanged();
  review?.afterChanged();
}

// ---------- section planes and box ----------

const CLASH_MARGINS = [['0.5', '0.5 m'], ['1', '1 m'], ['3', '3 m'], ['8', '8 m']];

/** The space (metres) a box around the clash leaves around it (kept between runs). */
function clashMargin() {
  const m = Number(store.get('clashBoxMargin', store.get('sectionBox', '1')));
  // one of the choices (the 0.10 list went up to 20 m)
  return CLASH_MARGINS.some(([v]) => Number(v) === m) ? m : m > 8 ? 8 : 1;
}

/** A box around the clash shown (or the clashes shown together), with the space chosen around it. */
function boxAroundClash() {
  const m = clashMargin();
  if (isMulti()) return multiBox(m);
  return state.current ? sectionBox(state.current, m) : null;
}

/** A box around one item (1 or 2) of the clash shown: what the item's own shapes span. */
async function boxAroundItem(i) {
  const node = !isMulti() && state.current?.[`item${i}`]?.summary?.node;
  if (node == null || node === false || node < 0) return null;
  const b = await api.postJson('/api/bounds', { nodes: [node] });
  if (!b.found) return null;
  const pad = 0.3 * units();
  return { min: b.min.map((v) => v - pad), max: b.max.map((v) => v + pad) };
}

function makeClashSection() {
  clashSection = new SectionTool({
    host: $('viewers'), seg: $('clashSecSeg'), below: () => document.querySelector('#viewers > .viewer-tools'),
    viewer: () => viewer, others: () => (comparing() && afterViewer ? [afterViewer] : []),
    unit: units, bounds: () => state.doc?.bounds, toast, undo: () => clashUndo,
    defaultBox: boxAroundClash,
    around: [
      { key: 'clash', label: 'Clash', title: 'A box around the clash (or the clashes shown together), with the space chosen below', none: 'Choose a clash first.', box: boxAroundClash },
      { key: 'item1', label: 'Item 1', title: 'A box around item 1 (red) of the clash', none: 'Show one clash to put the box around one of its items.', box: () => boxAroundItem(1) },
      { key: 'item2', label: 'Item 2', title: 'A box around item 2 (green) of the clash', none: 'Show one clash to put the box around one of its items.', box: () => boxAroundItem(2) },
    ],
    margin: { choices: CLASH_MARGINS, get: clashMargin, set: (v) => store.set('clashBoxMargin', v) },
    onChange: ({ reload, live }) => clashSectionChanged(reload, live),
  });
  restoreClashSectionMode();
}

/** Planes or a box, as last time (the cut itself is made for each clash shown). */
function restoreClashSectionMode() {
  if (!clashSection) return;
  const legacy = Number(store.get('sectionBox', '0')) > 0 ? 'box' : 'off';
  const mode = store.get('clashSection', legacy);
  clashSection.sec.mode = mode === 'box' || mode === 'planes' ? mode : 'off';
  clashSection.render();
  renderAroundTool();
}

/** A clash (or clashes) is shown: the box goes around it, the planes through it (keeping their directions). */
function sectionFollowsClash() {
  const s = clashSection;
  if (!s || s.mode === 'off') return;
  if (s.mode === 'box') {
    const b = boxAroundClash();
    if (b) s.sec.box = b;
  } else {
    const c = isMulti() ? multiBox(0) : null;
    const p = c ? c.min.map((v, k) => (v + c.max[k]) / 2) : state.current?.point;
    if (!p) return;
    if (!s.sec.planes.some(Boolean)) s.sec.planes[0] = { point: p.slice(), normal: [0, 0, -1], enabled: true, alignment: 'top' };
    else for (const pl of s.sec.planes) if (pl) pl.point = p.slice();
  }
  s.render();
}

/** With a section box, the box says how much of the model the clash view shows: Around has no say. */
function renderAroundTool() {
  const box = !!clashSection?.box;
  $('contextMargin').disabled = box;
  $('aroundTool').title = box ? 'The section box says how much of the model is shown' : 'How much of the model around the clash to show';
}

/** The cut changed. live: a face or plane is being dragged; reload: load what it now holds. */
function clashSectionChanged(reload, live) {
  if (live) {
    // All objects: load what the box uncovers as it grows
    navLoader?.sectionMoved();
    afterLoader?.sectionMoved();
    return;
  }
  store.set('clashSection', clashSection.mode);
  renderAroundTool();
  if (!reload || !onClashScreen() || !viewer) return;
  if (state.viewMode === 'clash' && !isMulti() && state.current) {
    // the close-up: with a box, what the box holds, loaded as the view moves; without, the model around the items
    const streaming = !!clashSection.box;
    if (streaming !== navLoader.active) { showClashScene(); return; }
    if (streaming) navLoader.load({ quick: false });
    if (afterLoader?.active) afterLoader.load({ quick: false });
    return;
  }
  reloadInBox();
}

function reloadInBox() {
  if (navLoader?.active) navLoader.load({ quick: false });
  if (afterLoader?.active) afterLoader.load({ quick: false });
}

// ---------- export ----------

async function runExport(format) {
  closeMenus();
  const shownOnly = $('exportShown').checked;
  const pictures = $('exportPictures').checked && (format === 'html' || format === 'bcf');
  // Compare: Excel and CSV get what became of each clash in the newer file
  const request = { compare: hasAfter() && compareState() === 'ready' && (format === 'xlsx' || format === 'csv') };
  try {
    if (shownOnly) {
      // the clashes in the list, in its order (also those in collapsed groups)
      request.ids = state.shownAll.slice();
      if (!request.ids.length) { toast('No clashes are shown. Change the filters, or untick "Only the clashes shown".', 5000); return; }
    }
    if (pictures) {
      const ids = request.ids || (await api.getJson('/api/results')).map((r) => r.id);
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
  const holder = document.createElement('div');
  holder.style.cssText = 'position:fixed;left:-10000px;top:0;width:640px;height:400px';
  const canvas = document.createElement('canvas');
  holder.appendChild(canvas);
  document.body.appendChild(holder);
  const off = new Viewer3D(canvas, { interactive: false });
  off.setOptions({ ghost: state.ghost.one });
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
      off.clear();
      off.resize(640, 400);
      off.setScene(parseScene(buf));
      off.marker(detail.point, 0.05 * units());
      off.setCamera(clashCameras(off, detail).focus);
      shots[id] = off.snapshot(640, 400);
    }
  } finally {
    window.removeEventListener('keydown', onKey);
    off.dispose();
    holder.remove();
  }
  return shots;
}

function closeMenus() {
  for (const m of document.querySelectorAll('.menu')) {
    m.querySelector('.menu-list').hidden = true;
    m.querySelector('button[aria-haspopup]')?.setAttribute('aria-expanded', 'false');
  }
}

/** A menu opens leftwards from its button, or rightwards when that would take it out of its panel. */
function placeMenu(menu, list) {
  list.style.left = ''; list.style.right = '';
  let box = menu.parentElement;
  while (box && box !== document.body && getComputedStyle(box).overflow === 'visible') box = box.parentElement;
  const edge = box && box !== document.body ? box.getBoundingClientRect().left : 0;
  if (list.getBoundingClientRect().left < edge + 4) { list.style.left = '0'; list.style.right = 'auto'; }
}

function bindMenu(menuId, onOpen) {
  const menu = $(menuId);
  const list = menu.querySelector('.menu-list');
  const btn = menu.querySelector('button[aria-haspopup]');
  btn.onclick = (e) => {
    e.stopPropagation();
    const open = list.hidden;
    closeMenus();
    if (open) onOpen?.();
    list.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    if (open) placeMenu(menu, list);
  };
  list.addEventListener('click', (e) => e.stopPropagation());
}

// ---------- progress files ----------

const samePath = (a, b) => !!a && !!b && a.replace(/\//g, '\\').toLowerCase() === b.replace(/\//g, '\\').toLowerCase();

/** Everything needed to come back to what is shown now (see session.js). */
function captureProgress() {
  const doc = state.doc;
  const test = state.testIndex >= 0 ? doc.tests[state.testIndex] : null;
  const cur = state.selectedId != null ? state.byId.get(state.selectedId) : null;
  const shown = state.current || isMulti();
  return {
    saved: new Date().toISOString(),
    nwd: { path: doc.file, name: doc.name },
    screen: state.screen,
    clashes: {
      test: state.testIndex, testName: test?.name || null, folder: state.folder,
      clash: state.selectedId, clashName: cur?.name || null,
      picked: isMulti() ? state.picked : null, pickLabel: isMulti() ? state.pickLabel : '',
      statusOn: [...state.statusOn], filters: state.filters, search: state.search,
      groupBy: state.groupBy, sort: state.sort, foldAll: state.foldAll, flipped: [...state.flipped], groupsFirst: state.groupsFirst,
      viewMode: state.viewMode, ghost: state.ghost,
      camera: viewer && shown && viewer.hasOrigin ? viewer.cameraState() : null,
      section: clashSection?.capture() || null,
    },
    compare: compareState() !== 'none' && state.compare.status?.file ? { after: state.compare.status.file, view: state.compareView } : null,
    appended: appendPanel.state(),
    views: views.state(),
    review: review.state(),
    reviewViews: review.views,
  };
}

async function saveProgress() {
  if (!state.doc) { toast('Open an NWD first.'); return; }
  review.flush();
  const blob = await progress.encode(captureProgress());
  progress.save(blob, progress.fileName(state.doc.name));
  if (!api.inHost) toast(`Progress saved (${Math.max(1, Math.round(blob.size / 1024))} KB).`);
}

/** Open a progress file: its NWD (unless open already), then what was shown. */
async function openProgress(file) {
  let s;
  try { s = await progress.decode(file); } catch (e) { toast(e.message, 6000); return; }
  if (state.doc && samePath(state.doc.file, s.nwd?.path)) { await applyProgress(s); return; }
  if (!s.nwd?.path) { toast('This progress file does not say which NWD it is for.', 6000); return; }
  let exists = false;
  try { exists = (await api.postJson('/api/exists', { path: s.nwd.path })).exists; } catch { /* asked below */ }
  state.pendingProgress = s;
  try {
    if (exists) {
      await api.openPath(s.nwd.path);
    } else {
      toast(`${s.nwd.name} is no longer at ${s.nwd.path}. Choose where it is now.`, 9000);
      await api.chooseFile();
    }
    if (!api.inHost) await pollStatus();
  } catch (e) {
    state.pendingProgress = null;
    toast(e.message, 6000);
  }
}

/** A progress file was waiting for its NWD to open. */
async function applyPendingProgress() {
  const s = state.pendingProgress;
  state.pendingProgress = null;
  if (!s) return;
  if (s.nwd?.name && state.doc.name.toLowerCase() !== s.nwd.name.toLowerCase()
    && !window.confirm(`The progress file was saved with ${s.nwd.name}, but ${state.doc.name} is open. Use it with this file anyway?`)) return;
  await applyProgress(s);
}

async function applyProgress(s) {
  const c = s.clashes || {};
  const doc = state.doc;
  try {
    const merged = await review.mergeViews(s.reviewViews);
    // the list
    if (Array.isArray(c.statusOn)) state.statusOn = new Set(c.statusOn.filter((x) => STATUSES.includes(x)));
    if (c.filters) state.filters = { assigned: '', file: '', level: '', priority: '', ...c.filters };
    state.search = c.search || '';
    $('resultFilter').value = state.search;
    if (c.groupBy) { state.groupBy = c.groupBy; store.set('groupBy', c.groupBy); }
    if (c.sort) state.sort = c.sort;
    if (typeof c.foldAll === 'boolean') { state.foldAll = c.foldAll; store.set('foldAll', c.foldAll); }
    if (typeof c.groupsFirst === 'boolean') { state.groupsFirst = c.groupsFirst; $('groupsFirst').checked = c.groupsFirst; store.set('groupsFirst', c.groupsFirst); }
    if (c.ghost) state.ghost = { ...state.ghost, ...c.ghost };
    if (c.viewMode === 'clash' || c.viewMode === 'navis') { state.viewMode = c.viewMode; store.set('viewMode', c.viewMode); updateModeButtons(); }
    // the screen first, so the clash shows in its own view
    views.restore(s.views);
    if (s.review) review.restore(s.review);
    // (shown again even when it is already: Viewpoints and Review take up what was kept as they show)
    // (a progress file from 0.9 or before may have been saved on the Compare screen: that is Clashes, side by side)
    if (s.screen === 'compare') s.compare = { ...s.compare, view: 'both' };
    if (s.compare?.view === 'before' || s.compare?.view === 'both') { state.compareView = s.compare.view; store.set('compareView', s.compare.view); renderCompareSwitches(); }
    setScreen(['clashes', 'views', 'review'].includes(s.screen) ? s.screen : 'clashes');
    if (doc.tests.length) {
      // the test by name (the NWD may have been saved again since), else by its place
      let ti = c.test;
      if (c.testName && doc.tests[ti]?.name !== c.testName) { const k = doc.tests.findIndex((t) => t.name === c.testName); if (k >= 0) ti = k; }
      if (ti === FOLDER && Array.isArray(c.folder)) state.folder = c.folder;
      if (!(ti === ALL || (ti === FOLDER && state.folder) || (ti >= 0 && ti < doc.tests.length))) ti = state.testIndex;
      await selectTest(ti);
      state.flipped = new Set(Array.isArray(c.flipped) ? c.flipped : []);
      renderTable();
      const find = (id, name) => (state.byId.get(id)?.name === name || !name ? (state.byId.has(id) ? id : null) : state.results.find((r) => r.name === name)?.id ?? null);
      // the camera as it was moved, taken up as the clash shows (now, or on Clashes later); then its section box
      const picked = Array.isArray(c.picked) ? [...new Set(c.picked)].filter((id) => state.byId.has(id)) : [];
      const id = picked.length > 1 ? null : find(c.clash, c.clashName);
      state.pendingCamera = c.camera ? { subject: picked.length > 1 ? `multi:${picked.join(',')}` : `clash:${id}`, camera: c.camera } : null;
      if (picked.length > 1) await pickClashes(picked, { focus: c.clash, label: c.pickLabel || '' });
      else if (id != null) await selectResult(id, true);
      // the section (a 0.9 file kept only a box)
      const sec = c.section || (c.box ? { mode: 'box', boxMin: c.box.min, boxMax: c.box.max, boxRotation: c.box.rot || null } : null);
      if (sec) clashSection.set(sec, { reload: true });
      applyViewOptions();
    }
    if (s.compare?.after && !(state.compare.status?.file && samePath(state.compare.status.file, s.compare.after))) {
      try {
        if ((await api.postJson('/api/exists', { path: s.compare.after })).exists) {
          state.restoreCompareView = s.compare.view === 'before' ? 'before' : null;
          await api.openAfterPath(s.compare.after);
          if (!api.inHost) pollCompare();
        }
      } catch { /* the newer file is opened by hand */ }
    }
    // files appended to the NWD when the progress was saved, with their units and older copies
    const want = (s.appended || []).filter((a) => a?.path && !appendPanel.list.some((x) => samePath(x.file, a.path)));
    for (const a of want) {
      try {
        if ((await api.postJson('/api/exists', { path: a.path })).exists) await appendPanel.addPath(a.path, a);
        else toast(`${a.path.split(/[\\/]/).pop()} was appended when the progress was saved, but it is no longer at ${a.path}.`, 8000);
      } catch { /* appended by hand */ }
    }
    const extra = merged.added || merged.replaced ? ` with ${merged.added + merged.replaced} review viewpoint${merged.added + merged.replaced === 1 ? '' : 's'} added or updated` : '';
    toast(`Carried on from the progress saved ${date(s.saved) || ''}${extra}.`, 5000);
  } catch (e) {
    toast(`The progress file could not be applied in full: ${e.message}`, 6000);
  }
}

// ---------- wiring ----------

function bind() {
  bindContextMenus();
  for (const id of ['btnOpen', 'btnOpen2', 'btnOpen3']) $(id).onclick = () => api.chooseFile().then(pollStatus, (e) => toast(e.message, 6000));
  $('btnHelp').onclick = () => $('helpDialog').showModal();
  for (const b of document.querySelectorAll('#modes button')) b.onclick = () => setScreen(b.dataset.mode);
  $('testFilter').oninput = renderTests;
  $('resultFilter').oninput = (e) => { state.search = e.target.value; renderTable(); };
  for (const [k, id] of FILTERS) {
    $(id).onchange = (e) => { state.filters[k] = e.target.value; e.target.classList.toggle('active', !!e.target.value); renderTable(); };
  }
  $('groupBy').onchange = (e) => {
    state.groupBy = e.target.value;
    store.set('groupBy', state.groupBy);
    state.flipped.clear();
    state.sort = { key: null, desc: false };
    renderTable();
  };
  $('btnClearFilters').onclick = clearFilters;
  $('btnFoldAll').onclick = () => {
    state.foldAll = !!$('btnFoldAll').dataset.fold;
    store.set('foldAll', state.foldAll);
    state.flipped.clear();
    renderTable();
  };
  $('groupsFirst').checked = state.groupsFirst;
  $('groupsFirst').onchange = (e) => {
    state.groupsFirst = e.target.checked;
    store.set('groupsFirst', state.groupsFirst);
    renderTable();
  };
  $('resultsBody').onclick = (e) => {
    const g = e.target.closest('tr.group');
    if (g) {
      const name = g.dataset.group;
      const ids = state.groupIds.get(name) || [];
      if (e.target.closest('.caret') || ids.length < 2) {
        if (state.flipped.has(name)) state.flipped.delete(name); else state.flipped.add(name);
        renderTable();
      } else {
        state.anchorPos = null;
        pickClashes(ids, { label: `${$('groupBy').selectedOptions[0].textContent}: ${name}` });
      }
      return;
    }
    const tr = e.target.closest('tr.row');
    if (!tr) return;
    const id = Number(tr.dataset.id), pos = Number(tr.dataset.pos);
    if (e.ctrlKey || e.metaKey) {
      // add to or take out of the clashes shown together
      const now = isMulti() ? state.picked : state.selectedId != null ? [state.selectedId] : [];
      const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
      state.anchorPos = pos;
      pickClashes(listOrder(next), { focus: now.includes(id) ? null : id });
    } else if (e.shiftKey && state.selectedId != null) {
      const rows = state.visible.filter((v) => v.kind === 'result');
      const from = state.anchorPos ?? (rows[state.selectedPos]?.r.id === state.selectedId ? state.selectedPos : rows.findIndex((v) => v.r.id === state.selectedId));
      const [a, b] = from < pos ? [from, pos] : [pos, from];
      pickClashes(rows.slice(Math.max(0, a), b + 1).map((v) => v.r.id), { focus: id });
    } else {
      state.anchorPos = pos;
      selectResult(id, false, pos);
    }
  };
  // Shift+click picks clashes, it does not select text
  $('resultsBody').onmousedown = (e) => { if (e.shiftKey || e.ctrlKey || e.metaKey) e.preventDefault(); };
  $('resultsFoot').onclick = (e) => {
    if (e.target.closest('#btnShowAll')) pickAllShown();
  };
  bindColumnResize();
  $('resultsHead').onclick = (e) => {
    const th = e.target.closest('th');
    if (!th || e.target.closest('.col-resize')) return;   // the edge resizes, it does not sort
    const k = th.dataset.sort;
    if (state.sort.key === k) {
      if (state.sort.desc) state.sort = { key: null, desc: false }; else state.sort.desc = true;
    } else state.sort = { key: k, desc: false };
    renderTable();
  };
  bindMenu('columnMenu', renderColumnMenu);
  $('btnResetWidths').onclick = resetColumnWidths;
  $('columnList').onchange = (e) => {
    const k = e.target.dataset.col;
    if (!k) return;
    if (e.target.checked) state.columns.add(k); else state.columns.delete(k);
    store.set('columns', [...state.columns]);
    renderTable();
  };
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
    const li = e.target.closest('#multiList li');
    if (li) focusPicked(Number(li.dataset.id));
    if (e.target.closest('#btnBackToOne')) openAlone(state.selectedId);
  };
  $('tabBody').ondblclick = (e) => {
    const li = e.target.closest('#multiList li');
    if (li) openAlone(Number(li.dataset.id));
  };
  $('btnClashView').onclick = () => setViewMode('clash');
  $('btnSavedView').onclick = () => setViewMode('navis');
  $('btnFit').onclick = fitItems;
  $('ghostContext').onchange = () => {
    state.ghost[isMulti() ? 'many' : 'one'] = $('ghostContext').checked;
    applyViewOptions();
  };
  $('highlightItems').onchange = applyViewOptions;
  $('contextMargin').onchange = () => { if (state.current && state.viewMode === 'clash' && !isMulti()) showClashScene(); };
  // the close-up of one clash is not loaded by a ViewLoader: it follows the Detail setting here
  window.addEventListener('detailchange', () => { if (onClashScreen() && state.current && state.viewMode === 'clash' && !isMulti() && !clashSection?.box) showClashScene(); });
  $('btnAfterAdd').onclick = chooseAfter;
  $('btnAfterChange').onclick = chooseAfter;
  $('btnAfterClose').onclick = closeAfter;
  for (const b of document.querySelectorAll('.cmp-seg [data-cmp]')) b.onclick = () => setCompareView(b.dataset.cmp);

  bindMenu('exportMenu', () => {
    const n = state.shownAll.length;
    $('exportShownLabel').textContent = `Only the ${n} clash${n === 1 ? '' : 'es'} shown in the list`;
  });
  $('exportMenu').querySelector('.menu-list').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-export]');
    if (b) runExport(b.dataset.export);
  });
  document.addEventListener('click', closeMenus);
  bindMenu('progressMenu', () => { $('btnSaveProgress').disabled = !state.doc; });
  $('btnSaveProgress').onclick = () => { closeMenus(); saveProgress().catch((e) => toast(e.message, 6000)); };
  $('btnOpenProgress').onclick = () => { closeMenus(); $('progressFile').click(); };
  $('progressFile').onchange = (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) openProgress(f);
  };

  document.addEventListener('keydown', (e) => {
    const typing = e.target.closest('input:not([type=checkbox]), select, textarea');
    if (e.key === 'F11') { e.preventDefault(); if (state.doc) toggleFull(); return; }
    if (e.key === 'Escape' && document.querySelector('.menu-list:not([hidden])')) { closeMenus(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); $('btnOpen').click(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveProgress().catch((err) => toast(err.message, 6000)); return; }
    if (e.key === 'F1') { e.preventDefault(); $('helpDialog').showModal(); return; }
    if (typing || !state.doc || document.querySelector('dialog[open]')) return;
    // Ctrl+Z undoes the last step of the screen, whatever it was; Ctrl+Y or Ctrl+Shift+Z does it again (Alt+← and Alt+→ too)
    const zk = e.key.toLowerCase();
    const undoKey = (e.ctrlKey || e.metaKey) && !e.altKey && (zk === 'z' || zk === 'y');
    const altKey = e.altKey && !e.ctrlKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight');
    if (undoKey || altKey) {
      e.preventDefault();
      undoStep(altKey ? e.key === 'ArrowRight' : zk === 'y' || e.shiftKey);
      return;
    }
    if (state.screen === 'review') {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (review.key(e)) return;
      if (e.key === 'Escape' && document.body.classList.contains('full-view')) toggleFull(false);
      return;
    }
    // Esc: stop measuring, or choosing a surface for the section, first
    const sec = onClashScreen() ? clashSection : state.screen === 'views' ? views.section : null;
    if (e.key === 'Escape' && sec?.picking) { sec.stopPicking(); return; }
    const ruler = onClashScreen() ? clashMeasure : state.screen === 'views' ? views.measure : null;
    if (e.key === 'Escape' && ruler?.escape()) return;
    if (e.key === 'Escape' && document.body.classList.contains('full-view') && !(onClashScreen() && isMulti())) { toggleFull(false); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && onClashScreen()) { e.preventDefault(); pickAllShown(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (onClashScreen() && isMulti() && (e.key === 'Enter' || e.key === 'Escape') && !document.querySelector('.menu-list:not([hidden])')) {
      e.preventDefault();
      openAlone(state.selectedId);
      return;
    }
    // T: the clash report's model alone, or the newer models next to it
    if (e.key.toLowerCase() === 't' && !e.repeat && hasAfter()) { setCompareView(state.compareView === 'both' ? 'before' : 'both'); return; }
    if (state.screen === 'views') { views.key(e); return; }
    const k = e.key.toLowerCase();
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); } else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); } else if (k === 'c') setViewMode('clash');
    else if (k === 'v') setViewMode('navis');
    else if (k === 'f') fitItems();
    else if ((k === 'b' || k === 'p') && (state.current || isMulti())) clashSection.key(e);
  });

  // drag and drop an NWD file; dragging anything else (such as selected text) shows no hint. Once a clash
  // report is open, a file dropped on Newer model (top) or an After view is the newer models; anywhere
  // else it opens as the clash report.
  let depth = 0;
  const fileDrag = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  const AFTER_TARGETS = ['afterSlot', 'viewerAfter', 'viewViewerAfter'];
  const overAfter = (e) => !!state.doc && AFTER_TARGETS.some((id) => {
    const r = $(id).getBoundingClientRect();
    return r.width && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  });
  const endDrag = () => {
    depth = 0;
    document.body.classList.remove('drop-hint', 'drop-after');
    for (const id of AFTER_TARGETS) $(id).classList.remove('drop');
  };
  window.addEventListener('dragenter', (e) => {
    if (!fileDrag(e)) return;
    e.preventDefault();
    if (++depth === 1) document.body.classList.add('drop-hint');
    document.body.classList.toggle('drop-after', !!state.doc);
  });
  window.addEventListener('dragleave', (e) => { if (fileDrag(e) && --depth <= 0) endDrag(); });
  window.addEventListener('dragover', (e) => {
    if (!fileDrag(e)) return;
    e.preventDefault();
    const after = overAfter(e);
    for (const id of AFTER_TARGETS) $(id).classList.toggle('drop', after);
  });
  window.addEventListener('dragend', endDrag);
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    const after = overAfter(e);
    endDrag();
    const files = e.dataTransfer?.files;
    if (!files?.length) return;
    const ecv = [...files].find((f) => f.name.toLowerCase().endsWith(progress.EXTENSION));
    if (ecv) { openProgress(ecv); return; }
    // viewpoints XML (comments sent by others, or exported from Review): read in Viewpoints, or added to the
    // review when dropped on Review
    const xmls = [...files].filter((f) => /\.xml$/i.test(f.name));
    if (xmls.length) {
      if (!state.doc) { toast('Open the NWD first, then drop the viewpoints XML on it.', 5000); return; }
      if (state.screen === 'review') { for (const f of xmls) review.importXml(f); return; }
      setScreen('views');
      views.loadXml(xmls).catch((err) => toast(err.message, 5000));
      return;
    }
    if (after) {
      if (!api.sendDroppedAfter(files)) toast('Use Newer model at the top to choose the file.');
      return;
    }
    if (!api.sendDroppedFiles(files)) toast('Use the Open button to choose the file.');
  });

  // resize viewer / details
  const split = $('splitter');
  split.onpointerdown = (e) => {
    const pane = split.parentElement;
    const viewerEl = $('viewers');
    split.setPointerCapture(e.pointerId);
    split.onpointermove = (m) => {
      const r = pane.getBoundingClientRect();
      const h = Math.min(r.height - 120, Math.max(160, m.clientY - r.top));
      viewerEl.style.flex = `0 0 ${h}px`;
    };
    split.onpointerup = () => { split.onpointermove = null; };
  };

  $('btnToReview').onclick = () => commentOnClash().catch((e) => toast(e.message, 5000));
  $('btnViewToReview').onclick = () => commentOnViewpoint().catch((e) => toast(e.message, 5000));
  for (const b of document.querySelectorAll('[data-full]')) b.onclick = () => toggleFull();
  // leaving full screen with the browser's own Esc
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && document.body.classList.contains('full-view')) document.body.classList.remove('full-view');
  });

  appendPanel = new AppendPanel({ toast, onChange: appendedChanged });
  bindMenu('appendMenu');
  api.onHostMessage((msg) => {
    if (msg?.type === 'opening') pollStatus();
    else if (msg?.type === 'comparing') pollCompare();
    else if (msg?.type === 'appending') appendPanel.poll();
    else if (msg?.type === 'saved') toast(`Saved ${msg.path}`, 5000);
    else if (msg?.type === 'error') toast(msg.message, 6000);
  });

  new UpdateDialog({ toast }).checkQuietly();
}

bind();
pollStatus();
window.__appStarted = true;
