// The Review screen: the whole model in a large view, where review viewpoints are made with section
// planes or a box, markups (redlines) and comments. The review of each NWD is kept on this computer and
// exported as Navisworks viewpoints XML, for someone with Navisworks Manage to import into the NWD.
import * as api from './api.js';
import { Viewer3D } from './viewer3d.js';
import { SectionTool } from './section.js';
import { ViewLoader, showSceneStatus, DETAIL, detailLevel, setDetailLevel, showBusy } from './loader.js';
import { drawMarkups } from './markup.js';
import { RedlinePad } from './redline.js';
import { SelectionTree } from './seltree.js';
import { propsHtml } from './props.js';
import { UndoStack } from './undo.js';
import { showMenu } from './ctxmenu.js';
import { MeasureTool } from './measure.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STATUS = { new: 'New', active: 'Active', approved: 'Approved', resolved: 'Resolved' };
const COLORS = [['#e53935', 'Red'], ['#1e88e5', 'Blue'], ['#43a047', 'Green'], ['#fb8c00', 'Orange'], ['#fdd835', 'Yellow'], ['#212121', 'Black'], ['#ffffff', 'White']];
const KIND = { cloud: 'Cloud', arrow: 'Arrow', line: 'Line', ellipse: 'Ellipse', freehand: 'Freehand', text: 'Text' };

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => ((Math.random() * 16) | 0).toString(16)));
const clone = (o) => JSON.parse(JSON.stringify(o));

