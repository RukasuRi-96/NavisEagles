// Selection Tree: lazily rendered object hierarchy of every loaded model.
// Children are only enumerated for expanded nodes, and long child lists are
// paged, so trees with hundreds of thousands of objects stay responsive.
import { esc, ic, debounce } from '../util.js';

const PAGE = 400;

export class SelectionTree {
  constructor(el, ws) {
    this.el = el;
    this.ws = ws;
    this.host = ws.host;
    this.expanded = new Set();
    this.limits = new Map();
    this.selected = new Set();
    this.filter = '';
    this.el.innerHTML = `
      <div class="pane-toolbar">
        <input class="input sm" id="treeFilter" placeholder="Filter loaded nodes…">
        <button class="icon-btn" data-act="collapse" title="Collapse all">${ic('chevrons-down-up')}</button>
      </div>
      <div class="tree" tabindex="0"></div>`;
    this.treeEl = this.el.querySelector('.tree');
    this.treeEl.addEventListener('click', (e) => this.onClick(e));
    this.treeEl.addEventListener('dblclick', (e) => this.onDblClick(e));
    this.el.querySelector('[data-act=collapse]').onclick = () => { this.expanded.clear(); this.render(); };
    this.el.querySelector('#treeFilter').addEventListener('input', debounce((e) => { this.filter = e.target.value.trim().toLowerCase(); this.render(); }, 200));
    const rerender = debounce(() => this.render(), 120);
    this.host.on('models', rerender);
    this.host.on('visibility', rerender);
    this.host.on('selection', debounce(() => this.syncSelection(), 60));
  }

  key(pmId, dbId) { return `${pmId}:${dbId}`; }

  render() {
    if (!this.el.isConnected || this.el.offsetParent === null) { this.dirty = true; return; }
    this.dirty = false;
    const out = [];
    const entries = [...this.host.entries.values()];
    if (!entries.length) {
      this.treeEl.innerHTML = '<div class="empty">No models loaded.<br>Use <b>Append</b> to add NWD / NWC files.</div>';
      return;
    }
    for (const e of entries) this.renderModel(out, e);
    const scroll = this.treeEl.scrollTop;
    this.treeEl.innerHTML = out.join('');
    this.treeEl.scrollTop = scroll;
  }

  renderModel(out, entry) {
    const pmId = entry.pm.id;
    const tree = entry.model?.getInstanceTree?.();
    const status = entry.status === 'loaded' ? (tree ? '' : 'loading tree…') : entry.status === 'error' ? 'error' : 'loading…';
    const root = tree ? tree.getRootId() : 0;
    const k = this.key(pmId, root);
    const open = this.expanded.has(k) || this.filter;
    const eye = entry.hidden ? 'eye-off' : 'eye';
    out.push(`<div class="tnode model ${entry.hidden ? 'hid' : ''}" data-pm="${pmId}" data-id="${root}" style="--d:0">
      <span class="tw" data-act="toggle">${tree ? ic(open ? 'chevron-down' : 'chevron-right') : ''}</span>
      <span class="eye" data-act="eye-model" title="Show / hide model">${ic(eye)}</span>
      ${ic('box', 'nic')}<span class="nm">${esc(entry.pm.name)}</span>${status ? `<span class="muted sm">${status}</span>` : ''}</div>`);
    if (!tree || !open || entry.hidden) return;
    if (this.filter) return this.renderFiltered(out, entry, tree);
    this.renderChildren(out, entry, tree, root, 1);
  }

  renderChildren(out, entry, tree, id, depth) {
    const kids = [];
    tree.enumNodeChildren(id, (c) => { kids.push(c); });
    const k = this.key(entry.pm.id, id);
    const limit = this.limits.get(k) || PAGE;
    for (const c of kids.slice(0, limit)) this.renderNode(out, entry, tree, c, depth);
    if (kids.length > limit) {
      out.push(`<div class="tnode more" data-more="${k}" style="--d:${depth}">Show ${Math.min(PAGE, kids.length - limit)} more of ${kids.length - limit}…</div>`);
    }
  }

