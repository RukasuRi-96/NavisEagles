// Properties panel (right dock): properties of the selected object grouped by
// category, like Navisworks' Properties window.
import { esc, ic, debounce } from '../util.js';

export class PropertiesPanel {
  constructor(el, ws) {
    this.el = el;
    this.ws = ws;
    this.host = ws.host;
    this.filter = '';
    this.collapsed = new Set(JSON.parse(localStorage.getItem('ne.propsCollapsed') || '[]'));
    this.current = null; // { model, dbId, result }
    this.token = 0;
    this.el.innerHTML = `
      <div class="pane-toolbar">
        <input class="input sm" placeholder="Filter properties…" id="propFilter">
        <button class="icon-btn" data-act="csv" title="Export properties of the selection to CSV">${ic('file-spreadsheet')}</button>
      </div>
      <div class="props"></div>`;
    this.body = this.el.querySelector('.props');
    this.el.querySelector('#propFilter').addEventListener('input', debounce((e) => { this.filter = e.target.value.trim().toLowerCase(); this.renderResult(); }, 120));
    this.el.querySelector('[data-act=csv]').onclick = () => ws.run('exportProperties');
    this.body.addEventListener('click', (e) => {
      const head = e.target.closest('.pcat-head');
      if (head) {
        const c = head.dataset.cat;
        if (this.collapsed.has(c)) this.collapsed.delete(c); else this.collapsed.add(c);
        localStorage.setItem('ne.propsCollapsed', JSON.stringify([...this.collapsed]));
        this.renderResult();
        return;
      }
      const val = e.target.closest('.pval');
      if (val && e.detail === 2) navigator.clipboard?.writeText(val.textContent).then(() => ws.toast('Value copied'));
      const findBtn = e.target.closest('[data-find]');
      if (findBtn) ws.findSimilar(JSON.parse(findBtn.dataset.find));
    });
    this.host.on('selection', debounce(() => this.update(), 80));
    this.update();
  }

  async update() {
    const token = ++this.token;
    const sel = this.host.getSelection();
    const count = sel.reduce((n, s) => n + s.ids.length, 0);
    if (!count) {
      this.current = null;
      this.body.innerHTML = '<div class="empty">Select an object in the model or the Selection Tree to see its properties.</div>';
      return;
    }
    const last = sel[sel.length - 1];
    const dbId = last.ids[last.ids.length - 1];
    this.body.innerHTML = '<div class="empty">Loading…</div>';
    try {
      const result = await this.host.getProperties(last.model, dbId);
      if (token !== this.token) return;
      this.current = { model: last.model, entry: last.entry, dbId, result, count };
      this.ws.lastProperties = result;
      this.renderResult();
    } catch (err) {
      if (token === this.token) this.body.innerHTML = `<div class="empty">Could not read properties (${esc(err?.message || err)})</div>`;
    }
  }

  renderResult() {
    if (!this.current) return;
    const { result, entry, count } = this.current;
    const groups = new Map();
    for (const p of result.properties || []) {
      if (p.hidden) continue;
      const cat = p.displayCategory || 'Other';
      if (cat.startsWith('__')) continue;
      if (this.filter && !`${cat} ${p.displayName} ${p.displayValue}`.toLowerCase().includes(this.filter)) continue;
      if (!groups.has(cat)) groups.set(cat, []);
      groups.get(cat).push(p);
    }
    const order = ['Item', 'Element', 'Element Properties', 'Identity Data', 'Constraints', 'Dimensions', 'Geometry', 'Material'];
    const cats = [...groups.keys()].sort((a, b) => {
      const ia = order.indexOf(a); const ib = order.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
    const fmt = (p) => {
      let v = p.displayValue;
      if (typeof v === 'number' && !Number.isInteger(v)) v = Number(v.toFixed(4));
      if (v === true) v = 'Yes';
      if (v === false) v = 'No';
      return `${v ?? ''}${p.units && v !== '' && v != null ? ` ${p.units}` : ''}`;
    };
    const html = [`
      <div class="phead">
        <div class="pname">${esc(result.name || `Object ${result.dbId}`)}</div>
        <div class="muted sm">${esc(entry?.pm.name || '')} · ID ${result.dbId}${count > 1 ? ` · ${count} objects selected (showing last)` : ''}</div>
      </div>`];
    for (const cat of cats) {
      const open = !this.collapsed.has(cat);
      html.push(`<div class="pcat"><div class="pcat-head" data-cat="${esc(cat)}">${ic(open ? 'chevron-down' : 'chevron-right')}<span>${esc(cat)}</span><span class="muted sm">${groups.get(cat).length}</span></div>`);
      if (open) {
        html.push('<table class="ptable">');
        for (const p of groups.get(cat)) {
          const find = esc(JSON.stringify({ category: cat, property: p.displayName, value: String(p.displayValue ?? '') }));
          html.push(`<tr><th title="${esc(p.attributeName || p.displayName)}">${esc(p.displayName)}</th><td><span class="pval" title="Double-click to copy">${esc(fmt(p))}</span><button class="mini" data-find="${find}" title="Select all objects with this value">${ic('scan-search')}</button></td></tr>`);
        }
        html.push('</table>');
      }
      html.push('</div>');
    }
    if (!cats.length) html.push('<div class="empty">No properties match the filter.</div>');
    this.body.innerHTML = html.join('');
  }
}
