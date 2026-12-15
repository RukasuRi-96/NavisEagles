// The 3D view: perspective or orthographic cameras like Navisworks, section planes and boxes,
// clash items in red and green, and the rest of the model in grey or in its own colours.
import * as THREE from 'three';
import { OrbitControls } from '../vendor/OrbitControls.js';

// Colours are lit as Navisworks lights them: straight on the colour values, with no conversion to linear light
// and back (which brightens every shaded face and washes the colours out).
THREE.ColorManagement.enabled = false;

export const ITEM_COLORS = { 1: 0xe53935, 2: 0x43a047 };
const GHOST_COLOR = 0x9aa6b2;
const SOLID_COLOR = 0xc9d0d8;

/** Parse the binary scene sent by the API (see SceneBuilder.cs). */
export function parseScene(buf) {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'NWS1' && magic !== 'NWS2') throw new Error('Unexpected scene data');
  const v2 = magic === 'NWS2';
  const n = dv.getUint32(4, true);
  const origin = [dv.getFloat64(8, true), dv.getFloat64(16, true), dv.getFloat64(24, true)];
  const info = v2
    ? { focus: dv.getFloat64(32, true), shown: dv.getInt32(40, true), inView: dv.getInt32(44, true), triangles: dv.getInt32(48, true) }
    : { focus: -1, shown: 0, inView: 0, triangles: 0 };
  const batches = [];
  let p = v2 ? 56 : 32;
  for (let i = 0; i < n; i++) {
    const role = dv.getUint8(p);
    const color = dv.getInt32(p + 4, true);
    const opacity = dv.getFloat32(p + 8, true);
    const vc = dv.getInt32(p + 12, true);
    const ic = dv.getInt32(p + 16, true);
    p += 20;
    const positions = new Float32Array(buf, p, vc * 3); p += vc * 12;
    const indices = new Uint32Array(buf, p, ic); p += ic * 4;
    batches.push({ role, color, opacity, positions, indices });
  }
  return { origin, batches, info };
}

const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);

// the background set in the NWD (GET /api/doc: background), drawn behind the model in its own colours
const live = new Set();
let fileBackground = null;
/** Use the NWD's background ({ mode, colors }) behind views that show the model in its own colours. */
export function setFileBackground(bg) {
  fileBackground = bg || null;
  for (const v of live) v.applyBackground();
}
function backgroundCss(bg) {
  if (!bg?.colors?.length) return '';
  const c = bg.colors;
  if (bg.mode === 'graduated' && c.length >= 2) return `linear-gradient(${c[0]}, ${c[1]})`;
  if (bg.mode === 'horizon' && c.length >= 4) return `linear-gradient(${c[0]}, ${c[1]} 50%, ${c[2]} 50%, ${c[3]})`;
  return c[0];
}

// round sprites for clash points, drawn once
let disc = null;
let ring = null;
let pivot = null;
let handle = null;
function spriteTexture(draw) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  draw(c.getContext('2d'));
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}
function discTexture() {
  return disc ||= spriteTexture((g) => {
    g.beginPath(); g.arc(32, 32, 30, 0, 2 * Math.PI); g.fillStyle = '#1d2733'; g.fill();
    g.beginPath(); g.arc(32, 32, 25, 0, 2 * Math.PI); g.fillStyle = '#ffffff'; g.fill();
  });
}
function pivotTexture() {
  return pivot ||= spriteTexture((g) => {
    g.beginPath(); g.arc(32, 32, 28, 0, 2 * Math.PI); g.fillStyle = '#ffffff'; g.fill();
    g.beginPath(); g.arc(32, 32, 22, 0, 2 * Math.PI); g.fillStyle = '#1d2733'; g.fill();
    g.beginPath(); g.arc(32, 32, 13, 0, 2 * Math.PI); g.fillStyle = '#2bd36b'; g.fill();
  });
}
function ringTexture() {
  return ring ||= spriteTexture((g) => {
    g.beginPath(); g.arc(32, 32, 27, 0, 2 * Math.PI); g.lineWidth = 8; g.strokeStyle = '#ffffff'; g.stroke();
    g.beginPath(); g.arc(32, 32, 27, 0, 2 * Math.PI); g.lineWidth = 4; g.strokeStyle = '#1565c0'; g.stroke();
  });
}
// a handle on a face of the section box: a blue square with a white edge
function handleTexture() {
  return handle ||= spriteTexture((g) => {
    g.fillStyle = '#ffffff'; g.fillRect(6, 6, 52, 52);
    g.fillStyle = '#1565c0'; g.fillRect(13, 13, 38, 38);
  });
}
const Z = new THREE.Vector3(0, 0, 1);
// Navisworks draws an orthographic view without cutting at the camera: things behind the saved
// camera position show too. The camera is placed this far back along its direction instead.
const ORTHO_BACK = 3000;
const MAX_TILT = Math.asin(0.9995);   // how close to straight up or down turning goes
const ZOOM_STEP = 0.8;        // one wheel notch: this much of the way to what is under the mouse is left
const MIN_ZOOM_STEP = 0.05;   // metres: zooming keeps going (through a surface) however close it is
const EMPTY_DEPTH = 2;        // metres: the pace of zooming where nothing is under the mouse
const HANDLE_PX = 11;         // how near (CSS pixels) a click must be to a section box handle to drag it
const FLY_KEYS = { KeyW: 1, KeyS: 1, KeyA: 1, KeyD: 1, KeyQ: 1, KeyE: 1 };

