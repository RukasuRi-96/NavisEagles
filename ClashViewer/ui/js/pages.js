// What a 3D view draws when it shows every object in view (Detail: All objects).
//
// The usual views replace their model each time the camera stops, with the largest objects that fit a budget.
// A view that shows everything instead keeps what it has drawn and adds pages of objects as the server sends
// them (see ViewRequest.Skip), so moving the camera only loads what came into view.
//
// To keep that within what a PC can hold:
// - objects whose shape many objects share (flag 8: a fitting, a louvre, a light) are drawn as copies of one
//   shape (THREE.InstancedMesh), so the graphics card holds that shape once;
// - the rest are merged into batches of up to 65,535 points, with 16-bit indices;
// - a table of each object's box finds what is under the mouse without testing every triangle.
import * as THREE from 'three';
import { MOTION_STEPS, shapeBox } from './stream.js';

const MAX_VERTS = 65535;

export class PageModel {
  /** viewer: the Viewer3D whose model this is (its material(), model group and item/context lists are used). */
  constructor(viewer) {
    this.viewer = viewer;
    this.n = 0;                         // objects drawn
    this.cap = 0;
    this.frag = new Uint32Array(0);
    this.boxes = new Float32Array(0);   // per object: min xyz, max xyz in view coordinates
    this.where = new Uint32Array(0);    // per object: merged, its first index in its batch; a copy, which copy
    this.count = new Uint32Array(0);    // per object: merged, how many indices
    this.role = new Uint8Array(0);
    this.meshOf = [];                   // per object: its batch (merged) or its copies
    this.drawnBits = new Uint8Array(1024);   // per fragment: drawn
    this.rank = 0;                      // triangles drawn before the next object, in the order they came
    this.triangles = 0;                 // triangles drawn
    this.stored = 0;                    // triangles held: a shared shape counts once
    this.copies = new Map();            // shape, colour and opacity -> { mesh, n, cap, ranks }
    this.sharedShapes = new Set();
    this.roles = new Set();             // the clash item roles among the objects drawn
    this.box = new THREE.Box3();        // round everything drawn, view coordinates
  }

  ensure(n) {
    if (n <= this.cap) return;
    const cap = Math.max(n, this.cap * 2, 4096);
    const grow = (a, size) => { const b = new a.constructor(size); b.set(a); return b; };
    this.frag = grow(this.frag, cap);
    this.boxes = grow(this.boxes, 6 * cap);
    this.where = grow(this.where, cap);
    this.count = grow(this.count, cap);
    this.role = grow(this.role, cap);
    this.cap = cap;
  }

  markDrawn(f) {
    const at = f >> 3;
    if (at >= this.drawnBits.length) {
      const b = new Uint8Array(Math.max(at + 1, this.drawnBits.length * 2));
      b.set(this.drawnBits);
      this.drawnBits = b;
    }
    this.drawnBits[at] |= 1 << (f & 7);
  }

  /** The fragments drawn, as the base64 bit set the server expects (ViewRequest.Skip). */
  skipBits() {
    const bits = this.drawnBits;
    let end = bits.length;
    while (end > 0 && !bits[end - 1]) end--;
    let s = '';
    for (let i = 0; i < end; i += 0x8000) s += String.fromCharCode.apply(null, bits.subarray(i, Math.min(end, i + 0x8000)));
    return btoa(s);
  }

