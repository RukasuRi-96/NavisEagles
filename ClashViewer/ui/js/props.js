// Object properties as Navisworks' Properties window shows them: a fold-out table per category.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const FIRST_CATEGORIES = ['Element', 'Element ID', 'Element Properties', 'Level', 'Base Constraint', 'Reference Level', 'Type', 'Category', 'Entity Handle', 'Item', 'Document'];

/** cats: [{ name, properties: [[name, value], ...] }]; filter: text a property's name or value must hold. */
export function propsHtml(cats, filter) {
  const f = filter.trim().toLowerCase();
  const open = new Set(['Element', 'Element ID', 'Item', 'Entity Handle']);
  const rank = (c) => { const i = FIRST_CATEGORIES.indexOf(c.name); return i < 0 ? 99 : i; };
  cats = cats.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i).map((x) => x.c);
  return cats.map((c) => {
    const props = c.properties.filter(([k, v]) => !f || k.toLowerCase().includes(f) || String(v).toLowerCase().includes(f) || c.name.toLowerCase().includes(f));
    if (!props.length) return '';
    return `<details class="cat"${f || open.has(c.name) ? ' open' : ''}><summary>${esc(c.name)}</summary><table>${props.map(([k, v]) =>
      `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table></details>`;
  }).join('') || '<p class="muted pad">No properties.</p>';
}

