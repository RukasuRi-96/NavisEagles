// "Find Items" criteria evaluation (pure functions, no viewer dependency).
// A criterion: { category, property, op, value }
//   op: contains | equals | notEquals | startsWith | gt | lt | gte | lte | defined | undefined | wildcard

export const OPERATORS = [
  ['contains', 'contains'],
  ['equals', '='],
  ['notEquals', '≠'],
  ['startsWith', 'starts with'],
  ['wildcard', 'wildcard (* ?)'],
  ['gt', '>'],
  ['gte', '≥'],
  ['lt', '<'],
  ['lte', '≤'],
  ['defined', 'defined'],
  ['undefined', 'undefined'],
];

const eqi = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

const toNum = (v) => {
  if (typeof v === 'number') return v;
  const m = String(v ?? '').replace(/,/g, '').match(/-?\d+(\.\d+)?(e-?\d+)?/i);
  return m ? parseFloat(m[0]) : NaN;
};

function wildcardRe(pattern) {
  const re = String(pattern).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${re}$`, 'i');
}

export function testValue(value, op, expected) {
  const v = String(value ?? '');
  const e = String(expected ?? '');
  switch (op) {
    case 'contains': return v.toLowerCase().includes(e.toLowerCase());
    case 'startsWith': return v.toLowerCase().startsWith(e.toLowerCase());
    case 'wildcard': return wildcardRe(e).test(v);
    case 'equals': {
      const a = toNum(v); const b = toNum(e);
      if (!Number.isNaN(a) && !Number.isNaN(b) && /^\s*-?[\d.,]+\s*\S*\s*$/.test(e)) return Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b)) || eqi(v, e);
      return eqi(v, e);
    }
    case 'notEquals': return !testValue(value, 'equals', expected);
    case 'gt': return toNum(v) > toNum(e);
    case 'gte': return toNum(v) >= toNum(e);
    case 'lt': return toNum(v) < toNum(e);
    case 'lte': return toNum(v) <= toNum(e);
    default: return false;
  }
}

/** Values of the item that match the criterion's category / property name. */
export function valuesFor(item, c) {
  const values = [];
  const wantName = c.property && /^name$/i.test(c.property.trim()) && (!c.category || /^item$/i.test(c.category.trim()));
  if (wantName && item.name != null) values.push(item.name);
  for (const p of item.properties || []) {
    if (c.property && !eqi(p.displayName, c.property) && !eqi(p.attributeName, c.property)) continue;
    if (c.category && !eqi(p.displayCategory, c.category)) continue;
    values.push(p.displayValue);
  }
  return values;
}

export function matchCriterion(item, c) {
  const values = valuesFor(item, c);
  if (c.op === 'defined') return values.length > 0;
  if (c.op === 'undefined') return values.length === 0;
  return values.some((v) => testValue(v, c.op, c.value));
}

export function matchAll(item, criteria, matchAny = false) {
  const valid = criteria.filter((c) => c.property || c.category);
  if (!valid.length) return false;
  return matchAny ? valid.some((c) => matchCriterion(item, c)) : valid.every((c) => matchCriterion(item, c));
}

/** Property names to request from the viewer (null = need all properties). */
export function propFilterFor(criteria) {
  const names = new Set();
  for (const c of criteria) {
    if (!c.property) return null; // category-only search needs everything
    names.add(c.property.trim());
  }
  return [...names];
}

/** Golden-angle palette for the appearance profiler. */
export function paletteColor(i) {
  const hue = (i * 137.508) % 360;
  const s = 0.68; const l = 0.52;
  const k = (n) => (n + hue / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const fch = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const hex = (x) => Math.round(x * 255).toString(16).padStart(2, '0');
  return `#${hex(fch(0))}${hex(fch(8))}${hex(fch(4))}`;
}