  /** Add an answer in the "NWS3" layout (see stream.js); shift: its origin less the view's. */
  add(scene, cache, shift) {
    const o = scene.objects;
    const groups = new Map();
    const touched = new Set();
    const m4 = new THREE.Matrix4();
    this.ensure(this.n + o.n);
    for (let i = 0; i < o.n; i++) {
      const s = cache.shapes.get(o.shape[i]);
      const tris = s.idx.length / 3;
      const sel = (o.flags[i] & 4) !== 0;
      const op = sel ? 1 : o.flags[i] & 2 && !o.role[i] ? Math.min(o.opacity[i], 0.25) : o.opacity[i];
      const rank = this.rank;
      this.rank += tris;
      this.triangles += tris;
      const k = this.n++;
      this.frag[k] = o.frag[i];
      this.role[k] = o.role[i];
      this.markDrawn(o.frag[i]);
      if (o.role[i]) this.roles.add(o.role[i]);
      this.placeBox(k, s, o.matrix, i, shift);
      if ((o.flags[i] & 8) && !o.role[i] && !sel) {
        // copies of one shape
        const key = `${o.shape[i]}:${o.color[i]}:${Math.round(op * 20)}`;
        let c = this.copies.get(key);
        if (!c) this.copies.set(key, c = this.newCopies(s, o.color[i], op));
        if (!this.sharedShapes.has(o.shape[i])) { this.sharedShapes.add(o.shape[i]); this.stored += tris; }
        if (c.n === c.cap) this.growCopies(c);
        const M = o.matrix, q = 12 * i;
        m4.set(M[q], M[q + 1], M[q + 2], M[q + 3] + shift[0], M[q + 4], M[q + 5], M[q + 6], M[q + 7] + shift[1],
          M[q + 8], M[q + 9], M[q + 10], M[q + 11] + shift[2], 0, 0, 0, 1);
        c.mesh.setMatrixAt(c.n, m4);
        c.ranks.push(rank);
        this.meshOf[k] = c;
        this.where[k] = c.n++;
        this.count[k] = 0;
        touched.add(c);
      } else {
        const key = sel ? `sel:${o.role[i]}` : `${o.role[i]}:${o.color[i]}:${Math.round(op * 20)}`;
        let g = groups.get(key);
        if (!g) groups.set(key, g = { role: o.role[i], color: o.color[i], opacity: op, sel, list: [] });
        g.list.push(i, k, rank);
        this.stored += tris;
      }
    }
    for (const g of groups.values()) this.merge(g, o, cache, shift);
    for (const c of touched) this.finishCopies(c);
  }

  /** The box of object k, from its shape's box and its matrix. */
  placeBox(k, s, M, i, shift) {
    const b = shapeBox(s), q = 12 * i, B = this.boxes, at = 6 * k;
    const cx = (b[0] + b[3]) / 2, cy = (b[1] + b[4]) / 2, cz = (b[2] + b[5]) / 2;
    const hx = (b[3] - b[0]) / 2, hy = (b[4] - b[1]) / 2, hz = (b[5] - b[2]) / 2;
    for (let r = 0; r < 3; r++) {
      const m = q + 4 * r;
      const c = M[m] * cx + M[m + 1] * cy + M[m + 2] * cz + M[m + 3] + shift[r];
      const e = Math.abs(M[m]) * hx + Math.abs(M[m + 1]) * hy + Math.abs(M[m + 2]) * hz;
      B[at + r] = c - e;
      B[at + 3 + r] = c + e;
    }
    this.box.expandByPoint(new THREE.Vector3(B[at], B[at + 1], B[at + 2]));
    this.box.expandByPoint(new THREE.Vector3(B[at + 3], B[at + 4], B[at + 5]));
  }

