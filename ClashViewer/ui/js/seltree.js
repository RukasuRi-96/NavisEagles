// The selection tree of the Review tab: the model's objects as Navisworks' Selection Tree lists them (model file,
// level, category, family, type, element), loaded a branch at a time. Objects are selected here or in the view,
// and hidden or made see-through with everything under them: a hidden row is greyed, as in Navisworks. Files
// appended to the open one are listed after its own models.
import * as api from './api.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Hide, see-through and unhide, as the steps the server applies in order (see VisibilityStep). */
const OPS = { hide: 'hide', ghost: 'ghost', show: 'show' };

export class SelectionTree {
  /**
   * list: the &lt;ul&gt; to draw in. onChange(): the selection or what is hidden changed (draw the view again).
   * onFocus(node): show this object's properties.
   */
  constructor({ list, onChange, onFocus, toast, undo, onMenu }) {
    Object.assign(this, { list, onChange, onFocus, toast, undo, onMenu });
    this.reset();
    list.addEventListener('click', (e) => this.onClick(e));
    list.addEventListener('dblclick', (e) => {
      const li = e.target.closest('li[data-node]');
      if (li && !e.target.closest('.st-eye')) this.toggle(Number(li.dataset.node));
    });
    list.addEventListener('contextmenu', (e) => {
      const li = e.target.closest('li[data-node]');
      if (!li) return;
      e.preventDefault();
      const node = Number(li.dataset.node);
      // right-click on a row not selected selects it alone, as in Navisworks
      if (!this.selected.has(node)) { this.select(node, false); this.anchor = node; this.render(); this.onChange?.(); }
      this.onMenu?.(e, node);
    });
  }

  /** A new file: nothing loaded, selected or hidden. */
  reset() {
    this.rows = new Map();       // node -> { node, name, type, kids, geometry, file, parent, depth, open, children, total }
    this.roots = null;
    this.rootTotal = 0;
    this.selected = new Set();
    this.anchor = null;          // the row Shift+click selects from
    this.steps = [];             // hiding and showing, in order: [{ op, nodes }], nodes null for the whole model
    this.loadingRoots = null;
    this.list.replaceChildren();
  }

  /** Load the top of the tree (the model files) when first shown. */
  async ensure() {
    if (this.roots) return;
    this.loadingRoots ??= this.fetchPage(-1, 0).then((page) => {
      this.roots = page.items.map((it) => this.addRow(it, -1, 0).node);
      this.rootTotal = page.total;
      this.render();
    }).catch((e) => { this.loadingRoots = null; this.toast(`The selection tree could not be read: ${e.message}`, 6000); });
    await this.loadingRoots;
  }

  fetchPage(parent, offset) { return api.getJson(`/api/tree?parent=${parent}&offset=${offset}`); }

  addRow(it, parent, depth) {
    const row = { ...it, parent, depth, open: false, children: null, total: 0 };
    this.rows.set(it.node, row);
    return row;
  }

  /**
   * The top of the tree again (a file was appended or taken away): rows already loaded keep their branches,
   * selection and hiding; rows of a file taken away go.
   */
  async reloadRoots() {
    if (!this.roots) return;
    try {
      const page = await this.fetchPage(-1, 0);
      const keep = new Set(page.items.map((it) => it.node));
      for (const n of this.roots) if (!keep.has(n)) this.dropRow(n);
      this.roots = page.items.map((it) => {
        const had = this.rows.get(it.node);
        if (had) { Object.assign(had, { appended: it.appended, replaced: it.replaced, name: it.name }); return it.node; }
        return this.addRow(it, -1, 0).node;
      });
      this.rootTotal = page.total;
      this.render();
    } catch (e) { this.toast(`The selection tree could not be read: ${e.message}`, 6000); }
  }

  dropRow(node) {
    const r = this.rows.get(node);
    if (!r) return;
    for (const c of r.children || []) this.dropRow(c);
    this.rows.delete(node);
    this.selected.delete(node);
  }

  /** Load the next page of a node's children (all of the first page when none are loaded yet). */
  async loadChildren(row) {
    const page = await this.fetchPage(row.node, row.children ? row.children.length : 0);
    row.children ??= [];
    for (const it of page.items) row.children.push(this.addRow(it, row.node, row.depth + 1).node);
    row.total = page.total;
  }

