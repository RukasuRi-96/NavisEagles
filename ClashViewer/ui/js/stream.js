// The 3D views' copy of the model's shapes, and building what a view draws from it.
//
// The server answers a view ("NWS3", see ViewStreamBuilder.cs) with the list of objects to draw, largest on screen
// first, and only the shapes the view does not hold yet. Objects that share a shape share one copy here. Each
// answer is drawn as a few large batches, one per colour, in which objects keep the server's order, so a view
// that is moving can draw only the start of each batch: the largest objects.

/** Triangles drawn while moving, for each detail step (the last draws everything). */
export const MOTION_STEPS = [120000, 250000, 500000, 1000000, 2000000, 4000000, Infinity];
/** While moving, never fewer than this step's triangles (the largest half million): less looks like flashing. */
export const MOTION_FLOOR = 2;

const caches = new Map();

/** The shape store shared by all views of one endpoint (one file). */
export function shapeCache(endpoint) {
  let c = caches.get(endpoint);
  if (!c) caches.set(endpoint, c = new ShapeCache());
  return c;
}

export class ShapeCache {
  constructor(limitBytes = 160 * 1024 * 1024) {
    this.shapes = new Map();    // shape id -> { pos: Float32Array, idx: Uint16Array | Uint32Array, bytes, used }
    this.bytes = 0;
    this.limit = limitBytes;
    this.stamp = null;          // the file the shapes came from
    this.pending = 0;           // requests on their way that were told what is held: nothing is dropped meanwhile
    this.inUse = new Map();     // view -> shape ids it draws
    this.clock = 0;
  }

  clear() {
    this.shapes.clear();
    this.bytes = 0;
    this.stamp = null;
  }

  /** The shapes held, as the base64 bit set the server expects. */
  haveBits() {
    let max = -1;
    for (const k of this.shapes.keys()) if (k > max) max = k;
    if (max < 0) return '';
    const bits = new Uint8Array((max >> 3) + 1);
    for (const k of this.shapes.keys()) bits[k >> 3] |= 1 << (k & 7);
    let s = '';
    for (let i = 0; i < bits.length; i += 0x8000) s += String.fromCharCode.apply(null, bits.subarray(i, i + 0x8000));
    return btoa(s);
  }

  /** Remember which shapes a view draws, then drop the least recently used others past the limit. */
  use(view, keys) {
    this.inUse.set(view, keys);
    this.trim();
  }

  release(view) { this.inUse.delete(view); }

  trim() {
    if (this.bytes <= this.limit || this.pending > 0) return;
    const busy = new Set();
    for (const keys of this.inUse.values()) for (const k of keys) busy.add(k);
    const old = [...this.shapes.entries()].filter(([k]) => !busy.has(k)).sort((a, b) => a[1].used - b[1].used);
    for (const [k, s] of old) {
      if (this.bytes <= this.limit * 0.8) break;
      this.shapes.delete(k);
      this.bytes -= s.bytes;
    }
  }
}

/**
 * Read an "NWS3" answer: the shapes it carries go into the cache. Returns null when the answer is from another
 * file than the cache's shapes, or names a shape the cache no longer holds: ask again with the cache as it is now.
 */
export function parseStream(buf, cache) {
  const dv = new DataView(buf);
  const n = dv.getUint32(4, true);
  const origin = [dv.getFloat64(8, true), dv.getFloat64(16, true), dv.getFloat64(24, true)];
  const info = { focus: dv.getFloat64(32, true), shown: dv.getInt32(40, true), inView: dv.getInt32(44, true), triangles: dv.getInt32(48, true), drawn: dv.getInt32(56, true) };
  const shapeCount = dv.getUint32(52, true);
  const stamp = dv.getUint32(60, true);
  if (cache.stamp !== null && cache.stamp !== stamp) { cache.clear(); cache.stamp = stamp; return null; }
  cache.stamp = stamp;

  // the shapes sent: copied out, so the answer itself can be let go
  let p = 64 + 64 * n;
  const tick = ++cache.clock;
  for (let i = 0; i < shapeCount; i++) {
    const key = dv.getUint32(p, true), vc = dv.getUint32(p + 4, true), ic = dv.getUint32(p + 8, true), wide = dv.getUint32(p + 12, true) & 1;
    p += 16;
    const pos = new Float32Array(buf.slice(p, p + 12 * vc)); p += 12 * vc;
    const idx = wide ? new Uint32Array(buf.slice(p, p + 4 * ic)) : new Uint16Array(buf.slice(p, p + 2 * ic));
    p += (wide ? 4 : 2) * ic;
    p = (p + 3) & ~3;
    const old = cache.shapes.get(key);
    if (old) cache.bytes -= old.bytes;
    const s = { pos, idx, bytes: pos.byteLength + idx.byteLength + 64, used: tick };
    cache.shapes.set(key, s);
    cache.bytes += s.bytes;
  }

  // the objects
  const frag = new Uint32Array(n), shape = new Uint32Array(n), role = new Uint8Array(n), flags = new Uint8Array(n);
  const opacity = new Float32Array(n), color = new Uint32Array(n), matrix = new Float32Array(12 * n);
  for (let i = 0, q = 64; i < n; i++, q += 64) {
    frag[i] = dv.getUint32(q, true);
    shape[i] = dv.getUint32(q + 4, true);
    role[i] = dv.getUint8(q + 8);
    flags[i] = dv.getUint8(q + 9);
    opacity[i] = dv.getUint8(q + 10) / 255;
    color[i] = dv.getUint32(q + 12, true);
    for (let k = 0; k < 12; k++) matrix[12 * i + k] = dv.getFloat32(q + 16 + 4 * k, true);
    const s = cache.shapes.get(shape[i]);
    if (!s) return null;
    s.used = tick;
  }
  return { origin, info, objects: { n, frag, shape, role, flags, opacity, color, matrix }, stream: true };
}

