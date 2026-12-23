// Measuring in a 3D view, as Navisworks' Measure tools: the distance between two points (with how far apart they
// are along X, Y and Z), or between two surfaces (square to the first one). Clicks snap to the corners and edges
// of the surfaces under the mouse; a drag still turns the view, so you can look around between the two clicks.
// Measurements stay until cleared, drawn over the model.
import * as THREE from 'three';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const SNAP_CORNER = 12;   // pixels
const SNAP_EDGE = 7;
const COLOR = 0xff6d00;

const PANEL = `
<div class="measure-panel" hidden>
  <div class="mp-head"><b>Measure</b>
    <span class="seg"><button class="tool small-tool" data-mm="points" aria-pressed="true" title="The distance between two points (P)">Point to point</button><button class="tool small-tool" data-mm="surfaces" aria-pressed="false" title="The distance between two surfaces, square to the first one">Surface to surface</button></span>
    <button class="bp-close" data-mr="close" title="Stop measuring (Esc); the measurements stay until cleared">×</button></div>
  <div class="mp-result" data-mr="result"></div>
  <div class="mp-foot"><label class="mp-snap"><input type="checkbox" data-mr="snap" checked> Snap to corners and edges</label>
    <button class="tool small-tool" data-mr="clear" title="Take every measurement away">Clear</button></div>
</div>`;

export class MeasureTool {
  /**
   * viewer(): the view; host: the element over the view; button: the toolbar button that turns it on and off;
   * unit(): model units in a metre; onStart(): another click tool should stop; hint(text): what to click.
   */
  constructor({ viewer, host, button, unit, onStart, hint, toast, below }) {
    Object.assign(this, { getViewer: viewer, host, button, unit, onStart, hint, toast, below });
    this.mode = 'points';
    this.active = false;
    this.list = [];          // done: { mode, a, b, foot?, angle? } in model coordinates
    this.first = null;       // the first click of the one being made
    this.hover = null;
    this.snap = true;
    host.insertAdjacentHTML('beforeend', PANEL);
    this.panel = host.lastElementChild;
    this.labels = document.createElement('div');
    this.labels.className = 'measure-labels';
    host.append(this.labels);
    this.cursor = document.createElement('div');
    this.cursor.className = 'measure-cursor';
    this.cursor.hidden = true;
    host.append(this.cursor);
    if (!hint) {
      // what to click, at the bottom of the view (the screen has no line of its own for it)
      const tip = document.createElement('div');
      tip.className = 'rv-hint sec-hint';
      tip.hidden = true;
      host.append(tip);
      this.hint = (text) => { tip.textContent = text; tip.hidden = !text; };
    }
    button.addEventListener('click', () => (this.active ? this.stop() : this.start()));
    this.panel.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.panel.addEventListener('click', (e) => {
      const m = e.target.closest('[data-mm]');
      if (m) { this.setMode(m.dataset.mm); return; }
      const r = e.target.closest('[data-mr]')?.dataset.mr;
      if (r === 'close') this.stop();
      else if (r === 'clear') this.clear();
    });
    this.panel.querySelector('[data-mr="snap"]').onchange = (e) => { this.snap = e.target.checked; };
    this.bound = new WeakSet();
  }

  get viewer() { return this.getViewer(); }

  /** Listen to the view (once): clicks, the mouse moving, and each frame drawn (to keep the labels in place). */
  attach() {
    const v = this.viewer;
    if (!v || this.bound.has(v)) return;
    this.bound.add(v);
    v.clickHook = (x, y) => (this.active && v === this.viewer ? (this.click(x, y), true) : false);
    v.on('render', () => { if (v === this.viewer) this.place(); });
    v.on('resize', () => { if (this.active) this.placePanel(); });
    let queued = false, last = null;
    v.canvas.addEventListener('pointermove', (e) => {
      if (!this.active || e.buttons) { if (e.buttons) this.cursor.hidden = true; return; }
      const r = v.canvas.getBoundingClientRect();
      last = [e.clientX - r.left, e.clientY - r.top];
      if (queued) return;
      queued = true;
      // one look at the model each frame at most, however fast the mouse moves
      requestAnimationFrame(() => { queued = false; if (last) this.moveTo(...last); });
    });
    v.canvas.addEventListener('pointerleave', () => { last = null; this.hover = null; this.cursor.hidden = true; this.drawLive(); });
  }

  start() {
    if (!this.viewer) return;
    this.attach();
    this.onStart?.();
    this.active = true;
    this.first = null;
    this.button.setAttribute('aria-pressed', 'true');
    this.panel.hidden = false;
    this.placePanel();
    this.host.classList.add('measuring');
    this.render();
    this.tell();
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.first = null;
    this.hover = null;
    this.cursor.hidden = true;
    this.button.setAttribute('aria-pressed', 'false');
    this.panel.hidden = true;
    this.host.classList.remove('measuring');
    this.hint?.('');
    this.drawLive();
  }

