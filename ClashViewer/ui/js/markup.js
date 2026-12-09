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

/** A revision cloud through the points: a closed outline of small arcs that bulge outwards. */
function cloudPath(p) {
  let area = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const sweep = area > 0 ? 1 : 0;
  let d = `M${p[0][0]},${p[0][1]}`;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.5) continue;
    const n = Math.max(1, Math.round(len / 16));
    const r = len / n / 2;
    for (let k = 1; k <= n; k++) {
      const x = a[0] + (b[0] - a[0]) * k / n, y = a[1] + (b[1] - a[1]) * k / n;
      d += ` A${r},${r} 0 0 ${sweep} ${x},${y}`;
    }
  }
  return d + 'Z';
}
