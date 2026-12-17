// The Review screen: the whole model in a large view, where review viewpoints are made with section
// planes or a box, markups (redlines) and comments. The review of each NWD is kept on this computer and
// exported as Navisworks viewpoints XML, for someone with Navisworks Manage to import into the NWD.
import * as api from './api.js';
import { Viewer3D, copyBox, boxExtent, boxCorners, squareBox } from './viewer3d.js';
import { ViewLoader, showSceneStatus, DETAIL, detailLevel, setDetailLevel } from './loader.js';
import { drawMarkups } from './markup.js';
import { RedlinePad } from './redline.js';
import { SelectionTree } from './seltree.js';
import { propsHtml } from './props.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STATUS = { new: 'New', active: 'Active', approved: 'Approved', resolved: 'Resolved' };
// Navisworks' plane alignments: the normal points to the side kept (Top keeps what is below)
const ALIGN = {
  top: { n: [0, 0, -1], axis: 2, label: 'Height', flip: 'bottom' },
  bottom: { n: [0, 0, 1], axis: 2, label: 'Height', flip: 'top' },
  front: { n: [0, 1, 0], axis: 1, label: 'Y', flip: 'back' },
  back: { n: [0, -1, 0], axis: 1, label: 'Y', flip: 'front' },
  left: { n: [1, 0, 0], axis: 0, label: 'X', flip: 'right' },
  right: { n: [-1, 0, 0], axis: 0, label: 'X', flip: 'left' },
};
const SLOT_ALIGN = ['top', 'bottom', 'front', 'back', 'left', 'right'];
const COLORS = [['#e53935', 'Red'], ['#1e88e5', 'Blue'], ['#43a047', 'Green'], ['#fb8c00', 'Orange'], ['#fdd835', 'Yellow'], ['#212121', 'Black'], ['#ffffff', 'White']];
const KIND = { cloud: 'Cloud', arrow: 'Arrow', line: 'Line', ellipse: 'Ellipse', freehand: 'Freehand', text: 'Text' };
const BOX_FACES = [['top', 2, 1, 'Top'], ['bottom', 2, 0, 'Bottom'], ['back', 1, 1, 'Back (+Y)'], ['front', 1, 0, 'Front (−Y)'], ['right', 0, 1, 'Right (+X)'], ['left', 0, 0, 'Left (−X)']];

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit3 = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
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
    this.undoList = [];
    this.collapsed = new Set();
    this.author = localStorage.getItem('reviewAuthor') || '';
    this.sec = this.emptySection();
    this.tree = new SelectionTree({
      list: $('rvTree'), toast: (t, ms) => this.toast(t, ms),
      onChange: () => this.selectionChanged(),
      onFocus: (node) => this.showProps(node),
    });
    this.bindUi();
  }

  emptySection() { return { mode: 'off', planes: [null, null, null, null, null, null], active: 0, box: null, panel: false, gizmo: 'move' }; }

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
    this.undoList = [];
    this.loaded = false;
    this.started = false;
    this.pendingOpen = null;
    this.sec = this.emptySection();
    this.tree.reset();
    this.propsToken = (this.propsToken || 0) + 1;
    $('rvProps').hidden = true;
    this.selectionChanged(false);
    if (this.treeOpen) this.tree.ensure();
    this.beforeLoader?.stop();
    this.afterLoader?.stop();
    this.model = 'before';
    this.renderModel();
    if (this.viewer) {
      this.viewer.clear();
      this.viewer.setPlaneGizmo(null);
      this.viewer.setSections([], null);
      this.viewer.render();
    }
    $('rvMarkup').replaceChildren();
    this.renderSectionUi();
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
    v.historyKeys = false;   // Ctrl+Z here also undoes markups, in the order things were done (see undo)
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
      l.onBusy = (b) => { if (l === this.loader) $('rvBusy').hidden = !b; };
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
    v.on('planechange', (g) => this.onGizmo(g, false));
    v.on('planedone', (g) => this.onGizmo(g, true));
    v.on('boxchange', (b) => { this.sec.box = b; this.syncBoxUi(); });
    v.on('boxdone', (b) => { this.sec.box = b; this.syncBoxUi(); this.sectionChanged(true); });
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
    const s = this.viewerSection();
    const extra = { planes: s.planes, ...this.tree.request() };
    if (s.box) { const e = boxExtent(s.box); extra.boxMin = e.min; extra.boxMax = e.max; }
    return extra;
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
    this.updateGizmo();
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
    this.sec = this.sectionFrom(v.section, this.sec);
    this.viewer.clear();
    this.applyCamera(v);
    this.applySection(false, true);
    this.changed = false;
    this.pivotSet = false;
    this.renderList(scroll);
    this.renderDetail();
    this.renderSectionUi();
    $('rvStatus').textContent = '';
    this.loader.start();
  }

  applyCamera(v) {
    const c = v.camera;
    this.viewer.setCamera({ ...c, fit: true, distance: c.focal > 0 ? c.focal : undefined });
    this.moved = false;
    this.drawOverlay();
    this.updateGizmo();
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

  captureSection() {
    const s = this.sec;
    if (s.mode === 'planes') {
      const planes = s.planes.filter(Boolean).map((p) => clone(p));
      return planes.length ? { mode: 'planes', planes } : null;
    }
    if (s.mode === 'box' && s.box) return { mode: 'box', boxMin: s.box.min.slice(), boxMax: s.box.max.slice(), boxRotation: s.box.rot ? s.box.rot.slice() : null };
    return null;
  }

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
      redlines: d && !this.moved ? d.redlines.map((r) => ({ ...r, points: r.points.slice() })) : [], comments: [],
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
    return v;
  }

  /** Make the viewpoint shown now the selected one's camera and section. */
  updateCurrent() {
    const v = this.current;
    if (!v) return;
    if (v.redlines.length && this.moved && !confirm(`The ${v.redlines.length} markup${v.redlines.length > 1 ? 's' : ''} of "${v.name}" were drawn on its old view and will stay where they are on the screen. Update the viewpoint?`)) return;
    v.camera = this.captureCamera();
    v.section = this.captureSection();
    this.moved = false;
    this.changed = false;
    this.save();
    this.renderList();
    this.renderDetail();
    this.drawOverlay();
    this.toast(`Updated "${v.name}" to the view shown`);
  }

  deleteCurrent() {
    const v = this.current;
    if (!v) return;
    const what = [v.comments.length && `${v.comments.length} comment${v.comments.length > 1 ? 's' : ''}`, v.redlines.length && `${v.redlines.length} markup${v.redlines.length > 1 ? 's' : ''}`].filter(Boolean).join(' and ');
    if (!confirm(`Delete the viewpoint "${v.name}"${what ? ` with its ${what}` : ''}?`)) return;
    const i = this.views.indexOf(v);
    this.views.splice(i, 1);
    this.currentId = null;
    this.undoList = this.undoList.filter((u) => u.view !== v);
    this.save();
    this.renderList();
    this.renderDetail();
    this.drawOverlay();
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
    this.sec = this.sectionFrom(d.section, this.sec);
    this.viewer.clear();
    this.viewer.setCamera({ ...d.camera, fit: true, distance: d.camera.focal > 0 ? d.camera.focal : undefined });
    this.moved = false;
    this.applySection(false, true);
    this.changed = false;
    this.pivotSet = false;
    this.drawOverlay();
    this.updateGizmo();
    this.renderList();
    this.renderDetail();
    this.renderSectionUi();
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
    this.undoList.push({ view: v, kind: 'add', redline: r, time: performance.now() });
    this.save();
    this.drawOverlay();
    this.renderDetail();
    this.renderList();
  }

  eraseRedline(i) {
    const v = this.current;
    if (!v) return;
    const [r] = v.redlines.splice(i, 1);
    this.undoList.push({ view: v, kind: 'erase', redline: r, index: i, time: performance.now() });
    this.save();
    this.drawOverlay();
    this.renderDetail();
    this.renderList();
  }

  /** Undo the latest step: a markup drawn or rubbed out, or a move of the view (Ctrl+Z). */
  undo() {
    const last = this.undoList.at(-1);
    const view = this.viewer?.lastViewChange || 0;
    if (view && (!last || view > last.time)) { this.viewer.goView(-1); return; }
    const u = this.undoList.pop();
    if (!u) { this.toast('Nothing to undo'); return; }
    if (u.kind === 'add') {
      const i = u.view.redlines.lastIndexOf(u.redline);
      if (i >= 0) u.view.redlines.splice(i, 1);
    } else {
      u.view.redlines.splice(Math.min(u.index, u.view.redlines.length), 0, u.redline);
    }
    if (u.view !== this.current) this.open(u.view.id);
    this.save();
    this.drawOverlay();
    this.renderDetail();
    this.renderList();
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
      const text = box.value.trim();
      if (keep && text && text !== v.name) {
        v.name = text;
        this.save();
        if (v === this.current) this.renderDetail();
      }
      this.renderList();
    };
    box.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    };
    box.onblur = () => finish(true);
    box.onclick = (e) => e.stopPropagation();
  }

  /** Forward again to the view undone (Ctrl+Y). */
  redo() {
    if (!this.viewer?.goView(1)) this.toast('Nothing to redo');
  }

  drawOverlay() {
    const svg = $('rvMarkup');
    const v = this.current || this.draft;
    const on = v && !this.moved && $('rvShowMarkups').checked;
    $('rvBack').classList.toggle('attention', !!(v && this.moved && v.redlines.length));
    if (!on || !this.viewer) { svg.replaceChildren(); return; }
    drawMarkups(svg, v.redlines, this.viewer.frame(), this.viewer.width, this.viewer.height);
  }

  setTool(tool) {
    this.stopPicking();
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
      section: this.captureSection(), sectionPanel: this.sec.panel,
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
    this.sec = this.sectionFrom(r.section, { panel: !!r.sectionPanel, gizmo: this.sec.gizmo });
    if (r.camera) {
      this.viewer.restoreCamera(r.camera);
      this.moved = true;
      this.drawOverlay();
    }
    this.applySection(false, true);
    this.renderSectionUi();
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
    $('rvPropsBody').innerHTML = `${where ? `<p class="props-from ${from}">${where}</p>` : ''}${n > 1 ? `<p class="muted small pad">${n.toLocaleString('en')} objects selected; showing the last one picked.</p>` : ''}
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
    v.comments.push({ id, author: this.author || 'Reviewer', body, status, time: new Date().toISOString() });
    this.save();
    this.renderDetail();
    this.renderList();
    $('rvCommentText')?.focus();
  }

  // ---------- section planes and box ----------

  /** The working section from a viewpoint's (keeping the panel as it is). */
  sectionFrom(section, was) {
    const s = this.emptySection();
    s.panel = was?.panel || false;
    s.gizmo = was?.gizmo || 'move';
    if (section?.mode === 'planes' && section.planes?.length) {
      s.mode = 'planes';
      section.planes.slice(0, 6).forEach((p, i) => { s.planes[i] = clone(p); });
      s.active = Math.max(0, s.planes.findIndex((p) => p?.enabled));
    } else if (section?.mode === 'box' && section.boxMin && section.boxMax) {
      s.mode = 'box';
      s.box = copyBox({ min: section.boxMin, max: section.boxMax, rot: section.boxRotation || null });
    }
    return s;
  }

  /** The cut for the viewer and the scene requests: planes as [point, normal], or a box. */
  viewerSection() {
    const s = this.sec;
    if (s.mode === 'planes') return { planes: s.planes.filter((p) => p?.enabled).map((p) => [...p.point, ...p.normal]), box: null };
    if (s.mode === 'box' && s.box) return { planes: [], box: s.box };
    return { planes: [], box: null };
  }

  /** Apply the section to the view. reload: fetch what it uncovers; whole: rebuild the cut (not just move planes). */
  applySection(reload, whole = false) {
    if (!this.viewer) return;
    const s = this.viewerSection();
    if (!whole && this.sec.mode === 'planes' && !this.viewer.box && (this.viewer.planes?.length || 0) === s.planes.length) this.viewer.movePlanes(s.planes);
    else this.viewer.setSections(s.planes, s.box);
    this.viewer.setBoxEditing(this.sec.mode === 'box' && this.sec.panel);
    this.updateGizmo();
    if (reload) this.loader.load({ quick: false });
  }

  sectionChanged(reload, whole = false) {
    this.applySection(reload, whole);
    if (this.current) { this.changed = true; this.markChanged(); }
    this.renderSectionUi();
  }

  setSectionMode(mode) {
    const s = this.sec;
    if (s.mode === mode && mode !== 'off') { s.panel = !s.panel; this.applySection(false); this.renderSectionUi(); return; }
    s.mode = mode;
    s.panel = mode !== 'off';
    if (mode === 'planes' && !s.planes.some(Boolean)) s.planes[0] = this.newPlane('top');
    if (mode === 'planes' && !s.planes[s.active]) s.active = s.planes.findIndex(Boolean);
    if (mode === 'box' && !s.box) s.box = this.boxAroundView();
    this.sectionChanged(true, true);
  }

  /** A plane of an alignment through what the view looks at. */
  newPlane(alignment) {
    const look = this.viewer.lookAt();
    const a = ALIGN[alignment];
    return { point: look.target.slice(), normal: a ? a.n.slice() : unit3(look.direction), enabled: true, alignment: a ? alignment : 'view' };
  }

  /** A box around what the view looks at, as big as the view shows, within the model. */
  boxAroundView() {
    const look = this.viewer.lookAt();
    const half = Math.max(5 * this.unit, Math.min(60 * this.unit, look.distance * 0.6));
    const min = look.target.map((v) => v - half), max = look.target.map((v) => v + half);
    const b = this.doc?.bounds;
    if (b) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.max(min[k], b.min[k] - this.unit);
        max[k] = Math.min(max[k], b.max[k] + this.unit);
        if (max[k] - min[k] < this.unit) { min[k] = look.target[k] - half; max[k] = look.target[k] + half; }
      }
    }
    return { min, max };
  }

  activePlane() { return this.sec.mode === 'planes' ? this.sec.planes[this.sec.active] : null; }

  updateGizmo() {
    if (!this.viewer) return;
    const p = this.activePlane();
    if (!p || !p.enabled || !this.sec.panel) { if (this.viewer.gizmo) this.viewer.setPlaneGizmo(null); return; }
    const b = this.doc?.bounds;
    const diag = b ? Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) : 100 * this.unit;
    const look = this.viewer.lookAt();
    const size = Math.max(4 * this.unit, Math.min(diag * 0.6, look.distance * 1.4));
    this.viewer.setPlaneGizmo({ point: p.point, normal: p.normal, size, mode: this.sec.gizmo, key: this.sec.active });
  }

  onGizmo(g, done) {
    const p = this.activePlane();
    if (!p) return;
    p.point = g.point;
    p.normal = g.normal;
    if (this.sec.gizmo === 'rotate') p.alignment = 'custom';
    if (done) { this.sectionChanged(true); return; }
    const s = this.viewerSection();
    this.viewer.movePlanes(s.planes);
    this.syncPlaneSlider();
  }

  /** Wait for a click on the model, to lay the plane (or a face of the box) on that surface. */
  startPicking() {
    this.pad?.setTool(null);
    if (this.viewer) this.viewer.selectMode = false;
    $('rvViewer').classList.remove('selecting');
    for (const b of document.querySelectorAll('#rvTools [data-tool]')) b.setAttribute('aria-pressed', String(!b.dataset.tool));
    this.picking = true;
    $('rvViewer').classList.add('picking');
    this.hint(this.sec.mode === 'box'
      ? 'Click a surface of the model: the box turns so that a face lies on it, cutting away the side you look from. Esc: cancel.'
      : 'Click a surface of the model: the plane is laid on it, cutting away the side you look from. Esc: cancel.');
  }

  stopPicking() {
    if (!this.picking) return;
    this.picking = false;
    $('rvViewer').classList.remove('picking');
    this.hint('');
    this.renderSectionUi();
  }

  pickSurface(x, y) {
    const hit = this.viewer.surfaceAt(x, y);
    if (!hit) { this.toast('No surface there: click on the model.'); return; }
    if (this.sec.mode === 'box') {
      this.stopPicking();
      if (!this.sec.box) return;
      this.sec.box = this.viewer.alignedBox(this.sec.box, hit.point, hit.normal);
      this.sectionChanged(true, true);
      return;
    }
    const p = this.activePlane();
    this.stopPicking();
    if (!p) return;
    p.point = hit.point;
    p.normal = hit.normal.map((v) => -v);   // cut away the side looked from
    p.alignment = 'surface';
    p.enabled = true;
    this.sectionChanged(true, true);
  }

  // ---------- the section panel ----------

  renderSectionUi() {
    const s = this.sec;
    for (const b of document.querySelectorAll('[data-sec]')) b.setAttribute('aria-pressed', String(b.dataset.sec === s.mode));
    $('rvSecPanel').hidden = !(s.panel && s.mode !== 'off');
    $('rvSecPanel').classList.toggle('mini', !!this.secMini);
    $('rvSecMini').textContent = this.secMini ? '▢' : '–';
    $('rvSecMini').title = this.secMini ? 'Show the whole panel' : 'Make this panel small: the arrows stay in the view, to drag';
    $('rvPlanesUi').hidden = s.mode !== 'planes' || !!this.secMini;
    $('rvBoxUi').hidden = s.mode !== 'box' || !!this.secMini;
    $('rvBringHere').hidden = s.mode !== 'planes';
    $('rvSecTitle').textContent = s.mode === 'box' ? 'Section box' : 'Section planes';
    // made small: the planes to choose from and how the arrow works, on one line
    const mini = $('rvSecMiniRow');
    mini.hidden = !this.secMini;
    if (this.secMini && s.mode === 'planes') {
      mini.innerHTML = s.planes.map((p, i) => `<button class="sec-tab${p?.enabled ? ' on' : ''}${p && !p.enabled ? ' off' : ''}" data-slot="${i}" aria-pressed="${i === s.active}" title="Plane ${i + 1}">${i + 1}</button>`).join('')
        + `<span class="seg"><button class="tool" data-gz="move" aria-pressed="${s.gizmo === 'move'}" title="Drag the arrow to move the plane">Move</button><button class="tool" data-gz="rotate" aria-pressed="${s.gizmo === 'rotate'}" title="Drag a ring to turn the plane">Rotate</button></span>`;
    } else if (this.secMini) {
      mini.innerHTML = `<span class="muted small">Drag a handle in the view to move a face.</span>`;
    }
    for (const b of document.querySelectorAll('[data-handles]')) b.setAttribute('aria-pressed', String(b.dataset.handles === Viewer3D.handleStyle));
    if (s.mode === 'box') $('rvBoxSquare').disabled = !s.box?.rot;
    if (s.mode === 'planes') {
      $('rvPlaneTabs').innerHTML = s.planes.map((p, i) =>
        `<button class="sec-tab${p?.enabled ? ' on' : ''}${p && !p.enabled ? ' off' : ''}" data-slot="${i}" aria-pressed="${i === s.active}" title="Plane ${i + 1}${p ? (p.enabled ? ' (cutting)' : ' (off)') : ' (not used)'}">${i + 1}</button>`).join('');
      const p = s.planes[s.active];
      $('rvPlaneNo').textContent = String(s.active + 1);
      $('rvPlaneOn').checked = !!p?.enabled;
      const sel = $('rvPlaneAlign');
      sel.value = this.picking ? 'surface' : (p?.alignment && sel.querySelector(`option[value="${p.alignment}"]`) ? p.alignment : 'custom');
      for (const id of ['rvPlaneAlign', 'rvPlanePos', 'rvPlaneFlip', 'rvGizmoMove', 'rvGizmoRotate']) $(id).disabled = !p;
      $('rvGizmoMove').setAttribute('aria-pressed', String(s.gizmo === 'move'));
      $('rvGizmoRotate').setAttribute('aria-pressed', String(s.gizmo === 'rotate'));
      this.syncPlaneSlider();
    } else if (s.mode === 'box') {
      this.syncBoxUi();
    }
  }

  /** The slider moves the plane: along its axis for Top, Bottom and the rest, else along its normal. */
  planeSlider(p) {
    const a = ALIGN[p.alignment];
    const dir = a ? [0, 0, 0].map((_, k) => (k === a.axis ? 1 : 0)) : unit3(p.normal);
    const b = this.doc?.bounds;
    let lo = -100 * this.unit, hi = 100 * this.unit;
    if (b) {
      const vals = [];
      for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) vals.push(dot([x, y, z], dir));
      lo = Math.min(...vals); hi = Math.max(...vals);
      const pad = (hi - lo) * 0.02 + this.unit;
      lo -= pad; hi += pad;
    }
    const value = dot(p.point, dir);
    return { dir, lo: Math.min(lo, value), hi: Math.max(hi, value), value, label: a ? a.label : 'Along' };
  }

  syncPlaneSlider() {
    const p = this.activePlane();
    const r = $('rvPlanePos');
    if (!p) { $('rvPlanePosVal').textContent = ''; return; }
    const s = this.planeSlider(p);
    r.min = String(s.lo); r.max = String(s.hi); r.value = String(s.value);
    $('rvPlaneAxis').textContent = s.label;
    $('rvPlanePosVal').textContent = `${(s.value / this.unit).toFixed(2)} m`;
  }

  setPlanePosition(value, done) {
    const p = this.activePlane();
    if (!p) return;
    const s = this.planeSlider(p);
    const d = value - s.value;
    p.point = p.point.map((v, k) => v + s.dir[k] * d);
    $('rvPlanePosVal').textContent = `${(value / this.unit).toFixed(2)} m`;
    if (done) { this.sectionChanged(true); return; }
    this.viewer.movePlanes(this.viewerSection().planes);
    this.updateGizmo();
  }

  setAlignment(al) {
    const s = this.sec;
    let p = s.planes[s.active];
    if (!p) p = s.planes[s.active] = this.newPlane(SLOT_ALIGN[s.active]);
    if (al === 'surface') { this.startPicking(); this.renderSectionUi(); return; }
    this.stopPicking();
    const look = this.viewer.lookAt();
    if (ALIGN[al]) {
      p.normal = ALIGN[al].n.slice();
      // keep where it cuts along its axis when only its side changes, else go through what the view looks at
      if (!(ALIGN[p.alignment] && ALIGN[p.alignment].axis === ALIGN[al].axis)) p.point = look.target.slice();
    } else if (al === 'view') {
      p.normal = unit3(look.direction);
      p.point = look.target.slice();
    }
    p.alignment = al;
    p.enabled = true;
    this.sectionChanged(true, true);
  }

  syncBoxUi() {
    const box = this.sec.box;
    if (!box) return;
    const b = this.doc?.bounds;
    // a turned box: its faces move along its own axes, over what the model spans along them
    const along = (axis) => {
      if (!b) return null;
      const a = boxCorners({ min: [0, 0, 0], max: [axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0], rot: box.rot }).at(-1);
      const v = boxCorners(b).map((c) => dot(c, a));
      return { min: Math.min(...v), max: Math.max(...v) };
    };
    for (const [face, axis, side] of BOX_FACES) {
      const r = $(`rvBox-${face}`);
      if (!r) continue;
      const span = box.rot ? along(axis) : b && { min: b.min[axis], max: b.max[axis] };
      let lo = span ? span.min : box.min[axis] - 50 * this.unit, hi = span ? span.max : box.max[axis] + 50 * this.unit;
      const pad = (hi - lo) * 0.05 + this.unit;
      lo = Math.min(lo - pad, box.min[axis]); hi = Math.max(hi + pad, box.max[axis]);
      r.min = String(lo); r.max = String(hi);
      const v = side ? box.max[axis] : box.min[axis];
      r.value = String(v);
      $(`rvBoxVal-${face}`).textContent = `${(v / this.unit).toFixed(2)} m`;
    }
  }

  setBoxFace(face, value, done) {
    const box = this.sec.box;
    if (!box) return;
    const [, axis, side] = BOX_FACES.find((f) => f[0] === face);
    const least = 0.02 * this.unit;
    if (side) box.max[axis] = Math.max(box.min[axis] + least, value); else box.min[axis] = Math.min(box.max[axis] - least, value);
    this.viewer.moveBox(box);
    $(`rvBoxVal-${face}`).textContent = `${((side ? box.max[axis] : box.min[axis]) / this.unit).toFixed(2)} m`;
    if (done) this.sectionChanged(true);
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
    el.querySelector('#rvName').onchange = (e) => { v.name = e.target.value.trim() || v.name; e.target.value = v.name; this.save(); this.renderList(); };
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
      v.comments[Number(i)].status = e.target.value;
      e.target.className = `rv-c-status st-${e.target.value}`;
      this.save();
      this.renderList();
    };
    el.onclick = (e) => {
      const c = e.target.closest('[data-cdel]');
      if (c && confirm('Delete this comment?')) { v.comments.splice(Number(c.dataset.cdel), 1); this.save(); this.renderDetail(); this.renderList(); return; }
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

  async exportXml(onlyCurrent) {
    const views = onlyCurrent ? [this.current].filter(Boolean) : this.views;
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
      const text = await file.text();
      const data = await api.postText('/api/review/import', text);
      let added = 0, comments = 0;
      for (const v of data.views) {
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
      if (!data.views.length) this.toast('That file has no viewpoints.', 5000);
      else this.toast(`Imported ${data.views.length} viewpoint${data.views.length > 1 ? 's' : ''}: ${added} new, ${comments} new comment${comments === 1 ? '' : 's'}`, 5000);
      if (added && !this.current) this.open(this.views[this.views.length - added].id);
    } catch (e) {
      this.toast(`Import failed: ${e.message}`, 6000);
    }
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
    $('rvTreeHead').onclick = () => this.showTree(!this.treeOpen);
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

    // section
    for (const b of document.querySelectorAll('[data-sec]')) b.onclick = () => this.setSectionMode(b.dataset.sec);
    $('rvSecClose').onclick = () => { this.sec.panel = false; this.stopPicking(); this.applySection(false); this.renderSectionUi(); };
    $('rvSecMini').onclick = () => { this.secMini = !this.secMini; localStorage.setItem('reviewSecMini', this.secMini ? '1' : ''); this.renderSectionUi(); };
    this.secMini = localStorage.getItem('reviewSecMini') === '1';
    $('rvBringHere').onclick = () => {
      if (!this.viewer?.bringGizmo()) this.toast('Turn a plane on first.');
    };
    $('rvSecMiniRow').onclick = (e) => {
      const t = e.target.closest('[data-slot]');
      if (t) { $('rvPlaneTabs').querySelector(`[data-slot="${t.dataset.slot}"]`)?.click(); return; }
      const g = e.target.closest('[data-gz]');
      if (g) { this.sec.gizmo = g.dataset.gz; this.updateGizmo(); this.renderSectionUi(); }
    };
    for (const b of document.querySelectorAll('[data-handles]')) {
      b.onclick = (e) => { e.preventDefault(); Viewer3D.handleStyle = b.dataset.handles; this.renderSectionUi(); };
    }
    $('rvBoxAlign').onclick = () => { if (this.sec.box) this.startPicking(); };
    $('rvBoxSquare').onclick = () => {
      if (!this.sec.box?.rot) return;
      this.sec.box = squareBox(this.sec.box);
      this.sectionChanged(true, true);
    };
    $('rvPlaneTabs').onclick = (e) => {
      const b = e.target.closest('[data-slot]');
      if (!b) return;
      const i = Number(b.dataset.slot);
      this.stopPicking();
      this.sec.active = i;
      if (!this.sec.planes[i]) { this.sec.planes[i] = this.newPlane(SLOT_ALIGN[i]); this.sectionChanged(true, true); return; }
      this.updateGizmo();
      this.renderSectionUi();
    };
    $('rvPlaneOn').onchange = (e) => {
      const s = this.sec;
      if (!s.planes[s.active]) s.planes[s.active] = this.newPlane(SLOT_ALIGN[s.active]);
      s.planes[s.active].enabled = e.target.checked;
      this.sectionChanged(true, true);
    };
    $('rvPlaneAlign').onchange = (e) => this.setAlignment(e.target.value);
    $('rvPlanePos').oninput = (e) => this.setPlanePosition(Number(e.target.value), false);
    $('rvPlanePos').onchange = (e) => this.setPlanePosition(Number(e.target.value), true);
    $('rvPlaneFlip').onclick = () => {
      const p = this.activePlane();
      if (!p) return;
      p.normal = p.normal.map((v) => -v);
      if (ALIGN[p.alignment]) p.alignment = ALIGN[p.alignment].flip;
      this.sectionChanged(true, true);
    };
    $('rvGizmoMove').onclick = () => { this.sec.gizmo = 'move'; this.updateGizmo(); this.renderSectionUi(); };
    $('rvGizmoRotate').onclick = () => { this.sec.gizmo = 'rotate'; this.updateGizmo(); this.renderSectionUi(); };
    $('rvBoxFaces').innerHTML = BOX_FACES.map(([face, , , label]) =>
      `<label class="bp-slider"><span>${label}</span><input type="range" id="rvBox-${face}" step="any"><output id="rvBoxVal-${face}"></output></label>`).join('');
    for (const [face] of BOX_FACES) {
      $(`rvBox-${face}`).oninput = (e) => this.setBoxFace(face, Number(e.target.value), false);
      $(`rvBox-${face}`).onchange = (e) => this.setBoxFace(face, Number(e.target.value), true);
    }
    $('rvBoxView').onclick = () => { this.sec.box = this.boxAroundView(); this.sectionChanged(true, true); };
    $('rvBoxModel').onclick = () => {
      const b = this.doc?.bounds;
      if (!b) return;
      this.sec.box = { min: b.min.map((v) => v - this.unit), max: b.max.map((v) => v + this.unit) };
      this.sectionChanged(true, true);
    };

    // a click on the model while choosing a surface for the plane
    const host = $('rvViewer');
    let down = null;
    host.addEventListener('pointerdown', (e) => {
      if (!this.picking || e.button !== 0 || e.target !== $('rvCanvas')) return;
      e.preventDefault();
      e.stopPropagation();
      down = { x: e.clientX, y: e.clientY };
    }, { capture: true });
    host.addEventListener('pointerup', (e) => {
      if (!this.picking || !down || e.button !== 0) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5;
      down = null;
      if (moved) return;
      const r = $('rvCanvas').getBoundingClientRect();
      this.pickSurface(e.clientX - r.left, e.clientY - r.top);
    }, { capture: true });

    this.bindSplitters();
    window.addEventListener('pagehide', () => this.flush());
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
      if (this.picking) { this.stopPicking(); return true; }
      if (this.pad?.tool) { this.setTool(null); return true; }
      if (this.viewer?.selectMode) {
        if (this.tree.clearSelection()) { $('rvProps').hidden = true; this.selectionChanged(); } else this.setTool(null);
        return true;
      }
      return false;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); this.move(1); } else if (e.key === 'ArrowUp') { e.preventDefault(); this.move(-1); } else if (k === 'v') this.backToSaved();
    else if (k === 'h') this.home();
    else if (k === 'p') this.setSectionMode(this.sec.mode === 'planes' ? 'off' : 'planes');
    else if (k === 'b') this.setSectionMode(this.sec.mode === 'box' ? 'off' : 'box');
    else if (k === 'm') { $('rvShowMarkups').checked = !$('rvShowMarkups').checked; this.drawOverlay(); }
    else if (k === 'n') { const v = this.saveNew(); this.toast(`Saved as "${v.name}"`); }
    else if (k === 't' && !e.repeat && this.compare?.has()) this.setModel(this.model === 'after' ? 'before' : 'after');
    else if (e.key === 'F2' && this.current) this.rename(this.current.id);
    else return false;
    return true;
  }
}