/**
 * Batches to draw: objects of one role, colour and opacity together, each batch in the server's order, with the
 * positions placed relative to the answer's origin. Per batch: the fragment and first index of each of its objects
 * (to find what was clicked), and how many indices to draw at each step of MOTION_STEPS.
 */
export function buildBatches(scene, cache, shift = [0, 0, 0]) {
  const o = scene.objects;
  const where = new Int32Array(2 * o.n);   // per object: its batch and its place in the batch
  const groups = new Map();
  let total = 0;
  for (let i = 0; i < o.n; i++) {
    const s = cache.shapes.get(o.shape[i]);
    // see-through objects (chosen in the selection tree) at a quarter of their opacity; selected ones in the
    // selection colour
    const sel = (o.flags[i] & 4) !== 0;
    const op = sel ? 1 : o.flags[i] & 2 && !o.role[i] ? Math.min(o.opacity[i], 0.25) : o.opacity[i];
    const key = sel ? `sel:${o.role[i]}` : `${o.role[i]}:${o.color[i]}:${Math.round(op * 20)}`;
    let g = groups.get(key);
    if (!g) groups.set(key, g = { role: o.role[i], color: o.color[i], opacity: op, sel, list: [], verts: 0, indices: 0 });
    // the step at which this object is drawn while moving
    let step = 0;
    while (total >= MOTION_STEPS[step]) step++;
    total += s.idx.length / 3;
    g.list.push(i, step);
    g.verts += s.pos.length / 3;
    g.indices += s.idx.length;
  }
  const batches = [];
  for (const g of groups.values()) {
    const positions = new Float32Array(3 * g.verts);
    const indices = g.verts > 65535 ? new Uint32Array(g.indices) : new Uint16Array(g.indices);
    const count = g.list.length / 2;
    const frags = new Uint32Array(count), starts = new Uint32Array(count);
    const steps = new Uint32Array(MOTION_STEPS.length);
    let v = 0, w = 0;
    for (let j = 0; j < count; j++) {
      const i = g.list[2 * j], step = g.list[2 * j + 1];
      const s = cache.shapes.get(o.shape[i]);
      const m = o.matrix.subarray(12 * i, 12 * i + 12);
      const p = s.pos;
      let at = 3 * v;
      for (let k = 0; k < p.length; k += 3) {
        const x = p[k], y = p[k + 1], z = p[k + 2];
        positions[at++] = m[0] * x + m[1] * y + m[2] * z + m[3] + shift[0];
        positions[at++] = m[4] * x + m[5] * y + m[6] * z + m[7] + shift[1];
        positions[at++] = m[8] * x + m[9] * y + m[10] * z + m[11] + shift[2];
      }
      where[2 * i] = batches.length;
      where[2 * i + 1] = j;
      frags[j] = o.frag[i];
      starts[j] = w;
      const idx = s.idx;
      for (let k = 0; k < idx.length; k++) indices[w++] = idx[k] + v;
      v += p.length / 3;
      for (let k = step; k < steps.length; k++) steps[k] = w;
    }
    batches.push({ role: g.role, color: g.color, opacity: g.opacity, sel: g.sel, positions, indices, frags, starts, steps });
  }
  scene.where = where;
  return batches;
}

/** The box of a shape in its own coordinates: [minX, minY, minZ, maxX, maxY, maxZ]. */
export function shapeBox(s) {
  if (s.box) return s.box;
  const p = s.pos, b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let k = 0; k < p.length; k += 3)
    for (let a = 0; a < 3; a++) { const v = p[k + a]; if (v < b[a]) b[a] = v; if (v > b[3 + a]) b[3 + a] = v; }
  return (s.box = b);
}

/** The shape ids an answer draws. */
export function shapeKeys(scene) { return new Set(scene.objects.shape); }
