// Navisworks redlines (markups) drawn over the 3D view as SVG.
// Redline points are in the saved camera's own plane; viewer.frame() gives the size of that plane
// on screen, so the markups line up with the model while the camera is at the saved viewpoint.

const NS = 'http://www.w3.org/2000/svg';

function el(name, attrs, parent) {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  parent?.appendChild(e);
  return e;
}

/** Draw redlines into svg (sized like the canvas). frame: { halfWidth, halfHeight }. */
export function drawMarkups(svg, redlines, frame, width, height) {
  svg.replaceChildren();
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const sx = (x) => (x / frame.halfWidth + 1) / 2 * width;
  const sy = (y) => (1 - y / frame.halfHeight) / 2 * height;
  const pts = (r) => {
    const out = [];
    for (let i = 0; i + 1 < r.points.length; i += 2) out.push([sx(r.points[i]), sy(r.points[i + 1])]);
    return out;
  };
  for (const r of redlines) {
    const stroke = r.color || '#ff0000';
    const w = Math.max(1.5, Math.min(12, r.thickness || 3));
    const line = { stroke, 'stroke-width': w, fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
    const p = pts(r);
    switch (r.kind) {
      case 'text': {
        if (!p.length) break;
        const t = el('text', { x: p[0][0], y: p[0][1], fill: stroke, class: 'mk-text' }, svg);
        String(r.text || '').split(/\r?\n/).forEach((lineText, i) => {
          el('tspan', { x: p[0][0], dy: i === 0 ? '1em' : '1.2em' }, t).textContent = lineText;
        });
        break;
      }
      case 'ellipse': {
        if (p.length < 2) break;
        el('ellipse', { ...line, cx: (p[0][0] + p[1][0]) / 2, cy: (p[0][1] + p[1][1]) / 2, rx: Math.abs(p[1][0] - p[0][0]) / 2, ry: Math.abs(p[1][1] - p[0][1]) / 2 }, svg);
        break;
      }
      case 'arrow': {
        if (p.length < 2) break;
        const [a, b] = p;
        el('line', { ...line, x1: a[0], y1: a[1], x2: b[0], y2: b[1] }, svg);
        const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
        const s = 8 + 3 * w;
        const h1 = [b[0] - s * Math.cos(ang - 0.45), b[1] - s * Math.sin(ang - 0.45)];
        const h2 = [b[0] - s * Math.cos(ang + 0.45), b[1] - s * Math.sin(ang + 0.45)];
        el('polygon', { points: `${b[0]},${b[1]} ${h1[0]},${h1[1]} ${h2[0]},${h2[1]}`, fill: stroke, stroke, 'stroke-width': 1, 'stroke-linejoin': 'round' }, svg);
        break;
      }
      case 'cloud':
        if (p.length >= 2) el('path', { ...line, d: cloudPath(p) }, svg);
        break;
      case 'freehand':
        if (p.length >= 2) el('polyline', { ...line, points: p.map((q) => q.join(',')).join(' ') }, svg);
        break;
      default:
        if (p.length >= 2) el('line', { ...line, x1: p[0][0], y1: p[0][1], x2: p[1][0], y2: p[1][1] }, svg);
    }
  }
}

/**
 * A revision cloud as Navisworks stores it: corner and bulge points taking turns, each arc running from
 * one corner through the next bulge point to the corner after it, and the last arc closing the outline.
 */
function cloudPath(p) {
  if (p.length < 3) return `M${p[0][0]},${p[0][1]}L${p[p.length - 1][0]},${p[p.length - 1][1]}`;
  let d = `M${p[0][0]},${p[0][1]}`;
  for (let i = 0; i < p.length; i += 2) {
    const a = p[i], m = p[(i + 1) % p.length], b = p[(i + 2) % p.length];
    d += arcThrough(a, m, b);
  }
  return d + 'Z';
}

/** The SVG path step for the arc from a through m to b (a straight line when the three are in a row). */
function arcThrough(a, m, b) {
  const ax = m[0] - a[0], ay = m[1] - a[1], bx = b[0] - a[0], by = b[1] - a[1];
  const cross = ax * by - ay * bx;
  const len = Math.hypot(bx, by);
  if (Math.abs(cross) < 1e-6 * (ax * ax + ay * ay + bx * bx + by * by) || len < 1e-9) {
    if (len < 1e-9) return ` L${m[0]},${m[1]} L${b[0]},${b[1]}`;
    return ` L${b[0]},${b[1]}`;
  }
  // centre of the circle through the three points
  const k = 2 * cross;
  const am = ax * ax + ay * ay, ab = bx * bx + by * by;
  const cx = a[0] + (by * am - ay * ab) / k, cy = a[1] + (ax * ab - bx * am) / k;
  const r = Math.hypot(a[0] - cx, a[1] - cy);
  // the long way round when the bulge point and the centre are on the same side of the chord
  const side = (x, y) => bx * (y - a[1]) - by * (x - a[0]);
  const large = side(m[0], m[1]) * side(cx, cy) > 0 ? 1 : 0;
  const sweep = cross > 0 ? 1 : 0;
  return ` A${r},${r} 0 ${large} ${sweep} ${b[0]},${b[1]}`;
}

/**
 * Corner and bulge points for a revision cloud round a closed outline (x, y pairs): about 16 arcs in all,
 * each bulging outwards by half its width, the way Navisworks' own clouds look.
 */
export function cloudArcs(outline) {
  const p = [];
  for (let i = 0; i + 1 < outline.length; i += 2) p.push([outline[i], outline[i + 1]]);
  if (p.length < 2) return outline.slice();
  let area = 0, perimeter = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    area += a[0] * b[1] - b[0] * a[1];
    perimeter += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  if (perimeter <= 0) return outline.slice();
  const target = perimeter / 16;
  const out = [];
  const turn = area >= 0 ? 1 : -1; // outwards is to the right of a counter-clockwise outline
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len <= perimeter * 1e-9) continue;
    const n = Math.max(1, Math.round(len / target));
    const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
    const nx = uy * turn, ny = -ux * turn;
    const bulge = len / n / 2;
    for (let k = 0; k < n; k++) {
      const x0 = a[0] + (b[0] - a[0]) * k / n, y0 = a[1] + (b[1] - a[1]) * k / n;
      const xm = a[0] + (b[0] - a[0]) * (k + 0.5) / n, ym = a[1] + (b[1] - a[1]) * (k + 0.5) / n;
      out.push(x0, y0, xm + nx * bulge, ym + ny * bulge);
    }
  }
  return out;
}
