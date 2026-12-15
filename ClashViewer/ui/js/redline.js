// Drawing markups (redlines) over a 3D view, as Navisworks' Redline tools do: cloud, arrow, line,
// ellipse, freehand and text, and erasing. Points are kept in the camera's own plane (see markup.js),
// so they line up with the model while the camera stays at the viewpoint they were drawn on.
import { drawMarkups, cloudArcs } from './markup.js';

export class RedlinePad {
  /**
   * host: the element over the canvas that takes the left button while a tool is on (the canvas still
   * gets the middle and right buttons and the wheel). svg: where the stroke being drawn shows.
   * viewer: the Viewer3D (for its frame and size). onAdd(redline), onErase(index): what was drawn or rubbed out.
   * redlines(): the markups shown now (for erasing).
   */
  constructor({ host, svg, viewer, onAdd, onErase, redlines, onBegin }) {
    Object.assign(this, { host, svg, viewer, onAdd, onErase, redlines, onBegin });
    this.tool = null;
    this.color = '#e53935';
    this.thickness = 3;
    this.draft = null;
    host.addEventListener('pointerdown', (e) => this.down(e), { capture: true });
    // the 3D view takes the keyboard away from text boxes on mousedown: not while drawing, or the
    // text box just opened would lose it and its typing would go to the view's shortcut keys
    host.addEventListener('mousedown', (e) => {
      if (!this.tool || e.button !== 0 || e.target.closest('.viewer-tools, .sec-panel, button, input, select, textarea')) return;
      e.preventDefault();
      e.stopPropagation();
    }, { capture: true });
    window.addEventListener('pointermove', (e) => this.move(e));
    window.addEventListener('pointerup', (e) => this.up(e));
  }

  setTool(tool) {
    this.cancelText();
    this.tool = tool || null;
    this.draft = null;
    this.host.classList.toggle('drawing', !!this.tool);
    this.host.dataset.tool = this.tool || '';
    this.preview();
  }

  /** A spot on the canvas (CSS pixels) to the camera's plane, and back. */
  toPlane(x, y) {
    const f = this.viewer.frame();
    return [(x / this.viewer.width * 2 - 1) * f.halfWidth, (1 - y / this.viewer.height * 2) * f.halfHeight];
  }

  toScreen(px, py) {
    const f = this.viewer.frame();
    return [(px / f.halfWidth + 1) / 2 * this.viewer.width, (1 - py / f.halfHeight) / 2 * this.viewer.height];
  }

