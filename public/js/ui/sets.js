// Sets panel: Find Items (property search) + saved Selection Sets and Search Sets.
import { esc, ic } from '../util.js';
import { OPERATORS } from '../search.js';

const emptyCriterion = () => ({ category: 'Item', property: 'Name', op: 'contains', value: '' });

export class SetsPanel {
  constructor(el, ws) {
    this.el = el;
    this.ws = ws;
    this.criteria = [emptyCriterion()];
    this.matchAny = false;
    this.findOpen = true;
    this.el.innerHTML = `
      <div class="find">
        <div class="section-head" data-act="toggle-find">${ic('scan-search')}<b>Find Items</b><span class="grow"></span>${ic('chevron-down', 'chev')}</div>
        <div class="find-body">
          <div class="criteria"></div>
          <div class="row gap wrap">
            <button class="btn sm" data-act="add-crit">${ic('plus')}Condition</button>
            <label class="check sm"><input type="checkbox" data-act="any"> Match any</label>
            <label class="check sm" title="Only search inside the current selection"><input type="checkbox" data-act="scope"> In selection</label>
          </div>
          <div class="row gap">
            <button class="btn primary sm" data-act="find">${ic('search')}Find All</button>
            <button class="btn sm" data-act="save-search">${ic('bookmark-plus')}Save Search Set</button>
          </div>
          <datalist id="dlCategories"></datalist><datalist id="dlProperties"></datalist>
          <div class="find-status muted sm"></div>
        </div>
      </div>
      <div class="section-head">${ic('boxes')}<b>Sets</b><span class="grow"></span>
        <button class="icon-btn" data-act="save-sel" title="Save current selection as a set">${ic('bookmark-plus')}</button>
      </div>
      <div class="set-list"></div>`;
    this.critEl = this.el.querySelector('.criteria');
    this.listEl = this.el.querySelector('.set-list');
    this.statusEl = this.el.querySelector('.find-status');
    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('input', (e) => this.onInput(e));
    this.el.addEventListener('change', (e) => this.onInput(e));
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.closest('.crit')) { e.preventDefault(); this.find(); }
    });
    this.renderCriteria();
    this.render();
  }

  onShow() { this.refreshDatalists(); }

  refreshDatalists() {
    const props = this.ws.lastProperties?.properties || [];
    const cats = new Set(['Item']);
    const names = new Set(['Name']);
    for (const p of props) {
      if (p.hidden || String(p.displayCategory).startsWith('__')) continue;
      cats.add(p.displayCategory);
      names.add(p.displayName);
    }
    this.el.querySelector('#dlCategories').innerHTML = [...cats].map((c) => `<option value="${esc(c)}">`).join('');
    this.el.querySelector('#dlProperties').innerHTML = [...names].map((c) => `<option value="${esc(c)}">`).join('');
  }

  renderCriteria() {
    this.critEl.innerHTML = this.criteria.map((c, i) => `
      <div class="crit" data-i="${i}">
        <input class="input sm" data-f="category" list="dlCategories" placeholder="Category" value="${esc(c.category)}">
        <input class="input sm" data-f="property" list="dlProperties" placeholder="Property" value="${esc(c.property)}">
        <select class="input sm" data-f="op">${OPERATORS.map(([v, l]) => `<option value="${v}" ${c.op === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <input class="input sm" data-f="value" placeholder="Value" value="${esc(c.value)}" ${c.op === 'defined' || c.op === 'undefined' ? 'disabled' : ''}>
        <button class="icon-btn" data-act="rm-crit" title="Remove">${ic('x')}</button>
      </div>`).join('');
  }

  setCriteria(criteria, matchAny = false) {
    this.criteria = criteria.map((c) => ({ ...emptyCriterion(), ...c }));
    this.matchAny = matchAny;
    this.el.querySelector('[data-act=any]').checked = matchAny;
    this.renderCriteria();
  }

  onInput(e) {
    const row = e.target.closest('.crit');
    if (row && e.target.dataset.f) {
      const c = this.criteria[Number(row.dataset.i)];
      c[e.target.dataset.f] = e.target.value;
      if (e.target.dataset.f === 'op' && e.type === 'change') this.renderCriteria();
    }
    if (e.target.dataset.act === 'any') this.matchAny = e.target.checked;
  }

  async find() {
    this.statusEl.textContent = 'Searching…';
    const inSelection = this.el.querySelector('[data-act=scope]').checked;
    try {
      const n = await this.ws.findAndSelect(this.criteria, this.matchAny, inSelection);
      this.statusEl.textContent = n ? `${n} object(s) found and selected.` : 'Nothing found.';
    } catch (err) {
      this.statusEl.textContent = `Search failed: ${err.message}`;
    }
  }

  async onClick(e) {
    const actEl = e.target.closest('[data-act]');
    const act = actEl?.dataset.act;
    if (act === 'toggle-find') {
      this.findOpen = !this.findOpen;
      this.el.querySelector('.find').classList.toggle('closed', !this.findOpen);
      return;
    }
    if (act === 'add-crit') { this.criteria.push({ ...emptyCriterion(), property: '', category: '' }); this.renderCriteria(); return; }
    if (act === 'rm-crit') {
      this.criteria.splice(Number(actEl.closest('.crit').dataset.i), 1);
      if (!this.criteria.length) this.criteria.push(emptyCriterion());
      this.renderCriteria();
      return;
    }
    if (act === 'find') return this.find();
    if (act === 'save-search') return this.ws.saveSearchSet(this.criteria, this.matchAny);
    if (act === 'save-sel') return this.ws.run('saveSelection');

    const item = e.target.closest('.set-item');
    if (!item) return;
    const set = this.ws.project.sets.find((s) => s.id === item.dataset.id);
    if (!set) return;
    if (act === 'menu') return this.menu(set, actEl);
    await this.ws.applySet(set, 'select');
  }

  menu(set, anchor) {
    this.ws.contextMenu(anchor, [
      { label: 'Select', icon: 'mouse-pointer-click', run: () => this.ws.applySet(set, 'select') },
      { label: 'Hide', icon: 'eye-off', run: () => this.ws.applySet(set, 'hide') },
      { label: 'Hide unselected', icon: 'scan-eye', run: () => this.ws.applySet(set, 'isolate') },
      { label: 'Zoom to', icon: 'focus', run: () => this.ws.applySet(set, 'focus') },
      { label: 'Colour…', icon: 'palette', run: () => this.ws.applySet(set, 'color') },
      ...(set.type === 'search' ? [{ label: 'Edit criteria', icon: 'pencil', run: () => { this.setCriteria(set.criteria, set.matchAny); this.findOpen = true; this.el.querySelector('.find').classList.remove('closed'); } }] : []),
      ...(set.type === 'selection' ? [{ label: 'Update from selection', icon: 'refresh-cw', run: () => this.ws.updateSelectionSet(set) }] : []),
      { label: 'Rename…', icon: 'type', run: () => this.ws.renameItem('sets', set) },
      { label: 'Delete', icon: 'trash-2', danger: true, run: () => this.ws.deleteItem('sets', set) },
    ]);
  }

  render() {
    const sets = this.ws.project?.sets || [];
    if (!sets.length) {
      this.listEl.innerHTML = '<div class="empty">No sets yet. Select objects and click <b>Save Selection</b>, or save a Find Items search.</div>';
      return;
    }
    this.listEl.innerHTML = sets.map((s) => {
      const count = s.type === 'selection' ? Object.values(s.items || {}).reduce((n, ids) => n + ids.length, 0) : null;
      return `<div class="set-item" data-id="${s.id}" title="Click to select">
        ${ic(s.type === 'search' ? 'scan-search' : 'boxes', 'nic')}
        ${s.color ? `<span class="swatch" style="background:${esc(s.color)}"></span>` : ''}
        <span class="nm">${esc(s.name)}</span>
        <span class="muted sm">${s.type === 'search' ? 'search' : `${count}`}</span>
        <button class="icon-btn" data-act="menu" title="More">${ic('ellipsis-vertical')}</button>
      </div>`;
    }).join('');
  }
}
