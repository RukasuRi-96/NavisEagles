// The Review screen: the whole model in a large view, where review viewpoints are made with section
// planes or a box, markups (redlines) and comments. The review of each NWD is kept on this computer and
// exported as Navisworks viewpoints XML, for someone with Navisworks Manage to import into the NWD.
import * as api from './api.js';
import { Viewer3D } from './viewer3d.js';
import { ViewLoader, sceneStatus, DETAIL } from './loader.js';
import { drawMarkups } from './markup.js';
import { RedlinePad } from './redline.js';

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
  /** toast(text, ms); onCount(n): the number of review viewpoints changed; toggleFull(): full screen on or off. */
  constructor({ toast, onCount, toggleFull }) {
    Object.assign(this, { toast, onCount, toggleFull });
    this.views = [];
    this.currentId = null;
    this.moved = false;
    this.changed = false;          // the section was changed since the viewpoint was opened
    this.loaded = false;
    this.undoList = [];
    this.collapsed = new Set();
    this.author = localStorage.getItem('reviewAuthor') || '';
    this.sec = this.emptySection();
    this.bindUi();
  }

  emptySection() { return { mode: 'off', planes: [null, null, null, null, null, null], active: 0, box: null, panel: false, gizmo: 'move' }; }

  get current() { return this.views.find((v) => v.id === this.currentId) || null; }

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
    this.loader?.stop();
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
      body: JSON.stringify({ version: 1, views: this.views }),
    }).then(async (r) => {
      if (!r.ok) this.toast(`The review could not be saved: ${(await r.json().catch(() => ({}))).error || r.statusText}`, 6000);
    }, (e) => this.toast(`The review could not be saved: ${e.message}`, 6000));
  }

  // ---------- showing the screen ----------

  async show() {
    if (!this.viewer) this.makeViewer();
    this.viewer.resize();
    await this.ensureLoaded();
    if (this.pendingOpen) {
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
  }

  hide() {
    this.loader?.stop();
    this.flush();
  }

  makeViewer() {
    const v = this.viewer = new Viewer3D($('rvCanvas'));
    v.setOptions({ colours: true, highlight: true, ghost: $('rvGhost').checked });
    this.loader = new ViewLoader(v, 'review', () => this.sceneExtra());
    this.loader.budget = () => DETAIL[$('rvDetailLevel').value] || DETAIL.high;
    this.loader.onScene = (scene, full) => {
      $('rvStatus').textContent = sceneStatus(scene.info);
      if (full && !this.pivotSet && scene.info.focus > 0 && !this.current?.camera?.focal) { v.setPivotDistance(scene.info.focus); this.pivotSet = true; }
    };
    this.loader.onBusy = (b) => { $('rvBusy').hidden = !b; };
    this.loader.onError = (e) => this.toast(e.message, 5000);
    v.on('moved', () => {
      if (!this.moved) { this.moved = true; this.drawOverlay(); this.markChanged(); }
    });
    v.on('resize', () => {
      if (this.current && !this.moved) this.applyCamera(this.current);
      this.drawOverlay();
    });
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
    const extra = { planes: s.planes };
    if (s.box) { extra.boxMin = s.box.min; extra.boxMax = s.box.max; }
    return extra;
  }

  /** The whole model, from above at an angle. */
  home() {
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

  // ---------- viewpoints ----------

  open(id, scroll = true) {
    const v = this.views.find((x) => x.id === id);
    if (!v) return;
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
    if (s.mode === 'box' && s.box) return { mode: 'box', boxMin: s.box.min.slice(), boxMax: s.box.max.slice() };
    return null;
  }

  nextName() {
    const used = new Set(this.views.map((v) => v.name));
    let n = this.views.length + 1;
    while (used.has(`View ${n}`)) n++;
    return `View ${n}`;
  }

  /** Save what is shown now as a new review viewpoint. */
  saveNew(name) {
    const v = {
      id: uid(), name: name || this.nextName(), folder: '', created: new Date().toISOString(),
      camera: this.captureCamera(), section: this.captureSection(), redlines: [], comments: [],
    };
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
   * Add a viewpoint made elsewhere (from a clash, or a viewpoint of the NWD) and open it when the screen
   * shows. view: { name, camera, section?, redlines?, source?, clash?, folder? }.
   */
  async addView(view) {
    await this.ensureLoaded();
    const v = {
      id: uid(), folder: '', created: new Date().toISOString(), redlines: [], comments: [], section: null, ...view,
    };
    this.views.push(v);
    this.currentId = v.id;
    this.pendingOpen = v.id;
    this.save();
    this.renderList();
    this.renderDetail();
    return v;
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
    this.undoList.push({ view: v, kind: 'add', redline: r });
    this.save();
    this.drawOverlay();
    this.renderDetail();
    this.renderList();
  }

  eraseRedline(i) {
    const v = this.current;
    if (!v) return;
    const [r] = v.redlines.splice(i, 1);
    this.undoList.push({ view: v, kind: 'erase', redline: r, index: i });
    this.save();
    this.drawOverlay();
    this.renderDetail();
    this.renderList();
  }

  undo() {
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

  drawOverlay() {
    const svg = $('rvMarkup');
    const v = this.current;
    const on = v && !this.moved && $('rvShowMarkups').checked;
    $('rvBack').classList.toggle('attention', !!(v && this.moved && v.redlines.length));
    if (!on || !this.viewer) { svg.replaceChildren(); return; }
    drawMarkups(svg, v.redlines, this.viewer.frame(), this.viewer.width, this.viewer.height);
  }

  setTool(tool) {
    this.stopPicking();
    this.pad?.setTool(tool);
    for (const b of document.querySelectorAll('#rvTools [data-tool]')) b.setAttribute('aria-pressed', String((b.dataset.tool || null) === (tool || null)));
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
      s.box = { min: section.boxMin.slice(), max: section.boxMax.slice() };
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
    this.viewer.setPlaneGizmo({ point: p.point, normal: p.normal, size, mode: this.sec.gizmo });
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

  /** Wait for a click on the model, to lay the plane on that surface. */
  startPicking() {
    this.pad?.setTool(null);
    for (const b of document.querySelectorAll('#rvTools [data-tool]')) b.setAttribute('aria-pressed', String(!b.dataset.tool));
    this.picking = true;
    $('rvViewer').classList.add('picking');
    this.hint('Click a surface of the model: the plane is laid on it, cutting away the side you look from. Esc: cancel.');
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
    $('rvPlanesUi').hidden = s.mode !== 'planes';
    $('rvBoxUi').hidden = s.mode !== 'box';
    $('rvSecTitle').textContent = s.mode === 'box' ? 'Section box' : 'Section planes';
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
    for (const [face, axis, side] of BOX_FACES) {
      const r = $(`rvBox-${face}`);
      if (!r) continue;
      let lo = b ? b.min[axis] : box.min[axis] - 50 * this.unit, hi = b ? b.max[axis] : box.max[axis] + 50 * this.unit;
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
        <input id="rvName" class="rv-name" value="${esc(v.name)}" aria-label="Viewpoint name" title="The viewpoint's name in Navisworks">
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
    el.querySelector('#rvName').onchange = (e) => { v.name = e.target.value.trim() || v.name; this.save(); this.renderList(); };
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
      if (v) this.open(v.dataset.view, false);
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
    const detail = $('rvDetailLevel');
    detail.value = DETAIL[localStorage.getItem('reviewDetail')] ? localStorage.getItem('reviewDetail') : 'high';
    detail.onchange = () => { localStorage.setItem('reviewDetail', detail.value); if (this.viewer) this.loader.load({ quick: false }); };
    $('rvFull').onclick = () => this.toggleFull?.();
    $('rvPanels').onclick = () => this.togglePanels();

    // section
    for (const b of document.querySelectorAll('[data-sec]')) b.onclick = () => this.setSectionMode(b.dataset.sec);
    $('rvSecClose').onclick = () => { this.sec.panel = false; this.stopPicking(); this.applySection(false); this.renderSectionUi(); };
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
      return false;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); this.move(1); } else if (e.key === 'ArrowUp') { e.preventDefault(); this.move(-1); } else if (k === 'v') this.backToSaved();
    else if (k === 'h') this.home();
    else if (k === 'p') this.setSectionMode(this.sec.mode === 'planes' ? 'off' : 'planes');
    else if (k === 'b') this.setSectionMode(this.sec.mode === 'box' ? 'off' : 'box');
    else if (k === 'm') { $('rvShowMarkups').checked = !$('rvShowMarkups').checked; this.drawOverlay(); }
    else if (k === 'n') { const v = this.saveNew(); this.toast(`Saved as "${v.name}"`); }
    else return false;
    return true;
  }
}