export class Viewer3D {
  constructor(canvas, { interactive = true } = {}) {
    this.canvas = canvas;
    this.interactive = interactive;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true, preserveDrawingBuffer: !interactive });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0xeef1f5, 0);
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.localClippingEnabled = true;
    this.scene = new THREE.Scene();
    this.persp = new THREE.PerspectiveCamera(50, 1, 0.02, 50000);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 50000);
    for (const c of [this.persp, this.ortho]) {
      c.up.copy(Z);
      // a light from just above and right of the eye, as Navisworks' lights fall: faces turned towards
      // the viewer get their full colour, faces turned away about 0.6 of it
      const light = new THREE.DirectionalLight(0xffffff, 0.3 * Math.PI);
      light.position.set(0.4, 0.8, 1);
      c.add(light);
      this.scene.add(c);
    }
    this.camera = this.persp;
    // light from all round: 0.72 of the colour on faces looking up, 0.52 looking down
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xb8b8b8, 0.72 * Math.PI));
    live.add(this);
    this.model = new THREE.Group();
    this.scene.add(this.model);
    this.overlay = new THREE.Group();   // section box outline and clash marker: never cut away
    this.scene.add(this.overlay);
    this.origin = [0, 0, 0];
    this.hasOrigin = false;
    this.clip = [];
    this.opts = { highlight: true, ghost: false, colours: false };
    this.items = [];
    this.context = [];
    this.halfHeight = 5;    // orthographic view: half the height at zoom 1
    this.listeners = { idle: [], moved: [], resize: [], render: [], markerclick: [], pivot: [], boxchange: [], boxdone: [], planechange: [], planedone: [] };
    this.noFly = false;      // a view that follows another (Compare) does not fly by itself
    this.boxEditing = false; // the section box shows a handle on each face, to drag
    this.markerList = [];
    this.pivot = null;       // the point the view turns around, set by clicking (view coordinates); null: the middle of the view
    this.clashPoint = null;  // the clash point of the one clash shown (model coordinates)
    if (interactive) {
      this.controls = new OrbitControls(this.camera, canvas);
      this.controls.screenSpacePanning = true;
      this.controls.zoomToCursor = true;
      // left: orbit · middle or right: pan (Shift + left too) · wheel: zoom
      this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
      // turning is done here (see bindTurning), around the point last clicked; the controls pan and zoom
      this.controls.enableRotate = false;
      // the middle button pans here: no autoscroll, and no text selection from a drag
      canvas.addEventListener('mousedown', (e) => {
        e.preventDefault();
        // still take the keyboard away from a search box, as a click normally does
        if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
      });
      canvas.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
      this.controls.addEventListener('change', () => { this.render(); if (!this.applying) this.emit('moved'); });
      this.controls.addEventListener('end', () => this.idleSoon());
      this.bindBoxHandles(canvas);
      this.bindGizmo(canvas);
      this.bindTurning(canvas);
      this.bindZoom(canvas);
      this.bindFlying();
      new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
      this.resize();
    }
  }

  /** Model units per metre of the file shown (3.28 in a file in feet): sizes in metres are scaled by it. */
  get unit() { return Viewer3D.unit; }

  on(event, cb) { this.listeners[event].push(cb); }
  emit(event, ...args) { for (const cb of this.listeners[event]) cb(...args); }
  idleSoon() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.emit('idle'), 350);
  }

  get width() { return this.canvas.clientWidth || this.canvas.width || 1; }
  get height() { return this.canvas.clientHeight || this.canvas.height || 1; }
  get aspect() { return this.size ? this.size.w / this.size.h : this.width / this.height; }

  resize(w, h) {
    const el = this.canvas.parentElement;
    w = w || el.clientWidth; h = h || el.clientHeight;
    if (!w || !h) return;
    this.size = { w, h };
    this.renderer.setSize(w, h, false);
    this.updateProjection(w / h);
    this.render();
    this.emit('resize');
  }

  updateProjection(aspect = this.aspect) {
    this.persp.aspect = aspect;
    this.persp.updateProjectionMatrix();
    const o = this.ortho;
    o.top = this.halfHeight; o.bottom = -this.halfHeight;
    o.left = -this.halfHeight * aspect; o.right = this.halfHeight * aspect;
    o.updateProjectionMatrix();
  }

  // ---------- model ----------

  clear() {
    this.clearModel();
    for (const o of [...this.overlay.children]) {
      this.overlay.remove(o);
      o.geometry?.dispose();
      o.material?.dispose();
    }
    this.clip.length = 0;
    this.box = null;
    this.boxLines = null;
    this.boxHandles = null;
    this.markerList = [];
    this.markerDots = this.markerFocus = this.pivotMark = null;
    this.gizmoGroup = null;
    this.pivot = null;
    this.clashPoint = null;
    this.hasOrigin = false;
    this.info = null;
  }

  clearModel() {
    this.modelSerial = (this.modelSerial || 0) + 1;   // what is under the mouse may have changed
    for (const o of [...this.model.children]) {
      this.model.remove(o);
      o.geometry?.dispose();
      o.material?.dispose();
    }
    this.items = [];
    this.context = [];
  }

  /**
   * Replace the model with a scene from the API. Positions in the scene are relative to its origin;
   * the view keeps one origin (the first scene's) so the camera and section planes stay put.
   */
  setScene(scene) {
    if (!this.hasOrigin) { this.origin = scene.origin.slice(); this.hasOrigin = true; }
    const shift = new THREE.Vector3(scene.origin[0] - this.origin[0], scene.origin[1] - this.origin[1], scene.origin[2] - this.origin[2]);
    this.clearModel();
    for (const b of scene.batches) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(b.positions, 3));
      g.setIndex(new THREE.BufferAttribute(b.indices, 1));
      if (shift.lengthSq() > 0) g.translate(shift.x, shift.y, shift.z);
      g.computeBoundingBox();
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g);
      m.userData = { role: b.role, color: b.color, opacity: b.opacity };
      m.material = this.material(m.userData);
      m.renderOrder = b.role ? 1 : 2;
      this.model.add(m);
      (b.role ? this.items : this.context).push(m);
    }
    this.info = scene.info;
    this.render();
  }

  material({ role, color, opacity }) {
    const o = this.opts;
    const common = { flatShading: true, side: THREE.DoubleSide, clippingPlanes: this.clip, shininess: 12 };
    if (role && o.highlight) {
      return new THREE.MeshPhongMaterial({ ...common, color: ITEM_COLORS[role], shininess: 20, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    }
    if (role) return new THREE.MeshPhongMaterial({ ...common, color, transparent: opacity < 0.99, opacity, depthWrite: opacity >= 0.99 });
    const ghost = o.ghost;
    const base = o.colours ? color : (ghost ? GHOST_COLOR : SOLID_COLOR);
    const alpha = ghost ? (o.colours ? 0.22 : 0.13) * opacity : (o.colours ? opacity : 1);
    return new THREE.MeshPhongMaterial({ ...common, color: base, transparent: alpha < 0.99, opacity: alpha, depthWrite: alpha >= 0.99 });
  }

  /** highlight: clash items in red and green; ghost: see through the rest; colours: the rest in its own colours. */
  setOptions(opts) {
    Object.assign(this.opts, opts);
    for (const m of [...this.items, ...this.context]) {
      m.material.dispose();
      m.material = this.material(m.userData);
    }
    this.applyBackground();
    this.render();
  }

  /** The NWD's own background behind the model in its own colours (not see-through); the usual one otherwise. */
  applyBackground() {
    const el = this.canvas.parentElement;
    if (!el) return;
    el.style.background = this.opts.colours && !this.opts.ghost ? backgroundCss(fileBackground) : '';
  }

  // ---------- section planes and box ----------

  /** Section planes in model coordinates: [px, py, pz, nx, ny, nz], keeping the side the normal points to; box: { min, max }. */
  setSections(planes, box) {
    this.planes = planes || [];
    this.clip.length = 0;
    for (const p of planes || []) {
      const n = new THREE.Vector3(p[3], p[4], p[5]).normalize();
      this.clip.push(new THREE.Plane(n, -n.dot(this.local(p))));
    }
    if (this.boxLines) {
      this.overlay.remove(this.boxLines);
      this.boxLines.geometry.dispose();
      this.boxLines.material.dispose();
      this.boxLines = null;
    }
    this.box = box ? { min: box.min.slice(), max: box.max.slice() } : null;
    if (box) {
      for (const [x, y, z] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
        this.clip.push(new THREE.Plane(new THREE.Vector3(x, y, z), 0));
      }
      this.boxLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x1565c0, transparent: true, opacity: 0.75 }));
      this.overlay.add(this.boxLines);
      this.placeBox();
    }
    this.showBoxHandles();
    for (const m of [...this.items, ...this.context]) { m.material.clippingPlanes = this.clip; m.material.needsUpdate = true; }
    this.render();
  }

  /** Move the faces of the section box (model coordinates), cheaply: while a face is dragged. */
  moveBox(box) {
    if (!this.box || !box) { this.setSections(this.planes, box); return; }
    this.box = { min: box.min.slice(), max: box.max.slice() };
    this.placeBox();
    this.showBoxHandles();
    this.render();
  }

  /** Put the box's cutting planes, outline and handles where this.box is. */
  placeBox() {
    const lo = this.local(this.box.min), hi = this.local(this.box.max);
    const cut = this.clip.slice(-6);
    [-lo.x, hi.x, -lo.y, hi.y, -lo.z, hi.z].forEach((c, k) => { cut[k].constant = c; });
    const g = new THREE.EdgesGeometry(new THREE.BoxGeometry(Math.max(1e-4, hi.x - lo.x), Math.max(1e-4, hi.y - lo.y), Math.max(1e-4, hi.z - lo.z)));
    g.translate((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, (lo.z + hi.z) / 2);
    this.boxLines.geometry.dispose();
    this.boxLines.geometry = g;
  }

  // ---------- dragging a face of the section box ----------

  /** Show a handle on each face of the section box, to drag that face in or out. */
  setBoxEditing(on) {
    this.boxEditing = on;
    this.showBoxHandles();
    this.render();
  }

  /** The middle of each face of the box (view coordinates), with its outward direction: +x, -x, +y, -y, +z, -z. */
  boxFaces() {
    if (!this.box) return [];
    const lo = this.local(this.box.min), hi = this.local(this.box.max);
    const c = lo.clone().add(hi).multiplyScalar(0.5);
    return [0, 1, 2].flatMap((k) => [1, -1].map((sign) => {
      const p = c.clone();
      p.setComponent(k, sign > 0 ? hi.getComponent(k) : lo.getComponent(k));
      const n = new THREE.Vector3();
      n.setComponent(k, sign);
      return { axis: k, sign, point: p, normal: n };
    }));
  }

  showBoxHandles() {
    if (this.boxHandles) {
      this.overlay.remove(this.boxHandles);
      this.boxHandles.geometry.dispose();
      this.boxHandles.material.dispose();
      this.boxHandles = null;
    }
    if (!this.box || !this.boxEditing) return;
    const faces = this.boxFaces();
    const pos = new Float32Array(faces.length * 3);
    faces.forEach((f, i) => { pos[3 * i] = f.point.x; pos[3 * i + 1] = f.point.y; pos[3 * i + 2] = f.point.z; });
    this.boxHandles = this.points(pos, null, 15, handleTexture(), 24);
    this.boxHandles.userData.clashPoints = false;
  }

  /** The face handle under a spot on the canvas (CSS pixels), or -1. */
  pickHandle(x, y) {
    if (!this.box || !this.boxEditing) return -1;
    let best = -1, bestD = HANDLE_PX * HANDLE_PX;
    this.boxFaces().forEach((f, i) => {
      const s = this.toScreen(this.world(f.point));
      if (!s) return;
      const d = (s.x - x) ** 2 + (s.y - y) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  }

  /**
   * Dragging a handle moves that face along its direction (the others stay put); 'boxchange' tells of
   * each step and 'boxdone' of the end, with the box in model coordinates. This listens before the
   * turning and panning, so a drag that starts on a handle does nothing else.
   */
  bindBoxHandles(canvas) {
    let drag = null;
    const spot = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.boxEditing) return;
      const p = spot(e);
      const i = this.pickHandle(p.x, p.y);
      if (i < 0) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const f = this.boxFaces()[i];
      // how many pixels one unit along the face's direction moves on screen, and which way
      const a = this.toScreen(this.world(f.point)), b = this.toScreen(this.world(f.point.clone().add(f.normal)));
      if (!a || !b) return;
      const dir = { x: b.x - a.x, y: b.y - a.y };
      const len2 = dir.x * dir.x + dir.y * dir.y;
      if (len2 < 1e-6) return;   // looking straight along the face's direction: it cannot be dragged from here
      canvas.setPointerCapture(e.pointerId);
      drag = { face: f, start: p, dir, len2, box: { min: this.box.min.slice(), max: this.box.max.slice() }, id: e.pointerId };
    }, { capture: true });
    canvas.addEventListener('pointermove', (e) => {
      const p = spot(e);
      if (!drag) {
        if (this.boxEditing && !e.buttons) canvas.classList.toggle('on-handle', this.pickHandle(p.x, p.y) >= 0);
        return;
      }
      e.stopImmediatePropagation();
      const t = ((p.x - drag.start.x) * drag.dir.x + (p.y - drag.start.y) * drag.dir.y) / drag.len2;
      const { axis, sign } = drag.face;
      const box = { min: drag.box.min.slice(), max: drag.box.max.slice() };
      const least = 0.02 * this.unit;   // the box keeps a little thickness
      if (sign > 0) box.max[axis] = Math.max(box.min[axis] + least, drag.box.max[axis] + t);
      else box.min[axis] = Math.min(box.max[axis] - least, drag.box.min[axis] - t);
      drag.now = box;
      this.moveBox(box);
      this.emit('boxchange', box);
    }, { capture: true });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      e.stopImmediatePropagation();
      const box = drag.now;
      drag = null;
      canvas.classList.remove('on-handle');
      if (box) this.emit('boxdone', box);
    };
    canvas.addEventListener('pointerup', end, { capture: true });
    canvas.addEventListener('pointercancel', end, { capture: true });
  }

  // ---------- moving and turning a section plane (as Navisworks' gizmo does) ----------

  /**
   * Show a section plane to move or turn: a see-through square on the plane where the view looks, an
   * arrow along its normal to drag it along, and (mode 'rotate') two rings to turn it. g: { point, normal
   * (model coordinates), size (model units), mode: 'move' | 'rotate' }, or null to hide it. Dragging tells
   * of each step with 'planechange' and of the end with 'planedone', giving { point, normal } (model coordinates).
   */
  setPlaneGizmo(g) {
    if (this.gizmoGroup) {
      this.overlay.remove(this.gizmoGroup);
      this.gizmoGroup.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
      this.gizmoGroup = null;
    }
    this.gizmo = g ? { point: g.point.slice(), normal: g.normal.slice(), size: g.size, mode: g.mode || 'move' } : null;
    if (g) {
      const grp = new THREE.Group();
      const quad = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({
        color: 0x1e88e5, transparent: true, opacity: 0.13, side: THREE.DoubleSide, depthWrite: false,
      }));
      quad.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(18), 3));
      const edge = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x1565c0, transparent: true, opacity: 0.85 }));
      edge.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
      quad.frustumCulled = edge.frustumCulled = false;
      quad.renderOrder = 18;
      edge.renderOrder = 19;
      // the handles, built at size 1 with +Z along the normal; placeGizmo() keeps them the same size on screen
      const handles = new THREE.Group();
      const top = { depthTest: false, depthWrite: false, transparent: true };
      if (this.gizmo.mode === 'move') {
        const blue = 0x1e88e5;
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.78, 10), new THREE.MeshBasicMaterial({ color: blue, ...top }));
        shaft.rotation.x = Math.PI / 2;
        shaft.position.z = 0.39;
        const tip = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.24, 18), new THREE.MeshBasicMaterial({ color: blue, ...top }));
        tip.rotation.x = Math.PI / 2;
        tip.position.z = 0.88;
        const knob = new THREE.Mesh(new THREE.SphereGeometry(0.07, 14, 10), new THREE.MeshBasicMaterial({ color: 0xffffff, ...top }));
        handles.add(shaft, tip, knob);
      } else {
        for (const [axis, color] of [[0, 0xe53935], [1, 0x43a047]]) {
          const ring = new THREE.Mesh(new THREE.TorusGeometry(0.85, 0.022, 8, 64), new THREE.MeshBasicMaterial({ color, ...top }));
          // a torus lies in its XY plane (around Z): turn it to go around the handles' X or Y axis
          if (axis === 0) ring.rotation.y = Math.PI / 2; else ring.rotation.x = Math.PI / 2;
          handles.add(ring);
        }
        handles.add(new THREE.Mesh(new THREE.SphereGeometry(0.06, 14, 10), new THREE.MeshBasicMaterial({ color: 0x1e88e5, ...top })));
      }
      handles.traverse((o) => { o.renderOrder = 25; o.frustumCulled = false; });
      grp.add(quad, edge, handles);
      this.overlay.add(grp);
      this.gizmoGroup = grp;
      this.gizmoParts = { quad, edge, handles };
    }
    this.render();
  }

  /** Model units per CSS pixel at a point of the view (view coordinates). */
  pixelSize(p) {
    if (this.camera === this.ortho) return 2 * this.halfHeight / this.ortho.zoom / this.height;
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    const depth = Math.max(1e-3 * this.unit, p.clone().sub(this.camera.position).dot(dir));
    return 2 * depth * Math.tan(THREE.MathUtils.degToRad(this.persp.fov) / 2) / this.persp.zoom / this.height;
  }

  /** The gizmo's centre (view coordinates): where the view looks, brought onto the plane. */
  gizmoCentre() {
    const g = this.gizmo;
    const n = v3(g.normal).normalize();
    const p = this.local(g.point);
    const t = this.controls ? this.controls.target.clone() : p.clone();
    return t.addScaledVector(n, -t.clone().sub(p).dot(n));
  }

  placeGizmo() {
    const g = this.gizmo;
    const { quad, edge, handles } = this.gizmoParts;
    const n = v3(g.normal).normalize();
    const c = this.gizmoCentre();
    const a = new THREE.Vector3().crossVectors(n, Math.abs(n.z) < 0.9 ? Z : new THREE.Vector3(1, 0, 0)).normalize();
    const b = new THREE.Vector3().crossVectors(n, a);
    const h = g.size / 2;
    const corner = (s, t) => c.clone().addScaledVector(a, s * h).addScaledVector(b, t * h);
    const k = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
    const qp = quad.geometry.attributes.position;
    [k[0], k[1], k[2], k[0], k[2], k[3]].forEach((v, i) => qp.setXYZ(i, v.x, v.y, v.z));
    qp.needsUpdate = true;
    const ep = edge.geometry.attributes.position;
    k.forEach((v, i) => ep.setXYZ(i, v.x, v.y, v.z));
    ep.needsUpdate = true;
    handles.position.copy(c);
    // +Z along the normal, +X along a
    handles.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(a, b, n));
    handles.scale.setScalar(95 * this.pixelSize(c));
    handles.updateMatrixWorld(true);
  }

  /** The part of the gizmo under a spot on the canvas (CSS pixels): { kind: 'arrow' } or { kind: 'ring', axis }; null for none. */
  pickGizmo(x, y) {
    if (!this.gizmoGroup) return null;
    const { handles } = this.gizmoParts;
    const at = (v) => this.toScreen(this.world(v));
    const local = (lx, ly, lz) => new THREE.Vector3(lx, ly, lz).applyMatrix4(handles.matrixWorld);
    const segDist = (p, q) => {
      if (!p || !q) return Infinity;
      const dx = q.x - p.x, dy = q.y - p.y;
      const l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, ((x - p.x) * dx + (y - p.y) * dy) / l2)) : 0;
      return Math.hypot(p.x + t * dx - x, p.y + t * dy - y);
    };
    if (this.gizmo.mode === 'move') {
      const d = Math.min(segDist(at(local(0, 0, 0)), at(local(0, 0, 1))), segDist(at(local(0, 0, 0.75)), at(local(0, 0, 1))) - 4);
      return d < 10 ? { kind: 'arrow' } : null;
    }
    let best = null, bestD = 9;
    for (const axis of [0, 1]) {
      let prev = null;
      for (let i = 0; i <= 64; i++) {
        const t = i / 64 * 2 * Math.PI;
        const v = axis === 0 ? local(0, 0.85 * Math.cos(t), 0.85 * Math.sin(t)) : local(0.85 * Math.cos(t), 0, 0.85 * Math.sin(t));
        const s = at(v);
        if (prev && s) {
          const d = segDist(prev.s, s);
          if (d < bestD) { bestD = d; best = { kind: 'ring', axis, grab: v }; }
        }
        prev = s ? { s } : null;
      }
    }
    return best;
  }

  /** Dragging the arrow moves the plane along its normal; dragging a ring turns it about that ring's axis. */
  bindGizmo(canvas) {
    let drag = null;
    const spot = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.gizmoGroup) return;
      const p = spot(e);
      const hit = this.pickGizmo(p.x, p.y);
      if (!hit) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const g = this.gizmo;
      const c = this.gizmoCentre();
      const n = v3(g.normal).normalize();
      const { handles } = this.gizmoParts;
      const scale = handles.scale.x;
      if (hit.kind === 'arrow') {
        // how far one unit along the normal moves on screen
        const a = this.toScreen(this.world(c)), b = this.toScreen(this.world(c.clone().addScaledVector(n, scale)));
        if (!a || !b) return;
        const dir = { x: (b.x - a.x) / scale, y: (b.y - a.y) / scale };
        const len2 = dir.x * dir.x + dir.y * dir.y;
        if (len2 < 1e-9) return;
        drag = { kind: 'arrow', start: p, c, n, dir, len2, id: e.pointerId };
      } else {
        // the ring's axis (view coordinates), and how far on screen turning by a small angle moves the grab point
        const axis = new THREE.Vector3(hit.axis === 0 ? 1 : 0, hit.axis === 1 ? 1 : 0, 0).applyQuaternion(handles.quaternion).normalize();
        const r = hit.grab.clone().sub(c);
        const tangent = new THREE.Vector3().crossVectors(axis, r);
        const eps = 0.02;
        const a = this.toScreen(this.world(hit.grab)), b = this.toScreen(this.world(hit.grab.clone().addScaledVector(tangent, eps)));
        if (!a || !b) return;
        const v = { x: (b.x - a.x) / eps, y: (b.y - a.y) / eps };
        const len2 = v.x * v.x + v.y * v.y;
        if (len2 < 1e-6) return;
        drag = { kind: 'ring', start: p, c, n, axis, v, len2, id: e.pointerId };
      }
      canvas.setPointerCapture(e.pointerId);
    }, { capture: true });
    canvas.addEventListener('pointermove', (e) => {
      const p = spot(e);
      if (!drag) {
        if (this.gizmoGroup && !e.buttons) canvas.classList.toggle('on-gizmo', !!this.pickGizmo(p.x, p.y));
        return;
      }
      e.stopImmediatePropagation();
      const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
      let point, normal;
      if (drag.kind === 'arrow') {
        const t = (dx * drag.dir.x + dy * drag.dir.y) / drag.len2;
        point = drag.c.clone().addScaledVector(drag.n, t);
        normal = drag.n;
      } else {
        const angle = (dx * drag.v.x + dy * drag.v.y) / drag.len2;
        point = drag.c;
        normal = drag.n.clone().applyAxisAngle(drag.axis, angle).normalize();
      }
      drag.now = { point: this.world(point), normal: [normal.x, normal.y, normal.z] };
      this.gizmo.point = drag.now.point;
      this.gizmo.normal = drag.now.normal;
      this.emit('planechange', drag.now);
      this.render();
    }, { capture: true });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      e.stopImmediatePropagation();
      const now = drag.now;
      drag = null;
      canvas.classList.remove('on-gizmo');
      if (now) this.emit('planedone', now);
    };
    canvas.addEventListener('pointerup', end, { capture: true });
    canvas.addEventListener('pointercancel', end, { capture: true });
  }

  /** Move the section planes without rebuilding the materials: while a plane is dragged (same number of planes, no box). */
  movePlanes(planes) {
    if (this.box || !this.planes || planes.length !== this.planes.length) { this.setSections(planes, this.box); return; }
    this.planes = planes;
    planes.forEach((p, i) => {
      const n = new THREE.Vector3(p[3], p[4], p[5]).normalize();
      this.clip[i].set(n, -n.dot(this.local(p)));
    });
    this.render();
  }

  /** The surface under a spot on the canvas (CSS pixels): { point, normal } in model coordinates, the normal facing the camera; null for none. */
  surfaceAt(x, y) {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(x / this.width * 2 - 1, -(y / this.height) * 2 + 1), this.camera);
    const kept = (h) => this.clip.every((pl) => pl.distanceToPoint(h.point) >= -1e-4);
    const hit = ray.intersectObjects(this.model.children, false).find(kept);
    if (!hit?.face) return null;
    const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
    if (n.dot(ray.ray.direction) > 0) n.negate();
    return { point: this.world(hit.point), normal: [n.x, n.y, n.z] };
  }

  /** What the view turns around and looks at (model coordinates), and the camera's direction. */
  lookAt() {
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    const target = this.pivot || this.controls?.target || this.camera.position.clone().addScaledVector(dir, 10 * this.unit);
    return { target: this.world(target), direction: [dir.x, dir.y, dir.z], distance: target.clone().sub(this.camera.position).length() };
  }

  // ---------- following another view (Compare: the newer file next to the clash report) ----------

  /** Use the same model origin as another view, so cameras can be copied between them. */
  shareOrigin(other) {
    this.origin = other.origin.slice();
    this.hasOrigin = true;
  }

  /** Look exactly as another view (of the same origin) does: camera, what it orbits around and its pivot. */
  copyView(other) {
    const next = other.camera === other.ortho ? this.ortho : this.persp;
    this.halfHeight = other.halfHeight;
    this.persp.fov = other.persp.fov;
    this.persp.zoom = other.persp.zoom;
    this.ortho.zoom = other.ortho.zoom;
    this.switchCamera(next);
    this.updateProjection();
    next.position.copy(other.camera.position);
    next.quaternion.copy(other.camera.quaternion);
    this.pivot = other.pivot ? other.pivot.clone() : null;
    this.applying = true;
    if (this.controls) {
      this.controls.target.copy(other.controls.target);
      this.controls.update();
      // the controls aim the camera at the target: keep the other view's exact direction
      next.quaternion.copy(other.camera.quaternion);
    }
    this.applying = false;
    this.render();
    this.idleSoon();
  }

  local(a) { return new THREE.Vector3(a[0] - this.origin[0], a[1] - this.origin[1], a[2] - this.origin[2]); }
  world(v) { return [v.x + this.origin[0], v.y + this.origin[1], v.z + this.origin[2]]; }

  marker(point, radius) {
    this.clashPoint = point;
    const m = new THREE.Mesh(new THREE.SphereGeometry(radius, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xffd600, depthTest: false, transparent: true, opacity: 0.9 }));
    m.position.copy(this.local(point));
    m.renderOrder = 10;
    this.overlay.add(m);
  }

  // ---------- clash points, when several clashes are shown together ----------

  /** Mark clash points (model coordinates): list of { point, color }; focus: the index to ring. */
  setMarkers(list, focus = -1) {
    for (const o of [...this.overlay.children]) {
      if (!o.userData.clashPoints) continue;
      this.overlay.remove(o);
      o.geometry.dispose();
      o.material.dispose();
    }
    this.markerList = list;
    this.markerDots = this.markerFocus = null;
    if (list.length) {
      const pos = new Float32Array(list.length * 3);
      const col = new Float32Array(list.length * 3);
      const c = new THREE.Color();
      list.forEach((m, i) => {
        const p = this.local(m.point);
        pos[3 * i] = p.x; pos[3 * i + 1] = p.y; pos[3 * i + 2] = p.z;
        c.set(m.color);
        col[3 * i] = c.r; col[3 * i + 1] = c.g; col[3 * i + 2] = c.b;
      });
      // a white disc with a dark edge under each dot, so a dot shows on any colour
      const under = this.points(pos, null, 17, discTexture(), 20);
      under.material.color.set(0xffffff);
      this.markerDots = this.points(pos, col, 11, discTexture(), 21);
    }
    this.setMarkerFocus(focus);
  }

  points(pos, col, size, map, order) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    if (col) g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const m = new THREE.Points(g, new THREE.PointsMaterial({
      size, sizeAttenuation: false, map, vertexColors: !!col, transparent: true, alphaTest: 0.2, depthTest: false, depthWrite: false,
    }));
    m.renderOrder = order;
    m.frustumCulled = false;
    m.userData.clashPoints = true;
    this.overlay.add(m);
    return m;
  }

  /** Ring one clash point (an index in the list given to setMarkers), or none with -1. */
  setMarkerFocus(i) {
    if (this.markerFocus) {
      this.overlay.remove(this.markerFocus);
      this.markerFocus.geometry.dispose();
      this.markerFocus.material.dispose();
      this.markerFocus = null;
    }
    const m = this.markerList[i];
    if (m) {
      const p = this.local(m.point);
      this.markerFocus = this.points(new Float32Array([p.x, p.y, p.z]), null, 30, ringTexture(), 22);
    }
    this.render();
  }

  /** Where a model point is on the canvas, in CSS pixels; null when it is behind the camera. */
  toScreen(point) {
    const v = this.local(point).project(this.camera);
    if (v.z < -1 || v.z > 1) return null;
    return { x: (v.x + 1) / 2 * this.width, y: (1 - v.y) / 2 * this.height };
  }

  /** The clash point nearest to a spot on the canvas (CSS pixels), within a few pixels; -1 if none. */
  pickMarker(x, y, radius = 12) {
    let best = -1, bestD = radius * radius;
    this.markerList.forEach((m, i) => {
      const s = this.toScreen(m.point);
      if (!s) return;
      const d = (s.x - x) ** 2 + (s.y - y) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  }

  // ---------- turning around a point ----------

  /**
   * Left-drag turns the view around the pivot: the point last clicked (it stays where it is on screen),
   * or else the middle of the view. A click without dragging sets the pivot: on a clash dot or the clash
   * point, that clash; on an object, the spot clicked. Shift + left-drag pans (the controls do that).
   */
  bindTurning(canvas) {
    const pointers = new Set();
    let drag = null;
    canvas.addEventListener('pointerdown', (e) => {
      pointers.add(e.pointerId);
      if (pointers.size > 1) { drag = null; return; }   // two fingers: the controls zoom and pan
      const turning = e.button === 0 && !(e.shiftKey || e.ctrlKey || e.metaKey);
      drag = { x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, moved: false, turning, button: e.button };
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drag || pointers.size !== 1) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 4) {
        drag.moved = true;
        if (drag.turning) { drag.x = drag.x0; drag.y = drag.y0; if (!this.flight) this.showPivot(); }
      }
      if (drag.turning && drag.moved) {
        const h = this.height;
        this.turn(-2 * Math.PI * (e.clientX - drag.x) / h, -2 * Math.PI * (e.clientY - drag.y) / h);
        drag.x = e.clientX; drag.y = e.clientY;
      }
    });
    const end = (e) => {
      pointers.delete(e.pointerId);
      const d = drag;
      drag = null;
      if (!d) return;
      if (d.turning && d.moved) { this.hidePivot(400); this.idleSoon(); } else if (!d.moved && d.button === 0 && e.type === 'pointerup') this.click(e);
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
  }

  /** Turn the camera around the pivot: yaw about the vertical, pitch about the camera's own horizontal. */
  turn(yaw, pitch) {
    const cam = this.camera;
    // flying: look around from where the camera is
    const pivot = this.flight ? cam.position.clone() : this.pivot || this.controls.target;
    const dir = cam.getWorldDirection(new THREE.Vector3());
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    // pitching about the camera's horizontal raises or lowers the view by the same angle: stop just short of
    // straight up and straight down (a saved plan view may start past that, and can still be tilted back)
    const tilt = Math.asin(Math.max(-1, Math.min(1, dir.z)));
    if (pitch > 0 && tilt + pitch > MAX_TILT) pitch = Math.max(0, MAX_TILT - tilt);
    if (pitch < 0 && tilt + pitch < -MAX_TILT) pitch = Math.min(0, -MAX_TILT - tilt);
    const q = new THREE.Quaternion().setFromAxisAngle(Z, yaw).multiply(new THREE.Quaternion().setFromAxisAngle(right, pitch));
    const around = (v) => v.sub(pivot).applyQuaternion(q).add(pivot);
    around(cam.position);
    cam.quaternion.premultiply(q);
    around(this.controls.target);
    if (cam === this.ortho) {
      // keep the orthographic camera at its distance behind what it looks at
      const d = cam.getWorldDirection(new THREE.Vector3());
      cam.position.copy(this.controls.target).addScaledVector(d, -ORTHO_BACK);
    }
    this.controls.update();
    this.render();
  }

  click(e) {
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const i = this.pickMarker(x, y);
    if (i >= 0) {
      this.setPivot(this.markerList[i].point);
      this.emit('markerclick', i);
      return;
    }
    const s = this.clashPoint && this.toScreen(this.clashPoint);
    if (s && Math.hypot(s.x - x, s.y - y) < 14) { this.setPivot(this.clashPoint); return; }
    const hit = this.raycast(x, y);
    if (hit) this.setPivot(this.world(hit));
  }

  /**
   * The wheel zooms towards the spot under the mouse (away from it, backwards). Each notch covers a fifth
   * of the way to what is there, but never less than a few centimetres, so zooming keeps its pace however
   * close the camera gets, and carries on through a surface. (The controls' own zoom slowed to a stop
   * near the point they orbit around.)
   */
  bindZoom(canvas) {
    canvas.addEventListener('wheel', (e) => {
      if (!this.controls.enabled) return;
      e.preventDefault();
      e.stopImmediatePropagation();   // instead of the controls' zoom (which still does two-finger pinching)
      let dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
      if (!dy) return;
      dy = Math.max(-300, Math.min(300, dy));
      const r = canvas.getBoundingClientRect();
      this.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.pow(ZOOM_STEP, -dy / 100));
      this.idleSoon();
    }, { capture: true, passive: false });
  }

  /** Zoom by this factor (below 1: closer) about a spot on the canvas, in CSS pixels. */
  zoomAt(x, y, scale) {
    const cam = this.camera;
    const ndc = new THREE.Vector2(x / this.width * 2 - 1, -(y / this.height) * 2 + 1);
    if (cam === this.ortho) {
      // scale the view about the spot under the mouse, which stays where it is
      const before = new THREE.Vector3(ndc.x, ndc.y, 0).unproject(cam);
      cam.zoom = Math.min(1e5, Math.max(1e-3, cam.zoom / scale));
      cam.updateProjectionMatrix();
      const shift = before.sub(new THREE.Vector3(ndc.x, ndc.y, 0).unproject(cam));
      cam.position.add(shift);
      this.controls.target.add(shift);
    } else {
      const ray = new THREE.Raycaster();
      ray.setFromCamera(ndc, cam);
      const d = ray.ray.direction;
      const dir = cam.getWorldDirection(new THREE.Vector3());
      const cos = Math.max(0.2, d.dot(dir));
      const hit = this.zoomHit(x, y);
      const depth = this.controls.target.clone().sub(cam.position).dot(dir);
      // how far along the mouse's ray: to what is under it, or else (empty space) to the depth the view
      // orbits at, but at least a couple of metres
      const u = this.unit;
      const dist = hit ? hit.clone().sub(cam.position).dot(d) : Math.max(depth, EMPTY_DEPTH * u) / cos;
      const move = scale < 1 ? Math.max(dist * (1 - scale), MIN_ZOOM_STEP * u) : -Math.max(dist * (scale - 1), MIN_ZOOM_STEP * u);
      cam.position.addScaledVector(d, move);
      // orbit and pan at the depth of what is under the mouse (panning keeps it under the mouse)
      const ahead = hit ? hit.clone().sub(cam.position).dot(dir) : depth - move * d.dot(dir);
      const at = hit ? Math.max(0.3 * u, ahead > 0.05 * u ? ahead : 0.3 * u) : Math.max(EMPTY_DEPTH * u, ahead);
      this.controls.target.copy(cam.position).addScaledVector(dir, at);
    }
    this.controls.update();
    this.zoomed = { pos: cam.position.clone(), quat: cam.quaternion.clone(), cam };
    this.render();
  }

  /**
   * What is under the mouse, for zooming (view coordinates; null for nothing). A run of wheel notches
   * keeps the first one's point while only zooming has moved the camera and the model is the same: it
   * stays under the mouse, and looking for it again in a large model takes time.
   */
  zoomHit(x, y) {
    const c = this.zoomCache, z = this.zoomed, cam = this.camera;
    const kept = c && z && z.cam === cam && c.serial === this.modelSerial && Math.abs(c.x - x) < 3 && Math.abs(c.y - y) < 3
      && cam.position.distanceToSquared(z.pos) < 1e-12 && cam.quaternion.angleTo(z.quat) < 1e-9
      && c.point && c.point.clone().sub(cam.position).dot(cam.getWorldDirection(new THREE.Vector3())) > MIN_ZOOM_STEP * this.unit;
    if (kept) return c.point;
    const point = this.raycast(x, y);
    this.zoomCache = { x, y, point, serial: this.modelSerial };
    return point;
  }

  /**
   * Fly with the keyboard (when not typing in a box): W / S forward and back, A / D sideways,
   * Q / E down and up; Shift goes faster. The pace suits what is ahead. Dragging while flying looks around.
   */
  bindFlying() {
    const keys = new Set();
    this.flyKeys = keys;
    const typing = (e) => e.target?.closest?.('input, select, textarea, [contenteditable]');
    window.addEventListener('keydown', (e) => {
      if (!FLY_KEYS[e.code] || this.noFly) return;
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e) || document.querySelector('dialog[open]') || !this.shown()) return;
      e.preventDefault();
      this.fast = e.shiftKey;
      if (keys.has(e.code)) return;
      keys.add(e.code);
      if (!this.flight) this.startFlight();
    });
    window.addEventListener('keyup', (e) => { keys.delete(e.code); this.fast = e.shiftKey; });
    window.addEventListener('blur', () => keys.clear());
  }

  /** The canvas is on screen (the clash view and the Viewpoints view each have one). */
  shown() { return this.canvas.isConnected && this.canvas.getClientRects().length > 0 && this.width > 0; }

  startFlight() {
    // the pace: about half the distance to what is straight ahead each second
    const hit = this.raycast(this.width / 2, this.height / 2);
    const cam = this.camera;
    const dir = cam.getWorldDirection(new THREE.Vector3());
    const ahead = hit ? hit.clone().sub(cam.position).dot(dir) : this.controls.target.clone().sub(cam.position).dot(dir);
    const ortho = cam === this.ortho;
    const u = this.unit;
    const size = ortho ? this.halfHeight / cam.zoom : Math.max(0.5 * u, ahead);
    this.flight = { speed: Math.min(40 * u, Math.max(0.6 * u, size * 0.6)), last: performance.now(), start: performance.now() };
    this.pivot = null;
    this.hidePivot(0);
    const step = (t) => {
      const f = this.flight;
      if (!f) return;
      const keys = this.flyKeys;
      if (!keys.size || !this.shown()) {
        this.flight = null;
        keys.clear();
        this.idleSoon();
        return;
      }
      const dt = Math.min(0.1, Math.max(0, (t - f.last) / 1000));
      f.last = t;
      // ease in over the first moment, so a tap moves a little
      const speed = f.speed * (this.fast ? 4 : 1) * Math.min(1, 0.25 + (t - f.start) / 400);
      const k = (code) => (keys.has(code) ? 1 : 0);
      const c = this.camera;
      const fwd = c.getWorldDirection(new THREE.Vector3());
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(c.quaternion);
      // up and down: in a plan or elevation, up and down the screen
      const vertical = c === this.ortho ? new THREE.Vector3(0, 1, 0).applyQuaternion(c.quaternion) : Z;
      const move = new THREE.Vector3()
        .addScaledVector(right, k('KeyD') - k('KeyA'))
        .addScaledVector(vertical, k('KeyE') - k('KeyQ'));
      const ahead = k('KeyW') - k('KeyS');
      if (c === this.ortho) {
        // a plan or elevation has no depth: forward and back zoom in and out
        if (ahead) { c.zoom = Math.min(1e5, Math.max(1e-3, c.zoom * Math.exp(ahead * dt * (this.fast ? 4 : 1.2)))); c.updateProjectionMatrix(); }
        // sideways at a pace that suits how much of the plan is shown
        if (move.lengthSq() > 0) move.normalize().multiplyScalar(this.halfHeight / c.zoom * 0.8 * (this.fast ? 4 : 1) * Math.min(1, 0.25 + (t - f.start) / 400) * dt);
      } else {
        move.addScaledVector(fwd, ahead);
        if (move.lengthSq() > 0) move.normalize().multiplyScalar(speed * dt);
      }
      c.position.add(move);
      this.controls.target.add(move);
      this.controls.update();
      this.render();
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /** Turn around this model point from now on (until the next click or a new view). */
  setPivot(point) {
    const p = this.local(point);
    this.pivot = p;
    // the controls zoom towards, and pan with, a point straight ahead at the pivot's depth
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    const depth = p.clone().sub(this.camera.position).dot(dir);
    if (depth > 0.05 * this.unit) this.setPivotDistance(depth, true);
    this.showPivot();
    this.hidePivot(900);
    this.emit('pivot', point);
  }

  /** The nearest surface under a spot on the canvas (CSS pixels), in view coordinates; null for none. */
  raycast(x, y) {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(x / this.width * 2 - 1, -(y / this.height) * 2 + 1), this.camera);
    const kept = (h) => this.clip.every((pl) => pl.distanceToPoint(h.point) >= -1e-4);
    const first = (meshes) => ray.intersectObjects(meshes, false).find(kept);
    // seeing through the model: the red and green items behind it come first
    const hit = (this.opts.ghost && first(this.items)) || first(this.model.children);
    return hit ? hit.point : null;
  }

  showPivot() {
    const p = this.pivot || this.controls?.target;
    if (!p) return;
    clearTimeout(this.pivotTimer);
    if (!this.pivotMark) {
      this.pivotMark = this.points(new Float32Array(3), null, 18, pivotTexture(), 23);
      this.pivotMark.userData.clashPoints = false;
    }
    this.pivotMark.geometry.attributes.position.setXYZ(0, p.x, p.y, p.z);
    this.pivotMark.geometry.attributes.position.needsUpdate = true;
    this.pivotMark.visible = true;
    this.render();
  }

  hidePivot(after = 0) {
    clearTimeout(this.pivotTimer);
    this.pivotTimer = setTimeout(() => {
      if (!this.pivotMark) return;
      this.pivotMark.visible = false;
      this.render();
    }, after);
  }

  // ---------- cameras ----------

  /**
   * A camera that sees all these model points, looking down at an angle, as a camera for setCamera.
   * minRadius: the least area to show around them, in metres.
   */
  overviewCamera(points, minRadius = 4) {
    const box = new THREE.Box3();
    for (const p of points) box.expandByPoint(v3(p));
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(minRadius * this.unit, box.getSize(new THREE.Vector3()).length() / 2 * 1.15);
    const fov = Math.PI * 50 / 180;
    const half = Math.min(fov / 2, Math.atan(Math.tan(fov / 2) * this.aspect));
    const dir = new THREE.Vector3(-0.55, -0.75, -1).normalize();
    const dist = radius / Math.sin(half);
    return {
      orthographic: false, fov, aspect: 0, fit: false, up: [0, 0, 1], direction: dir.toArray(), target: center.toArray(),
      position: center.clone().addScaledVector(dir, -dist).toArray(),
    };
  }

  /**
   * Point the camera. cam: { orthographic, position, direction, up (model coordinates), fov (radians),
   * height (metres), aspect (of the saved window), target or distance (what to orbit around),
   * fit (widen the view so the whole saved frame shows in a narrower window; default true) }.
   */
  setCamera(cam) {
    if (!this.hasOrigin) { this.origin = cam.position.slice(); this.hasOrigin = true; }
    this.pivot = null;
    const pos = this.local(cam.position);
    const dir = v3(cam.direction).normalize();
    // The view orbits about the vertical. Looking straight down (plan views) the screen's "up" is
    // lost, so lean the camera a hair towards the saved up direction to keep the view's rotation.
    const vertical = dir.dot(Z);
    if (Math.abs(vertical) > 0.9999 && cam.up) dir.addScaledVector(v3(cam.up).normalize(), -1e-3 * Math.sign(vertical)).normalize();
    const saved = cam.aspect > 0 ? cam.aspect : this.aspect;
    const widen = cam.fit === false ? 1 : Math.max(1, saved / this.aspect);
    const next = cam.orthographic ? this.ortho : this.persp;
    if (cam.orthographic) {
      this.halfHeight = Math.max(0.05, cam.height / 2) * widen;
      this.ortho.zoom = 1;
    } else {
      const t = Math.tan(Math.min(3, Math.max(0.02, cam.fov)) / 2) * widen;
      this.persp.fov = THREE.MathUtils.radToDeg(2 * Math.atan(t));
      this.persp.zoom = 1;
    }
    this.switchCamera(next);
    this.updateProjection();
    let target;
    if (cam.target) {
      // orbit around the target, but keep looking exactly the saved way
      const t = this.local(cam.target);
      const along = t.clone().sub(pos).dot(dir);
      target = pos.clone().addScaledVector(dir, cam.orthographic ? along : Math.max(0.5 * this.unit, along));
    } else {
      target = pos.clone().addScaledVector(dir, cam.distance > 0 ? cam.distance : (cam.orthographic ? 0 : 10 * this.unit));
    }
    next.position.copy(cam.orthographic ? target.clone().addScaledVector(dir, -ORTHO_BACK) : pos);
    this.applying = true;
    if (this.controls) {
      this.controls.target.copy(target);
      this.controls.update();
    } else {
      next.lookAt(target);
    }
    this.applying = false;
    this.render();
  }

  switchCamera(c) {
    if (this.camera === c) return;
    this.camera = c;
    if (this.controls) this.controls.object = c;
  }

  /** Orbit around the point this far ahead of the camera, without changing the view (not once a point was clicked). */
  setPivotDistance(distance, clicked = false) {
    if (!this.controls || !(distance > 0) || (this.pivot && !clicked)) return;
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    this.applying = true;
    const target = this.camera.position.clone().addScaledVector(dir, distance);
    if (this.camera === this.ortho) this.ortho.position.copy(target).addScaledVector(dir, -ORTHO_BACK);
    this.controls.target.copy(target);
    this.controls.update();
    this.applying = false;
  }

  /** The current camera, in model coordinates, as the API expects it. */
  cameraRequest() {
    const c = this.camera;
    const dir = new THREE.Vector3();
    c.getWorldDirection(dir);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(c.quaternion);
    const ortho = c === this.ortho;
    const f = this.frame();
    return {
      position: this.world(c.position),
      direction: [dir.x, dir.y, dir.z],
      up: [up.x, up.y, up.z],
      orthographic: ortho,
      fov: ortho ? Math.PI / 4 : 2 * Math.atan(f.halfHeight),
      height: ortho ? 2 * f.halfHeight : 10,
      aspect: this.aspect,
      origin: this.origin,
    };
  }

  /** Half the view's size in the camera's own plane: metres when orthographic, units at 1 m when perspective. */
  frame() {
    if (this.camera === this.ortho) {
      const h = this.halfHeight / this.ortho.zoom;
      return { halfWidth: h * this.aspect, halfHeight: h };
    }
    const t = Math.tan(THREE.MathUtils.degToRad(this.persp.fov) / 2) / this.persp.zoom;
    return { halfWidth: t * this.aspect, halfHeight: t };
  }

  /** Orthographic views: keep the depth range tight around what is loaded, so surfaces do not flicker. */
  fitDepth() {
    const all = new THREE.Box3();
    for (const m of this.model.children) if (m.geometry?.boundingBox) all.union(m.geometry.boundingBox);
    if (all.isEmpty()) return;
    const sphere = all.getBoundingSphere(new THREE.Sphere());
    const dir = new THREE.Vector3();
    this.ortho.getWorldDirection(dir);
    const d = sphere.center.clone().sub(this.ortho.position).dot(dir);
    const near = Math.max(0, d - sphere.radius - 1);
    const far = Math.max(near + 1, d + sphere.radius + 1);
    if (near !== this.ortho.near || far !== this.ortho.far) {
      this.ortho.near = near;
      this.ortho.far = far;
      this.ortho.updateProjectionMatrix();
    }
  }

  itemsBox() {
    const box = new THREE.Box3();
    for (const m of this.items) box.union(m.geometry.boundingBox);
    return box;
  }

  /** Zoom to a box given in model coordinates ({ min, max }). */
  fitModelBox(box) {
    this.fitBox(new THREE.Box3(this.local(box.min), this.local(box.max)));
  }

  /** Zoom to a box (in the view's own coordinates), keeping the viewing direction. */
  fitBox(box) {
    if (!box || box.isEmpty()) return;
    this.pivot = null;
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(0.3 * this.unit, box.getSize(new THREE.Vector3()).length() / 2);
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    this.applying = true;
    if (this.camera === this.ortho) {
      this.ortho.zoom = this.halfHeight / (radius * 1.15);
      this.ortho.position.copy(center).addScaledVector(dir, -ORTHO_BACK);
      this.ortho.updateProjectionMatrix();
    } else {
      const dist = radius / Math.sin(THREE.MathUtils.degToRad(this.persp.fov) / 2) * 1.1;
      this.persp.position.copy(center).addScaledVector(dir, -dist);
    }
    if (this.controls) { this.controls.target.copy(center); this.controls.update(); } else this.camera.lookAt(center);
    this.applying = false;
    this.render();
    this.emit('moved');
    this.emit('idle');
  }

  render() {
    if (this.camera === this.ortho) this.fitDepth();
    if (this.gizmoGroup) this.placeGizmo();
    this.renderer.render(this.scene, this.camera);
    this.emit('render');
  }

  /** Render to a PNG data URL (for reports). */
  snapshot(width = 640, height = 400) {
    this.resize(width, height);
    this.render();
    return this.canvas.toDataURL('image/png');
  }

  dispose() {
    live.delete(this);
    this.clear();
    this.controls?.dispose();
    this.renderer.dispose();
  }
}

