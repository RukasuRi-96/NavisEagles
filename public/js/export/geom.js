// Small vector / quaternion helpers shared by the exchange formats.
// Quaternions are [x, y, z, w].

export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a) => Math.hypot(a[0], a[1], a[2]);
export const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/**
 * Rotation that turns the default camera (looking down -Z, Y up) into a camera
 * at `eye` looking at `target` with the given `up` - the convention Navisworks
 * uses for viewpoint rotations.
 */
export function quatFromCamera(eye, target, up) {
  const f = norm(sub(target, eye));
  let u = norm(up || [0, 0, 1]);
  let r = cross(f, u);
  if (len(r) < 1e-9) {
    u = Math.abs(f[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
    r = cross(f, u);
  }
  r = norm(r);
  u = cross(r, f);
  const z = [-f[0], -f[1], -f[2]];
  // Rotation matrix with columns r, u, z
  const m00 = r[0], m01 = u[0], m02 = z[0];
  const m10 = r[1], m11 = u[1], m12 = z[1];
  const m20 = r[2], m21 = u[2], m22 = z[2];
  const tr = m00 + m11 + m22;
  let x, y, zq, w;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    w = 0.25 * s; x = (m21 - m12) / s; y = (m02 - m20) / s; zq = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; zq = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; zq = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; zq = 0.25 * s;
  }
  return [x, y, zq, w];
}

/** Rotate vector v by unit quaternion q. */
export function rotate(q, v) {
  const [x, y, z, w] = q;
  const ix = w * v[0] + y * v[2] - z * v[1];
  const iy = w * v[1] + z * v[0] - x * v[2];
  const iz = w * v[2] + x * v[1] - y * v[0];
  const iw = -x * v[0] - y * v[1] - z * v[2];
  return [
    ix * w + iw * -x + iy * -z - iz * -y,
    iy * w + iw * -y + iz * -x - ix * -z,
    iz * w + iw * -z + ix * -y - iy * -x,
  ];
}

export function normalizeQuat(q) {
  const l = Math.hypot(...q) || 1;
  return q.map((c) => c / l);
}

export const UNIT_TO_METRES = {
  m: 1, meter: 1, meters: 1, metre: 1, metres: 1,
  cm: 0.01, centimeters: 0.01, mm: 0.001, millimeters: 0.001,
  km: 1000, um: 1e-6, micrometers: 1e-6,
  ft: 0.3048, feet: 0.3048, in: 0.0254, inches: 0.0254, yd: 0.9144, yards: 0.9144,
  mi: 1609.344, miles: 1609.344, mil: 0.0000254, uin: 0.0000000254,
};

export const xmlEsc = (s) => String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
export const f = (n, d = 6) => (Number.isFinite(n) ? Number(n.toFixed(d)).toString() : '0');