function date(d) {
  if (!d) return '';
  const t = new Date(d);
  if (Number.isNaN(t.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
}

export class ReviewScreen {
  /**
   * toast(text, ms); onCount(n): the number of review viewpoints changed; toggleFull(): full screen on or off;
   * compare: the newer models (whether added and ready, their name).
   */
  constructor({ toast, onCount, toggleFull, compare }) {
    Object.assign(this, { toast, onCount, toggleFull, compare });
    this.model = 'before';         // the model shown: this file's ('before') or the newer models ('after')
    this.views = [];
    this.currentId = null;
    this.moved = false;
    this.changed = false;          // the section was changed since the viewpoint was opened
    this.loaded = false;
    // every step to undo on this screen, in order: moves of the view, section, markups, hiding, viewpoint changes
    this.history = new UndoStack();
    this.collapsed = new Set();
    this.author = localStorage.getItem('reviewAuthor') || '';
    this.section = new SectionTool({
      host: $('rvViewer'), seg: document.querySelector('#reviewWorkspace .rv-bar'),
      viewer: () => this.viewer, unit: () => this.unit, bounds: () => this.doc?.bounds,
      toast: (t, ms) => this.toast(t, ms), hint: (t) => this.hint(t),
      onPickStart: () => { this.measure?.stop(); this.setTool(null); },
      undo: () => this.history,
      onChange: ({ reload, live }) => {
        if (!this.viewer) return;
        if (live) this.loader.sectionMoved(); else if (reload) this.loader.load({ quick: false });
      },
      onEdit: () => { if (this.current) { this.changed = true; this.markChanged(); } },
      around: [{
        key: 'selection', label: 'Selection', title: 'A box around the objects selected (⬚ Select, or the selection tree)',
        none: 'Select an object first: ⬚ Select and click it, or pick it in the selection tree.',
        box: () => this.selectionBox(),
      }],
    });
    this.tree = new SelectionTree({
      list: $('rvTree'), toast: (t, ms) => this.toast(t, ms), undo: () => this.history,
      onMenu: (e, node) => this.treeMenu(e, node),
      onChange: () => this.selectionChanged(),
      onFocus: (node) => this.showProps(node),
    });
    this.bindUi();
  }

  get current() { return this.views.find((v) => v.id === this.currentId) || null; }

  /** What loads the model shown: this file's, or the newer models' (the same camera, section and markups). */
  get loader() { return this.model === 'after' ? this.afterLoader : this.beforeLoader; }

  // ---------- file opened, loading and saving ----------

  /** Called when a file has been opened. */
  reset(doc) {
    this.flush();
    this.doc = doc;
    this.unit = doc.unitsPerMetre || 1;
    this.views = [];
    this.currentId = null;
    this.history.clear();
    this.measure?.reset();
    this.loaded = false;
    this.started = false;
    this.pendingOpen = null;
    this.tree.reset();
    this.propsToken = (this.propsToken || 0) + 1;
    $('rvProps').hidden = true;
    this.selectionChanged(false);
    if (this.treeOpen) this.tree.ensure();
    this.beforeLoader?.stop();
    this.afterLoader?.stop();
    this.model = 'before';
    this.renderModel();
    this.section.reset();
    if (this.viewer) {
      this.viewer.clear();
      this.viewer.render();
    }
    $('rvMarkup').replaceChildren();
    this.loading = this.load();
  }

  async load() {
    try {
      const data = await api.getJson('/api/review');
      this.views = data.views || [];
      if (!this.author) this.author = data.user || '';
      this.stored = data.stored;
    } catch (e) {
      this.views = [];
      this.toast(`The review could not be read: ${e.message}`, 6000);
    }
    this.loaded = true;
    this.renderList();
    this.renderDetail();
    this.onCount?.(this.views.length);
  }

  async ensureLoaded() { if (!this.loaded) await this.loading; }

  save() {
    this.onCount?.(this.views.length);
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 300);
  }

  /** Write the review now (when a save is waiting). */
  flush() {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    fetch('/api/review/save', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
      body: JSON.stringify({ version: 2, views: this.views }),
    }).then(async (r) => {
      if (!r.ok) this.toast(`The review could not be saved: ${(await r.json().catch(() => ({}))).error || r.statusText}`, 6000);
    }, (e) => this.toast(`The review could not be saved: ${e.message}`, 6000));
  }

  // ---------- showing the screen ----------

  async show() {
    if (!this.viewer) this.makeViewer();
    this.viewer.resize();
    await this.ensureLoaded();
    if (this.pendingRestore) {
      const r = this.pendingRestore;
      this.pendingRestore = null;
      this.started = true;
      this.restoreNow(r);
    } else if (this.pendingDraft) {
      this.pendingDraft = false;
      this.started = true;
      this.openDraft();
    } else if (this.pendingOpen) {
      const id = this.pendingOpen;
      this.pendingOpen = null;
      this.started = true;
      this.open(id);
    } else if (!this.started) {
      this.started = true;
      if (this.views.length) this.open(this.views[0].id); else this.home();
    } else {
      this.loader.start();
    }
    this.renderModel();
  }

  hide() {
    this.beforeLoader?.stop();
    this.afterLoader?.stop();
    this.flush();
  }

  makeViewer() {
    const v = this.viewer = new Viewer3D($('rvCanvas'));
    v.useUndo(this.history);   // Ctrl+Z here also undoes markups, hiding and so on, in the order things were done
    v.setOptions({ colours: true, highlight: true, ghost: $('rvGhost').checked });
    // one view, two models: only the loader of the model shown is active (the camera and section stay as they are)
    this.beforeLoader = new ViewLoader(v, 'review', () => (this.model === 'before' ? this.sceneExtra() : null));
    this.afterLoader = new ViewLoader(v, 'review-after',
      () => (this.model === 'after' && this.compare?.ready() ? this.sceneExtra() : null), '/api/compare/scene');
    for (const l of [this.beforeLoader, this.afterLoader]) {
      l.onScene = (scene, full) => {
        showSceneStatus($('rvStatus'), scene.info);
        if (full && !this.pivotSet && scene.info.focus > 0 && !this.current?.camera?.focal) { v.setPivotDistance(scene.info.focus); this.pivotSet = true; }
      };
      l.onBusy = (b) => { if (l === this.loader) showBusy($('rvBusy'), l.viewer, b); };
    }
    this.beforeLoader.onError = (e) => this.toast(e.message, 5000);
    this.afterLoader.onError = (e) => {
      // the newer file was changed or closed a moment ago: back to this file's model until it is ready again
      if (e.status === 409 && !/geometry|3D/.test(e.message)) { this.compare?.conflict(); this.setModel('before'); return; }
      this.viewer.clearModel();
      this.viewer.render();
      this.toast(`The newer models could not be shown: ${e.message}`, 6000);
    };
    v.on('moved', () => {
      if (!this.moved) { this.moved = true; this.drawOverlay(); this.markChanged(); }
    });
    v.on('resize', () => {
      if (this.current && !this.moved) this.applyCamera(this.current);
      this.drawOverlay();
    });
    v.on('pick', (p) => this.onPick(p));
    this.section.attach(v);
    this.measure = new MeasureTool({
      viewer: () => this.viewer, host: $('rvViewer'), button: $('rvMeasure'), toast: (t, ms) => this.toast(t, ms),
      unit: () => this.unit,
      onStart: () => { this.section.stopPicking(); this.setTool(null, true); },
    });
    this.pad = new RedlinePad({
      host: $('rvViewer'), svg: $('rvDraft'), viewer: v,
      onBegin: () => this.beginMarkup(),
      onAdd: (r) => this.addRedline(r),
      onErase: (i) => this.eraseRedline(i),
      redlines: () => (this.current && !this.moved ? this.current.redlines : []),
    });
    this.pad.color = this.color || COLORS[0][0];
    this.pad.thickness = Number($('rvThick').value);
  }

  /** The section to draw with each scene request (the model shows in its own colours, as Navisworks will show the viewpoint). */
  sceneExtra() {
    return { ...this.section.sceneExtra(), ...this.tree.request() };
  }

  /** A box around the objects selected (null: none, or none of them has a shape). */
  async selectionBox() {
    const nodes = [...this.tree.selected];
    if (!nodes.length) return null;
    const b = await api.postJson('/api/bounds', { nodes });
    if (!b.found) return null;
    const pad = 0.3 * this.unit;
    return { min: b.min.map((v) => v - pad), max: b.max.map((v) => v + pad) };
  }

  /** The whole model, from above at an angle. */
  home() {
    this.dropDraft();
    const b = this.doc?.bounds;
    if (b) {
      const corners = [];
      for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) corners.push([x, y, z]);
      this.viewer.setCamera({ ...this.viewer.overviewCamera(corners, 5), fit: false });
    } else {
      this.viewer.setCamera({ position: [10, 10, 10], direction: [-1, -1, -1], up: [0, 0, 1], fov: Math.PI / 4, aspect: 0, fit: false });
    }
    this.moved = true;
    this.pivotSet = false;
    this.drawOverlay();
    this.section.updateGizmo();
    this.loader.start();
  }

  // ---------- the model shown: this file's or the newer models ----------

  /**
   * Show this file's model ('before') or the newer models ('after') from the same camera, with the same section,
   * markups, hidden objects and selection. The model shown stays until the other one has loaded.
   */
  setModel(m) {
    if (m === 'after' && !this.compare?.ready()) {
      if (this.compare?.has()) this.toast('The newer models are still opening: they can be shown in a moment.', 3000);
      m = 'before';
    }
    if (m !== 'after') m = 'before';
    if (m === this.model) { this.renderModel(); return; }
    const from = this.loader;
    this.model = m;
    this.afterFile = m === 'after' ? this.compare.afterFile() : null;
    from?.stop();
    // properties shown were of the other model's object
    this.propsToken = (this.propsToken || 0) + 1;
    $('rvProps').hidden = true;
    this.renderModel();
    if (this.viewer && this.started && !$('reviewWorkspace').hidden) this.loader.start();
  }

  /** Files appended to the open one changed: they are drawn with this file's model and listed in the tree. */
  appendedChanged() {
    this.tree.reloadRoots();
    if (this.model === 'before' && this.beforeLoader?.active) this.beforeLoader.load({ quick: false });
  }

  /** The newer models were added, changed or closed. */
  afterChanged() {
    if (this.model === 'after' && (!this.compare.ready() || this.compare.afterFile() !== this.afterFile)) {
      // closed, or another file is opening: this file's model until then
      const reopen = this.compare.ready();
      this.setModel('before');
      if (reopen) this.setModel('after');
    } else if (this.wantAfter && this.compare.ready()) {
      this.wantAfter = false;
      this.setModel('after');
    }
    this.renderModel();
  }

  /** The Before / After switch and the label over the view. */
  renderModel() {
    const has = !!this.compare?.has();
    const ready = !!this.compare?.ready();
    $('rvModelSeg').hidden = !has;
    for (const b of document.querySelectorAll('#rvModelSeg [data-model]')) {
      b.setAttribute('aria-pressed', String(b.dataset.model === this.model));
      if (b.dataset.model === 'after') {
        b.disabled = !ready;
        b.title = ready ? 'The newer models, from this same view and section (T switches)' : 'The newer models are still opening';
      }
    }
    const badge = $('rvModelBadge');
    badge.hidden = !has;
    badge.classList.toggle('after', this.model === 'after');
    badge.innerHTML = this.model === 'after'
      ? `<b>After</b> · ${esc(this.compare.afterName())}`
      : `<b>Before</b> · ${esc(this.doc?.name || '')}`;
  }

  // ---------- viewpoints ----------

  open(id, scroll = true) {
    const v = this.views.find((x) => x.id === id);
    if (!v) return;
    this.draft = null;
    this.currentId = id;
    this.viewer.clear();
    this.applyCamera(v);
    this.section.set(v.section);
    this.changed = false;
    this.pivotSet = false;
    this.renderList(scroll);
    this.renderDetail();
    $('rvStatus').textContent = '';
    this.loader.start();
  }

  applyCamera(v) {
    const c = v.camera;
    this.viewer.setCamera({ ...c, fit: true, distance: c.focal > 0 ? c.focal : undefined });
    this.moved = false;
    this.drawOverlay();
    this.section.updateGizmo();
  }

  backToSaved() {
    const v = this.current;
    if (!v && this.draft) { this.openDraft(); return; }
    if (!v) return;
    this.applyCamera(v);
    this.pivotSet = false;
    this.loader.load({ quick: false });
  }

  move(delta) {
    const order = this.order || [];
    if (!order.length) return;
    let i = order.indexOf(this.currentId);
    i = i < 0 ? 0 : Math.min(order.length - 1, Math.max(0, i + delta));
    this.open(order[i]);
  }

  captureCamera() {
    const c = this.viewer.cameraRequest();
    return {
      position: c.position, direction: c.direction, up: c.up, orthographic: c.orthographic,
      fov: c.fov, height: c.height, aspect: c.aspect, focal: this.viewer.lookAt().distance,
    };
  }

  captureSection() { return this.section.capture(); }

  /** The name, or the name with a number after it when another viewpoint has it already. */
  uniqueName(name) {
    const used = new Set(this.views.map((v) => v.name));
    if (!used.has(name)) return name;
    let n = 2;
    while (used.has(`${name} (${n})`)) n++;
    return `${name} (${n})`;
  }

  nextName() {
    const used = new Set(this.views.map((v) => v.name));
    let n = this.views.length + 1;
    while (used.has(`View ${n}`)) n++;
    return `View ${n}`;
  }

  /** Save what is shown now as a new review viewpoint. */
  saveNew(name) {
    const d = this.draft;
    this.draft = null;
    const v = {
      id: uid(), name: name || (d ? this.uniqueName(d.name) : this.nextName()), folder: d?.folder || '', created: new Date().toISOString(),
      camera: this.captureCamera(), section: this.captureSection(),
      // markups copied from a viewpoint of the NWD fit only its own camera
      redlines: d && !this.moved ? d.redlines.map((r) => ({ ...r, points: r.points.slice() })) : [],
      // the comments of a viewpoint copied from a loaded XML file, to reply to
      comments: (d?.comments || []).map((c, i) => ({ id: i + 1, author: c.author, body: c.body, status: c.status || 'new', time: c.time })),
    };
    if (d?.source) v.source = d.source;
    this.views.push(v);
    this.currentId = v.id;
    this.moved = false;
    this.changed = false;
    this.save();
    this.renderList();
    this.renderDetail();
    this.drawOverlay();
    this.did(`Save "${v.name}"`, () => this.removeView(v), () => this.insertView(v, this.views.length), null);
    return v;
  }

  /**
   * A change already made, kept as a step to undo: undo() and redo() change the data; the review is then saved
   * and shown again. view: the viewpoint it is in, opened when the step is undone or done again.
   */
  did(label, undo, redo, view) {
    const wrap = (fn) => () => {
      fn();
      if (view && this.views.includes(view) && view !== this.current) this.open(view.id);
      this.save();
      this.renderList();
      this.renderDetail();
      this.drawOverlay();
    };
    this.history.push({ label, undo: wrap(undo), redo: wrap(redo) });
  }

  removeView(v) {
    const i = this.views.indexOf(v);
    if (i < 0) return -1;
    this.views.splice(i, 1);
    if (this.currentId === v.id) this.currentId = null;
    return i;
  }

  insertView(v, i) {
    if (this.views.includes(v)) return;
    this.views.splice(Math.min(Math.max(0, i), this.views.length), 0, v);
    this.open(v.id);
  }

  /** Make the viewpoint shown now the selected one's camera and section. */
  updateCurrent() {
    const v = this.current;
    if (!v) return;
    if (v.redlines.length && this.moved && !confirm(`The ${v.redlines.length} markup${v.redlines.length > 1 ? 's' : ''} of "${v.name}" were drawn on its old view and will stay where they are on the screen. Update the viewpoint?`)) return;
    const was = { camera: v.camera, section: v.section };
    v.camera = this.captureCamera();
    v.section = this.captureSection();
    const now = { camera: v.camera, section: v.section };
    this.did(`Update "${v.name}"`, () => { Object.assign(v, was); this.reopen(v); }, () => { Object.assign(v, now); this.reopen(v); }, v);
    this.moved = false;
    this.changed = false;
    this.save();
    this.renderList();
    this.renderDetail();
    this.drawOverlay();
    this.toast(`Updated "${v.name}" to the view shown`);
  }

  deleteCurrent() { this.deleteView(this.current); }

  /** Delete a viewpoint, after asking (Ctrl+Z brings it back). */
  deleteView(v) {
    if (!v) return;
    const what = [v.comments.length && `${v.comments.length} comment${v.comments.length > 1 ? 's' : ''}`, v.redlines.length && `${v.redlines.length} markup${v.redlines.length > 1 ? 's' : ''}`].filter(Boolean).join(' and ');
    if (!confirm(`Delete the viewpoint "${v.name}"${what ? ` with its ${what}` : ''}?\n\nCtrl+Z brings it back.`)) return;
    const i = this.removeView(v);
    this.save();
    this.renderList();
    this.renderDetail();
    this.drawOverlay();
    this.did(`Delete "${v.name}"`, () => this.insertView(v, i), () => this.removeView(v), null);
    this.toast(`Deleted "${v.name}" (Ctrl+Z brings it back)`, 4000);
  }

  /** A copy of a viewpoint, with its markups and section (not its comments), just after it. */
  duplicateView(v) {
    if (!v) return;
    const c = clone(v);
    c.id = uid();
    c.name = this.uniqueName(`${v.name} copy`);
    c.comments = [];
    c.created = new Date().toISOString();
    const i = this.views.indexOf(v) + 1;
    this.insertView(c, i);
    this.save();
    this.renderList();
    this.did(`Copy "${v.name}"`, () => this.removeView(c), () => this.insertView(c, i), null);
    this.toast(`Made "${c.name}"`);
  }

  /** A viewpoint's camera or section changed by undo: show it again when it is the one shown. */
  reopen(v) {
    if (v === this.current) { this.applyCamera(v); this.section.set(v.section); this.loader?.load({ quick: false }); }
  }

  /**
   * Look at a clash or a viewpoint of the NWD here without saving it yet (💬 Comment): it becomes a review
   * viewpoint once saved, or when a markup or comment is made on it. view: name, source, folder, camera,
   * section and redlines.
   */
  async showDraft(view) {
    await this.ensureLoaded();
    this.draft = { folder: '', redlines: [], section: null, ...view };
    this.currentId = null;
    this.pendingOpen = null;
    if (this.viewer && this.started && !$('reviewWorkspace').hidden) this.openDraft();
    else this.pendingDraft = true;
  }

  openDraft() {
    const d = this.draft;
    if (!d) return;
    this.currentId = null;
    this.viewer.clear();
    this.viewer.setCamera({ ...d.camera, fit: true, distance: d.camera.focal > 0 ? d.camera.focal : undefined });
    this.moved = false;
    this.section.set(d.section);
    this.changed = false;
    this.pivotSet = false;
    this.drawOverlay();
    this.section.updateGizmo();
    this.renderList();
    this.renderDetail();
    $('rvStatus').textContent = '';
    this.loader.start();
  }

  dropDraft() {
    if (!this.draft) return;
    this.draft = null;
    this.renderDetail();
  }

  markChanged() {
    const on = !!(this.current && (this.moved || this.changed));
    $('rvBack').classList.toggle('attention', !!(this.current && this.moved && this.current.redlines.length));
    for (const b of document.querySelectorAll('#rvDetail [data-act=update]')) b.classList.toggle('attention', on);
  }

  // ---------- markups ----------

  /** A stroke starts: when the view is not a saved viewpoint, it becomes one, as in Navisworks. */
  beginMarkup() {
    if (this.current && !this.moved) return;
    const v = this.saveNew();
    this.toast(`Markups are kept with a viewpoint: saved this view as "${v.name}"`, 4000);
  }

  addRedline(r) {
    const v = this.current;
    if (!v) return;
    v.redlines.push(r);
    this.did('Markup', () => { const i = v.redlines.lastIndexOf(r); if (i >= 0) v.redlines.splice(i, 1); }, () => v.redlines.push(r), v);
    this.save();
    this.drawOverlay();
    this.renderDetail();
    this.renderList();
  }

  eraseRedline(i) {
    const v = this.current;
    if (!v) return;
    const [r] = v.redlines.splice(i, 1);
    this.did('Rub out', () => v.redlines.splice(Math.min(i, v.redlines.length), 0, r), () => { const k = v.redlines.indexOf(r); if (k >= 0) v.redlines.splice(k, 1); }, v);
    this.save();
    this.drawOverlay();
    this.renderDetail();
    this.renderList();
  }

  /** Undo the last step, whatever it was: a move of the view, the section, a markup, hiding, a viewpoint change (Ctrl+Z). */
  undo() {
    const s = this.history.undo();
    if (!s) this.toast('Nothing to undo');
    else if (!s.view) this.toast(`Undone: ${s.label}`, 1500);
  }

  /** Rename a viewpoint (Ctrl+Z puts the old name back). */
  setName(v, text) {
    text = text.trim();
    if (!text || text === v.name) return;
    const was = v.name;
    v.name = text;
    this.did('Rename', () => { v.name = was; }, () => { v.name = text; }, null);
    this.save();
    this.renderList();
    if (v === this.current) this.renderDetail();
  }

  /** Rename a viewpoint where it is listed: Enter keeps the new name, Esc leaves it as it was. */
  rename(id) {
    const v = this.views.find((x) => x.id === id);
    const li = v && document.querySelector(`#rvList [data-view="${CSS.escape(id)}"]`);
    const name = li?.querySelector('.vt-name');
    if (!name) return;
    const box = document.createElement('input');
    box.className = 'vt-rename';
    box.value = v.name;
    box.setAttribute('aria-label', 'Viewpoint name');
    name.replaceChildren(box);
    box.focus();
    box.select();
    let done = false;
    const finish = (keep) => {
      if (done) return;
      done = true;
      if (keep) this.setName(v, box.value);
      this.renderList();
    };
    box.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    };
    box.onblur = () => finish(true);
    box.onclick = (e) => e.stopPropagation();
  }

  /** Do again the step undone (Ctrl+Y). */
  redo() {
    const s = this.history.redo();
    if (!s) this.toast('Nothing to redo');
    else if (!s.view) this.toast(`Done again: ${s.label}`, 1500);
  }

  drawOverlay() {
    const svg = $('rvMarkup');
    const v = this.current || this.draft;
    const on = v && !this.moved && $('rvShowMarkups').checked;
    $('rvBack').classList.toggle('attention', !!(v && this.moved && v.redlines.length));
    if (!on || !this.viewer) { svg.replaceChildren(); return; }
    drawMarkups(svg, v.redlines, this.viewer.frame(), this.viewer.width, this.viewer.height);
  }

  setTool(tool, keepMeasure = false) {
    this.section.stopPicking();
    if (!keepMeasure) this.measure?.stop();
    const select = tool === 'select';
    this.pad?.setTool(select ? null : tool);
    if (this.viewer) this.viewer.selectMode = select;
    $('rvViewer').classList.toggle('selecting', select);
    for (const b of document.querySelectorAll('#rvTools [data-tool]')) b.setAttribute('aria-pressed', String((b.dataset.tool || null) === (tool || null)));
    if (select) {
      this.hint('Click an object to select it and see its properties; Ctrl+click adds or takes away. Drag still turns the view. Esc: clear the selection, then back to moving around.');
      return;
    }
    const hints = {
      cloud: 'Drag a box to draw a revision cloud.', arrow: 'Drag from the tail to the head of the arrow.', line: 'Drag to draw a line.',
      ellipse: 'Drag a box to draw an ellipse.', freehand: 'Drag to draw.', text: 'Click where the text goes, type it, then press Enter.',
      erase: 'Click a markup to rub it out.',
    };
    this.hint(tool ? `${hints[tool]} The middle and right buttons and the wheel still move the view. Esc: back to moving around.` : '');
  }

  hint(text) {
    $('rvHint').textContent = text;
    $('rvHint').hidden = !text;
  }

  // ---------- progress files ----------

  /** What Review shows now, for a progress file (its viewpoints go in the file separately). */
  state() {
    return {
      view: this.currentId, draft: this.draft ? clone(this.draft) : null,
      camera: this.viewer && this.started && this.moved ? this.viewer.cameraState() : null,
      section: this.captureSection(), sectionPanel: this.section.sec.panel,
      tree: this.tree.state(), treeOpen: this.treeOpen,
      detail: detailLevel(), ghost: $('rvGhost').checked, markups: $('rvShowMarkups').checked,
      model: this.model,
    };
  }

  /**
   * Add the review viewpoints of a progress file: new ones are added, and one kept here too is replaced when the
   * file's copy was changed later. Returns how many were added and replaced.
   */
  async mergeViews(list) {
    await this.ensureLoaded();
    let added = 0, replaced = 0;
    const when = (v) => Date.parse(v.modified || v.created || '') || 0;
    for (const v of Array.isArray(list) ? list : []) {
      if (!v?.id || !v.camera) continue;
      const i = this.views.findIndex((x) => x.id === v.id);
      if (i < 0) { this.views.push(v); added++; } else if (when(v) > when(this.views[i])) { this.views[i] = v; replaced++; }
    }
    if (added || replaced) { this.save(); this.renderList(); this.renderDetail(); }
    return { added, replaced };
  }

  /** Show what a progress file kept when Review is next shown. */
  restore(r) {
    if (!r) return;
    this.tree.restore(r.tree);
    this.selectionChanged(false);
    if (typeof r.treeOpen === 'boolean') this.showTree(r.treeOpen);
    if (typeof r.detail === 'string' && r.detail in DETAIL) setDetailLevel(r.detail);
    if (typeof r.ghost === 'boolean') { $('rvGhost').checked = r.ghost; this.viewer?.setOptions({ ghost: r.ghost }); }
    if (typeof r.markups === 'boolean') $('rvShowMarkups').checked = r.markups;
    // the newer models: shown once they are open again (the progress file opens them after this)
    this.wantAfter = r.model === 'after';
    if (this.wantAfter && this.compare?.ready()) { this.wantAfter = false; this.setModel('after'); }
    this.pendingRestore = r;
  }

  async restoreNow(r) {
    await this.ensureLoaded();
    this.viewer.setOptions({ ghost: $('rvGhost').checked });
    if (r.view && this.views.some((v) => v.id === r.view)) this.open(r.view);
    else if (r.draft?.camera) { this.draft = r.draft; this.openDraft(); } else this.home();
    this.section.sec.panel = !!r.sectionPanel;
    this.section.set(r.section);
    if (r.camera) {
      this.viewer.restoreCamera(r.camera);
      this.moved = true;
      this.drawOverlay();
    }
    this.section.updateGizmo();
    this.loader.load({ quick: false });
  }

  // ---------- selecting objects, the selection tree and properties ----------

  get treeOpen() { return !$('rvTreeBody').hidden; }

  /** Show or hide the selection tree (kept for next time). */
  showTree(open) {
    $('rvTreeBody').hidden = !open;
    $('rvTreeBox').classList.toggle('open', open);
    $('rvTreeHead').setAttribute('aria-expanded', String(open));
    $('rvTreeHead').querySelector('.caret').textContent = open ? '▾' : '▸';
    localStorage.setItem('reviewTree', open ? '1' : '0');
    if (open && this.doc) this.tree.ensure();
  }

  /** An object clicked in the view in select mode (frag null: empty space). */
  async onPick({ frag, add }) {
    const token = ++this.propsToken;
    if (frag == null) {
      if (!add) { await this.tree.pick(null, false); $('rvProps').hidden = true; }
      return;
    }
    try {
      if (this.model === 'after') {
        // an object of the newer models: its own properties; the same object in this file's tree is what is selected
        const { detail, before } = await api.getJson(`/api/compare/fragments/${frag}`);
        if (token !== this.propsToken) return;
        this.showPropsDetail(detail, before ? 'after' : 'new');
        if (before) await this.tree.pick(before.node, add, before.path, this.treeOpen);
        return;
      }
      const d = await api.getJson(`/api/fragments/${frag}`);
      if (token !== this.propsToken) return;
      const node = d.path.length ? d.path[d.path.length - 1].node : d.summary.node;
      this.showPropsDetail(d);
      await this.tree.pick(node, add, d.path, this.treeOpen);
    } catch (e) {
      if (token === this.propsToken) this.toast(`This object could not be read: ${e.message}`, 5000);
    }
  }

  /** The selection or what is hidden changed: draw the view again (reload: false, only the count). */
  selectionChanged(reload = true) {
    const n = this.tree.selected.size, steps = this.tree.steps.length;
    $('rvTreeCount').textContent = [n ? `${n.toLocaleString('en')} selected` : '', steps ? 'some hidden' : ''].filter(Boolean).join(' · ');
    if (!reload || !this.loader?.active) return;
    clearTimeout(this.selTimer);
    this.selTimer = setTimeout(() => this.loader.load({ quick: false }), 120);
  }

  async showProps(node) {
    const token = ++this.propsToken;
    try {
      if (this.model === 'after') {
        // the object as it is in the newer models; this file's, when it is not in them
        const m = await api.getJson(`/api/compare/mapped/${node}`);
        if (token !== this.propsToken) return;
        if (m.detail) { this.showPropsDetail(m.detail, 'after'); return; }
        const d = await api.getJson(`/api/nodes/${node}`);
        if (token === this.propsToken) this.showPropsDetail(d, 'gone');
        return;
      }
      const d = await api.getJson(`/api/nodes/${node}`);
      if (token === this.propsToken) this.showPropsDetail(d);
    } catch (e) {
      if (token === this.propsToken) this.toast(`This object could not be read: ${e.message}`, 5000);
    }
  }

  /**
   * The properties panel over the view, for an object (from /api/nodes or /api/fragments). from: 'after' (as it is
   * in the newer models), 'new' (only in the newer models) or 'gone' (this file's, not in the newer models).
   */
  showPropsDetail(d, from = '') {
    const m = d.summary;
    const kv = (k, v) => (v ? `<dt>${k}</dt><dd>${esc(v)}</dd>` : '');
    const id = (k, v) => (v ? `<dt>${k}</dt><dd><span class="id-row"><span>${esc(v)}</span><button class="copy" data-copy="${esc(v)}" data-what="${k}">Copy</button></span></dd>` : '');
    const n = this.tree.selected.size;
    $('rvPropsTitle').textContent = m.label || m.name || d.path?.at(-1)?.name || 'Properties';
    $('rvPropsTitle').title = (d.path || []).map((p) => p.name).join(' › ');
    this.propsData = d;
    const where = {
      after: `As it is in the newer models (${esc(this.compare?.afterName() || 'After')}).`,
      new: 'Only in the newer models: it is not in this file, so it cannot be selected in the tree.',
      gone: 'This file\'s object: it is not in the newer models.',
    }[from];
    const appended = d.appended ? `<p class="props-from after">From an appended file: <b>${esc(d.appended)}</b></p>` : '';
    $('rvPropsBody').innerHTML = `${appended}${where ? `<p class="props-from ${from}">${where}</p>` : ''}${n > 1 ? `<p class="muted small pad">${n.toLocaleString('en')} objects selected; showing the last one picked.</p>` : ''}
      <dl class="kv">${kv('Model file', m.model)}${kv('Category', m.category)}${kv('Family', m.family)}${kv('Type', m.typeName)}${kv('Level', m.level)}${kv('Layer', m.layer)}
      ${id('Element ID', m.elementId)}${id('IFC GUID', m.ifcGuid)}${kv('Workset', d.workset)}</dl>
      <input class="prop-filter" id="rvPropFilter" type="search" placeholder="Filter properties" value="${esc(this.propFilter || '')}">
      <div id="rvPropList">${propsHtml(d.properties || [], this.propFilter || '')}</div>`;
    $('rvProps').hidden = false;
  }

  // ---------- comments ----------

  addComment(body, status) {
    body = body.trim();
    if (!body) return;
    let v = this.current;
    if (!v) {
      v = this.saveNew();
      this.toast(`Comments are kept with a viewpoint: saved this view as "${v.name}"`, 4000);
    }
    const id = Math.max(0, ...v.comments.map((c) => c.id || 0)) + 1;
    const c = { id, author: this.author || 'Reviewer', body, status, time: new Date().toISOString() };
    v.comments.push(c);
    this.did('Comment', () => { const i = v.comments.indexOf(c); if (i >= 0) v.comments.splice(i, 1); }, () => v.comments.push(c), v);
    this.save();
    this.renderDetail();
    this.renderList();
    $('rvCommentText')?.focus();
  }

  // ---------- the list and the details ----------

  renderList(scroll = false) {
    const q = $('rvSearch').value.trim().toLowerCase();
    const match = (v) => !q || [v.name, v.folder, v.source, ...v.comments.map((c) => `${c.author} ${c.body}`), ...v.redlines.map((r) => r.text || '')]
      .join(' ').toLowerCase().includes(q);
    const folders = new Map();
    for (const v of this.views) {
      if (!match(v)) continue;
      const f = v.folder || '';
      if (!folders.has(f)) folders.set(f, []);
      folders.get(f).push(v);
    }
    const order = [];
    const html = [];
    for (const [folder, list] of folders) {
      const closed = folder && this.collapsed.has(folder) && !q;
      if (folder) html.push(`<li class="vt-folder" data-folder="${esc(folder)}"><span class="caret">${closed ? '▸' : '▾'}</span>📁 ${esc(folder)} <span class="muted">(${list.length})</span></li>`);
      if (closed) continue;
      for (const v of list) {
        order.push(v.id);
        const last = v.comments[v.comments.length - 1];
        const badges = [
          last ? `<span class="rv-status st-${esc(last.status)}">${esc(STATUS[last.status] || last.status)}</span>` : '',
          v.comments.length ? `<span title="${v.comments.length} comments">💬${v.comments.length}</span>` : '',
          v.redlines.length ? `<span title="${v.redlines.length} markups">✎${v.redlines.length}</span>` : '',
          v.section ? `<span title="Section ${v.section.mode === 'box' ? 'box' : 'planes'}">✂</span>` : '',
        ].join('');
        html.push(`<li class="vt-view${v.id === this.currentId ? ' selected' : ''}" data-view="${esc(v.id)}" style="padding-left:${folder ? 22 : 8}px" title="${esc(v.name)}">
          <div class="vt-name">${esc(v.name)}</div>${badges ? `<div class="vt-badges">${badges}</div>` : ''}
          ${last ? `<div class="vt-note">${esc(last.author)}: ${esc(last.body)}</div>` : (v.source ? `<div class="vt-note">${esc(v.source)}</div>` : '')}</li>`);
      }
    }
    this.order = order;
    $('rvList').innerHTML = html.join('') || (this.views.length ? '<li class="muted pad">No viewpoints match.</li>' : '');
    $('rvEmpty').hidden = this.views.length > 0;
    const n = this.views.length;
    const comments = this.views.reduce((k, v) => k + v.comments.length, 0);
    $('rvFoot').textContent = n ? `${n} viewpoint${n > 1 ? 's' : ''}, ${comments} comment${comments === 1 ? '' : 's'} · kept on this computer` : '';
    $('rvExport').disabled = !n;
    if (scroll) document.querySelector('#rvList .selected')?.scrollIntoView({ block: 'nearest' });
  }

  renderDetail() {
    const v = this.current;
    const el = $('rvDetail');
    if (!v && this.draft) {
      const d = this.draft;
      el.innerHTML = `<div class="rv-head rv-draft">
        <div class="rv-draft-tag">Not saved yet</div>
        <h3>${esc(d.name)}</h3>
        ${d.source ? `<div class="muted small">From ${esc(d.source)}</div>` : ''}
        <p class="small">Look around first if you like. It is kept as a review viewpoint when you save it, draw a markup or write a comment.</p>
        ${d.comments?.length ? `<div class="section-title">Its comments (kept with it)</div><ul class="comments rv-comments">${d.comments.map((c) => `
          <li class="st-border-${esc(c.status)}"><div class="rv-c-head"><b>${esc(c.author)}</b> <span class="muted small">${date(c.time)}</span> <span class="vi-status st-${esc(c.status)}">${esc(STATUS[c.status] || c.status)}</span></div>
          <div class="rv-c-body">${esc(c.body).replace(/\r?\n/g, '<br>')}</div></li>`).join('')}</ul>` : ''}
        <div class="rv-btns">
          <button class="btn small-btn primary" data-act="new" title="Keep the view shown now as a review viewpoint (N)">Save view</button>
          <button class="btn small-btn" data-act="back" title="Back to the view it started from (V)">Go to view</button>
          <button class="btn small-btn" data-act="drop" title="Leave it unsaved">Discard</button>
        </div>
      </div>${this.commentForm()}`;
      el.querySelector('.rv-btns').onclick = (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'new') { const n = this.saveNew(); this.toast(`Saved as "${n.name}"`); }
        else if (act === 'back') this.openDraft();
        else if (act === 'drop') { this.draft = null; this.moved = true; this.drawOverlay(); this.renderDetail(); }
      };
      this.bindCommentForm();
      return;
    }
    if (!v) {
      el.innerHTML = `<div class="rv-intro">
        <h3>Review</h3>
        <p>Move to what you want to comment on, then:</p>
        <ul><li><b>Save view</b> to keep it as a review viewpoint,</li><li>draw a <b>markup</b> with the tools above the view, or</li><li>write a <b>comment</b> below.</li></ul>
        <p class="muted small">A markup or comment made on a view that is not saved yet saves it first, as Navisworks does.</p>
        <p class="muted small"><b>XML › Export for Navisworks</b> writes the viewpoints with their comments, markups and section cuts. Someone with Navisworks Manage imports it in <i>Saved Viewpoints</i> (right-click › Import Viewpoints) and saves the NWD.</p>
      </div>${this.commentForm()}`;
      this.bindCommentForm();
      return;
    }
    const sec = v.section ? (v.section.mode === 'box' ? 'Section box' : `${v.section.planes.filter((p) => p.enabled).length} section plane${v.section.planes.filter((p) => p.enabled).length === 1 ? '' : 's'}`) : 'None';
    const cam = v.camera.orthographic ? `Orthographic, ${(v.camera.height / this.unit).toFixed(1)} m tall` : `Perspective, ${(v.camera.fov * 180 / Math.PI).toFixed(0)}°`;
    el.innerHTML = `
      <div class="rv-head">
        <label class="rv-name-row" title="The viewpoint's name in Navisworks: click to rename it (or double-click it in the list, or press F2)"><span class="rv-pen" aria-hidden="true">✎</span><input id="rvName" class="rv-name" value="${esc(v.name)}" aria-label="Viewpoint name"></label>
        <label class="rv-folder muted small">Folder <input id="rvFolder" value="${esc(v.folder || '')}" placeholder="none (use / for a folder in a folder)" list="rvFolders"></label>
        <datalist id="rvFolders">${[...new Set(this.views.map((x) => x.folder).filter(Boolean))].map((f) => `<option value="${esc(f)}">`).join('')}</datalist>
        ${v.source ? `<div class="muted small">From ${esc(v.source)}</div>` : ''}
        <div class="rv-btns">
          <button class="btn small-btn" data-act="back" title="Back to this viewpoint (V)">Go to view</button>
          <button class="btn small-btn${this.moved || this.changed ? ' attention' : ''}" data-act="update" title="Keep the camera and section shown now in this viewpoint">Update to this view</button>
          <button class="btn small-btn" data-act="new" title="Save the view shown now as another viewpoint">Save as new</button>
          <button class="btn small-btn danger" data-act="delete" title="Delete this viewpoint">Delete</button>
        </div>
      </div>
      <div class="section-title">Comments</div>
      ${v.comments.length ? `<ul class="comments rv-comments">${v.comments.map((c, i) => `
        <li class="st-border-${esc(c.status)}">
          <div class="rv-c-head"><b>${esc(c.author)}</b> <span class="muted small">${date(c.time)}</span>
            <select data-cstatus="${i}" class="rv-c-status st-${esc(c.status)}" aria-label="Status">${Object.entries(STATUS).map(([k, t]) => `<option value="${k}"${k === c.status ? ' selected' : ''}>${t}</option>`).join('')}</select>
            <button class="rv-x" data-cdel="${i}" title="Delete this comment">×</button></div>
          <div class="rv-c-body">${esc(c.body).replace(/\r?\n/g, '<br>')}</div></li>`).join('')}</ul>` : '<p class="muted pad small">No comments yet.</p>'}
      ${this.commentForm()}
      <div class="section-title">Markups</div>
      ${v.redlines.length ? `<ul class="rv-marks">${v.redlines.map((r, i) => `<li><span class="sw" style="background:${esc(r.color)}"></span>${esc(KIND[r.kind] || r.kind)}${r.text ? `: ${esc(r.text)}` : ''}<button class="rv-x" data-rdel="${i}" title="Delete this markup">×</button></li>`).join('')}</ul>`
        : '<p class="muted pad small">No markups. Pick a tool above the view and draw on it.</p>'}
      <dl class="kv"><dt>Camera</dt><dd>${cam}</dd><dt>Section</dt><dd>${sec}</dd><dt>Made</dt><dd>${date(v.created)}</dd></dl>`;
    el.querySelector('#rvName').onchange = (e) => { this.setName(v, e.target.value); e.target.value = v.name; };
    el.querySelector('#rvName').onkeydown = (e) => {
      if (e.key === 'Enter') e.target.blur();
      else if (e.key === 'Escape') { e.target.value = v.name; e.target.blur(); }
    };
    el.querySelector('#rvFolder').onchange = (e) => {
      v.folder = e.target.value.split('/').map((x) => x.trim()).filter(Boolean).join(' / ');
      this.save(); this.renderList();
    };
    el.querySelector('.rv-btns').onclick = (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'back') this.backToSaved();
      else if (act === 'update') this.updateCurrent();
      else if (act === 'new') { const n = this.saveNew(); this.toast(`Saved as "${n.name}"`); }
      else if (act === 'delete') this.deleteCurrent();
    };
    el.onchange = (e) => {
      const i = e.target.dataset.cstatus;
      if (i == null) return;
      const c = v.comments[Number(i)], was = c.status, now = e.target.value;
      c.status = now;
      e.target.className = `rv-c-status st-${now}`;
      this.did('Comment status', () => { c.status = was; }, () => { c.status = now; }, v);
      this.save();
      this.renderList();
    };
    el.onclick = (e) => {
      const c = e.target.closest('[data-cdel]');
      if (c && confirm('Delete this comment?')) {
        const k = Number(c.dataset.cdel);
        const [gone] = v.comments.splice(k, 1);
        this.did('Delete comment', () => v.comments.splice(Math.min(k, v.comments.length), 0, gone), () => { const j = v.comments.indexOf(gone); if (j >= 0) v.comments.splice(j, 1); }, v);
        this.save(); this.renderDetail(); this.renderList();
        return;
      }
      const r = e.target.closest('[data-rdel]');
      if (r) this.eraseRedline(Number(r.dataset.rdel));
    };
    this.bindCommentForm();
    this.markChanged();
  }

  commentForm() {
    return `<form class="rv-form" id="rvCommentForm">
      <textarea id="rvCommentText" rows="3" placeholder="Write a comment (Ctrl+Enter adds it)"></textarea>
      <div class="rv-form-row">
        <input id="rvAuthor" value="${esc(this.author)}" placeholder="Your name" aria-label="Your name" title="Your name, kept for your next comments">
        <select id="rvCStatus" aria-label="Status">${Object.entries(STATUS).map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</select>
        <button class="btn primary small-btn" type="submit">Add comment</button>
      </div></form>`;
  }

  bindCommentForm() {
    const f = $('rvCommentForm');
    if (!f) return;
    f.onsubmit = (e) => {
      e.preventDefault();
      this.addComment($('rvCommentText').value, $('rvCStatus').value);
    };
    $('rvCommentText').onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); f.requestSubmit(); } };
    $('rvAuthor').onchange = (e) => { this.author = e.target.value.trim(); localStorage.setItem('reviewAuthor', this.author); };
  }

  // ---------- XML ----------

  async exportXml(onlyCurrent, one = null) {
    const views = one ? [one] : onlyCurrent ? [this.current].filter(Boolean) : this.views;
    if (!views.length) { this.toast('There are no review viewpoints to export yet.'); return; }
    this.flush();
    try {
      const name = await api.download('/api/review/export', { views }, 'review.xml');
      this.toast(api.inHost ? `Choose where to save ${name}` : `Saved ${name}`);
    } catch (e) {
      this.toast(`Export failed: ${e.message}`, 6000);
    }
  }

  async importXml(file) {
    try {
      const text = await api.readXmlText(file);
      const data = await api.postText('/api/review/import', text);
      await this.importViews(data.views, file.name);
    } catch (e) {
      this.toast(`Import failed: ${e.message}`, 6000);
    }
  }

  /**
   * Add viewpoints read from a viewpoints XML (imported here, or copied from one loaded in Viewpoints). One already
   * in the review (the same guid: the same file imported again) gets only the comments it lacks.
   */
  async importViews(list, fileName = '') {
    await this.ensureLoaded();
    // copies, so the viewpoints shown in Viewpoints are not changed with the review
    const incoming = JSON.parse(JSON.stringify(list || []));
    if (fileName) for (const v of incoming) v.source ??= fileName;
    let added = 0, comments = 0;
    for (const v of incoming) {
      const same = this.views.find((x) => x.id === v.id);
      if (!same) { this.views.push(v); added++; comments += v.comments.length; continue; }
      const key = (c) => `${c.author}\u0001${c.body}`;
      const have = new Set(same.comments.map(key));
      for (const c of v.comments) {
        if (have.has(key(c))) continue;
        c.id = Math.max(0, ...same.comments.map((x) => x.id || 0)) + 1;
        same.comments.push(c);
        comments++;
      }
      if (!same.redlines.length && v.redlines.length) same.redlines = v.redlines;
    }
    this.save();
    this.renderList();
    this.renderDetail();
    if (!incoming.length) this.toast('That file has no viewpoints.', 5000);
    else this.toast(`Imported ${incoming.length} viewpoint${incoming.length > 1 ? 's' : ''}${fileName ? ` from ${fileName}` : ''}: ${added} new, ${comments} new comment${comments === 1 ? '' : 's'}`, 5000);
    if (added && !this.current) this.open(this.views[this.views.length - added].id);
  }

  // ---------- wiring ----------

  bindUi() {
    for (const b of document.querySelectorAll('#rvModelSeg [data-model]')) b.onclick = () => this.setModel(b.dataset.model);
    $('rvSearch').oninput = () => this.renderList();
    $('rvList').onclick = (e) => {
      const f = e.target.closest('[data-folder]');
      if (f) {
        const k = f.dataset.folder;
        if (this.collapsed.has(k)) this.collapsed.delete(k); else this.collapsed.add(k);
        this.renderList();
        return;
      }
      const v = e.target.closest('[data-view]');
      if (!v || e.target.closest('input')) return;
      // double-click a viewpoint, or press F2, to rename it in the list (the first click has drawn the list
      // again, so the second lands on a new row: a dblclick event would not)
      if (e.detail === 2) this.rename(v.dataset.view); else if (e.detail < 2) this.open(v.dataset.view, false);
    };
    $('rvList').addEventListener('contextmenu', (e) => {
      const li = e.target.closest('[data-view]');
      if (!li || e.target.closest('input')) return;
      this.viewMenu(e, this.views.find((x) => x.id === li.dataset.view));
    });
    $('rvNew').onclick = () => { const v = this.saveNew(); this.toast(`Saved as "${v.name}"`); };
    $('rvExport').onclick = () => this.exportXml(false);
    $('rvExportOne').onclick = () => this.exportXml(true);
    $('rvImport').onclick = () => $('rvImportFile').click();
    $('rvImportFile').onchange = (e) => {
      const f = e.target.files?.[0];
      e.target.value = '';
      if (f) this.importXml(f);
    };

    // tools
    for (const b of document.querySelectorAll('#rvTools [data-tool]')) b.onclick = () => this.setTool(b.dataset.tool || null);

    // the selection tree and properties
    $('rvTreeHead').onclick = (e) => {
      if (e.target.closest('#rvTreeBig')) { this.bigTree(!$('rvTreeBox').classList.contains('big')); return; }
      this.showTree(!this.treeOpen);
    };
    this.bindTreeGrip();
    if (localStorage.getItem('reviewTree') === '1') this.showTree(true);
    for (const b of document.querySelectorAll('#rvTreeBox [data-vis]')) b.onclick = () => this.tree.apply(b.dataset.vis);
    $('rvPropsClose').onclick = () => { $('rvProps').hidden = true; };
    $('rvPropsMini').onclick = () => {
      const mini = $('rvProps').classList.toggle('mini');
      $('rvPropsMini').textContent = mini ? '+' : '–';
      $('rvPropsMini').title = mini ? 'Show the properties again' : 'Make this panel small';
    };
    $('rvProps').addEventListener('input', (e) => {
      if (e.target.id !== 'rvPropFilter' || !this.propsData) return;
      this.propFilter = e.target.value;
      $('rvPropList').innerHTML = propsHtml(this.propsData.properties || [], this.propFilter);
    });
    $('rvProps').addEventListener('click', async (e) => {
      const b = e.target.closest('button.copy');
      if (!b) return;
      try { await navigator.clipboard.writeText(b.dataset.copy); this.toast(`${b.dataset.what} ${b.dataset.copy} copied`); } catch { this.toast('Could not copy; select the text and press Ctrl+C'); }
    });
    $('rvColors').innerHTML = COLORS.map(([c, n], i) => `<button class="swatch" data-color="${c}" style="background:${c}" title="${n}" aria-pressed="${i === 0}"></button>`).join('');
    $('rvColors').onclick = (e) => {
      const b = e.target.closest('[data-color]');
      if (!b) return;
      this.color = b.dataset.color;
      if (this.pad) this.pad.color = this.color;
      for (const x of $('rvColors').children) x.setAttribute('aria-pressed', String(x === b));
    };
    $('rvThick').onchange = (e) => { if (this.pad) this.pad.thickness = Number(e.target.value); };
    $('rvUndo').onclick = () => this.undo();
    $('rvHome').onclick = () => this.home();
    $('rvBack').onclick = () => this.backToSaved();
    $('rvShowMarkups').onchange = () => this.drawOverlay();
    $('rvGhost').onchange = (e) => this.viewer?.setOptions({ ghost: e.target.checked });
    $('rvFull').onclick = () => this.toggleFull?.();
    $('rvPanels').onclick = () => this.togglePanels();

    this.bindSplitters();
    window.addEventListener('pagehide', () => this.flush());
  }

  /** The selection tree fills the panel (the viewpoint list folds away), or shares it again. */
  bigTree(on) {
    if (on && !this.treeOpen) this.showTree(true);
    $('rvTreeBox').classList.toggle('big', on);
    $('rvListPane').classList.toggle('tree-big', on);
    $('rvTreeBig').textContent = on ? '⤡' : '⤢';
    $('rvTreeBig').title = on ? 'Give the viewpoint list its room back' : 'Let the selection tree fill the panel (the viewpoint list folds away)';
    localStorage.setItem('reviewTreeBig', on ? '1' : '0');
  }

  /** Drag the line above the selection tree to make it taller or shorter (kept for next time). */
  bindTreeGrip() {
    const box = $('rvTreeBox'), grip = $('rvTreeGrip'), pane = $('rvListPane');
    const saved = Number(localStorage.getItem('reviewTreeH'));
    if (saved > 0) { box.style.setProperty('--rv-tree-h', `${saved}px`); box.classList.add('sized'); }
    if (localStorage.getItem('reviewTreeBig') === '1') this.bigTree(true);
    grip.onpointerdown = (e) => {
      if (!this.treeOpen) this.showTree(true);
      if (box.classList.contains('big')) this.bigTree(false);
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      grip.classList.add('dragging');
      const bottom = box.getBoundingClientRect().bottom;
      const most = pane.getBoundingClientRect().height - 120;
      grip.onpointermove = (m) => {
        const h = Math.round(Math.min(most, Math.max(140, bottom - m.clientY)));
        box.style.setProperty('--rv-tree-h', `${h}px`);
        box.classList.add('sized');
        localStorage.setItem('reviewTreeH', String(h));
      };
      grip.onpointerup = () => { grip.onpointermove = null; grip.classList.remove('dragging'); };
    };
    grip.ondblclick = () => {
      box.style.removeProperty('--rv-tree-h');
      box.classList.remove('sized');
      localStorage.removeItem('reviewTreeH');
    };
  }

  /** Right-click on a review viewpoint: open, rename, move, update, copy, export or delete it. */
  viewMenu(e, v) {
    if (!v) return;
    const shown = v === this.current;
    showMenu(e, [
      { label: 'Go to view', hint: shown ? 'V' : '', run: () => (shown ? this.backToSaved() : this.open(v.id)) },
      '-',
      { label: 'Rename', hint: 'F2', run: () => this.rename(v.id) },
      { label: 'Move to folder…', run: () => this.moveToFolder(v) },
      { label: 'Update to this view', hint: 'the camera and section shown now', disabled: !shown, run: () => this.updateCurrent() },
      { label: 'Duplicate', run: () => this.duplicateView(v) },
      { label: 'Export for Navisworks…', hint: 'this viewpoint only', run: () => this.exportXml(false, v) },
      '-',
      { label: 'Delete', hint: 'Ctrl+Z brings it back', danger: true, run: () => this.deleteView(v) },
    ], v.name);
  }

  moveToFolder(v) {
    const text = window.prompt('Folder for this viewpoint (empty: none; use / for a folder in a folder):', v.folder || '');
    if (text == null) return;
    const now = text.split('/').map((x) => x.trim()).filter(Boolean).join(' / ');
    const was = v.folder || '';
    if (now === was) return;
    v.folder = now;
    this.did('Move to folder', () => { v.folder = was; }, () => { v.folder = now; }, null);
    this.save();
    this.renderList();
    if (v === this.current) this.renderDetail();
  }

  /** Right-click on a row of the selection tree (already selected): hide, show, zoom to, box around, properties. */
  treeMenu(e, node) {
    const n = this.tree.selected.size;
    const what = n > 1 ? `${n.toLocaleString('en')} selected` : this.tree.rows.get(node)?.name || 'Object';
    const state = this.tree.stateOfNode(node);
    const row = this.tree.rows.get(node);
    showMenu(e, [
      { label: 'Hide', disabled: state === 'hide' && n === 1, run: () => this.tree.apply('hide') },
      { label: 'See-through', disabled: state === 'ghost' && n === 1, run: () => this.tree.apply('ghost') },
      { label: 'Unhide', hint: 'show as it is again', disabled: state === 'show' && n === 1, run: () => this.tree.apply('show') },
      '-',
      { label: 'Hide others', run: () => this.tree.apply('hide-others') },
      { label: 'See-through others', run: () => this.tree.apply('ghost-others') },
      { label: 'Show all', disabled: !this.tree.steps.length, run: () => this.tree.apply('all') },
      '-',
      { label: 'Zoom to', run: () => this.zoomToSelection() },
      { label: 'Section box around', run: () => this.section.boxAround('selection') },
      { label: 'Properties', run: () => this.showProps(node) },
      row?.kids ? '-' : null,
      row?.kids ? { label: row.open ? 'Close branch' : 'Open branch', run: () => this.tree.toggle(node) } : null,
    ], what);
  }

  /** Turn the camera to the objects selected, keeping its direction. */
  async zoomToSelection() {
    try {
      const b = await this.selectionBox();
      if (!b) { this.toast('These objects have no shape to zoom to.', 4000); return; }
      this.viewer.fitModelBox(b);
      this.moved = true;
      this.drawOverlay();
      this.loader?.load({ quick: false });
    } catch (e) { this.toast(e.message, 5000); }
  }

  togglePanels() {
    const ws = $('reviewWorkspace');
    ws.classList.toggle('no-panels');
    localStorage.setItem('reviewPanels', ws.classList.contains('no-panels') ? 'off' : 'on');
    requestAnimationFrame(() => this.viewer?.resize());
  }

  /** Drag the edges of the side panels to make them wider or narrower. */
  bindSplitters() {
    const ws = $('reviewWorkspace');
    for (const side of ['left', 'right']) {
      const saved = Number(localStorage.getItem(`reviewWidth-${side}`));
      if (saved > 0) ws.style.setProperty(`--rv-${side}`, `${saved}px`);
    }
    if (localStorage.getItem('reviewPanels') === 'off') ws.classList.add('no-panels');
    for (const split of ws.querySelectorAll('.rv-split')) {
      split.onpointerdown = (e) => {
        const side = split.dataset.side;
        const r = ws.getBoundingClientRect();
        split.setPointerCapture(e.pointerId);
        split.onpointermove = (m) => {
          const w = side === 'left' ? m.clientX - r.left - 8 : r.right - m.clientX - 8;
          const width = Math.round(Math.min(r.width * 0.45, Math.max(180, w)));
          ws.style.setProperty(`--rv-${side}`, `${width}px`);
          localStorage.setItem(`reviewWidth-${side}`, String(width));
        };
        split.onpointerup = () => { split.onpointermove = null; this.viewer?.resize(); };
      };
      split.ondblclick = () => {
        ws.style.removeProperty(`--rv-${split.dataset.side}`);
        localStorage.removeItem(`reviewWidth-${split.dataset.side}`);
      };
    }
  }

  /** Keys on this screen (none while typing). */
  key(e) {
    const k = e.key.toLowerCase();
    if (e.key === 'Escape') {
      if (this.section.picking) { this.section.stopPicking(); return true; }
      if (this.measure?.escape()) return true;
      if (this.pad?.tool) { this.setTool(null); return true; }
      if (this.viewer?.selectMode) {
        if (this.tree.clearSelection()) { $('rvProps').hidden = true; this.selectionChanged(); } else this.setTool(null);
        return true;
      }
      return false;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); this.move(1); } else if (e.key === 'ArrowUp') { e.preventDefault(); this.move(-1); } else if (k === 'v') this.backToSaved();
    else if (k === 'h') this.home();
    else if (k === 'r' && this.measure) { if (this.measure.active) this.measure.stop(); else this.measure.start(); }
    else if (k === 'p' || k === 'b') this.section.key(e);
    else if (k === 'm') { $('rvShowMarkups').checked = !$('rvShowMarkups').checked; this.drawOverlay(); }
    else if (k === 'n') { const v = this.saveNew(); this.toast(`Saved as "${v.name}"`); }
    else if (k === 't' && !e.repeat && this.compare?.has()) this.setModel(this.model === 'after' ? 'before' : 'after');
    else if (e.key === 'F2' && this.current) this.rename(this.current.id);
    else return false;
    return true;
  }
}