Viewer3D.unit = 1;

/**
 * Cameras for one clash. focus: a close view of the two items from the direction of the Navisworks
 * viewpoint; saved: the Navisworks viewpoint itself (null when the clash has none).
 */
export function clashCameras(viewer, detail) {
  const vp = detail && detail.viewpoint;
  const point = detail.point;
  const sizes = [1, 2].map((role) => {
    const box = new THREE.Box3();
    for (const m of viewer.items) if (m.userData.role === role) box.union(m.geometry.boundingBox);
    return box.isEmpty() ? Infinity : box.getSize(new THREE.Vector3()).length();
  });
  const smaller = Math.min(...sizes);
  const u = viewer.unit;
  const radius = Number.isFinite(smaller) ? Math.min(6 * u, Math.max(1.5 * u, 1.2 * smaller)) : 2 * u;
  const fov = Math.PI * 50 / 180;
  const dir = v3(vp ? vp.direction : [-1, -1.2, -0.9]).normalize();
  const dist = radius / Math.sin(fov / 2);
  const focus = {
    orthographic: false, fov, aspect: 0, fit: false, up: vp ? vp.up : [0, 0, 1], direction: dir.toArray(), target: point,
    position: [point[0] - dir.x * dist, point[1] - dir.y * dist, point[2] - dir.z * dist],
  };
  const saved = vp ? { ...vp, target: point } : null;
  return { focus, saved };
}
