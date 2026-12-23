// Section planes and a section box for a 3D view, and the panel that sets them: the same in the Clashes,
// Viewpoints and Review screens. Up to six planes (Navisworks' alignments, turned with the gizmo or laid on a
// surface), or a box whose faces are dragged by their arrows in the view, put around something, or turned onto
// a surface. The panel starts small each time it opens; the arrows stay in the view to drag.
import { Viewer3D, copyBox, boxExtent, squareBox } from './viewer3d.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit3 = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const clone = (o) => JSON.parse(JSON.stringify(o));

// Navisworks' plane alignments: the normal points to the side kept (Top keeps what is below)
export const ALIGN = {
  top: { n: [0, 0, -1], axis: 2, label: 'Height', flip: 'bottom' },
  bottom: { n: [0, 0, 1], axis: 2, label: 'Height', flip: 'top' },
  front: { n: [0, 1, 0], axis: 1, label: 'Y', flip: 'back' },
  back: { n: [0, -1, 0], axis: 1, label: 'Y', flip: 'front' },
  left: { n: [1, 0, 0], axis: 0, label: 'X', flip: 'right' },
  right: { n: [-1, 0, 0], axis: 0, label: 'X', flip: 'left' },
};
export const SLOT_ALIGN = ['top', 'bottom', 'front', 'back', 'left', 'right'];

export const emptySection = () => ({ mode: 'off', planes: [null, null, null, null, null, null], active: 0, box: null, panel: false, gizmo: 'move' });

/**
 * A working section from a saved one ({ mode: 'planes', planes: [{ point, normal, enabled, alignment }] } or
 * { mode: 'box', boxMin, boxMax, boxRotation }), keeping whether the panel is open and how the gizmo works.
 */