  renderNode(out, entry, tree, id, depth) {
    const pmId = entry.pm.id;
    const k = this.key(pmId, id);
    const n = tree.getChildCount(id);
    const open = this.expanded.has(k);
    const hidden = tree.isNodeHidden(id) || tree.isNodeOff?.(id);
    const name = tree.getNodeName(id) || `Object ${id}`;
    const sel = this.selected.has(k);
    out.push(`<div class="tnode ${sel ? 'sel' : ''} ${hidden ? 'hid' : ''}" data-pm="${pmId}" data-id="${id}" style="--d:${depth}">
      <span class="tw" data-act="toggle">${n ? ic(open ? 'chevron-down' : 'chevron-right') : ''}</span>
      <span class="eye" data-act="eye">${ic(hidden ? 'eye-off' : 'eye')}</span>
      ${ic(n ? 'folder' : 'cuboid', 'nic')}<span class="nm">${esc(name)}</span></div>`);
    if (n && open) this.renderChildren(out, entry, tree, id, depth + 1);
  }

  renderFiltered(out, entry, tree) {
    let count = 0;
    const root = tree.getRootId();
    tree.enumNodeChildren(root, (id) => {
      if (count >= 500) return;
      const name = tree.getNodeName(id) || '';
      if (name.toLowerCase().includes(this.filter)) {
        count++;
        this.renderNode(out, entry, tree, id, 1);
      }
    }, true);
    if (count >= 500) out.push('<div class="tnode more" style="--d:1">First 500 matches shown - refine the filter.</div>');
    if (!count) out.push('<div class="tnode more" style="--d:1">No matches</div>');
  }

  nodeFrom(e) {
    const row = e.target.closest('.tnode');
    if (!row || !row.dataset.pm) return null;
    const entry = this.host.entries.get(row.dataset.pm);
    return entry ? { row, entry, model: entry.model, id: Number(row.dataset.id) } : null;
  }

  onClick(e) {
    const more = e.target.closest('[data-more]');
    if (more) {
      const k = more.dataset.more;
      this.limits.set(k, (this.limits.get(k) || PAGE) + PAGE);
      return this.render();
    }
    const n = this.nodeFrom(e);
    if (!n) return;
    const act = e.target.closest('[data-act]')?.dataset.act;
    const k = this.key(n.entry.pm.id, n.id);
    if (act === 'toggle') {
      if (this.expanded.has(k)) this.expanded.delete(k); else this.expanded.add(k);
      return this.render();
    }
    if (act === 'eye-model') return this.ws.setModelVisible(n.entry.pm.id, !!n.entry.hidden);
    if (!n.model) return;
    if (act === 'eye') { this.host.toggleNode(n.model, n.id); return; }
    if (n.row.classList.contains('model')) {
      // Select the whole model
      this.host.setSelection([{ model: n.model, ids: [n.id] }]);
      return;
    }
    this.host.toggleInSelection(n.model, n.id, e.ctrlKey || e.metaKey || e.shiftKey);
  }

  onDblClick(e) {
    const n = this.nodeFrom(e);
    if (!n?.model || e.target.closest('[data-act]')) return;
    this.host.setSelection([{ model: n.model, ids: [n.id] }]);
    this.host.focusSelection();
  }

  syncSelection() {
    const sel = this.host.getSelection();
    this.selected = new Set();
    for (const s of sel) for (const id of s.ids) this.selected.add(this.key(s.entry.pm.id, id));
    // Reveal a single selected object in the tree.
    if (sel.length === 1 && sel[0].ids.length === 1) {
      const { model, entry } = sel[0];
      const tree = model.getInstanceTree();
      if (tree) {
        let p = tree.getNodeParentId(sel[0].ids[0]);
        while (p) {
          this.expanded.add(this.key(entry.pm.id, p));
          p = tree.getNodeParentId(p);
        }
        this.expanded.add(this.key(entry.pm.id, tree.getRootId()));
      }
    }
    this.render();
    const row = this.treeEl.querySelector('.tnode.sel');
    if (row && sel.length === 1) row.scrollIntoView({ block: 'nearest' });
  }

  onShow() { if (this.dirty) this.render(); }
}