  async toggle(node, open) {
    const row = this.rows.get(node);
    if (!row?.kids) return;
    row.open = open ?? !row.open;
    if (row.open && !row.children) {
      try { await this.loadChildren(row); } catch (e) { this.toast(`This branch could not be read: ${e.message}`, 5000); row.open = false; }
    }
    this.render();
  }

  /** The rows shown, in order: the open branches unfolded. */
  flat() {
    const out = [];
    const walk = (nodes, depth) => {
      for (const n of nodes) {
        const r = this.rows.get(n);
        out.push(r);
        if (r.open && r.children) {
          walk(r.children, depth + 1);
          if (r.children.length < r.total) out.push({ more: true, node: r.node, depth: depth + 1, left: r.total - r.children.length });
        }
      }
    };
    walk(this.roots || [], 0);
    return out;
  }

  /** How each row is shown: hidden, see-through or as it is, from the last step that covers it or a branch above it. */
  stateOf(row, last) {
    let best = -1;
    for (let r = row; r; r = this.rows.get(r.parent)) best = Math.max(best, last.get(r.node) ?? -1);
    best = Math.max(best, last.get(null) ?? -1);
    return best < 0 ? 'show' : this.steps[best].op;
  }

  /** The appended file that replaces this row's model file in the views (null: none). */
  replacedBy(row) {
    for (let r = row; r; r = this.rows.get(r.parent)) if (r.replaced) return r.replaced;
    return null;
  }

  /** The state of one node now: 'show', 'hide' or 'ghost'. */
  stateOfNode(node) {
    const row = this.rows.get(node);
    if (!row) return 'show';
    const last = new Map();
    this.steps.forEach((s, i) => { if (s.nodes) for (const n of s.nodes) last.set(n, i); else last.set(null, i); });
    return this.stateOf(row, last);
  }

  render() {
    if (!this.roots) return;
    const last = new Map();
    this.steps.forEach((s, i) => { if (s.nodes) for (const n of s.nodes) last.set(n, i); else last.set(null, i); });
    const html = this.flat().map((r) => {
      const pad = `style="padding-left:${6 + r.depth * 14}px"`;
      if (r.more) return `<li class="st-more" data-more="${r.node}" ${pad}>Show ${Math.min(1000, r.left).toLocaleString('en')} more (${r.left.toLocaleString('en')} left)</li>`;
      const state = this.stateOf(r, last);
      const icon = r.file ? '▣' : r.geometry ? '◆' : '▤';
      const replaced = this.replacedBy(r);
      const title = replaced ? `Not drawn: ${replaced}, appended, has a newer copy of this model file (Append menu at the top to draw it again)` : r.type;
      const tag = r.appended && r.depth === 0 ? `<span class="st-tag" title="Appended: ${esc(r.appended)}">appended</span>` : '';
      const eye = state === 'hide' ? 'Unhide' : 'Hide';
      return `<li data-node="${r.node}" class="st-row${this.selected.has(r.node) ? ' selected' : ''}${state !== 'show' ? ` st-${state}` : ''}${replaced ? ' st-hide st-replaced' : ''}" ${pad} title="${esc(title)}">`
        + `<span class="st-twisty">${r.kids ? (r.open ? '▾' : '▸') : ''}</span><span class="st-icon">${icon}</span><span class="st-name">${esc(r.name)}</span>${tag}`
        + `<button type="button" class="st-eye" data-eye="${state === 'hide' ? 'show' : 'hide'}" title="${eye} (right-click for more)" aria-label="${eye}">${state === 'hide' ? '◌' : '👁'}</button></li>`;
    });
    if (this.rootTotal > this.roots.length) html.push(`<li class="st-more muted">${(this.rootTotal - this.roots.length).toLocaleString('en')} more model files are not listed</li>`);
    this.list.innerHTML = html.join('');
  }