  spot(e) {
    const r = this.viewer.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  down(e) {
    if (!this.tool || e.button !== 0) return;
    if (e.target.closest('.rl-text-edit, .viewer-tools, .sec-panel, button, input, select, textarea')) return;
    e.preventDefault();
    e.stopPropagation();
    const p = this.spot(e);
    if (this.tool === 'erase') { this.erase(p); return; }
    if (this.tool === 'text') { this.startText(p); return; }
    this.onBegin?.();
    this.draft = { kind: this.tool, start: p, pts: [p], id: e.pointerId };
    this.preview();
  }

  move(e) {
    const d = this.draft;
    if (!d || e.pointerId !== d.id) return;
    const p = this.spot(e);
    if (d.kind === 'freehand') {
      const last = d.pts[d.pts.length - 1];
      if (Math.hypot(p.x - last.x, p.y - last.y) >= 2) d.pts.push(p);
    } else {
      d.pts = [d.start, p];
    }
    this.preview();
  }

  up(e) {
    const d = this.draft;
    if (!d || e.pointerId !== d.id) return;
    this.draft = null;
    this.preview();
    const [a, b] = [d.start, d.pts[d.pts.length - 1]];
    if (d.kind !== 'freehand' && Math.hypot(b.x - a.x, b.y - a.y) < 4) return;   // a click, not a stroke
    if (d.kind === 'freehand' && d.pts.length < 2) return;
    const r = this.make(d);
    if (r) this.onAdd(r);
  }

  /** The markup a stroke makes, in the camera's plane. */
  make(d) {
    const plane = (q) => this.toPlane(q.x, q.y);
    let pts;
    if (d.kind === 'cloud') {
      // a revision cloud round the box dragged
      const [a, b] = [d.start, d.pts[1]];
      const box = [plane(a), plane({ x: b.x, y: a.y }), plane(b), plane({ x: a.x, y: b.y })];
      return { kind: d.kind, points: cloudArcs(box.flat()), color: this.color, thickness: this.thickness };
    } else if (d.kind === 'freehand') {
      pts = d.pts.map(plane);
    } else {
      pts = [plane(d.start), plane(d.pts[1])];
    }
    return { kind: d.kind, points: pts.flat(), color: this.color, thickness: this.thickness };
  }

  preview() {
    this.svg.replaceChildren();
    const d = this.draft;
    if (!d || d.pts.length < 2) return;
    const r = this.make(d);
    if (r) drawMarkups(this.svg, [r], this.viewer.frame(), this.viewer.width, this.viewer.height);
  }

  // ---------- text ----------

  startText(p) {
    this.cancelText();
    const box = document.createElement('textarea');
    box.className = 'rl-text-edit';
    box.style.left = `${p.x}px`;
    box.style.top = `${p.y}px`;
    box.style.color = this.color;
    box.placeholder = 'Type, then Enter';
    box.rows = 1;
    this.host.appendChild(box);
    this.textEdit = { box, p };
    const commit = () => {
      if (this.textEdit?.box !== box) return;
      const text = box.value.trim();
      this.cancelText();
      if (!text) return;
      this.onBegin?.();
      this.onAdd({ kind: 'text', points: this.toPlane(p.x, p.y), text, color: this.color, thickness: this.thickness });
    };
    box.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commit(); } else if (e.key === 'Escape') { e.preventDefault(); this.cancelText(); }
    });
    box.addEventListener('input', () => { box.rows = Math.min(8, box.value.split('\n').length); });
    box.addEventListener('blur', commit);
    box.focus();
    setTimeout(() => { if (this.textEdit?.box === box && document.activeElement !== box) box.focus(); }, 0);
  }

  cancelText() {
    const t = this.textEdit;
    this.textEdit = null;
    t?.box.remove();
  }

  // ---------- erasing ----------

  /** Rub out the markup nearest the spot clicked, within a few pixels. */
  erase(p) {
    const list = this.redlines() || [];
    let best = -1, bestD = 10;
    list.forEach((r, i) => {
      const d = this.distance(r, p);
      if (d < bestD) { bestD = d; best = i; }
    });
    if (best >= 0) this.onErase(best);
  }

  distance(r, p) {
    const s = [];
    for (let i = 0; i + 1 < r.points.length; i += 2) s.push(this.toScreen(r.points[i], r.points[i + 1]));
    if (!s.length) return Infinity;
    const seg = (a, b) => {
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, ((p.x - a[0]) * dx + (p.y - a[1]) * dy) / l2)) : 0;
      return Math.hypot(a[0] + t * dx - p.x, a[1] + t * dy - p.y);
    };
    if (r.kind === 'text') {
      // the text's box: about 8 px a letter, 18 px a line, from the top left
      const lines = String(r.text || '').split(/\r?\n/);
      const w = Math.max(...lines.map((l) => l.length)) * 8, h = lines.length * 18;
      const [x, y] = s[0];
      const dx = Math.max(x - p.x, 0, p.x - (x + w)), dy = Math.max(y - p.y, 0, p.y - (y + h));
      return Math.hypot(dx, dy);
    }
    if (r.kind === 'ellipse' && s.length >= 2) {
      const cx = (s[0][0] + s[1][0]) / 2, cy = (s[0][1] + s[1][1]) / 2;
      const rx = Math.max(1, Math.abs(s[1][0] - s[0][0]) / 2), ry = Math.max(1, Math.abs(s[1][1] - s[0][1]) / 2);
      const k = Math.hypot((p.x - cx) / rx, (p.y - cy) / ry);
      return Math.abs(k - 1) * Math.min(rx, ry);
    }
    let best = Infinity;
    const closed = r.kind === 'cloud';
    for (let i = 0; i + 1 < s.length; i++) best = Math.min(best, seg(s[i], s[i + 1]));
    if (closed && s.length > 2) best = Math.min(best, seg(s[s.length - 1], s[0]));
    return best;
  }
}