  /** Merge one colour's objects into batches of up to MAX_VERTS points (a bigger shape gets one of its own). */
  merge(g, o, cache, shift) {
    const v = this.viewer, L = g.list;
    for (let at = 0; at < L.length;) {
      let verts = 0, indices = 0, end = at;
      while (end < L.length) {
        const s = cache.shapes.get(o.shape[L[end]]);
        const nv = s.pos.length / 3;
        if (end > at && verts + nv > MAX_VERTS) break;
        verts += nv;
        indices += s.idx.length;
        end += 3;
      }
      const positions = new Float32Array(3 * verts);
      const index = verts > MAX_VERTS ? new Uint32Array(indices) : new Uint16Array(indices);
      const steps = new Uint32Array(MOTION_STEPS.length);
      const mesh = new THREE.Mesh();
      let nv = 0, w = 0;
      for (let j = at; j < end; j += 3) {
        const i = L[j], k = L[j + 1], rank = L[j + 2];
        const s = cache.shapes.get(o.shape[i]);
        const p = s.pos, M = o.matrix, q = 12 * i;
        let pw = 3 * nv;
        for (let t = 0; t < p.length; t += 3) {
          const x = p[t], y = p[t + 1], z = p[t + 2];
          positions[pw++] = M[q] * x + M[q + 1] * y + M[q + 2] * z + M[q + 3] + shift[0];
          positions[pw++] = M[q + 4] * x + M[q + 5] * y + M[q + 6] * z + M[q + 7] + shift[1];
          positions[pw++] = M[q + 8] * x + M[q + 9] * y + M[q + 10] * z + M[q + 11] + shift[2];
        }
        const start = w, idx = s.idx;
        for (let t = 0; t < idx.length; t++) index[w++] = idx[t] + nv;
        nv += p.length / 3;
        this.meshOf[k] = mesh;
        this.where[k] = start;
        this.count[k] = w - start;
        // drawn while moving at each detail step whose triangles reach past it
        for (let st = 0; st < steps.length; st++) if (rank < MOTION_STEPS[st]) steps[st] = w;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setIndex(new THREE.BufferAttribute(index, 1));
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
      mesh.geometry = geo;
      mesh.userData = { role: g.role, color: g.color, opacity: g.opacity, sel: g.sel, steps };
      mesh.material = v.material(mesh.userData);
      mesh.renderOrder = g.role ? 1 : 2;
      v.model.add(mesh);
      (g.role ? v.items : v.context).push(mesh);
      at = end;
    }
  }

  newCopies(s, color, opacity) {
    const v = this.viewer;
    const geo = new THREE.BufferGeometry();
    // the cache's own arrays: the shape is not copied
    geo.setAttribute('position', new THREE.BufferAttribute(s.pos, 3));
    geo.setIndex(new THREE.BufferAttribute(s.idx, 1));
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    const userData = { role: 0, color, opacity, sel: false, isteps: new Uint32Array(MOTION_STEPS.length) };
    const mesh = new THREE.InstancedMesh(geo, v.material(userData), 16);
    mesh.count = 0;
    mesh.userData = userData;
    mesh.renderOrder = 2;
    v.model.add(mesh);
    v.context.push(mesh);
    return { mesh, n: 0, cap: 16, ranks: [] };
  }

  growCopies(c) {
    const v = this.viewer, old = c.mesh;
    const cap = c.cap * 2;
    const mesh = new THREE.InstancedMesh(old.geometry, old.material, cap);
    mesh.instanceMatrix.array.set(old.instanceMatrix.array);
    mesh.userData = old.userData;
    mesh.renderOrder = old.renderOrder;
    mesh.count = c.n;
    v.model.remove(old);
    v.model.add(mesh);
    const at = v.context.indexOf(old);
    if (at >= 0) v.context[at] = mesh;
    old.dispose();   // frees its copy of the matrices on the graphics card (the shape and material stay)
    c.mesh = mesh;
    c.cap = cap;
  }

  finishCopies(c) {
    const m = c.mesh;
    m.count = c.n;
    m.visible = true;
    m.instanceMatrix.needsUpdate = true;
    // with every copy counted: drawing fewer while moving must not shrink what the view thinks it holds
    m.computeBoundingBox();
    m.computeBoundingSphere();
    const st = m.userData.isteps;
    for (let k = 0; k < st.length; k++) {
      let lo = 0, hi = c.ranks.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (c.ranks[mid] < MOTION_STEPS[k]) lo = mid + 1; else hi = mid; }
      st[k] = lo;
    }
  }