  onClick(e) {
    const more = e.target.closest('li[data-more]');
    if (more) {
      const row = this.rows.get(Number(more.dataset.more));
      this.loadChildren(row).then(() => this.render(), (err) => this.toast(`This branch could not be read: ${err.message}`, 5000));
      return;
    }
    const li = e.target.closest('li[data-node]');
    if (!li) return;
    const node = Number(li.dataset.node);
    if (e.target.closest('.st-twisty')) { this.toggle(node); return; }
    const eye = e.target.closest('.st-eye');
    if (eye) { this.apply(eye.dataset.eye, [node]); return; }
    if (e.shiftKey && this.anchor != null) {
      const rows = this.flat().filter((r) => !r.more);
      const a = rows.findIndex((r) => r.node === this.anchor), b = rows.findIndex((r) => r.node === node);
      if (a >= 0 && b >= 0) {
        if (!(e.ctrlKey || e.metaKey)) this.selected.clear();
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) this.selected.add(rows[i].node);
      }
    } else this.select(node, e.ctrlKey || e.metaKey);
    if (!e.shiftKey) this.anchor = node;
    this.render();
    this.onChange?.();
    if (this.selected.has(node)) this.onFocus?.(node);
  }

  /** Select a node (add: Ctrl, adding it or taking it out again). */
  select(node, add) {
    if (add) { if (!this.selected.delete(node)) this.selected.add(node); } else { this.selected.clear(); this.selected.add(node); }
  }

  clearSelection() {
    if (!this.selected.size) return false;
    this.selected.clear();
    this.render();
    return true;
  }

  /**
   * An object picked in the view (node null: empty space). Selects it (add: Ctrl+click) and opens the tree down to
   * it, when the tree is shown.
   */
  async pick(node, add, path, shown) {
    if (node == null) { if (!add && this.clearSelection()) this.onChange?.(); return; }
    this.select(node, add);
    this.anchor = node;
    this.onChange?.();
    if (shown && path) await this.reveal(path); else this.render();
  }

  /** Open the tree down to the last node of path ([{ node }] from a model file down), and scroll it into view. */
  async reveal(path) {
    await this.ensure();
    if (!this.roots) return;
    try {
      for (let i = 0; i < path.length - 1; i++) {
        const row = this.rows.get(path[i].node);
        if (!row) break;
        const next = path[i + 1].node;
        if (!row.children) await this.loadChildren(row);
        // the child may be on a later page of a large branch
        while (!this.rows.has(next) && row.children.length < row.total) await this.loadChildren(row);
        row.open = true;
      }
    } catch (e) { this.toast(`The selection tree could not be opened there: ${e.message}`, 5000); }
    this.render();
    const target = path.length ? this.list.querySelector(`li[data-node="${path[path.length - 1].node}"]`) : null;
    target?.scrollIntoView({ block: 'nearest' });
  }

  /** Hide, see-through or unhide the selection (or nodes), or everything else; or show everything again. */
  apply(action, nodes) {
    const sel = nodes ? [...nodes] : [...this.selected];
    const before = this.steps.slice();
    const need = () => { if (!sel.length) { this.toast('Select objects first: in the tree, or with ⬚ Select in the view.'); return false; } return true; };
    switch (action) {
      case 'hide': case 'ghost': case 'show':
        if (!need()) return;
        this.steps.push({ op: OPS[action], nodes: sel });
        break;
      case 'hide-others': case 'ghost-others':
        if (!need()) return;
        this.steps.push({ op: action === 'hide-others' ? 'hide' : 'ghost', nodes: null }, { op: 'show', nodes: sel });
        break;
      case 'all':
        if (!this.steps.length) return;
        this.steps = [];
        break;
      default: return;
    }
    // a step for the whole model makes the ones before it count for nothing
    const whole = this.steps.map((s) => s.nodes).lastIndexOf(null);
    if (whole > 0) this.steps = this.steps.slice(whole);
    const after = this.steps.slice();
    const labels = { hide: 'Hide', ghost: 'See-through', show: 'Unhide', 'hide-others': 'Hide others', 'ghost-others': 'See-through others', all: 'Show all' };
    this.undo?.()?.push({ label: labels[action], undo: () => this.setSteps(before), redo: () => this.setSteps(after) });
    this.render();
    this.onChange?.();
  }

  setSteps(steps) {
    this.steps = steps.slice();
    this.render();
    this.onChange?.();
  }

  /** What to send with each view request. */
  request() {
    const out = {};
    if (this.steps.length) out.visibility = this.steps;
    if (this.selected.size) out.selectNodes = [...this.selected];
    return out;
  }

  /** The selection and hiding, to keep (in a saved progress file). */
  state() { return { selected: [...this.selected], steps: this.steps }; }

  restore(s) {
    this.selected = new Set(s?.selected || []);
    this.steps = Array.isArray(s?.steps) ? s.steps.filter((x) => OPS[x?.op] && (x.nodes === null || Array.isArray(x.nodes))) : [];
    this.render();
  }
}
