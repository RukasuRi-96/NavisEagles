// 3D view of one clash: the two items in red and green, nearby objects around them,
// and the camera saved with the clash in Navisworks.
import * as THREE from 'three';
import { OrbitControls } from '../vendor/OrbitControls.js';

const ITEM_COLORS = { 1: 0xe53935, 2: 0x43a047 };
const GHOST_COLOR = 0x9aa6b2;
const SOLID_COLOR = 0xc9d0d8;

/** Parse the binary scene sent by the API (see SceneBuilder.cs). */
export function parseScene(buf) {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'NWS1') throw new Error('Unexpected scene data');
  const n = dv.getUint32(4, true);
  const origin = [dv.getFloat64(8, true), dv.getFloat64(16, true), dv.getFloat64(24, true)];
  const batches = [];
  let p = 32;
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
  return { origin, batches };
}

export class ClashView {
  constructor(canvas, { interactive = true } = {}) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true, preserveDrawingBuffer: !interactive });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0xeef1f5, 0);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.02, 5000);
    this.camera.up.set(0, 0, 1);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x9aa4ae, 2.2));
    this.light = new THREE.DirectionalLight(0xffffff, 1.4);
    this.camera.add(this.light);
    this.light.position.set(0.4, 0.8, 1);
    this.scene.add(this.camera);
    this.model = new THREE.Group();
    this.scene.add(this.model);
    this.ghost = true;
    this.saved = null;
    if (interactive) {
      this.controls = new OrbitControls(this.camera, canvas);
      this.controls.screenSpacePanning = true;
      this.controls.zoomToCursor = true;
      this.controls.addEventListener('change', () => this.render());
      new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
      this.resize();
    }
  }

  resize(w, h) {
    const el = this.canvas.parentElement;
    w = w || el.clientWidth; h = h || el.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  clear() {
    for (const o of [...this.model.children]) {
      this.model.remove(o);
      o.geometry?.dispose();
      o.material?.dispose();
    }
    this.items = [];
    this.context = [];
  }

  /** Show a scene. detail: the clash details from the API (for the saved camera). */
  show(scene, detail) {
    this.clear();
    this.origin = scene.origin;
    for (const b of scene.batches) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(b.positions, 3));
      g.setIndex(new THREE.BufferAttribute(b.indices, 1));
      g.computeBoundingBox();
      g.computeBoundingSphere();
      if (b.role === 0) {
        const m = new THREE.Mesh(g, this.contextMaterial());
        m.userData = { role: 0, color: b.color, opacity: b.opacity };
        m.renderOrder = 2;
        this.model.add(m);
        this.context.push(m);
      } else {
        const mat = new THREE.MeshPhongMaterial({
          color: ITEM_COLORS[b.role], flatShading: true, side: THREE.DoubleSide, shininess: 20,
          polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
        });
        const m = new THREE.Mesh(g, mat);
        m.userData = { role: b.role };
        m.renderOrder = 1;
        this.model.add(m);
        this.items.push(m);
        if (b.indices.length < 600000) {
          const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 30),
            new THREE.LineBasicMaterial({ color: b.role === 1 ? 0x7f1d1b : 0x1d4f20 }));
          edges.renderOrder = 1;
          this.model.add(edges);
        }
      }
    }
    // clash point marker
    const r = this.markerSize();
    const marker = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xffd600, depthTest: false, transparent: true, opacity: 0.9 }));
    marker.renderOrder = 10;
    this.model.add(marker);
    this.setSavedView(detail);
    this.clashView();
  }

  contextMaterial() {
    // the surrounding model is drawn in neutral grey so it never looks like one of the two items
    const ghost = this.ghost;
    return new THREE.MeshPhongMaterial({
      color: ghost ? GHOST_COLOR : SOLID_COLOR,
      flatShading: true,
      side: THREE.DoubleSide,
      transparent: ghost,
      opacity: ghost ? 0.13 : 1,
      depthWrite: !ghost,
      shininess: 10,
    });
  }

  setGhost(on) {
    this.ghost = on;
    for (const m of this.context || []) {
      m.material.dispose();
      m.material = this.contextMaterial();
    }
    this.render();
  }

  itemsBox() {
    const box = new THREE.Box3();
    for (const m of this.items || []) box.union(m.geometry.boundingBox);
    if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(1, 1, 1));
    return box;
  }

  markerSize() {
    const s = this.itemsBox().getSize(new THREE.Vector3()).length();
    return Math.min(0.08, Math.max(0.02, s * 0.01));
  }

  setSavedView(detail) {
    const vp = detail && detail.viewpoint;
    const o = this.origin;
    // how much to show around the clash point: enough for the smaller of the two items
    const sizes = [1, 2].map((role) => {
      const box = new THREE.Box3();
      for (const m of this.items) if (m.userData.role === role) box.union(m.geometry.boundingBox);
      return box.isEmpty() ? Infinity : box.getSize(new THREE.Vector3()).length();
    });
    const smaller = Math.min(...sizes);
    const radius = Number.isFinite(smaller) ? Math.min(6, Math.max(1.5, 1.2 * smaller)) : 2;
    if (vp) {
      const pos = new THREE.Vector3(vp.position[0] - o[0], vp.position[1] - o[1], vp.position[2] - o[2]);
      const dir = new THREE.Vector3(...vp.direction).normalize();
      const up = new THREE.Vector3(...vp.up).normalize();
      const fov = Math.min(100, Math.max(15, vp.fov * 180 / Math.PI));
      // the camera saved in Navisworks; orbit around the clash point when it looks at it
      const ahead = Math.max(0.5, pos.clone().negate().dot(dir));
      this.saved = { pos, target: pos.clone().addScaledVector(dir, ahead), up, fov };
      // the same direction, closer, so the clash fills the view
      const dist = Math.min(ahead, radius / Math.sin((fov * Math.PI / 180) / 2));
      this.focus = { pos: new THREE.Vector3().addScaledVector(dir, -dist), target: new THREE.Vector3(), up, fov };
    } else {
      const dir = new THREE.Vector3(-1, -1.2, -0.9).normalize();
      const dist = radius / Math.sin((50 * Math.PI / 180) / 2);
      this.focus = { pos: new THREE.Vector3().addScaledVector(dir, -dist), target: new THREE.Vector3(), up: new THREE.Vector3(0, 0, 1), fov: 50 };
      this.saved = null;
    }
  }

  apply(v) {
    if (!v) return;
    this.camera.fov = v.fov;
    this.camera.position.copy(v.pos);
    this.camera.updateProjectionMatrix();
    if (this.controls) {
      this.controls.target.copy(v.target);
      this.controls.update();
    } else {
      this.camera.lookAt(v.target);
    }
    this.render();
  }

  /** Close view of the clash, looking the way the Navisworks view looks. */
  clashView() { this.apply(this.focus); }

  /** Exactly the camera saved with the clash in Navisworks. */
  savedView() { this.apply(this.saved || this.focus); }

  get hasSavedView() { return !!this.saved; }

  fitItems() {
    const box = this.itemsBox();
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(0.3, box.getSize(new THREE.Vector3()).length() / 2);
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    const dist = radius / Math.sin((this.camera.fov * Math.PI / 180) / 2) * 1.1;
    this.camera.position.copy(center).addScaledVector(dir, -dist);
    if (this.controls) { this.controls.target.copy(center); this.controls.update(); } else this.camera.lookAt(center);
    this.render();
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  /** Render the saved clash view to a PNG data URL (for reports). */
  snapshot(width = 640, height = 400) {
    this.resize(width, height);
    this.clashView();
    this.render();
    return this.canvas.toDataURL('image/png');
  }
}