  /**
   * The nearest point where a ray (view coordinates) meets an object that keep(point) keeps; rolesOnly: only the
   * clash items. Returns { point, distance, object, face: { normal }, faceIndex, pageObj, frag } or null.
   */
  hit(ray, keep, rolesOnly = false) {
    const o = ray.origin, d = ray.direction;
    const ix = 1 / (d.x || 1e-12), iy = 1 / (d.y || 1e-12), iz = 1 / (d.z || 1e-12);
    const B = this.boxes, list = [];
    for (let k = 0; k < this.n; k++) {
      if (rolesOnly && !this.role[k]) continue;
      const q = 6 * k;
      let t1 = (B[q] - o.x) * ix, t2 = (B[q + 3] - o.x) * ix;
      let lo = Math.min(t1, t2), hi = Math.max(t1, t2);
      t1 = (B[q + 1] - o.y) * iy; t2 = (B[q + 4] - o.y) * iy;
      lo = Math.max(lo, Math.min(t1, t2)); hi = Math.min(hi, Math.max(t1, t2));
      t1 = (B[q + 2] - o.z) * iz; t2 = (B[q + 5] - o.z) * iz;
      lo = Math.max(lo, Math.min(t1, t2)); hi = Math.min(hi, Math.max(t1, t2));
      if (hi >= Math.max(lo, 0)) list.push([Math.max(lo, 0), k]);
    }
    list.sort((a, b) => a[0] - b[0]);
    const best = { distance: Infinity };
    for (const [t, k] of list) {
      if (t > best.distance) break;
      this.hitObject(k, ray, keep, best);
    }
    return best.point ? best : null;
  }

  hitObject(k, ray, keep, best) {
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), p = new THREE.Vector3();
    const holder = this.meshOf[k];
    const copy = !holder.isMesh;
    const mesh = copy ? holder.mesh : holder;
    const pos = mesh.geometry.attributes.position.array, idx = mesh.geometry.index.array;
    let from = this.where[k], to = from + this.count[k];
    let m4 = null;
    if (copy) {
      m4 = new THREE.Matrix4();
      mesh.getMatrixAt(this.where[k], m4);
      from = 0;
      to = idx.length;
    }
    for (let q = from; q < to; q += 3) {
      a.fromArray(pos, 3 * idx[q]);
      b.fromArray(pos, 3 * idx[q + 1]);
      c.fromArray(pos, 3 * idx[q + 2]);
      if (m4) { a.applyMatrix4(m4); b.applyMatrix4(m4); c.applyMatrix4(m4); }
      if (!ray.intersectTriangle(a, b, c, false, p)) continue;
      const dist = p.distanceTo(ray.origin);
      if (dist >= best.distance || !keep(p)) continue;
      best.distance = dist;
      best.point = p.clone();
      best.object = mesh;
      best.face = { normal: b.clone().sub(a).cross(c.clone().sub(a)).normalize() };
      best.tri = [a.clone(), b.clone(), c.clone()];   // its corners, to snap a measurement to
      best.faceIndex = q / 3;
      best.pageObj = k;
      best.frag = this.frag[k];
    }
  }

  /** The triangles of object k in view coordinates, three points each (to draw it picked). */
  objectTriangles(k) {
    const holder = this.meshOf[k];
    const copy = !holder.isMesh;
    const mesh = copy ? holder.mesh : holder;
    const pos = mesh.geometry.attributes.position.array, idx = mesh.geometry.index.array;
    const from = copy ? 0 : this.where[k], to = copy ? idx.length : from + this.count[k];
    const out = new Float32Array(3 * (to - from));
    const m4 = new THREE.Matrix4(), v = new THREE.Vector3();
    if (copy) mesh.getMatrixAt(this.where[k], m4);
    for (let q = from, w = 0; q < to; q++, w += 3) {
      v.fromArray(pos, 3 * idx[q]);
      if (copy) v.applyMatrix4(m4);
      v.toArray(out, w);
    }
    return out;
  }
}
