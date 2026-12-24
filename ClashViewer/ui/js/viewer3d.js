// The 3D view: perspective or orthographic cameras like Navisworks, section planes and boxes,
// clash items in red and green, and the rest of the model in grey or in its own colours.
import * as THREE from 'three';
import { UndoStack } from './undo.js';
import { OrbitControls } from '../vendor/OrbitControls.js';
import { MOTION_STEPS, MOTION_FLOOR, buildBatches, shapeBox } from './stream.js';
import { PageModel } from './pages.js';
import { showMenu } from './ctxmenu.js';

// Colours are lit as Navisworks lights them: straight on the colour values, with no conversion to linear light
// and back (which brightens every shaded face and washes the colours out).
THREE.ColorManagement.enabled = false;

export const ITEM_COLORS = { 1: 0xe53935, 2: 0x43a047 };
const GHOST_COLOR = 0x9aa6b2;
const SOLID_COLOR = 0xc9d0d8;
const SELECT_COLOR = 0x2f6fe0;   // objects selected in Review, as Navisworks shows a selection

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
// the compass ring's radius, and the view cube's faces: the side each shows (n), and the face's right (u) and up (v)
const RING = 44;
const CUBE_FACES = [
  { name: 'TOP', n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { name: 'BOTTOM', n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
  { name: 'FRONT', n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  { name: 'BACK', n: [0, 1, 0], u: [-1, 0, 0], v: [0, 0, 1] },
  { name: 'RIGHT', n: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1] },
  { name: 'LEFT', n: [-1, 0, 0], u: [0, -1, 0], v: [0, 0, 1] },
];
const CUBE_SIZE = 40;
// the compass's sizes (a scale of its usual 110 pixels), as Revit offers sizes for its view cube
const COMPASS_SIZES = [['Small', 0.8], ['Medium', 1], ['Large', 1.3], ['Extra large', 1.7]];
// turning while the compass is dragged: degrees for each pixel the mouse moves
const COMPASS_DRAG = Math.PI / 150;
const SIDE_NAMES = [['Left (west)', '', 'Right (east)'], ['Front (south)', '', 'Back (north)'], ['Bottom', '', 'Top']];

/**
 * One face of the view cube: nine places to click, the middle for the face itself, the sides for an edge, the
 * corners for a corner (as in Navisworks' and Revit's view cubes).
 */
function cubeFace({ name, n, u, v }) {
  const h = CUBE_SIZE / 2;
  const m = [...u, 0, ...v.map((x) => -x), 0, ...n, 0, ...n.map((x) => x * h), 1].join(',');
  let cells = '';
  for (const b of [1, 0, -1]) {
    for (const a of [-1, 0, 1]) {
      const d = [0, 1, 2].map((i) => n[i] + a * u[i] + b * v[i]);
      const title = [2, 1, 0].map((i) => SIDE_NAMES[i][d[i] + 1]).filter(Boolean).join(' · ');
      cells += `<i data-look="${d.join(',')}" title="View from: ${title} (drag to turn the view; right-click for its size)"></i>`;
    }
  }
  return `<div class="vc-face" style="transform:matrix3d(${m})">${cells}<span>${name}</span></div>`;
}
const MAX_TILT = Math.asin(0.9995);   // how close to straight up or down turning goes
const ZOOM_STEP = 0.8;        // one wheel notch: this much of the way to what is under the mouse is left
const MIN_ZOOM_STEP = 0.05;   // metres: zooming keeps going (through a surface) however close it is
const EMPTY_DEPTH = 2;        // metres: the pace of zooming where nothing is under the mouse
const HANDLE_PX = 11;         // how near (CSS pixels) a click must be to a section box handle to drag it
const ARROW_PX = 46;          // the length on screen of an arrow on a face of the section box

/** A copy of a section box: { min, max } along its own axes, and its rotation if it is turned. */
export function copyBox(box) {
  const b = { min: box.min.slice(), max: box.max.slice() };
  if (box.rot && !isIdentity(box.rot)) b.rot = box.rot.slice();
  return b;
}
const isIdentity = (r) => Math.abs(r[0]) < 1e-12 && Math.abs(r[1]) < 1e-12 && Math.abs(r[2]) < 1e-12;
function boxQuat(box) {
  const r = box?.rot;
  return r ? new THREE.Quaternion(r[0], r[1], r[2], r[3]).normalize() : new THREE.Quaternion();
}

/** The corners of a section box in model coordinates. */
export function boxCorners(box) {
  const q = boxQuat(box);
  const out = [];
  for (const x of [box.min[0], box.max[0]]) for (const y of [box.min[1], box.max[1]]) for (const z of [box.min[2], box.max[2]]) {
    out.push(box.rot ? new THREE.Vector3(x, y, z).applyQuaternion(q).toArray() : [x, y, z]);
  }
  return out;
}

/** What a section box spans along the model's axes: itself when it is not turned. */
export function boxExtent(box) {
  if (!box.rot) return { min: box.min.slice(), max: box.max.slice() };
  const c = boxCorners(box);
  return { min: [0, 1, 2].map((k) => Math.min(...c.map((p) => p[k]))), max: [0, 1, 2].map((k) => Math.max(...c.map((p) => p[k]))) };
}

/** The box with its faces square to the model's axes again, round what it spanned. */
export function squareBox(box) { return boxExtent(box); }

function segmentDistance(x, y, p, q) {
  const dx = q.x - p.x, dy = q.y - p.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((x - p.x) * dx + (y - p.y) * dy) / l2)) : 0;
  return Math.hypot(p.x + t * dx - x, p.y + t * dy - y);
}
const FLY_KEYS = { KeyW: 1, KeyS: 1, KeyA: 1, KeyD: 1, KeyQ: 1, KeyE: 1 };
// up and down while flying (only then: Space and Ctrl mean other things the rest of the time)
const UP_DOWN = { Space: 1, ControlLeft: -1, ControlRight: -1 };
let flyingView = null;   // the view flying now (the keys and Ctrl belong to it)