export function sectionFrom(section, was) {
  const s = emptySection();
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

/** A working section as it is saved (null: no cut). */
export function captureSection(s) {
  if (s.mode === 'planes') {
    const planes = s.planes.filter(Boolean).map((p) => clone(p));
    return planes.length ? { mode: 'planes', planes } : null;
  }
  if (s.mode === 'box' && s.box) return { mode: 'box', boxMin: s.box.min.slice(), boxMax: s.box.max.slice(), boxRotation: s.box.rot ? s.box.rot.slice() : null };
  return null;
}

/** Planes given as [px, py, pz, nx, ny, nz] (a Navisworks viewpoint's) as a working section's. */
export function planesSection(planes) {
  return planes?.length ? { mode: 'planes', planes: planes.slice(0, 6).map((p) => ({ point: p.slice(0, 3), normal: p.slice(3, 6), enabled: true, alignment: 'custom' })) } : null;
}

const PANEL = `
<div class="sec-panel box-panel" hidden>
  <div class="bp-head"><b data-r="title">Section planes</b>
    <button class="tool small-tool" data-r="bring" title="Bring the arrow into the middle of the view, when it is out of sight">⌖ Bring here</button>
    <button class="bp-close" data-r="mini">▢</button>
    <button class="bp-close" data-r="close" title="Hide this panel and the arrows (the cut stays; Section › Off takes it away)">×</button></div>
  <div class="sec-mini-row" data-r="miniRow"></div>
  <div data-r="planesUi" hidden>
    <div class="sec-tabs" data-r="tabs" role="group" aria-label="Planes"></div>
    <label class="sec-row"><input type="checkbox" data-r="planeOn"> Plane <span data-r="planeNo">1</span> cuts the model</label>
    <label class="sec-row"><span>Alignment</span>
      <select data-r="align">
        <option value="top">Top (cut away above)</option>
        <option value="bottom">Bottom (cut away below)</option>
        <option value="front">Front</option>
        <option value="back">Back</option>
        <option value="left">Left</option>
        <option value="right">Right</option>
        <option value="view">Align to view</option>
        <option value="surface">Align to surface (click it)</option>
        <option value="custom" hidden>Turned</option>
      </select></label>
    <label class="bp-slider"><span data-r="axis">Height</span><input type="range" data-r="pos" step="any"><output data-r="posVal"></output></label>
    <div class="sec-row">
      <div class="seg"><button class="tool" data-gz="move" aria-pressed="true" title="Drag the blue arrow in the view to move the plane">Move</button><button class="tool" data-gz="rotate" aria-pressed="false" title="Drag a ring in the view to turn the plane">Rotate</button></div>
      <button class="tool" data-r="flip" title="Keep the other side of the plane">⇅ Flip</button>
    </div>
    <p class="muted small">Drag the blue arrow in the view to move the plane, or a ring to turn it (Rotate). Each of the six planes can cut at once.</p>
  </div>
  <div data-r="boxUi" hidden>
    <div class="sec-row sec-around"><span>Box around</span><span class="sec-btns" data-r="around"></span></div>
    <label class="sec-row" data-r="marginRow" hidden><span>Space around it</span><select data-r="margin"></select></label>
    <div class="sec-row"><button class="tool" data-r="alignBox" title="Click a surface of the model: the box turns so that a face lies on it, cutting away the side you look from">Align to surface</button><button class="tool" data-r="square" title="Turn the box back square to the model">Square to model</button></div>
    <label class="sec-row" title="How the handles on the faces of the box look">Handles
      <span class="seg"><button class="tool" data-handles="arrows" aria-pressed="true">➜ Arrows</button><button class="tool" data-handles="dots" aria-pressed="false">■ Dots</button></span></label>
    <p class="muted small">Drag an arrow in the view to move that face of the box in or out; the other faces stay.</p>
  </div>
</div>`;

export class SectionTool {
  /**
   * host: the element the panel is put in (over the view); seg: the element with the Section Off / Planes / Box
   * buttons ([data-sec]); below(): an element the panel goes under (the view's tools), or null.
   * viewer(): the view (null until made); others(): views that show the same cut (the newer models side by side).
   * unit(): model units per metre; bounds(): the model's { min, max }.
   * onChange({ reload, live }): the cut changed. reload: load what it uncovers; live: it is being dragged.
   * onEdit(): the person changed the cut (not set() from a viewpoint). onPickStart(): a surface is to be clicked.
   * undo(): the screen's list of steps to undo, where each change of the cut is kept.
   * defaultBox(): the box when Box is chosen with none yet (else one around what the view looks at).
   * around: [{ key, label, title, box() }]: more "Box around" choices (the clash, the selection), box() giving a
   * box (or a promise of one), or null when there is nothing to put it around.
   * margin: { choices: [[value, label]], get(), set(value) }: the space round a "Box around" choice (the clash).
   * hint(text), toast(text, ms).
   */
  constructor(opts) {
    this.opts = { others: () => [], below: () => null, onEdit() {}, onPickStart() {}, hint() {}, toast() {}, around: [], ...opts };
    this.sec = emptySection();
    this.committed = this.stateKey();   // the cut as it was before the next change (a step to undo)
    this.mini = true;
    this.picking = false;
    this.attached = new Set();
    const host = opts.host;
    host.insertAdjacentHTML('beforeend', PANEL);
    this.el = host.lastElementChild;
    if (!opts.hint) {
      // what to click, at the bottom of the view (the screen has no line of its own for it)
      const tip = document.createElement('div');
      tip.className = 'rv-hint sec-hint';
      tip.hidden = true;
      host.append(tip);
      this.opts.hint = (text) => { tip.textContent = text; tip.hidden = !text; };
    }
    this.bindUi();
  }

  r(name) { return this.el.querySelector(`[data-r="${name}"]`); }
  get viewer() { return this.opts.viewer(); }
  get unit() { return this.opts.unit() || 1; }
  get mode() { return this.sec.mode; }

  /** The views drawing this cut: the view and those that follow it. */
  views() { return [this.viewer, ...this.opts.others()].filter(Boolean); }

  /** Listen to a view's gizmo and box handles (once each view). */
  attach(v) {
    if (!v || this.attached.has(v)) return;
    this.attached.add(v);
    v.on('planechange', (g) => { if (v === this.viewer) this.onGizmo(g, false); });
    v.on('planedone', (g) => { if (v === this.viewer) this.onGizmo(g, true); });
    v.on('boxchange', (b) => {
      if (this.sec.mode !== 'box') return;
      this.sec.box = copyBox(b);
      for (const o of this.views()) if (o !== v) o.moveBox(b);
      this.opts.onChange({ reload: false, live: true });
    });
    v.on('boxdone', (b) => {
      if (this.sec.mode !== 'box') return;
      this.sec.box = copyBox(b);
      for (const o of this.views()) if (o !== v) o.moveBox(b);
      this.changed(true);
    });
    // a click on the model while choosing a surface for the plane or the box (heard on the way down to the
    // canvas, before the view turns or a box handle is dragged)
    const canvas = v.canvas;
    const holder = canvas.parentElement;
    let down = null;
    holder.addEventListener('pointerdown', (e) => {
      if (!this.picking || v !== this.viewer || e.button !== 0 || e.target !== canvas) return;
      e.preventDefault();
      e.stopPropagation();
      down = { x: e.clientX, y: e.clientY };
    }, { capture: true });
    holder.addEventListener('pointerup', (e) => {
      if (!this.picking || !down || e.button !== 0) return;
      e.stopPropagation();
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5;
      down = null;
      if (moved) return;
      const r = canvas.getBoundingClientRect();
      this.pickSurface(e.clientX - r.left, e.clientY - r.top);
    }, { capture: true });
  }

  // ---------- the cut ----------

  /** The cut for the views: planes as [point, normal], or a box. */
  viewerSection() {
    const s = this.sec;
    if (s.mode === 'planes') return { planes: s.planes.filter((p) => p?.enabled).map((p) => [...p.point, ...p.normal]), box: null };
    if (s.mode === 'box' && s.box) return { planes: [], box: s.box };
    return { planes: [], box: null };
  }

  /** What a scene request sends: the planes, and what the box spans along the model's axes. */
  sceneExtra() {
    const s = this.viewerSection();
    const extra = { planes: s.planes };
    if (s.box) { const e = boxExtent(s.box); extra.boxMin = e.min; extra.boxMax = e.max; }
    return extra;
  }

  /** The box when one cuts the model, else null. */
  get box() { return this.sec.mode === 'box' ? this.sec.box : null; }

  /** Put the cut in a view (one that has just been made, or emptied with clear()). */
  applyTo(v) {
    if (!v) return;
    const s = this.viewerSection();
    v.setSections(s.planes, s.box);
    v.setBoxEditing(this.sec.mode === 'box' && this.sec.panel);
  }

  /** Put the cut in the views. reload: load what it uncovers; whole: rebuild the cut (not just move planes). */
  apply({ reload = false, whole = false } = {}) {
    const s = this.viewerSection();
    for (const v of this.views()) {
      if (!whole && this.sec.mode === 'planes' && !v.box && (v.planes?.length || 0) === s.planes.length) v.movePlanes(s.planes);
      else v.setSections(s.planes, s.box);
      v.setBoxEditing(this.sec.mode === 'box' && this.sec.panel);
    }
    this.updateGizmo();
    this.opts.onChange({ reload, live: false });
  }

  /** The person changed the cut: a step to undo. */
  changed(reload, whole = false) {
    this.apply({ reload, whole });
    this.opts.onEdit();
    this.render();
    this.noteStep();
  }

  /** The cut as it is now, to tell a change (the panel and gizmo apart). */
  stateKey() { return JSON.stringify([this.sec.mode, captureSection(this.sec)]); }

  /** Keep the change since the last step as a step to undo (Ctrl+Z puts the cut back as it was). */
  noteStep() {
    const before = this.committed, after = this.stateKey();
    if (before === undefined || before === after) { this.committed = after; return; }
    const was = JSON.parse(before), now = JSON.parse(after);
    this.committed = after;
    this.opts.undo?.()?.push({
      label: 'Section',
      undo: () => this.restoreStep(was),
      redo: () => this.restoreStep(now),
    });
  }

  restoreStep([mode, section]) {
    this.stopPicking();
    const panel = this.sec.panel;
    this.sec = sectionFrom(section, this.sec);
    if (mode === 'off' || !section) this.sec.mode = 'off';
    this.sec.panel = panel;
    this.committed = this.stateKey();
    this.apply({ reload: true, whole: true });
    this.opts.onEdit();
    this.render();
  }

  /** Use this working section (from a viewpoint or a progress file), keeping the panel as it is. */
  set(section, { reload = false } = {}) {
    this.stopPicking();
    this.sec = sectionFrom(section, this.sec);
    this.apply({ reload, whole: true });
    this.render();
    this.committed = this.stateKey();
  }

  /** Back to no cut, the panel closed (a file was opened). */
  reset() {
    this.stopPicking();
    this.sec = emptySection();
    for (const v of this.views()) { v.setPlaneGizmo(null); v.setSections([], null); v.setBoxEditing(false); }
    this.render();
    this.committed = this.stateKey();
  }

  /** The saved form of the cut (null: none), and whether the panel is open. */
  capture() { return captureSection(this.sec); }

  /** Off, planes or box. Choosing the one in use again shows or hides the panel. */
  setMode(mode) {
    const s = this.sec;
    if (s.mode === mode && mode !== 'off') {
      s.panel = !s.panel;
      if (s.panel) this.mini = true;
      this.stopPicking();
      this.apply();
      this.render();
      return;
    }
    this.stopPicking();
    s.mode = mode;
    s.panel = mode !== 'off';
    this.mini = true;
    if (mode === 'planes' && !s.planes.some(Boolean)) s.planes[0] = this.newPlane('top');
    if (mode === 'planes' && !s.planes[s.active]) s.active = s.planes.findIndex(Boolean);
    if (mode === 'box' && !s.box) s.box = this.opts.defaultBox?.() || this.boxAroundView();
    this.changed(true, true);
  }

  /** Make a box (null: none to make) the cut, as a box, and load what it holds. */
  useBox(box) {
    if (!box) return false;
    this.stopPicking();
    const s = this.sec;
    if (s.mode !== 'box') { s.mode = 'box'; s.panel = true; this.mini = true; }
    s.box = copyBox(box);
    this.changed(true, true);
    return true;
  }

  /** The planes go through this point (model coordinates), keeping their directions: a new clash is shown. */
  recentre(point) {
    if (this.sec.mode !== 'planes' || !point) return;
    for (const p of this.sec.planes) if (p) p.point = point.slice();
    this.apply({ whole: true });
    this.render();
  }

  /** A plane of an alignment through what the view looks at. */
  newPlane(alignment) {
    const look = this.viewer.lookAt();
    const a = ALIGN[alignment];
    return { point: look.target.slice(), normal: a ? a.n.slice() : unit3(look.direction), enabled: true, alignment: a ? alignment : 'view' };
  }

  /** A box around what the view looks at, as big as the view shows, within the model. */
  boxAroundView() {
    const u = this.unit;
    const look = this.viewer.lookAt();
    const half = Math.max(5 * u, Math.min(60 * u, look.distance * 0.6));
    const min = look.target.map((v) => v - half), max = look.target.map((v) => v + half);
    const b = this.opts.bounds?.();
    if (b) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.max(min[k], b.min[k] - u);
        max[k] = Math.min(max[k], b.max[k] + u);
        if (max[k] - min[k] < u) { min[k] = look.target[k] - half; max[k] = look.target[k] + half; }
      }
    }
    return { min, max };
  }

  boxAroundModel() {
    const b = this.opts.bounds?.();
    const u = this.unit;
    return b ? { min: b.min.map((v) => v - u), max: b.max.map((v) => v + u) } : null;
  }

  /** "Box around" a choice: the view, the whole model, or one the screen gives (the clash, the selection). */
  async boxAround(key) {
    let box = null;
    if (key === 'view') box = this.boxAroundView();
    else if (key === 'model') box = this.boxAroundModel();
    else {
      const a = this.opts.around.find((x) => x.key === key);
      if (!a) return;
      try { box = await a.box(); } catch (e) { this.opts.toast(e.message, 5000); return; }
      if (!box) { this.opts.toast(a.none || 'There is nothing to put the box around.', 4000); return; }
    }
    this.useBox(box);
  }

  // ---------- the plane gizmo ----------

  activePlane() { return this.sec.mode === 'planes' ? this.sec.planes[this.sec.active] : null; }

  updateGizmo() {
    const v = this.viewer;
    if (!v) return;
    const p = this.activePlane();
    if (!p || !p.enabled || !this.sec.panel) { if (v.gizmo) v.setPlaneGizmo(null); return; }
    const b = this.opts.bounds?.();
    const u = this.unit;
    const diag = b ? Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) : 100 * u;
    const look = v.lookAt();
    const size = Math.max(4 * u, Math.min(diag * 0.6, look.distance * 1.4));
    v.setPlaneGizmo({ point: p.point, normal: p.normal, size, mode: this.sec.gizmo, key: this.sec.active });
  }

  onGizmo(g, done) {
    const p = this.activePlane();
    if (!p) return;
    p.point = g.point;
    p.normal = g.normal;
    if (this.sec.gizmo === 'rotate') p.alignment = 'custom';
    if (done) { this.changed(true); return; }
    const planes = this.viewerSection().planes;
    for (const v of this.views()) v.movePlanes(planes);
    this.syncPlaneSlider();
    this.opts.onChange({ reload: false, live: true });
  }

  // ---------- laying a plane or the box on a surface ----------

  startPicking() {
    this.opts.onPickStart();
    this.picking = true;
    this.opts.host.classList.add('picking');
    this.opts.hint(this.sec.mode === 'box'
      ? 'Click a surface of the model: the box turns so that a face lies on it, cutting away the side you look from. Esc: cancel.'
      : 'Click a surface of the model: the plane is laid on it, cutting away the side you look from. Esc: cancel.');
    this.render();
  }

  stopPicking() {
    if (!this.picking) return;
    this.picking = false;
    this.opts.host.classList.remove('picking');
    this.opts.hint('');
    this.render();
  }

  pickSurface(x, y) {
    const hit = this.viewer.surfaceAt(x, y);
    if (!hit) { this.opts.toast('No surface there: click on the model.'); return; }
    if (this.sec.mode === 'box') {
      this.stopPicking();
      if (!this.sec.box) return;
      this.sec.box = this.viewer.alignedBox(this.sec.box, hit.point, hit.normal);
      this.changed(true, true);
      return;
    }
    const p = this.activePlane();
    this.stopPicking();
    if (!p) return;
    p.point = hit.point;
    p.normal = hit.normal.map((v) => -v);   // cut away the side looked from
    p.alignment = 'surface';
    p.enabled = true;
    this.changed(true, true);
  }

  // ---------- keys ----------

  /** P: planes on or off; B: the box on or off; Esc: stop choosing a surface. True when the key was used. */
  key(e) {
    if (e.key === 'Escape' && this.picking) { this.stopPicking(); return true; }
    const k = e.key.toLowerCase();
    if (k === 'p') { this.setMode(this.sec.mode === 'planes' ? 'off' : 'planes'); return true; }
    if (k === 'b') { this.setMode(this.sec.mode === 'box' ? 'off' : 'box'); return true; }
    return false;
  }

  // ---------- the panel ----------

  /** The panel sits under the view's tools (which can wrap onto two lines), or at the top of the view. */
  place() {
    const below = this.opts.below();
    this.el.style.top = below && below.offsetHeight ? `${below.offsetTop + below.offsetHeight + 6}px` : '';
  }

  /** The "Box around" buttons: the screen's own choices, and (in the whole panel) the view and the whole model. */
  aroundButtons(small) {
    const list = small ? this.opts.around
      : [...this.opts.around, { key: 'view', label: 'View', title: 'A box around what the view looks at' }, { key: 'model', label: 'Whole model', title: 'A box round the whole model' }];
    return list.map((a) => `<button class="tool${small ? ' small-tool' : ''}" data-around="${esc(a.key)}" title="${esc(a.title || '')}">${esc(a.label)}</button>`).join('');
  }

  render() {
    const s = this.sec;
    for (const b of this.opts.seg.querySelectorAll('[data-sec]')) b.setAttribute('aria-pressed', String(b.dataset.sec === s.mode));
    this.el.hidden = !(s.panel && s.mode !== 'off');
    if (this.el.hidden) return;
    this.place();
    this.el.classList.toggle('mini', this.mini);
    const miniBtn = this.r('mini');
    miniBtn.textContent = this.mini ? '▢' : '–';
    miniBtn.title = this.mini ? 'Show the whole panel' : 'Make this panel small: the arrows stay in the view, to drag';
    this.r('planesUi').hidden = s.mode !== 'planes' || this.mini;
    this.r('boxUi').hidden = s.mode !== 'box' || this.mini;
    this.r('bring').hidden = s.mode !== 'planes';
    this.r('title').textContent = s.mode === 'box' ? 'Section box' : 'Section planes';
    // made small: the planes to choose from and how the arrow works, or what to put the box around, on one line
    const mini = this.r('miniRow');
    mini.hidden = !this.mini;
    if (this.mini && s.mode === 'planes') {
      mini.innerHTML = s.planes.map((p, i) => `<button class="sec-tab${p?.enabled ? ' on' : ''}${p && !p.enabled ? ' off' : ''}" data-slot="${i}" aria-pressed="${i === s.active}" title="Plane ${i + 1}">${i + 1}</button>`).join('')
        + `<span class="seg"><button class="tool" data-gz="move" aria-pressed="${s.gizmo === 'move'}" title="Drag the arrow to move the plane">Move</button><button class="tool" data-gz="rotate" aria-pressed="${s.gizmo === 'rotate'}" title="Drag a ring to turn the plane">Rotate</button></span>`;
    } else if (this.mini) {
      // what is used most: around the clash or the selection, and laying the box on a surface
      const around = this.aroundButtons(true);
      mini.innerHTML = (around ? `<span class="muted small">Around</span>${around}` : '')
        + `<button class="tool small-tool" data-r="alignBoxMini" aria-pressed="${this.picking}" title="Click a surface of the model: the box turns so that a face lies on it, cutting away the side you look from (Esc: cancel)">Align to surface</button>`;
    }
    for (const b of this.el.querySelectorAll('[data-handles]')) b.setAttribute('aria-pressed', String(b.dataset.handles === Viewer3D.handleStyle));
    if (s.mode === 'box' && !this.mini) {
      this.r('around').innerHTML = this.aroundButtons(false);
      this.r('square').disabled = !s.box?.rot;
      this.r('alignBox').setAttribute('aria-pressed', String(this.picking));
      const m = this.opts.margin;
      this.r('marginRow').hidden = !m;
      if (m) {
        const sel = this.r('margin');
        if (!sel.options.length) sel.innerHTML = m.choices.map(([v, label]) => `<option value="${esc(v)}">${esc(label)}</option>`).join('');
        sel.value = String(m.get());
      }
    }
    if (s.mode === 'planes' && !this.mini) {
      this.r('tabs').innerHTML = s.planes.map((p, i) =>
        `<button class="sec-tab${p?.enabled ? ' on' : ''}${p && !p.enabled ? ' off' : ''}" data-slot="${i}" aria-pressed="${i === s.active}" title="Plane ${i + 1}${p ? (p.enabled ? ' (cutting)' : ' (off)') : ' (not used)'}">${i + 1}</button>`).join('');
      const p = s.planes[s.active];
      this.r('planeNo').textContent = String(s.active + 1);
      this.r('planeOn').checked = !!p?.enabled;
      const sel = this.r('align');
      sel.value = this.picking ? 'surface' : (p?.alignment && sel.querySelector(`option[value="${p.alignment}"]`) ? p.alignment : 'custom');
      for (const name of ['align', 'pos', 'flip']) this.r(name).disabled = !p;
      for (const b of this.r('planesUi').querySelectorAll('[data-gz]')) { b.disabled = !p; b.setAttribute('aria-pressed', String(b.dataset.gz === s.gizmo)); }
      this.syncPlaneSlider();
    }
  }

  /** The slider moves the plane: along its axis for Top, Bottom and the rest, else along its normal. */
  planeSlider(p) {
    const u = this.unit;
    const a = ALIGN[p.alignment];
    const dir = a ? [0, 0, 0].map((_, k) => (k === a.axis ? 1 : 0)) : unit3(p.normal);
    const b = this.opts.bounds?.();
    let lo = -100 * u, hi = 100 * u;
    if (b) {
      const vals = [];
      for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) vals.push(dot([x, y, z], dir));
      lo = Math.min(...vals); hi = Math.max(...vals);
      const pad = (hi - lo) * 0.02 + u;
      lo -= pad; hi += pad;
    }
    const value = dot(p.point, dir);
    return { dir, lo: Math.min(lo, value), hi: Math.max(hi, value), value, label: a ? a.label : 'Along' };
  }

  syncPlaneSlider() {
    const p = this.activePlane();
    if (!p || this.mini) { this.r('posVal').textContent = ''; return; }
    const s = this.planeSlider(p);
    const r = this.r('pos');
    r.min = String(s.lo); r.max = String(s.hi); r.value = String(s.value);
    this.r('axis').textContent = s.label;
    this.r('posVal').textContent = `${(s.value / this.unit).toFixed(2)} m`;
  }

  setPlanePosition(value, done) {
    const p = this.activePlane();
    if (!p) return;
    const s = this.planeSlider(p);
    const d = value - s.value;
    p.point = p.point.map((v, k) => v + s.dir[k] * d);
    this.r('posVal').textContent = `${(value / this.unit).toFixed(2)} m`;
    if (done) { this.changed(true); return; }
    const planes = this.viewerSection().planes;
    for (const v of this.views()) v.movePlanes(planes);
    this.updateGizmo();
    this.opts.onChange({ reload: false, live: true });
  }

  setAlignment(al) {
    const s = this.sec;
    let p = s.planes[s.active];
    if (!p) p = s.planes[s.active] = this.newPlane(SLOT_ALIGN[s.active]);
    if (al === 'surface') { this.startPicking(); return; }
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
    this.changed(true, true);
  }

  choosePlane(i) {
    const s = this.sec;
    this.stopPicking();
    s.active = i;
    if (!s.planes[i]) { s.planes[i] = this.newPlane(SLOT_ALIGN[i]); this.changed(true, true); return; }
    this.updateGizmo();
    this.render();
  }

  setGizmoMode(mode) {
    this.sec.gizmo = mode;
    this.updateGizmo();
    this.render();
  }

  bindUi() {
    for (const b of this.opts.seg.querySelectorAll('[data-sec]')) b.addEventListener('click', () => this.setMode(b.dataset.sec));
    this.r('close').onclick = () => { this.sec.panel = false; this.stopPicking(); this.apply(); this.render(); };
    this.r('mini').onclick = () => { this.mini = !this.mini; this.render(); };
    this.r('bring').onclick = () => { if (!this.viewer?.bringGizmo()) this.opts.toast('Turn a plane on first.'); };
    // clicks on the buttons drawn by render (plane numbers, Move / Rotate, Box around …)
    this.el.addEventListener('click', (e) => {
      const slot = e.target.closest('[data-slot]');
      if (slot) { this.choosePlane(Number(slot.dataset.slot)); return; }
      const gz = e.target.closest('[data-gz]');
      if (gz && !gz.disabled) { this.setGizmoMode(gz.dataset.gz); return; }
      const ar = e.target.closest('[data-around]');
      if (ar) { this.boxAround(ar.dataset.around); return; }
      if (e.target.closest('[data-r="alignBoxMini"]')) { if (this.picking) this.stopPicking(); else if (this.sec.box) this.startPicking(); return; }
      const h = e.target.closest('[data-handles]');
      if (h) { e.preventDefault(); Viewer3D.handleStyle = h.dataset.handles; this.render(); }
    });
    this.r('planeOn').onchange = (e) => {
      const s = this.sec;
      if (!s.planes[s.active]) s.planes[s.active] = this.newPlane(SLOT_ALIGN[s.active]);
      s.planes[s.active].enabled = e.target.checked;
      this.changed(true, true);
    };
    this.r('align').onchange = (e) => this.setAlignment(e.target.value);
    this.r('pos').oninput = (e) => this.setPlanePosition(Number(e.target.value), false);
    this.r('pos').onchange = (e) => this.setPlanePosition(Number(e.target.value), true);
    this.r('flip').onclick = () => {
      const p = this.activePlane();
      if (!p) return;
      p.normal = p.normal.map((v) => -v);
      if (ALIGN[p.alignment]) p.alignment = ALIGN[p.alignment].flip;
      this.changed(true, true);
    };
    this.r('alignBox').onclick = () => { if (this.picking) this.stopPicking(); else if (this.sec.box) this.startPicking(); };
    this.r('square').onclick = () => {
      if (!this.sec.box?.rot) return;
      this.sec.box = squareBox(this.sec.box);
      this.changed(true, true);
    };
    this.r('margin').onchange = (e) => {
      const m = this.opts.margin;
      if (!m) return;
      m.set(e.target.value);
      // the box made again round the first choice (the clash) with the new space
      if (this.opts.around[0]) this.boxAround(this.opts.around[0].key);
    };
    window.addEventListener('resize', () => { if (!this.el.hidden) this.place(); });
  }
}