  /** The panel just under the view's toolbar (which wraps onto more rows in a narrow view). */
  placePanel() {
    const bar = this.below?.();
    if (!bar) return;
    const top = bar.getBoundingClientRect().bottom - this.host.getBoundingClientRect().top + 6;
    this.panel.style.top = `${Math.max(8, Math.round(top))}px`;
  }

  setMode(m) {
    this.mode = m === 'surfaces' ? 'surfaces' : 'points';
    this.first = null;
    for (const b of this.panel.querySelectorAll('[data-mm]')) b.setAttribute('aria-pressed', String(b.dataset.mm === this.mode));
    this.drawLive();
    this.tell();
  }

  tell() {
    if (!this.active) return;
    const what = this.mode === 'points'
      ? (this.first ? 'Click the second point.' : 'Click the first point.')
      : (this.first ? 'Click the second surface.' : 'Click the first surface.');
    this.hint?.(`${what} Drag to turn the view between clicks. Esc: stop measuring.`);
  }

  /** Esc: drop the first click, then stop. */
  escape() {
    if (!this.active) return false;
    if (this.first) { this.first = null; this.drawLive(); this.tell(); } else this.stop();
    return true;
  }

  clear() {
    this.list = [];
    this.first = null;
    this.drawAll();
    this.render();
    this.tell();
  }

  /** Forget the measurements (another file was opened). */
  reset() {
    this.stop();
    this.list = [];
    this.drawAll();
    this.render();
  }

  // ---------- picking a point ----------