export class Viewer3D {
  constructor(canvas, { interactive = true } = {}) {
    this.canvas = canvas;
    this.interactive = interactive;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true, preserveDrawingBuffer: !interactive });
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(this.pixelRatio);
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
    this.listeners = { pick: [], history: [], idle: [], moved: [], resize: [], render: [], markerclick: [], pivot: [], aimed: [], boxchange: [], boxdone: [], planechange: [], planedone: [], lost: [] };
    // the graphics card gave up (most often: out of memory, with Detail: All objects on a big model)
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.emit('lost'); });
    this.noFly = false;      // a view that follows another (Compare) does not fly by itself
    this.boxEditing = false; // the section box shows a handle on each face, to drag
    this.markerList = [];
    this.pivot = null;       // the point the view turns around, set by clicking (view coordinates); null: the middle of the view
    this.lookFromEye = false; // flying (from the first fly key until a click picks a point): the view turns where the camera is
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
      // Shift + middle-drag turns the view (as in Navisworks), so the controls must not pan then: this runs
      // before their own listener, which reads the button's action as the drag starts
      canvas.addEventListener('pointerdown', (e) => {
        this.controls.mouseButtons.MIDDLE = e.button === 1 && e.shiftKey ? null : THREE.MOUSE.PAN;
        // while flying, Ctrl is held to go down: a drag still steers (see bindTurning) and does not pan
        this.controls.mouseButtons.LEFT = e.button === 0 && e.ctrlKey && this.movingByKeys() ? null : THREE.MOUSE.ROTATE;
      }, { capture: true });
      this.controls.addEventListener('change', () => {
        if (!this.applying) this.moving();
        this.render();
        if (!this.applying) this.emit('moved');
      });
      this.controls.addEventListener('end', () => this.idleSoon());
      this.bindBoxHandles(canvas);
      this.bindGizmo(canvas);
      this.bindTurning(canvas);
      this.bindZoom(canvas);
      this.bindFlying();
      this.bindHistory();
      this.bindCompass();
      new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
      this.resize();
    }
  }

  /** Model units per metre of the file shown (3.28 in a file in feet): sizes in metres are scaled by it. */
  get unit() { return Viewer3D.unit; }

  on(event, cb) { this.listeners[event].push(cb); }
  emit(event, ...args) {
    if (event === 'idle') this.noteView();
    for (const cb of this.listeners[event]) cb(...args);
  }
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
    this.lookFromEye = false;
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
      if (o.isInstancedMesh) o.dispose();
    }
    this.items = [];
    this.context = [];
    this.streamed = null;
    this.pages = null;
    this.overlayMeshes = [];
    this.pickMesh = null;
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

  /**
   * Replace the model with an answer in the "NWS3" layout (see stream.js), built from the shapes in the cache.
   * Each batch keeps the fragment and first index of its objects, to find what was clicked.
   */
  setStream(scene, cache) {
    if (!this.hasOrigin) { this.origin = scene.origin.slice(); this.hasOrigin = true; }
    const shift = [scene.origin[0] - this.origin[0], scene.origin[1] - this.origin[1], scene.origin[2] - this.origin[2]];
    const batches = buildBatches(scene, cache, shift);
    this.clearModel();
    for (const b of batches) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(b.positions, 3));
      g.setIndex(new THREE.BufferAttribute(b.indices, 1));
      g.computeBoundingBox();
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g);
      m.userData = { role: b.role, color: b.color, opacity: b.opacity, sel: b.sel, frags: b.frags, starts: b.starts, steps: b.steps };
      m.material = this.material(m.userData);
      m.renderOrder = b.role ? 1 : 2;
      this.model.add(m);
      (b.role ? this.items : this.context).push(m);
    }
    this.streamed = { scene, cache, shift, batches: this.model.children.slice() };
    this.drawnStep = -1;
    if (this.motionStep === undefined) this.motionStep = MOTION_STEPS.length - 1;
    this.info = scene.info;
    this.render();
  }

  /**
   * Start a model that keeps what it draws and grows a page at a time (Detail: All objects; see pages.js),
   * in place of the one drawn now.
   */
  startPages() {
    this.clearModel();
    this.pages = new PageModel(this);
    this.drawnStep = -1;
    if (this.motionStep === undefined) this.motionStep = MOTION_STEPS.length - 1;
  }

  /** Add a page of objects (an "NWS3" answer that left out what is drawn already) to the model of startPages. */
  addPage(scene, cache) {
    if (!this.pages) this.startPages();
    if (!this.hasOrigin) { this.origin = scene.origin.slice(); this.hasOrigin = true; }
    const shift = [scene.origin[0] - this.origin[0], scene.origin[1] - this.origin[1], scene.origin[2] - this.origin[2]];
    this.modelSerial = (this.modelSerial || 0) + 1;
    this.pages.add(scene, cache, shift);
    this.drawnStep = -1;
    this.info = scene.info;
    this.render();
  }

  /** Draw the objects of an answer over the model in the selection colour (the selection, with All objects). */
  setOverlay(scene, cache) {
    this.clearOverlay();
    if (!scene || !scene.objects.n) { this.render(); return; }
    if (!this.hasOrigin) { this.origin = scene.origin.slice(); this.hasOrigin = true; }
    const shift = [scene.origin[0] - this.origin[0], scene.origin[1] - this.origin[1], scene.origin[2] - this.origin[2]];
    for (const b of buildBatches(scene, cache, shift)) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(b.positions, 3));
      g.setIndex(new THREE.BufferAttribute(b.indices, 1));
      g.computeBoundingBox();
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g);
      m.userData = { role: 0, color: b.color, opacity: 1, sel: true, overlay: true, steps: b.steps };
      m.material = this.material(m.userData);
      m.renderOrder = 3;
      this.model.add(m);
      this.context.push(m);
      this.overlayMeshes.push(m);
    }
    this.drawnStep = -1;
    this.render();
  }

  clearOverlay() {
    for (const m of this.overlayMeshes || []) {
      this.model.remove(m);
      m.geometry.dispose();
      m.material.dispose();
      const at = this.context.indexOf(m);
      if (at >= 0) this.context.splice(at, 1);
    }
    this.overlayMeshes = [];
  }

  material({ role, color, opacity, sel, overlay }) {
    const o = this.opts;
    const common = { flatShading: true, side: THREE.DoubleSide, clippingPlanes: this.clip, shininess: 12 };
    if (sel) {
      const m = new THREE.MeshPhongMaterial({ ...common, color: SELECT_COLOR, emissive: 0x0b2350, shininess: 30 });
      // drawn over the same objects in their own colours
      if (overlay) { m.polygonOffset = true; m.polygonOffsetFactor = m.polygonOffsetUnits = -1; }
      return m;
    }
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
    this.box = box ? copyBox(box) : null;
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
    this.box = copyBox(box);
    this.placeBox();
    this.showBoxHandles();
    this.render();
  }

  /**
   * The section box's own frame. A box is { min, max } along its own axes (model units), and rot: the
   * rotation (quaternion x, y, z, w) from the model's axes to them; with no rot they are the model's.
   */
  boxFrame(box = this.box) {
    const q = boxQuat(box);
    const axes = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)].map((a) => a.applyQuaternion(q));
    return { q, axes, lo: box.min, hi: box.max, o: new THREE.Vector3(...this.origin) };
  }

  /** A point given along the box's axes, in view coordinates. */
  boxPoint(f, p) { return new THREE.Vector3(p[0], p[1], p[2]).applyQuaternion(f.q).sub(f.o); }

  /** Put the box's cutting planes, outline and handles where this.box is. */
  placeBox() {
    const f = this.boxFrame();
    const cut = this.clip.slice(-6);
    for (let k = 0; k < 3; k++) {
      // keep what lies between the two faces: lo <= a·x <= hi, x in model coordinates
      const a = f.axes[k], ao = a.dot(f.o);
      cut[2 * k].normal.copy(a);
      cut[2 * k].constant = ao - f.lo[k];
      cut[2 * k + 1].normal.copy(a).negate();
      cut[2 * k + 1].constant = f.hi[k] - ao;
    }
    const size = [0, 1, 2].map((k) => Math.max(1e-4, f.hi[k] - f.lo[k]));
    const g = new THREE.EdgesGeometry(new THREE.BoxGeometry(...size));
    g.translate((f.lo[0] + f.hi[0]) / 2, (f.lo[1] + f.hi[1]) / 2, (f.lo[2] + f.hi[2]) / 2);
    g.applyQuaternion(f.q);
    g.translate(-f.o.x, -f.o.y, -f.o.z);
    this.boxLines.geometry.dispose();
    this.boxLines.geometry = g;
  }

  /**
   * The box turned so that the face nearest in direction to a surface lies on it (point and normal in
   * model coordinates, the normal facing the camera), keeping what is behind the surface as Align to
   * surface does for a plane; the other faces stay about where they were.
   */
  alignedBox(box, point, normal) {
    const q0 = boxQuat(box);
    const axes = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)].map((a) => a.applyQuaternion(q0));
    const inward = v3(normal).normalize().negate();
    let k = 0;
    axes.forEach((a, i) => { if (Math.abs(a.dot(inward)) > Math.abs(axes[k].dot(inward))) k = i; });
    const s = Math.sign(axes[k].dot(inward)) || 1;
    // the smallest turn that brings that axis onto the surface's normal
    const q = new THREE.Quaternion().setFromUnitVectors(axes[k].clone().multiplyScalar(s), inward).multiply(q0).normalize();
    const back = q.clone().invert();
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const x of [box.min[0], box.max[0]]) for (const y of [box.min[1], box.max[1]]) for (const z of [box.min[2], box.max[2]]) {
      const c = new THREE.Vector3(x, y, z).applyQuaternion(q0).applyQuaternion(back).toArray();
      for (let j = 0; j < 3; j++) { min[j] = Math.min(min[j], c[j]); max[j] = Math.max(max[j], c[j]); }
    }
    const at = new THREE.Vector3(...point).applyQuaternion(back).getComponent(k);
    const deep = Math.max(max[k] - min[k], 0.5 * this.unit);
    if (s > 0) { min[k] = at; if (max[k] < at + 0.05 * this.unit) max[k] = at + deep; } else { max[k] = at; if (min[k] > at - 0.05 * this.unit) min[k] = at - deep; }
    return { min, max, rot: [q.x, q.y, q.z, q.w] };
  }

  // ---------- dragging a face of the section box ----------

  /** Show a handle on each face of the section box, to drag that face in or out. */
  setBoxEditing(on) {
    this.boxEditing = on;
    this.showBoxHandles();
    this.render();
  }

  /**
   * A handle for each face of the box (view coordinates), with its outward direction: +x, -x, +y, -y, +z, -z
   * along the box's own axes. Each sits on its face as near as it can to what the view looks at, so the
   * handles stay at hand inside a large box.
   */
  boxFaces() {
    if (!this.box) return [];
    const f = this.boxFrame();
    const mid = [0, 1, 2].map((k) => (f.lo[k] + f.hi[k]) / 2);
    const look = this.controls ? new THREE.Vector3(...this.world(this.controls.target)).applyQuaternion(f.q.clone().invert()).toArray() : mid;
    return [0, 1, 2].flatMap((k) => [1, -1].map((sign) => {
      const p = mid.slice();
      for (let j = 0; j < 3; j++) {
        if (j === k) continue;
        const m = 0.15 * (f.hi[j] - f.lo[j]);
        p[j] = Math.min(f.hi[j] - m, Math.max(f.lo[j] + m, look[j]));
      }
      p[k] = sign > 0 ? f.hi[k] : f.lo[k];
      return { axis: k, sign, point: this.boxPoint(f, p), normal: f.axes[k].clone().multiplyScalar(sign) };
    }));
  }

  /** How the handles of the section box look: 'arrows' (the usual) or 'dots'; kept on this computer. */
  /** The compass's size (a scale of its usual size), one for every 3D view, kept between sessions. */
  static get compassSize() {
    const v = Number(localStorage.getItem('compassSize'));
    return COMPASS_SIZES.some(([, s]) => s === v) ? v : 1;
  }
  static set compassSize(v) {
    localStorage.setItem('compassSize', String(v));
    for (const w of live) w.compass?.el.style.setProperty('--cs', String(Viewer3D.compassSize));
  }

  static get handleStyle() { return localStorage.getItem('boxHandles') === 'dots' ? 'dots' : 'arrows'; }
  static set handleStyle(v) { localStorage.setItem('boxHandles', v === 'dots' ? 'dots' : 'arrows'); for (const w of live) w.showBoxHandles(); }

  showBoxHandles() {
    if (this.boxHandles) {
      this.overlay.remove(this.boxHandles);
      this.boxHandles.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
      this.boxHandles = null;
    }
    if (!this.box || !this.boxEditing) { this.render(); return; }
    if (Viewer3D.handleStyle === 'dots') {
      this.boxHandles = this.points(new Float32Array(18), null, 15, handleTexture(), 24);
      this.boxHandles.userData.clashPoints = false;
    } else {
      // an arrow out of each face, built at size 1 along +Z; placeBoxHandles keeps it the same size on screen
      const grp = new THREE.Group();
      const top = { depthTest: false, depthWrite: false, transparent: true };
      for (let i = 0; i < 6; i++) {
        const arrow = new THREE.Group();
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.7, 10), new THREE.MeshBasicMaterial({ color: 0x1565c0, ...top }));
        shaft.rotation.x = Math.PI / 2;
        shaft.position.z = 0.35;
        const tip = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.3, 18), new THREE.MeshBasicMaterial({ color: 0x1e88e5, ...top }));
        tip.rotation.x = Math.PI / 2;
        tip.position.z = 0.85;
        const foot = new THREE.Mesh(new THREE.SphereGeometry(0.08, 14, 10), new THREE.MeshBasicMaterial({ color: 0xffffff, ...top }));
        arrow.add(shaft, tip, foot);
        grp.add(arrow);
      }
      grp.traverse((o) => { o.renderOrder = 24; o.frustumCulled = false; });
      this.overlay.add(grp);
      this.boxHandles = grp;
    }
    this.placeBoxHandles();
    this.render();
  }

  /** Move the handles to their faces (at each frame: they follow what the view looks at). */
  placeBoxHandles() {
    const h = this.boxHandles;
    if (!h || !this.box) return;
    const faces = this.boxFaces();
    if (h.isPoints) {
      const pos = h.geometry.attributes.position;
      faces.forEach((f, i) => pos.setXYZ(i, f.point.x, f.point.y, f.point.z));
      pos.needsUpdate = true;
      return;
    }
    faces.forEach((f, i) => {
      const a = h.children[i];
      a.position.copy(f.point);
      a.quaternion.setFromUnitVectors(Z, f.normal);
      a.scale.setScalar(ARROW_PX * this.pixelSize(f.point));
    });
    h.updateMatrixWorld(true);
  }

  /** The face handle under a spot on the canvas (CSS pixels), or -1. */
  pickHandle(x, y) {
    if (!this.box || !this.boxEditing) return -1;
    const arrows = Viewer3D.handleStyle !== 'dots';
    let best = -1, bestD = HANDLE_PX;
    this.boxFaces().forEach((f, i) => {
      const s = this.toScreen(this.world(f.point));
      if (!s) return;
      let d = Math.hypot(s.x - x, s.y - y);
      if (arrows) {
        const e = this.toScreen(this.world(f.point.clone().addScaledVector(f.normal, ARROW_PX * this.pixelSize(f.point))));
        if (e) d = Math.min(d, segmentDistance(x, y, s, e));
      }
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
      drag = { face: f, start: p, dir, len2, box: copyBox(this.box), id: e.pointerId };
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
      const box = copyBox(drag.box);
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
    // where "Bring here" put the handles stays while the same plane is shown (g.key)
    const anchor = g && this.gizmo && g.key != null && g.key === this.gizmo.key ? this.gizmo.anchor : null;
    this.gizmo = g ? { point: g.point.slice(), normal: g.normal.slice(), size: g.size, mode: g.mode || 'move', key: g.key, anchor } : null;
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

  /**
   * The gizmo's centre (view coordinates): where the view looks, brought onto the plane; after "Bring here",
   * the spot it was brought to, brought onto the plane.
   */
  gizmoCentre() {
    const g = this.gizmo;
    const n = v3(g.normal).normalize();
    const p = this.local(g.point);
    const t = g.anchor ? this.local(g.anchor) : this.controls ? this.controls.target.clone() : p.clone();
    return t.addScaledVector(n, -t.clone().sub(p).dot(n));
  }

  /** Where the gizmo's arrow and rings are (view coordinates): on the plane, or off it where it was brought to. */
  gizmoHandlesAt() {
    return this.gizmo.anchor ? this.local(this.gizmo.anchor) : this.gizmoCentre();
  }

  /**
   * Bring the gizmo into the middle of the view: onto the plane where the middle of the view meets it, or,
   * when it does not meet it ahead (the plane is out of sight), just ahead of the camera, off the plane.
   */
  bringGizmo() {
    const g = this.gizmo;
    if (!g) return false;
    const n = v3(g.normal).normalize();
    const p = this.local(g.point);
    const cam = this.camera;
    const dir = cam.getWorldDirection(new THREE.Vector3());
    const ahead = this.controls ? this.controls.target.clone() : cam.position.clone().addScaledVector(dir, 10 * this.unit);
    const reach = Math.max(ahead.distanceTo(cam.position), 1 * this.unit);
    let at = null;
    const along = n.dot(dir);
    if (Math.abs(along) > 0.08) {
      const t = n.dot(p.clone().sub(cam.position)) / along;
      if (t > 0 && (cam === this.ortho || t < 4 * reach)) at = cam.position.clone().addScaledVector(dir, t);
    }
    g.anchor = this.world(at || ahead);
    this.render();
    return true;
  }

  placeGizmo() {
    const g = this.gizmo;
    const { quad, edge, handles } = this.gizmoParts;
    const n = v3(g.normal).normalize();
    const c = this.gizmoCentre();
    const at = this.gizmoHandlesAt();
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
    handles.position.copy(at);
    // +Z along the normal, +X along a
    handles.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(a, b, n));
    handles.scale.setScalar(95 * this.pixelSize(at));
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
      const at = this.gizmoHandlesAt();
      const n = v3(g.normal).normalize();
      const { handles } = this.gizmoParts;
      const scale = handles.scale.x;
      if (hit.kind === 'arrow') {
        // how far one unit along the normal moves on screen
        const a = this.toScreen(this.world(at)), b = this.toScreen(this.world(at.clone().addScaledVector(n, scale)));
        if (!a || !b) return;
        const dir = { x: (b.x - a.x) / scale, y: (b.y - a.y) / scale };
        const len2 = dir.x * dir.x + dir.y * dir.y;
        if (len2 < 1e-9) return;
        drag = { kind: 'arrow', start: p, c, n, dir, len2, id: e.pointerId, anchor: g.anchor ? at : null };
      } else {
        // the ring's axis (view coordinates), and how far on screen turning by a small angle moves the grab point
        const axis = new THREE.Vector3(hit.axis === 0 ? 1 : 0, hit.axis === 1 ? 1 : 0, 0).applyQuaternion(handles.quaternion).normalize();
        const r = hit.grab.clone().sub(at);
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
        // handles brought off the plane move with it
        if (drag.anchor) this.gizmo.anchor = this.world(drag.anchor.clone().addScaledVector(drag.n, t));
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
    const h = this.hitAt(x, y);
    return h && { point: h.point, normal: h.normal };
  }

  /**
   * The model under a spot of the view (null: nothing): the point and the surface's normal facing the camera,
   * and the corners of the triangle hit, in model coordinates (to snap a measurement to an edge or corner).
   */
  hitAt(x, y) {
    const ray = new THREE.Raycaster();
    this.camera.updateMatrixWorld();
    ray.setFromCamera(new THREE.Vector2(x / this.width * 2 - 1, -(y / this.height) * 2 + 1), this.camera);
    const kept = (h) => this.clip.every((pl) => pl.distanceToPoint(h.point) >= -1e-4);
    const hit = this.pages
      ? this.pages.hit(ray.ray, (p) => this.clip.every((pl) => pl.distanceToPoint(p) >= -1e-4))
      : ray.intersectObjects(this.model.children, false).find(kept);
    if (!hit?.face) return null;
    let tri = hit.tri;
    if (!tri && hit.face.a != null) {
      const pos = hit.object.geometry.attributes.position;
      const m = hit.object.matrixWorld.clone();
      if (hit.instanceId != null && hit.object.isInstancedMesh) {
        const im = new THREE.Matrix4();
        hit.object.getMatrixAt(hit.instanceId, im);
        m.multiply(im);
      }
      tri = [hit.face.a, hit.face.b, hit.face.c].map((i) => new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m));
    }
    // the surface's direction from its corners as placed (a copy of a shape may be turned), else from the face
    let n = tri ? tri[1].clone().sub(tri[0]).cross(tri[2].clone().sub(tri[0])) : null;
    if (!n || n.lengthSq() < 1e-20) n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
    n.normalize();
    if (n.dot(ray.ray.direction) > 0) n.negate();
    return { point: this.world(hit.point), normal: [n.x, n.y, n.z], corners: tri ? tri.map((v) => this.world(v)) : null };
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

  // ---------- the compass ----------

  /**
   * North, east, south and west on a ring in the corner, as Navisworks' and Revit's view cube show them: the top
   * of the ring is the way the view faces, and it flattens as the view tilts towards the horizon. North is the
   * model's +Y, as Navisworks shows it unless a file sets another. Clicking a letter turns the view to face that way.
   * As in Revit, dragging the cube turns the view any way (the model follows the mouse), and dragging the ring
   * or a letter turns it about the vertical only. A right-click offers its size.
   */
  bindCompass() {
    const host = this.canvas.parentElement;
    if (!host) return;
    const el = document.createElement('div');
    el.className = 'compass';
    // the ring and the north arrow behind the cube, the letters in front of it (always there to click)
    el.innerHTML = `<svg class="c-back" viewBox="-55 -55 110 110" width="110" height="110" aria-hidden="true">
      <ellipse class="c-ring" cx="0" cy="0" rx="${RING}" ry="${RING}"/>
      <path class="c-north" d=""/>
      <ellipse class="c-ring-hit" cx="0" cy="0" rx="${RING}" ry="${RING}"><title>Drag to turn the view around (right-click for its size)</title></ellipse>
    </svg>
    <div class="vcube">${CUBE_FACES.map((f) => cubeFace(f)).join('')}</div>
    <svg class="c-front" viewBox="-55 -55 110 110" width="110" height="110">
      ${['N', 'E', 'S', 'W'].map((t) => `<g class="c-dir" data-dir="${t}"><title>Face ${{ N: 'north', E: 'east', S: 'south', W: 'west' }[t]}</title><circle r="8.5"/><text text-anchor="middle" dominant-baseline="central">${t}</text></g>`).join('')}
    </svg>`;
    // a drag turns the view; a click without one picks a face, an edge, a corner or a letter
    let drag = null, dragged = false;
    el.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      if (e.button !== 0 || this.going || !this.controls) return;
      const onCube = !!e.target.closest?.('.vcube');
      if (!onCube && !e.target.closest?.('[data-dir], .c-ring-hit')) return;
      drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, moved: false, any: onCube };
      dragged = false;
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (!drag.moved) {
        if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) <= 3) return;
        drag.moved = true;
        drag.x = drag.x0; drag.y = drag.y0;
        // only now: captured from the press, a plain click would land on the compass, not the face under the mouse
        try { el.setPointerCapture(e.pointerId); } catch { /* not capturable: moves outside the compass are missed */ }
        this.noteStart();
        el.classList.add('dragging');
        if (!this.flight && !this.lookFromEye) this.showPivot();
      }
      this.turn(-COMPASS_DRAG * (e.clientX - drag.x), drag.any ? -COMPASS_DRAG * (e.clientY - drag.y) : 0);
      drag.x = e.clientX; drag.y = e.clientY;
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const d = drag;
      drag = null;
      el.classList.remove('dragging');
      if (!d.moved) return;
      // the click that follows the drag picks nothing
      dragged = true;
      setTimeout(() => { dragged = false; }, 0);
      this.hidePivot(400);
      this.idleSoon();
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('contextmenu', (e) => {
      const now = Viewer3D.compassSize;
      showMenu(e, COMPASS_SIZES.map(([label, v]) => ({ label: `${v === now ? '✓ ' : ''}${label}`, run: () => { Viewer3D.compassSize = v; } })), 'View cube size');
    });
    el.style.setProperty('--cs', String(Viewer3D.compassSize));
    el.addEventListener('click', (e) => {
      if (dragged) { dragged = false; return; }
      const g = e.target.closest?.('[data-dir]');
      if (g) { this.face({ N: [0, 1], E: [1, 0], S: [0, -1], W: [-1, 0] }[g.dataset.dir]); return; }
      const c = e.target.closest?.('[data-look]');
      if (c) this.orient(c.dataset.look.split(',').map(Number));
    });
    host.appendChild(el);
    this.compass = {
      el, ring: el.querySelector('.c-ring'), ringHit: el.querySelector('.c-ring-hit'), north: el.querySelector('.c-north'), cube: el.querySelector('.vcube'),
      dirs: [...el.querySelectorAll('.c-dir')].map((g) => ({ g, w: { N: [0, 1], E: [1, 0], S: [0, -1], W: [-1, 0] }[g.dataset.dir] })),
      key: '',
    };
    this.on('render', () => this.updateCompass());
  }

  /** The way the view faces on the ground (unit [x, y]), and how flat the ground looks (1: from straight above). */
  heading() {
    const cam = this.camera;
    const r = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    let fx = -r.y, fy = r.x;   // the screen's right turned a quarter: ahead, on the ground
    let l = Math.hypot(fx, fy);
    if (l < 1e-3) {
      const d = cam.getWorldDirection(new THREE.Vector3());
      fx = d.x; fy = d.y; l = Math.hypot(fx, fy) || 1;
    }
    const d = cam.getWorldDirection(new THREE.Vector3());
    // below: looking up, so the ground is seen from under it and what is ahead is drawn lower, not higher
    return { f: [fx / l, fy / l], flat: Math.max(0.6, Math.min(1, Math.abs(d.z))), below: d.z > 1e-6 };
  }

  updateCompass() {
    const c = this.compass;
    if (!c || !this.camera) return;
    const { f, flat, below } = this.heading();
    const q = this.camera.quaternion;
    const key = `${q.x.toFixed(4)},${q.y.toFixed(4)},${q.z.toFixed(4)},${q.w.toFixed(4)}`;
    if (key === c.key) return;
    c.key = key;
    // the cube turns as the model does: a model direction w is drawn at (right·w, -up·w), nearer for towards·w
    const R3 = new THREE.Vector3(1, 0, 0).applyQuaternion(q), U3 = new THREE.Vector3(0, 1, 0).applyQuaternion(q), B3 = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    const n = (x) => x.toFixed(4);
    c.cube.style.transform = `matrix3d(${n(R3.x)},${n(-U3.x)},${n(B3.x)},0,${n(R3.y)},${n(-U3.y)},${n(B3.y)},0,${n(R3.z)},${n(-U3.z)},${n(B3.z)},0,0,0,0,1)`;
    const R = RING;
    const at = (w) => {
      // across: along the screen's right (f turned back a quarter); up: along f
      const x = w[0] * f[1] - w[1] * f[0];
      const y = w[0] * f[0] + w[1] * f[1];
      return [R * x, -R * y * flat * (below ? -1 : 1)];
    };
    c.ring.setAttribute('ry', String(R * flat));
    c.ringHit.setAttribute('ry', String(R * flat));
    for (const d of c.dirs) {
      const [x, y] = at(d.w);
      d.g.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
    }
    const [nx, ny] = at([0, 1]);
    const l = Math.hypot(nx, ny) || 1;
    const px = -ny / l * 4, py = nx / l * 4;
    c.north.setAttribute('d', `M ${(nx * 0.62).toFixed(1)} ${(ny * 0.62).toFixed(1)} L ${px.toFixed(1)} ${py.toFixed(1)} L ${(-px).toFixed(1)} ${(-py).toFixed(1)} Z`);
  }

  /** Turn the view about the vertical, around the point it turns about, until it faces w ([x, y] on the ground). */
  face(w) {
    if (!this.controls || this.going) return;
    this.noteStart();
    const { f } = this.heading();
    let yaw = Math.atan2(w[1], w[0]) - Math.atan2(f[1], f[0]);
    while (yaw > Math.PI) yaw -= 2 * Math.PI;
    while (yaw < -Math.PI) yaw += 2 * Math.PI;
    if (Math.abs(yaw) < 1e-4) return;
    // a quarter of a second, however fast frames come; the turn is noted as one step when it ends
    const start = performance.now(), TIME = 250;
    let done = 0;
    clearTimeout(this.idleTimer);
    const tick = () => {
      const t = Math.min(1, (performance.now() - start) / TIME);
      const eased = t < 1 ? 1 - (1 - t) * (1 - t) : 1;
      this.turn(yaw * (eased - done), 0);
      done = eased;
      this.emit('moved');
      if (t < 1) requestAnimationFrame(tick);
      else { clearTimeout(this.idleTimer); this.emit('idle'); }
    };
    tick();
  }

  /**
   * Look at the model from side d ([x, y, z]: a face, edge or corner of the view cube; +z top, -y front, the
   * south), turning about the point the view turns about, in a quarter of a second. From the top or the bottom,
   * north is up on the screen.
   */
  orient(d) {
    if (!this.controls || this.going) return;
    const to = new THREE.Vector3(-d[0], -d[1], -d[2]).normalize();
    // straight up or down: lean a hair towards north, so the screen's up is north (see setCamera)
    if (Math.abs(to.z) > 0.9999) to.addScaledVector(new THREE.Vector3(0, 1, 0), -1e-3 * Math.sign(to.z)).normalize();
    const cam = this.camera;
    const from = cam.getWorldDirection(new THREE.Vector3());
    if (from.angleTo(to) < 1e-3) return;
    this.noteStart();
    const q = new THREE.Quaternion().setFromUnitVectors(from, to);
    const pivot = (this.pivot || this.controls.target).clone();
    const p0 = cam.position.clone().sub(pivot), t0 = this.controls.target.clone().sub(pivot);
    const id = new THREE.Quaternion(), qt = new THREE.Quaternion();
    const start = performance.now(), TIME = 300;
    clearTimeout(this.idleTimer);
    const tick = () => {
      const t = Math.min(1, (performance.now() - start) / TIME);
      const eased = t < 1 ? 1 - (1 - t) * (1 - t) : 1;
      qt.slerpQuaternions(id, q, eased);
      this.controls.target.copy(t0).applyQuaternion(qt).add(pivot);
      if (cam === this.ortho) cam.position.copy(this.controls.target).addScaledVector(from.clone().applyQuaternion(qt), -ORTHO_BACK);
      else cam.position.copy(p0).applyQuaternion(qt).add(pivot);
      this.controls.update();
      this.render();
      this.emit('moved');
      if (t < 1) requestAnimationFrame(tick);
      else { clearTimeout(this.idleTimer); this.emit('idle'); }
    };
    tick();
  }

  // ---------- going back to an earlier view ----------

  /**
   * Each view the camera settles on is kept, so a slip of the mouse can be undone: each move is a step in the
   * screen's list of steps to undo (Ctrl+Z, ⤺), with its section changes, markups and hiding. Another file shown
   * calls resetHistory, since the views of the last one would show nothing of it.
   */
  bindHistory() {
    this.history = { current: null };
    // the steps to undo: this view's own, until a screen gives it the one list of all its steps (useUndo)
    this.undo = new UndoStack({ flush: () => this.noteView() });
    const bar = document.createElement('div');
    bar.className = 'view-history';
    bar.innerHTML = '<button type="button" class="tool" data-go="back" title="Undo (Ctrl+Z): the last move of the view, section change, markup or hiding" disabled>⤺</button>'
      + '<button type="button" class="tool" data-go="forward" title="Redo (Ctrl+Y)" disabled>⤻</button>';
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-go]');
      if (b) this.goView(b.dataset.go === 'back' ? -1 : 1);
    });
    bar.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.historyBar = bar;
    // the view before a move: kept as it starts, so the first move after another file or clash is shown is a step too
    const holder = this.canvas.parentElement;
    holder?.addEventListener('pointerdown', () => this.noteStart(), { capture: true });
    holder?.addEventListener('wheel', () => this.noteStart(), { capture: true, passive: true });
    this.canvas.parentElement?.appendChild(bar);
    this.undo.on(() => this.historyChanged());
  }

  /** Keep this view's moves in a screen's list of steps to undo (with its section changes, markups and so on). */
  useUndo(stack) {
    this.undo = stack;
    stack.flush = () => this.noteView();
    stack.on(() => this.historyChanged());
    this.historyChanged();
  }

  /** The view shown now, in model coordinates (the view's own origin changes when another model is shown). */
  /** The camera in model coordinates, as a viewpoint keeps it (restoreCamera puts it back). */
  cameraState() {
    const c = this.cameraRequest();
    return {
      position: c.position, direction: c.direction, up: c.up, orthographic: c.orthographic,
      fov: c.fov, height: c.height, aspect: c.aspect, focal: this.lookAt().distance,
    };
  }

  restoreCamera(c) { this.setCamera({ ...c, fit: true, distance: c.focal > 0 ? c.focal : undefined }); }

  viewState() {
    const c = this.camera;
    return {
      ortho: c === this.ortho, position: this.world(c.position), target: this.world(this.controls.target), zoom: c.zoom,
      halfHeight: this.halfHeight, fov: this.persp.fov, pivot: this.pivot ? this.world(this.pivot) : null,
    };
  }

  /**
   * Whether two views show the same picture: the same projection, place and direction. The point the
   * view turns around (its target) may differ, as when a saved view is opened again: that is no move.
   * An orthographic view may also have moved along its direction, which changes nothing on screen.
   */
  sameView(a, b) {
    const sub = (p, q) => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
    const len = (v) => Math.hypot(v[0], v[1], v[2]);
    const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    if (a.ortho !== b.ortho || a.zoom !== b.zoom || a.halfHeight !== b.halfHeight || a.fov !== b.fov) return false;
    const da = sub(a.target, a.position), db = sub(b.target, b.position);
    const reach = Math.max(1e-3, len(da)), la = len(da), lb = len(db);
    if (!la || !lb || dot(da, db) / (la * lb) < 1 - 1e-12) return false;
    let off = sub(a.position, b.position);
    if (a.ortho) { const along = dot(off, da) / la; off = off.map((x, i) => x - along * da[i] / la); }
    return len(off) < 1e-6 * reach;
  }

  /** Keep the view shown now, once the camera has settled: the move from the one before is a step to undo. */
  noteView() {
    const h = this.history;
    if (!h || !this.controls || this.going) return;
    const s = this.viewState();
    if (h.current && this.sameView(s, h.current)) { h.current = s; return; }   // keep its turning point up to date
    const prev = h.current;
    h.current = s;
    // a view that follows another (side by side) does not keep moves of its own
    if (prev && !this.noFly) this.undo?.push({ label: 'View', view: true, undo: () => this.applyView(prev), redo: () => this.applyView(s) });
  }

  /** A move begins: the view it starts from is the one to go back to (when none is kept yet). */
  noteStart() {
    const h = this.history;
    if (h && !h.current && this.controls && this.hasOrigin && !this.going) h.current = this.viewState();
  }

  /** Another model in this view: its earlier views would show nothing of it, so they are no longer steps to undo. */
  resetHistory() {
    if (!this.history) return;
    this.history.current = null;
    this.undo?.drop((st) => st.view);
  }

  /** Undo (-1) or redo (1) a step of this view's screen; false when there is none. */
  goView(step) {
    if (!this.undo) return false;
    return !!(step < 0 ? this.undo.undo() : this.undo.redo());
  }

  /** Put back a view kept by noteView. */
  applyView(s) {
    this.going = true;
    try {
      this.switchCamera(s.ortho ? this.ortho : this.persp);
      this.halfHeight = s.halfHeight;
      this.persp.fov = s.fov;
      this.camera.zoom = s.zoom;
      this.updateProjection();
      this.camera.position.copy(this.local(s.position));
      this.applying = true;
      this.controls.target.copy(this.local(s.target));
      this.controls.update();
      this.applying = false;
      this.pivot = s.pivot ? this.local(s.pivot) : null;
      this.history.current = s;
      this.render();
      this.emit('moved');
      this.emit('idle');
    } finally {
      this.going = false;
    }
  }

  historyChanged() {
    const bar = this.historyBar;
    if (bar) {
      bar.querySelector('[data-go=back]').disabled = !this.undo?.back.length;
      bar.querySelector('[data-go=forward]').disabled = !this.undo?.forward.length;
    }
    this.emit('history');
  }

  // ---------- turning around a point ----------

  /**
   * Left-drag turns the view around the pivot: the point last clicked (it stays where it is on screen),
   * or else the middle of the view (Shift + middle-drag does the same). A click without dragging sets the
   * pivot: on a clash dot or the clash point, that clash; on an object, the spot clicked. Shift + left-drag
   * pans (the controls do that).
   */
  bindTurning(canvas) {
    const pointers = new Set();
    let drag = null;
    canvas.addEventListener('pointerdown', (e) => {
      pointers.add(e.pointerId);
      this.pointerDown = true;
      if (pointers.size > 1) { drag = null; return; }   // two fingers: the controls zoom and pan
      const turning = (e.button === 0 && !(e.shiftKey || (e.ctrlKey && !this.movingByKeys()) || e.metaKey)) || (e.button === 1 && e.shiftKey);
      drag = { x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, moved: false, turning, button: e.button };
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drag || pointers.size !== 1) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 4) {
        drag.moved = true;
        if (drag.turning) { drag.x = drag.x0; drag.y = drag.y0; if (!this.flight && !this.lookFromEye) this.showPivot(); }
      }
      if (drag.turning && drag.moved) {
        const h = this.height;
        this.turn(-2 * Math.PI * (e.clientX - drag.x) / h, -2 * Math.PI * (e.clientY - drag.y) / h);
        drag.x = e.clientX; drag.y = e.clientY;
      }
    });
    const end = (e) => {
      pointers.delete(e.pointerId);
      this.pointerDown = pointers.size > 0;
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
    // flying (until a click picks a point): look around from where the camera is, as in a game
    // a copy: the target itself turns around the pivot below, and is the pivot when no point was clicked
    const pivot = (this.flight || this.lookFromEye ? cam.position : this.pivot || this.controls.target).clone();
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
    // a tool that takes clicks (measuring): the view still turns with a drag
    if (this.clickHook?.(x, y, e)) return;
    if (this.selectMode) {
      // select mode: the object under the mouse is picked (and the view turns around the spot clicked)
      const hit = this.rayHit(x, y);
      const picked = this.fragmentAt(hit);
      if (hit) this.setPivot(this.world(hit.point));
      this.showPicked(picked);
      this.emit('pick', { frag: picked ? picked.frag : null, add: e.ctrlKey || e.metaKey, range: e.shiftKey });
      return;
    }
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
    cam.updateMatrixWorld();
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
      && cam.position.distanceToSquared(z.pos) < 1e-12 && Math.abs(cam.quaternion.dot(z.quat)) > 1 - 1e-13   // the same direction, but for rounding
      && c.point && c.point.clone().sub(cam.position).dot(cam.getWorldDirection(new THREE.Vector3())) > MIN_ZOOM_STEP * this.unit;
    if (kept) return c.point;
    const point = this.raycast(x, y);
    this.zoomCache = { x, y, point, serial: this.modelSerial };
    return point;
  }

  /**
   * Fly with the keyboard (when not typing in a box): W / S forward and back, A / D sideways, Q / E (or, once
   * flying, Space / Ctrl) down and up; Shift goes faster. The pace suits what is ahead. Once flying, dragging
   * looks around from where the camera is, until a click picks a point to turn around again.
   */
  bindFlying() {
    const keys = new Set();
    this.flyKeys = keys;
    const typing = (e) => e.target?.closest?.('input, select, textarea, [contenteditable]');
    const dropCtrl = () => { keys.delete('ControlLeft'); keys.delete('ControlRight'); };
    // heard first (capture), so that Ctrl held to go down does not make W, A, S, D… shortcuts such as Ctrl+S
    window.addEventListener('keydown', (e) => {
      if (this.noFly || e.altKey || e.metaKey || typing(e) || document.querySelector('dialog[open]') || !this.shown()) return;
      const flying = this.flight || this.lookFromEye;
      if (UP_DOWN[e.code]) {
        if (!flying || (flyingView && flyingView !== this)) return;
        if (e.code === 'Space') e.preventDefault();   // not a click on the button that has the focus
        this.fast = e.shiftKey;
        if (keys.has(e.code)) return;
        keys.add(e.code);
        if (UP_DOWN[e.code] < 0) this.ctrlAt = performance.now();
        if (!this.flight) this.startFlight();
        return;
      }
      if (e.ctrlKey && !FLY_KEYS[e.code]) { dropCtrl(); return; }   // Ctrl+Z, Ctrl+O …: a shortcut, not going down
      if (!FLY_KEYS[e.code]) return;
      if (e.ctrlKey) {
        // Ctrl with a flying key goes down, whichever was pressed first. Only Ctrl+S (save) and Ctrl+A (all
        // clashes) are shortcuts as well: they stay shortcuts unless the view is already flying, or Ctrl was
        // already held to go down
        const shortcut = (e.code === 'KeyS' || e.code === 'KeyA') && !this.movingByKeys() && !(flying && this.ctrlDown());
        if (shortcut) { dropCtrl(); return; }
        e.stopPropagation();
        // Ctrl pressed before flying began was not kept: it counts now, at once
        if (!keys.has('ControlLeft') && !keys.has('ControlRight')) { keys.add('ControlLeft'); this.ctrlAt = 0; }
      }
      e.preventDefault();
      this.fast = e.shiftKey;
      if (keys.has(e.code)) return;
      keys.add(e.code);
      if (!this.flight) this.startFlight();
    }, { capture: true });
    window.addEventListener('keyup', (e) => { keys.delete(e.code); this.fast = e.shiftKey; });
    window.addEventListener('blur', () => keys.clear());
  }

  /**
   * Ctrl is held to go down. With another flying key held, at once. Alone, after a moment, so that Ctrl pressed
   * for a shortcut (Ctrl+S, Ctrl+Z …) does not move the view; and not while a mouse button is down or in Select
   * mode, where Ctrl + click picks more objects.
   */
  ctrlDown() {
    const k = this.flyKeys;
    if (!k || !(k.has('ControlLeft') || k.has('ControlRight'))) return false;
    for (const code of k) if (code !== 'ControlLeft' && code !== 'ControlRight') return true;
    return !this.pointerDown && !this.selectMode && performance.now() - (this.ctrlAt || 0) > 180;
  }

  /** A flying key other than Ctrl is held: the view is flying now (Ctrl alone may yet be a shortcut). */
  movingByKeys() {
    const k = this.flyKeys;
    if (!this.flight || !k) return false;
    for (const code of k) if (code !== 'ControlLeft' && code !== 'ControlRight') return true;
    return false;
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
    this.noteStart();
    this.flight = { speed: Math.min(40 * u, Math.max(0.6 * u, size * 0.6)), last: performance.now(), start: performance.now() };
    this.pivot = null;
    this.lookFromEye = true;
    flyingView = this;
    this.hidePivot(0);
    const step = (t) => {
      const f = this.flight;
      if (!f) return;
      const keys = this.flyKeys;
      if (!keys.size || !this.shown()) {
        this.flight = null;
        if (flyingView === this) flyingView = null;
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
      // Space up, Ctrl down
      const ctrl = this.ctrlDown() ? 1 : 0;
      const move = new THREE.Vector3()
        .addScaledVector(right, k('KeyD') - k('KeyA'))
        .addScaledVector(vertical, Math.max(-1, Math.min(1, k('KeyE') + k('Space') - k('KeyQ') - ctrl)));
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
    this.lookFromEye = false;   // a point clicked: turn around it again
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
    const hit = this.rayHit(x, y);
    return hit ? hit.point : null;
  }

  /** The nearest hit under a spot on the canvas (CSS pixels), as three.js gives it, that no section plane cuts away. */
  rayHit(x, y) {
    const ray = new THREE.Raycaster();
    this.camera.updateMatrixWorld();
    ray.setFromCamera(new THREE.Vector2(x / this.width * 2 - 1, -(y / this.height) * 2 + 1), this.camera);
    if (this.pages) {
      // every object in view: its box first, then its triangles (see pages.js)
      const keep = (p) => this.clip.every((pl) => pl.distanceToPoint(p) >= -1e-4);
      return (this.opts.ghost && this.pages.hit(ray.ray, keep, true)) || this.pages.hit(ray.ray, keep) || null;
    }
    const kept = (h) => h.object !== this.pickMesh && this.clip.every((pl) => pl.distanceToPoint(h.point) >= -1e-4);
    const first = (meshes) => ray.intersectObjects(meshes, false).find(kept);
    // seeing through the model: the red and green items behind it come first
    return (this.opts.ghost && first(this.items)) || first(this.model.children) || null;
  }

  /** The object of a hit (from rayHit): its fragment, batch and place in the batch; null for none. */
  fragmentAt(hit) {
    if (hit?.pageObj !== undefined) return { frag: hit.frag, obj: hit.pageObj };
    const u = hit?.object?.userData;
    if (!u?.frags || hit.faceIndex == null) return null;
    const at = hit.faceIndex * 3, s = u.starts;
    let lo = 0, hi = s.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (s[mid] <= at) lo = mid; else hi = mid - 1; }
    return { frag: u.frags[lo], mesh: hit.object, j: lo };
  }

  /** The fragment of the object under a spot on the canvas (CSS pixels); null for none. */
  pickFragment(x, y) { return this.fragmentAt(this.rayHit(x, y))?.frag ?? null; }

  /**
   * Draw a picked object (from fragmentAt) in the selection colour at once, until the next answer from the
   * server draws the selection itself; null: none.
   */
  showPicked(picked) {
    if (this.pickMesh) {
      this.model.remove(this.pickMesh);
      this.pickMesh.geometry.dispose();
      this.pickMesh.material.dispose();
      this.pickMesh = null;
    }
    if (picked && picked.obj !== undefined && this.pages) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(this.pages.objectTriangles(picked.obj), 3));
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, this.material({ sel: true, overlay: true }));
      m.renderOrder = 3;
      this.model.add(m);
      this.pickMesh = m;
    } else if (picked) {
      const src = picked.mesh.geometry, idx = src.index.array, pos = src.attributes.position.array;
      const u = picked.mesh.userData, from = u.starts[picked.j];
      const to = picked.j + 1 < u.starts.length ? u.starts[picked.j + 1] : src.index.count;
      const out = new Float32Array(3 * (to - from));
      for (let k = from, w = 0; k < to; k++) {
        const v = 3 * idx[k];
        out[w++] = pos[v]; out[w++] = pos[v + 1]; out[w++] = pos[v + 2];
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(out, 3));
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, this.material({ sel: true }));
      m.material.polygonOffset = true;
      m.material.polygonOffsetFactor = m.material.polygonOffsetUnits = -1;
      m.renderOrder = 3;
      this.model.add(m);
      this.pickMesh = m;
    }
    this.render();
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
    this.lookFromEye = false;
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
    this.noteView();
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
    // (not a move: the view looks the same; a view following this one takes up the new orbit point)
    this.emit('aimed');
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
    if (this.pages) all.copy(this.pages.box);
    else for (const m of this.model.children) if (m.geometry?.boundingBox) all.union(m.geometry.boundingBox);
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
    this.lookFromEye = false;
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

  /** Draw the view at the next screen frame (at once for a view that is not on screen). */
  render() {
    if (!this.controls) { this.renderNow(); return; }
    // what is under the mouse and where points are on screen follow the camera at once, before the frame is drawn
    if (this.camera === this.ortho) this.fitDepth();
    this.camera.updateMatrixWorld();
    // while the view moves, every frame is drawn anyway (see moving)
    if (this.frameQueued || this.motionLoop) return;
    this.frameQueued = true;
    requestAnimationFrame(() => { this.frameQueued = false; if (!this.motionLoop) this.renderNow(); });
  }

  renderNow() {
    if (this.camera === this.ortho) this.fitDepth();
    if (this.gizmoGroup) this.placeGizmo();
    if (this.boxHandles) this.placeBoxHandles();
    this.applyMotionDetail();
    this.renderer.render(this.scene, this.camera);
    // what a full frame holds, to judge how much of it the next move can draw
    if (!this.motionLoop) this.restTriangles = this.renderer.info.render.triangles;
    this.emit('render');
  }

  /**
   * The camera is moving. Until it stops, every frame is drawn, so that how long a frame really takes is known
   * (a mouse held still for a moment is not a slow frame). Only when frames come slower than 20 a second for a
   * while are the smallest objects left out while moving (as Navisworks does), never the largest half million
   * triangles; once the camera stops, everything is drawn again.
   */
  moving() {
    this.motionUntil = performance.now() + 250;
    if (this.motionLoop) return;
    this.motionLoop = true;
    this.lastFrame = 0;
    this.slowFrames = 0;
    this.fastFrames = 0;
    this.motionStep = this.startStep();
    // a screen that was too slow at its full resolution last time moves at one pixel per point from the start
    if (this.lowRes && this.renderer.getPixelRatio() !== 1) this.renderer.setPixelRatio(1);
    const tick = (t) => {
      if (performance.now() >= this.motionUntil || this.disposed) {
        this.motionLoop = false;
        if (this.disposed) return;
        // sharp again once still
        if (this.renderer.getPixelRatio() !== this.pixelRatio) this.renderer.setPixelRatio(this.pixelRatio);
        this.renderNow();
        return;
      }
      if (this.lastFrame) this.judgeFrame(t - this.lastFrame);
      this.lastFrame = t;
      this.renderNow();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  /**
   * The detail to start a move at: everything, unless frames of earlier moves show that what this view holds
   * takes longer than 1/30 s to draw; then as many of the largest objects as fit in that time.
   */
  startStep() {
    const top = MOTION_STEPS.length - 1;
    const per = this.msPerMTri, total = this.restTriangles || 0;
    if (!per || !total) return top;
    for (let st = top; st > MOTION_FLOOR; st--) if (per * Math.min(total, MOTION_STEPS[st]) / 1e6 <= 33) return st;
    return MOTION_FLOOR;
  }

  /**
   * One frame of a move took dt ms. It also teaches how long a million triangles take to draw on this computer
   * (see startStep). After three slow frames running (under 20 a second), a screen with more than
   * one pixel per point is first drawn at one while moving (a little soft, sharp again once still); after that,
   * the smallest objects are left out. After twenty quick frames (over 40 a second), more again.
   */
  judgeFrame(dt) {
    const top = MOTION_STEPS.length - 1;
    if (this.motionStep === undefined) this.motionStep = top;
    const r = this.renderer;
    const tris = r.info.render.triangles;
    if (tris > 2e5 && dt < 1000) {
      const per = dt / (tris / 1e6);
      this.msPerMTri = this.msPerMTri ? 0.85 * this.msPerMTri + 0.15 * per : per;
    }
    if (dt > 50) {
      this.fastFrames = 0;
      if (++this.slowFrames < 3) return;
      this.slowFrames = 0;
      if (r.getPixelRatio() > 1) { r.setPixelRatio(1); this.lowRes = true; }
      else if (this.motionStep > MOTION_FLOOR) this.motionStep--;
    } else {
      this.slowFrames = 0;
      if (dt >= 25 || ++this.fastFrames < 20) return;
      this.fastFrames = 0;
      if (this.motionStep < top) this.motionStep++;
      else if (this.lowRes) this.lowRes = false;
    }
  }

  applyMotionDetail() {
    if (!this.streamed && !this.pages) return;
    const top = MOTION_STEPS.length - 1;
    const step = this.motionLoop ? Math.max(MOTION_FLOOR, Math.min(top, this.motionStep ?? top)) : top;
    if (step === this.drawnStep) return;
    this.drawnStep = step;
    for (const m of this.model.children) {
      const s = m.userData.steps;
      if (s) m.geometry.setDrawRange(0, s[step]);
      else if (m.isInstancedMesh && m.userData.isteps) {
        // copies of one shape: the first ones came first, so they are the largest
        m.count = m.userData.isteps[step];
        m.visible = m.count > 0;
      }
    }
  }

  /** Render to a PNG data URL (for reports). */
  snapshot(width = 640, height = 400) {
    this.resize(width, height);
    this.renderNow();
    return this.canvas.toDataURL('image/png');
  }

  dispose() {
    live.delete(this);
    this.disposed = true;
    this.motionUntil = 0;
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
/** Whether two views use the same model origin, so a camera can be copied from one to the other. */
export const sameOrigin = (a, b) => a.hasOrigin && b.hasOrigin && a.origin.every((v, k) => v === b.origin[k]);

/**
 * Two views of the same place (the clash report's model and the newer models', side by side): while when()
 * holds, moving either moves the other, and both orbit about the same point.
 */
export function linkViews(a, b, when) {
  let busy = false;
  const follow = (from, to) => () => {
    if (busy || !when() || !sameOrigin(from, to)) return;
    busy = true;
    try { to.copyView(from); } finally { busy = false; }
  };
  a.on('moved', follow(a, b));
  b.on('moved', follow(b, a));
  a.on('aimed', follow(a, b));
  b.on('aimed', follow(b, a));
  a.on('pivot', () => { if (when() && sameOrigin(a, b)) b.pivot = a.pivot?.clone() ?? null; });
  b.on('pivot', () => { if (when() && sameOrigin(a, b)) a.pivot = b.pivot?.clone() ?? null; });
}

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