  /** The point under the mouse, snapped to a corner or edge of the triangle hit when close to one on screen. */
  pointAt(x, y) {
    const v = this.viewer;
    const h = v.hitAt(x, y);
    if (!h) return null;
    const out = { point: h.point, normal: h.normal, snap: '' };
    if (!this.snap || !h.corners || this.mode === 'surfaces') return out;
    const scr = h.corners.map((c) => v.toScreen(c));
    if (scr.some((s) => !s)) return out;
    let best = null, bd = SNAP_CORNER;
    scr.forEach((s, i) => { const d = Math.hypot(s.x - x, s.y - y); if (d < bd) { bd = d; best = i; } });
    if (best != null) return { ...out, point: h.corners[best], snap: 'corner' };
    // the nearest point on an edge, when the mouse is close to one
    let edge = null; bd = SNAP_EDGE;
    for (let i = 0; i < 3; i++) {
      const a = scr[i], b = scr[(i + 1) % 3];
      const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
      if (l2 < 1) continue;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2));
      const d = Math.hypot(a.x + t * dx - x, a.y + t * dy - y);
      if (d < bd) { bd = d; edge = { i, t }; }
    }
    if (edge) {
      const A = h.corners[edge.i], B = h.corners[(edge.i + 1) % 3];
      return { ...out, point: [0, 1, 2].map((k) => A[k] + edge.t * (B[k] - A[k])), snap: 'edge' };
    }
    return out;
  }

  moveTo(x, y) {
    if (!this.active) return;
    const p = this.pointAt(x, y);
    this.hover = p;
    const s = p && this.viewer.toScreen(p.point);
    this.cursor.hidden = !s;
    if (s) {
      this.cursor.style.transform = `translate(${s.x}px, ${s.y}px)`;
      this.cursor.className = `measure-cursor${p.snap ? ` snap-${p.snap}` : ''}`;
      this.cursor.title = p.snap ? `Snapped to ${p.snap === 'corner' ? 'a corner' : 'an edge'}` : '';
    }
    this.drawLive();
  }

  click(x, y) {
    const p = this.pointAt(x, y);
    if (!p) { this.toast?.('Click on the model: there is nothing there to measure to.', 2500); return; }
    if (!this.first) { this.first = p; this.drawLive(); this.tell(); return; }
    const a = this.first;
    this.first = null;
    const m = this.make(a, p);
    if (m) { this.list.push(m); if (this.list.length > 50) this.list.shift(); }
    this.drawAll();
    this.drawLive();
    this.render();
    this.tell();
  }

  /** A measurement from two clicks: point to point, or the second surface's point square to the first surface. */
  make(a, b) {
    if (this.mode === 'points') return { mode: 'points', a: a.point, b: b.point };
    const n = a.normal;
    const d = dot(sub(b.point, a.point), n);
    const foot = [0, 1, 2].map((k) => b.point[k] - d * n[k]);
    const c = Math.min(1, Math.abs(dot(a.normal, b.normal)));
    const angle = Math.acos(c) * 180 / Math.PI;
    return { mode: 'surfaces', a: foot, b: b.point, angle, distance: Math.abs(d) };
  }

  // ---------- drawing ----------

  metres(units) { return units / (this.unit() || 1); }

  fmt(units) {
    const m = this.metres(units);
    return Math.abs(m) < 1 ? `${(m * 1000).toFixed(0)} mm` : `${m.toFixed(3)} m`;
  }

  /** The measurements, as lines over the model (in the view's own coordinates, which change with the file shown). */
  drawAll() {
    const v = this.viewer;
    if (!v) return;
    this.dropGroup(v, 'measureGroup');
    if (!this.list.length) { v.render(); return; }
    const pts = [];
    const ends = [];
    for (const m of this.list) {
      pts.push(v.local(m.a), v.local(m.b));
      ends.push(v.local(m.a), v.local(m.b));
    }
    v.measureGroup = this.lines(pts, ends);
    v.measureOrigin = v.origin.slice();
    v.scene.add(v.measureGroup);
    v.render();
  }

  /** The measurement being made: from the first click to the mouse. */
  drawLive() {
    const v = this.viewer;
    if (!v) return;
    this.dropGroup(v, 'measureLive');
    const pts = [], ends = [];
    if (this.first) {
      ends.push(v.local(this.first.point));
      if (this.hover) {
        const m = this.make(this.first, this.hover);
        pts.push(v.local(m.a), v.local(m.b));
        ends.push(v.local(this.hover.point));
      }
    }
    if (ends.length) {
      v.measureLive = this.lines(pts, ends, true);
      v.scene.add(v.measureLive);
    }
    this.render();
    v.render();
  }

  lines(pts, ends, live = false) {
    const g = new THREE.Group();
    g.renderOrder = 999;
    if (pts.length) {
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = live
        ? new THREE.LineDashedMaterial({ color: COLOR, depthTest: false, transparent: true, dashSize: 0.15 * (this.unit() || 1), gapSize: 0.1 * (this.unit() || 1) })
        : new THREE.LineBasicMaterial({ color: COLOR, depthTest: false, transparent: true });
      const line = new THREE.LineSegments(geo, mat);
      if (live) line.computeLineDistances();
      line.renderOrder = 999;
      g.add(line);
    }
    if (ends.length) {
      const geo = new THREE.BufferGeometry().setFromPoints(ends);
      const dots = new THREE.Points(geo, new THREE.PointsMaterial({ color: COLOR, size: 7, sizeAttenuation: false, depthTest: false, transparent: true }));
      dots.renderOrder = 1000;
      g.add(dots);
    }
    return g;
  }

  dropGroup(v, key) {
    const g = v[key];
    if (!g) return;
    v.scene.remove(g);
    g.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    v[key] = null;
  }

  /** The labels of the measurements, and the result in the panel. */
  render() {
    const v = this.viewer;
    const items = this.list.map((m, i) => ({ m, i }));
    if (this.first && this.hover) items.push({ m: this.make(this.first, this.hover), live: true });
    this.labels.innerHTML = items.map(({ m, i, live }) => {
      const d = m.mode === 'surfaces' ? m.distance : len(sub(m.b, m.a));
      return `<div class="measure-label${live ? ' live' : ''}" data-i="${live ? 'live' : i}">${this.fmt(d)}</div>`;
    }).join('');
    this.labelItems = items;
    const last = this.first && this.hover ? items[items.length - 1].m : this.list[this.list.length - 1];
    const res = this.panel.querySelector('[data-mr="result"]');
    if (!last) {
      res.innerHTML = `<p class="muted small">${this.mode === 'points' ? 'Click two points on the model.' : 'Click a surface, then another: the distance between them is measured square to the first.'}</p>`;
    } else if (last.mode === 'points') {
      const d = sub(last.b, last.a);
      res.innerHTML = `<div class="mp-big">${this.fmt(len(d))}</div>
        <div class="mp-axes"><span>ΔX ${this.fmt(Math.abs(d[0]))}</span><span>ΔY ${this.fmt(Math.abs(d[1]))}</span><span>ΔZ ${this.fmt(Math.abs(d[2]))}</span></div>
        <div class="muted small">Level: ${this.fmt(Math.hypot(d[0], d[1]))} across, ${this.fmt(Math.abs(d[2]))} up or down</div>`;
    } else {
      res.innerHTML = `<div class="mp-big">${this.fmt(last.distance)}</div>
        <div class="muted small">${last.angle > 2 ? `⚠ The surfaces are not parallel (${last.angle.toFixed(0)}° apart): measured from the second point, square to the first surface.` : 'Between the two surfaces, square to them.'}</div>`;
    }
    if (this.list.length > 1) res.insertAdjacentHTML('beforeend', `<div class="muted small">${this.list.length} measurements shown</div>`);
    if (v) this.place();
  }

  /** Keep the labels next to their lines as the view moves; draw the lines again when the view's origin moved. */
  place() {
    const v = this.viewer;
    if (!v) return;
    if (v.measureGroup && v.measureOrigin && v.measureOrigin.some((o, k) => o !== v.origin[k])) this.drawAll();
    const els = this.labels.children;
    (this.labelItems || []).forEach(({ m }, k) => {
      const el = els[k];
      if (!el) return;
      const mid = [0, 1, 2].map((q) => (m.a[q] + m.b[q]) / 2);
      const s = v.toScreen(mid);
      el.hidden = !s;
      if (s) el.style.transform = `translate(${s.x}px, ${s.y}px) translate(-50%, -130%)`;
    });
  }
}
