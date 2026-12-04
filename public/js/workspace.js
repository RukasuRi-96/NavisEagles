// The project workspace: viewer + ribbon + docked panels, and every command.
import { $, $$, esc, ic, el, download, safeName, pickFiles, debounce, blobToDataUrl, STATUS_LABEL, fmtDate } from './util.js';
import { api } from './api.js';
import { state, prefs, setPref, emit, on } from './state.js';
import { ViewerHost } from './viewer/host.js';
import { ModelManager } from './models.js';
import { Ribbon } from './ui/ribbon.js';
import { SelectionTree } from './ui/tree.js';
import { PropertiesPanel } from './ui/properties.js';
import { SetsPanel } from './ui/sets.js';
import { ViewpointsPanel } from './ui/viewpoints.js';
import { ProjectPanel } from './ui/projectPanel.js';
import { Redline } from './ui/redline.js';
import { Tags } from './ui/tags.js';
import { modal, promptText, confirmBox, toast, progressToast } from './ui/dialogs.js';
import { matchAll, propFilterFor, paletteColor } from './search.js';
import { buildBcf, parseBcf } from './export/bcf.js';
import { buildNavisworksXml, parseNavisworksXml } from './export/navisxml.js';
import { commentsCsv, propertiesCsv, reportHtml } from './export/tables.js';
import { appendDialog, uploadOnly } from './flows.js';

const MEASURE_UNITS = ['mm', 'cm', 'm', 'ft', 'in', 'ft-and-fractional-in', 'ft-and-decimal-in'];

export class Workspace {
  constructor(app) {
    this.app = app;
    this.state = state;
    this.prefs = prefs;
    this.host = new ViewerHost($('#viewer'));
    this.models = new ModelManager(this);
    this.lastProperties = null;
    this.ready = null;
    this.pollTimer = null;
  }

  get project() { return state.project; }

  toast(msg, type) { return toast(msg, type); }

  // ------------------------------------------------------------------ lifecycle
  async ensureViewer() {
    if (!this.ready) {
      this.ready = (async () => {
        const cfg = state.config;
        await this.host.init({ env: cfg.viewer.env, api: cfg.viewer.api, getToken: () => api.viewerToken() });
        this.buildUi();
      })();
      this.ready.catch(() => { this.ready = null; });
    }
    return this.ready;
  }

  buildUi() {
    this.ribbon = new Ribbon($('#ribbonTabs'), $('#ribbonBody'), this);
    this.projectPanel = new ProjectPanel($('#projectPane'), this);
    this.tree = new SelectionTree($('#treePane'), this);
    this.sets = new SetsPanel($('#setsPane'), this);
    this.viewpoints = new ViewpointsPanel($('#viewpointsPane'), this);
    this.props = new PropertiesPanel($('#propsPane'), this);
    this.redline = new Redline(this, $('#redlineBar'));
    this.tags = new Tags(this, $('#tagLayer'));

    $$('#leftDock .dock-tabs [data-tab]').forEach((b) => { b.onclick = () => this.showLeft(b.dataset.tab, true); });
    this.applyDocks();
    this.initResizers();

    const h = this.host;
    const upd = debounce(() => { this.ribbon.update(); this.updateStatus(); }, 80);
    h.on('selection', upd);
    h.on('extension', upd);
    h.on('camera', debounce(() => this.ribbon.update(), 250));
    h.on('models', () => { this.updateStatus(); this.tags.render(); this.updateEmptyState(); });
    h.on('modelLoaded', () => {
      this.host.applyDisplay(prefs);
      this.tags.render();
      this.applyPendingViewpoint();
    });
    h.on('geometry', () => this.host.applyDisplay(prefs));
    h.on('progress', (e) => this.updateStatus(e));
    h.viewer.addEventListener(window.Autodesk.Viewing.TOOL_CHANGE_EVENT, upd);
    h.viewer.addEventListener(window.Autodesk.Viewing.NAVIGATION_MODE_CHANGED_EVENT || 'navigationModeChanged', upd);
    on('prefs', () => this.ribbon.update());
    on('models', () => this.projectPanel.render());

    document.addEventListener('keydown', (e) => this.onKey(e));
    $('#quickFind').addEventListener('keydown', (e) => { if (e.key === 'Enter') this.quickFind(e.target.value); });
    this.host.applyDisplay(prefs);
  }

  async open(projectId, { viewpointId } = {}) {
    await this.ensureViewer();
    if (this.project?.id !== projectId) this.close();
    const project = await api.getProject(projectId);
    state.project = project;
    state.activeViewpointId = null;
    this.pendingViewpointId = viewpointId || null;
    $('#projectName').textContent = project.name;
    document.title = `${project.name} - NavisEagles`;
    this.renderAll();
    this.models.sync();
    this.updateEmptyState();
    this.startPolling();
    if (!project.models.length) this.showLeft('project', true);
    setTimeout(() => this.host.viewer.resize(), 50);
  }

  close() {
    this.stopPolling();
    this.exitModes();
    this.models.stop();
    this.host.removeAll();
    state.project = null;
    state.activeViewpointId = null;
  }

  renderAll() {
    this.projectPanel.render();
    this.tree.render();
    this.sets.render();
    this.viewpoints.render();
    this.tags.render();
    this.ribbon.update();
    this.updateStatus();
  }

  updateEmptyState() {
    const p = this.project;
    const box = $('#emptyState');
    if (!p) return;
    const nothing = !p.models.length;
    box.classList.toggle('hidden', !nothing);
    if (nothing) {
      box.innerHTML = `<div>${ic('box', 'xl')}<h2>Start by appending models</h2>
        <p>Add the NWD / NWC files you want to review. Several files are federated into one model,<br>just like Append in Navisworks.</p>
        <button class="btn primary" data-cmd="append">${ic('file-plus-2')}Append files</button></div>`;
      box.querySelector('[data-cmd]').onclick = () => this.run('append');
    }
  }

  applyPendingViewpoint() {
    if (!this.pendingViewpointId) return;
    const busy = [...this.host.entries.values()].some((e) => e.status === 'loading');
    if (busy) return;
    const vp = this.project?.viewpoints.find((v) => v.id === this.pendingViewpointId);
    this.pendingViewpointId = null;
    if (vp) setTimeout(() => this.restoreViewpoint(vp, { openComments: true }), 400);
  }

  // ------------------------------------------------------------------ team sync
  startPolling() {
    this.stopPolling();
    const tick = async () => {
      const p = this.project;
      if (!p) return;
      try {
        const { rev } = await api.projectRev(p.id);
        if (rev !== p.rev && this.project?.id === p.id) await this.reloadProjectData();
      } catch { /* offline - try again later */ }
      this.pollTimer = setTimeout(tick, document.hidden ? 30000 : 8000);
    };
    this.pollTimer = setTimeout(tick, 8000);
  }

  stopPolling() { clearTimeout(this.pollTimer); }

  async reloadProjectData() {
    const fresh = await api.getProject(this.project.id);
    if (fresh.id !== this.project?.id) return;
    state.project = fresh;
    $('#projectName').textContent = fresh.name;
    this.models.sync();
    this.sets.render();
    this.viewpoints.render();
    this.tags.render();
    this.projectPanel.render();
  }

  /** After a local change to review data: bump our rev so polling doesn't refetch needlessly. */
  async afterReviewChange() {
    try { this.project.rev = (await api.projectRev(this.project.id)).rev; } catch { /* ignore */ }
    this.tags.render();
  }

  // ------------------------------------------------------------------ docks & status
  showLeft(tab, open = true) {
    setPref('leftTab', tab);
    setPref('leftOpen', open);
    this.applyDocks();
  }

  applyDocks() {
    const left = $('#leftDock');
    left.classList.toggle('closed', !prefs.leftOpen);
    $('#rightDock').classList.toggle('closed', !prefs.rightOpen);
    $$('#leftDock .dock-tabs [data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === prefs.leftTab));
    $$('#leftDock .dock-pane').forEach((p) => p.classList.toggle('on', p.dataset.pane === prefs.leftTab));
    const panel = { tree: this.tree, sets: this.sets }[prefs.leftTab];
    panel?.onShow?.();
    setTimeout(() => this.host.viewer?.resize(), 30);
    this.ribbon?.update();
  }

  initResizers() {
    $$('.dock-resizer').forEach((r) => {
      const dock = r.parentElement;
      const key = `ne.width.${dock.id}`;
      const saved = Number(localStorage.getItem(key));
      if (saved) dock.style.width = `${saved}px`;
      r.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        r.setPointerCapture(e.pointerId);
        const startX = e.clientX;
        const startW = dock.offsetWidth;
        const left = dock.id === 'leftDock';
        const move = (ev) => {
          const w = Math.max(200, Math.min(700, startW + (left ? ev.clientX - startX : startX - ev.clientX)));
          dock.style.width = `${w}px`;
        };
        const up = () => {
          r.removeEventListener('pointermove', move);
          localStorage.setItem(key, String(dock.offsetWidth));
          this.host.viewer.resize();
        };
        r.addEventListener('pointermove', move);
        r.addEventListener('pointerup', up, { once: true });
      });
    });
  }

  updateStatus(progress) {
    const loaded = this.host.loaded();
    const loading = [...this.host.entries.values()].filter((e) => e.status === 'loading').length;
    const converting = (this.project?.models || []).filter((m) => ['pending', 'inprogress'].includes(this.models.status.get(m.urn)?.status)).length;
    const sel = this.host.viewer ? this.host.selectionCount() : 0;
    const parts = [`${ic('layers', 'xs')} ${loaded.length} model${loaded.length === 1 ? '' : 's'} loaded`];
    if (loading) parts.push(`${ic('loader-circle', 'xs spin')} loading ${loading}`);
    if (converting) parts.push(`${ic('loader-circle', 'xs spin')} converting ${converting}`);
    if (progress?.percent != null && progress.percent < 100 && progress.percent > 0) parts.push(`streaming ${Math.round(progress.percent)}%`);
    const mem = performance.memory ? ` · ${Math.round(performance.memory.usedJSHeapSize / 1048576)} MB` : '';
    $('#statusbar').innerHTML = `
      <span>${parts.join(' &nbsp;·&nbsp; ')}</span>
      <span class="grow"></span>
      <span>${sel ? `${sel} selected` : 'Nothing selected'}</span>
      <span class="sep"></span>
      <span>${state.mode === 'tag' ? 'Click on the model to place a tag · Esc to cancel' : state.mode === 'redline' ? 'Redline mode · navigation is locked' : 'Units: metres'}${mem}</span>
      <span class="sep"></span>
      <span>${ic('user', 'xs')} ${esc(prefs.user || 'Set your name')}</span>`;
  }

  // ------------------------------------------------------------------ helpers
  async userName() {
    if (prefs.user) return prefs.user;
    const name = await promptText('Your name', { label: 'Shown next to your comments and viewpoints', placeholder: 'e.g. Jane Tan (MEP)' });
    if (name) { setPref('user', name); this.updateStatus(); }
    return name;
  }

  contextMenu(anchor, items) {
    $('.ctx-menu')?.remove();
    const menu = el(`<div class="ctx-menu">${items.map((it, i) => `<button data-i="${i}" class="${it.danger ? 'danger' : ''}">${ic(it.icon || 'dot')}<span>${esc(it.label)}</span></button>`).join('')}</div>`);
    document.body.appendChild(menu);
    const r = anchor.getBoundingClientRect();
    const mw = menu.offsetWidth; const mh = menu.offsetHeight;
    menu.style.left = `${Math.min(window.innerWidth - mw - 8, Math.max(8, r.right - mw))}px`;
    menu.style.top = `${r.bottom + mh + 8 > window.innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4}px`;
    const close = () => { menu.remove(); document.removeEventListener('mousedown', outside, true); };
    const outside = (e) => { if (!menu.contains(e.target)) close(); };
    setTimeout(() => document.addEventListener('mousedown', outside, true), 0);
    menu.addEventListener('click', (e) => {
      const b = e.target.closest('[data-i]');
      if (!b) return;
      close();
      Promise.resolve(items[Number(b.dataset.i)].run()).catch((err) => toast(err.message, 'error'));
    });
  }

  navTool() {
    try { return this.host.viewer.getActiveNavigationTool(); } catch { return null; }
  }

  isExtActive(name) {
    const e = this.host.viewer?.getExtension(name);
    return !!(e?.isActive && e.isActive());
  }

  isOrtho() {
    try { return !this.host.viewer.navigation.getCamera().isPerspective; } catch { return false; }
  }

  measureMode() {
    const m = this.host.viewer?.getExtension('Autodesk.Measure');
    return m?.isActive?.() ? m.mode : null;
  }

  viewCubeVisible() { return this.viewCubeShown !== false; }

  viewerToolbarVisible() {
    const tb = this.host.viewer?.toolbar?.container;
    return tb ? tb.style.display !== 'none' : false;
  }

  requireModels() {
    if (!this.host.loaded().length) { toast('Load a model first', 'warn'); return false; }
    return true;
  }

  requireSelection() {
    if (!this.host.selectionCount()) { toast('Select one or more objects first', 'warn'); return false; }
    return true;
  }

  exitModes() {
    if (state.mode === 'redline') this.redline?.cancel();
    if (state.mode === 'tag') this.tags?.deactivate();
    state.mode = null;
    $('#modeBanner')?.classList.add('hidden');
    this.ribbon?.update();
  }

  setModeBanner(text) {
    const b = $('#modeBanner');
    if (!text) { b.classList.add('hidden'); return; }
    b.innerHTML = `${text} <button class="btn sm" data-act="cancel-mode">Cancel (Esc)</button>`;
    b.classList.remove('hidden');
    b.querySelector('[data-act]').onclick = () => this.exitModes();
  }

  onKey(e) {
    if (!this.project || $('#workspace').classList.contains('hidden')) return;
    if (e.target.closest('input, textarea, select, [contenteditable]') || $('.modal-backdrop')) return;
    if (state.mode === 'redline') {
      if (e.key === 'Escape') this.endRedline(false);
      return;
    }
    const k = e.key.toLowerCase();
    const map = {
      escape: () => (state.mode ? this.exitModes() : this.host.clearSelection()),
      h: () => this.run(e.shiftKey ? 'unhideAll' : 'hide'),
      i: () => this.run('isolate'),
      f: () => this.run('focusSelection'),
      v: () => this.run('saveViewpoint'),
      t: () => this.run('addTag'),
      r: () => this.run('redline'),
      m: () => this.run('measureDistance'),
      home: () => this.run('homeView'),
    };
    if (e.ctrlKey && k === 'f') { e.preventDefault(); $('#quickFind').focus(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (map[k]) { e.preventDefault(); map[k](); }
  }

  async run(cmd, btn) {
    const fn = this.commands[cmd];
    if (!fn) { console.warn('Unknown command', cmd); return; }
    try {
      await fn.call(this, btn);
    } catch (err) {
      console.error(err);
      toast(err.message || String(err), 'error');
    }
    this.ribbon?.update();
    this.updateStatus();
  }

  // ------------------------------------------------------------------ models
  setModelVisible(pmId, visible) {
    const pm = this.project.models.find((m) => m.id === pmId);
    if (!pm) return;
    pm.visible = visible;
    this.host.setModelVisible(pmId, visible);
    this.projectPanel.render();
    api.updateItem(this.project.id, 'models', pmId, { visible }).then(() => this.afterReviewChange()).catch(() => {});
  }

  selectModel(pmId) {
    const e = this.host.entries.get(pmId);
    if (e?.model) this.host.setSelection([{ model: e.model, ids: [e.model.getRootId()] }]);
  }

  async removeModel(pm) {
    if (!(await confirmBox('Remove model', `Remove <b>${esc(pm.name)}</b> from this project? The file stays in your model library.`, { okLabel: 'Remove', danger: true }))) return;
    await api.deleteItem(this.project.id, 'models', pm.id);
    this.project.models = this.project.models.filter((m) => m.id !== pm.id);
    this.models.sync();
    this.renderAll();
    this.updateEmptyState();
    this.afterReviewChange();
  }

  async uploadNewVersion(pm) {
    const [file] = await pickFiles({ accept: '.nwd,.nwc,.rvt,.ifc,.dwg' });
    if (!file) return;
    if (file.name.toLowerCase() !== String(pm.fileName || '').toLowerCase()
      && !(await confirmBox('Different file name', `The new file is called <b>${esc(file.name)}</b>, the current one <b>${esc(pm.fileName || pm.name)}</b>. Upload it as a new version anyway?`))) return;
    const pt = progressToast(`Uploading ${file.name}…`);
    try {
      const res = await uploadOnly(this.project.id, file, (f) => pt.update(null, f));
      await api.updateItem(this.project.id, 'models', pm.id, { urn: res.urn, fileName: file.name, objectKey: res.objectKey });
      pt.done(`${file.name} uploaded - converting…`);
      this.host.removeModel(pm.id);
      pm.urn = res.urn;
      pm.fileName = file.name;
      this.models.markConverting(res.urn);
      this.models.sync();
    } catch (err) {
      pt.fail(err.message);
    }
  }

  async transformDialog(pm) {
    const t = { tx: 0, ty: 0, tz: 0, rz: 0, scale: 1, ...(pm.transform || {}) };
    const field = (k, label, step = 'any') => `<label class="field"><span>${label}</span><input class="input" type="number" step="${step}" data-k="${k}" value="${t[k]}"></label>`;
    const res = await modal({
      title: `Units & Transform - ${pm.name}`,
      body: `<p class="muted sm">Moves this model relative to the others (like Navisworks "Units and Transform"). Models are federated in metres; units of each file are converted automatically.</p>
        <div class="grid3">${field('tx', 'Origin X (m)')}${field('ty', 'Origin Y (m)')}${field('tz', 'Origin Z (m)')}</div>
        <div class="grid3">${field('rz', 'Rotation about Z (°)')}${field('scale', 'Scale')}</div>`,
      buttons: [
        { label: 'Reset', value: 'reset' },
        { label: 'Cancel', value: null },
        { label: 'Apply', primary: true, value: (r) => Object.fromEntries($$('[data-k]', r).map((i) => [i.dataset.k, Number(i.value) || 0])) },
      ],
    });
    if (!res) return;
    const transform = res === 'reset' ? { tx: 0, ty: 0, tz: 0, rz: 0, scale: 1 } : { ...res, scale: res.scale || 1 };
    pm.transform = transform;
    if (!this.host.applyTransform(pm.id, transform)) toast('The model will be moved once it has loaded', 'info');
    await api.updateItem(this.project.id, 'models', pm.id, { transform });
    this.projectPanel.render();
    this.afterReviewChange();
  }

  showFileView(entry, v) {
    try {
      this.host.viewer.setView(v.node, { skipTransition: false });
    } catch (err) {
      toast(`Could not open this viewpoint (${err.message})`, 'error');
    }
  }

  // ------------------------------------------------------------------ search & sets
  async findItems(criteria, matchAny, inSelection = false) {
    const valid = criteria.filter((c) => (c.category || c.property));
    if (!valid.length) throw new Error('Add at least one condition with a category or property');
    const needAll = valid.some((c) => c.op === 'undefined');
    const filter = needAll ? null : propFilterFor(valid);
    const sel = inSelection ? this.host.getSelection() : null;
    const out = [];
    for (const e of this.host.visibleLoaded()) {
      let ids;
      if (sel) {
        const s = sel.find((x) => x.model === e.model);
        if (!s) continue;
        const tree = e.model.getInstanceTree();
        const set = new Set();
        s.ids.forEach((id) => tree.enumNodeChildren(id, (c) => set.add(c), true));
        ids = [...set];
      } else {
        ids = this.host.allIds(e.model);
      }
      const hits = [];
      for (let i = 0; i < ids.length; i += 40000) {
        const res = await this.host.bulkProperties(e.model, ids.slice(i, i + 40000), filter);
        for (const it of res) if (matchAll(it, valid, matchAny)) hits.push(it.dbId);
      }
      if (hits.length) out.push({ model: e.model, entry: e, ids: hits });
    }
    return out;
  }

  async findAndSelect(criteria, matchAny, inSelection) {
    if (!this.requireModels()) return 0;
    const res = await this.findItems(criteria, matchAny, inSelection);
    if (res.length) this.host.setSelection(res); else this.host.clearSelection();
    return res.reduce((n, r) => n + r.ids.length, 0);
  }

  async findSimilar({ category, property, value }) {
    const n = await this.findAndSelect([{ category, property, op: 'equals', value }], false, false);
    toast(`${n} object(s) with ${property} = ${value || '(empty)'}`);
  }

  async quickFind(text) {
    text = String(text || '').trim();
    if (!text || !this.requireModels()) return;
    const out = [];
    for (const e of this.host.visibleLoaded()) {
      const ids = await new Promise((resolve) => e.model.search(text, resolve, () => resolve([])));
      if (ids.length) out.push({ model: e.model, ids });
    }
    const n = out.reduce((a, r) => a + r.ids.length, 0);
    if (!n) return toast(`Nothing found for "${text}"`, 'warn');
    this.host.setSelection(out);
    this.host.focusSelection();
    toast(`${n} object(s) found`);
  }

  async saveSearchSet(criteria, matchAny) {
    const valid = criteria.filter((c) => c.category || c.property);
    if (!valid.length) return toast('Add at least one condition first', 'warn');
    const name = await promptText('Save Search Set', { label: 'Name', value: valid.map((c) => `${c.property} ${c.op} ${c.value}`).join(', ').slice(0, 60) });
    if (!name) return;
    const set = await api.addItem(this.project.id, 'sets', { name, type: 'search', criteria: valid, matchAny });
    this.project.sets.push(set);
    this.sets.render();
    this.showLeft('sets');
    this.afterReviewChange();
  }

  async resolveSet(set) {
    if (set.type === 'search') return this.findItems(set.criteria || [], set.matchAny);
    const out = [];
    for (const e of this.host.loaded()) {
      const ids = set.items?.[e.pm.urn];
      if (ids?.length) out.push({ model: e.model, entry: e, ids });
    }
    return out;
  }

  async applySet(set, action) {
    if (!this.requireModels()) return;
    const res = await this.resolveSet(set);
    if (!res.length) return toast('No objects of this set are loaded', 'warn');
    if (action === 'color') {
      const color = await this.pickColor(set.color || '#ff8800');
      if (!color) return;
      res.forEach((r) => this.host.colorize(r.model, r.ids, color));
      set.color = color;
      await api.updateItem(this.project.id, 'sets', set.id, { color });
      this.sets.render();
      return;
    }
    this.host.setSelection(res);
    if (action === 'hide') this.host.hideSelected();
    if (action === 'isolate') this.host.isolateSelected();
    if (action === 'focus' || action === 'isolate') this.host.focusSelection();
  }

  async updateSelectionSet(set) {
    if (!this.requireSelection()) return;
    const items = this.host.captureSelection();
    Object.assign(set, await api.updateItem(this.project.id, 'sets', set.id, { items }));
    this.sets.render();
    toast(`"${set.name}" updated`, 'success');
  }

  async pickColor(initial) {
    return modal({
      title: 'Choose colour',
      width: 320,
      body: `<div class="row gap"><input type="color" class="color-input" value="${esc(initial)}"><span class="muted sm">Applied as an appearance override</span></div>`,
      buttons: [{ label: 'Cancel', value: null }, { label: 'Apply', primary: true, value: (r) => r.querySelector('input').value }],
    });
  }

  // ------------------------------------------------------------------ generic item ops
  async renameItem(coll, item) {
    const name = await promptText('Rename', { label: 'Name', value: item.name });
    if (!name || name === item.name) return;
    Object.assign(item, await api.updateItem(this.project.id, coll, item.id, { name }));
    if (coll === 'models') {
      const entry = this.host.entries.get(item.id);
      if (entry) entry.pm = item;
    }
    this.renderAll();
    this.afterReviewChange();
  }

  async deleteItem(coll, item) {
    const what = { viewpoints: 'viewpoint (and its comments)', sets: 'set' }[coll] || 'item';
    if (!(await confirmBox('Delete', `Delete the ${what} <b>${esc(item.name)}</b>?`, { okLabel: 'Delete', danger: true }))) return;
    await api.deleteItem(this.project.id, coll, item.id);
    this.project[coll] = this.project[coll].filter((x) => x.id !== item.id);
    if (state.activeViewpointId === item.id) { state.activeViewpointId = null; this.redline.clearView(); }
    this.renderAll();
    this.afterReviewChange();
  }

  // ------------------------------------------------------------------ viewpoints
  async captureViewpointData() {
    return {
      camera: this.host.captureCamera(),
      cutplanes: this.host.captureCutPlanes(),
      visibility: this.host.captureVisibility(),
      selection: this.host.captureSelection(),
    };
  }

  async saveViewpoint({ name, tag = null, markupSvg = null, comment = null, status = 'new' } = {}) {
    const p = this.project;
    const author = await this.userName();
    if (!author) return null;
    const data = await this.captureViewpointData();
    const snapshot = await this.host.snapshot(1024).catch(() => null);
    const vp = await api.addItem(p.id, 'viewpoints', {
      name: name || `View ${p.viewpoints.length + 1}`,
      createdBy: author,
      ...data,
      markupSvg,
      tag,
      comments: comment ? [{ author, body: comment, status }] : [],
    });
    if (snapshot) {
      try { await api.putSnapshot(p.id, vp.id, snapshot); vp.snapshot = Date.now(); } catch (err) { console.warn(err); }
    }
    p.viewpoints.push(vp);
    state.activeViewpointId = vp.id;
    this.viewpoints.render();
    this.tags.render();
    this.afterReviewChange();
    return vp;
  }

  async updateViewpoint(vp) {
    const data = await this.captureViewpointData();
    const snapshot = await this.host.snapshot(1024, { withMarkup: false }).catch(() => null);
    Object.assign(vp, await api.updateItem(this.project.id, 'viewpoints', vp.id, { ...data, markupSvg: null }));
    if (snapshot) { await api.putSnapshot(this.project.id, vp.id, snapshot); vp.snapshot = Date.now(); }
    this.redline.clearView();
    this.viewpoints.render();
    this.afterReviewChange();
    toast('Viewpoint updated (redline removed)', 'success');
  }

  async restoreViewpoint(vp, { openComments = false } = {}) {
    if (state.mode) this.exitModes();
    state.activeViewpointId = vp.id;
    if (this.host.loaded().length) {
      this.redline.ignoreCameraUntil = performance.now() + 800;
      if (vp.visibility) this.host.restoreVisibility(vp.visibility);
      await this.host.applyCutPlanes(vp.cutplanes || []);
      if (vp.selection) this.host.restoreSelection(vp.selection);
      if (vp.camera) this.host.applyCamera(vp.camera);
      if (vp.markupSvg) await this.redline.show(vp.markupSvg); else this.redline.clearView();
    }
    if (openComments) this.showLeft('viewpoints');
    this.viewpoints.render();
    this.tags.render();
    const item = $(`#viewpointsPane .vp-item[data-id="${vp.id}"]`);
    item?.scrollIntoView({ block: 'nearest' });
  }

  copyViewpointLink(vp) {
    const url = `${location.origin}${location.pathname}#/p/${this.project.id}/v/${vp.id}`;
    navigator.clipboard?.writeText(url);
    toast('Link copied - anyone with access can open this viewpoint', 'success');
  }

  async moveToFolder(vp) {
    const folders = [...new Set(this.project.viewpoints.map((v) => v.folder).filter(Boolean))];
    const folder = await promptText('Move to folder', { label: `Folder name${folders.length ? ` (existing: ${folders.join(', ')})` : ''}`, value: vp.folder || '' });
    if (folder === null) return;
    Object.assign(vp, await api.updateItem(this.project.id, 'viewpoints', vp.id, { folder }));
    this.project.viewpoints.sort((a, b) => (a.folder || '').localeCompare(b.folder || ''));
    this.viewpoints.render();
  }

  async editComment(vp, c) {
    const body = await promptText('Edit comment', { value: c.body, multiline: true, okLabel: 'Save' });
    if (!body) return;
    Object.assign(c, await api.updateComment(this.project.id, vp.id, c.id, { body }));
    this.viewpoints.render();
    this.afterReviewChange();
  }

  async deleteComment(vp, c) {
    if (!(await confirmBox('Delete comment', 'Delete this comment?', { okLabel: 'Delete', danger: true }))) return;
    await api.deleteComment(this.project.id, vp.id, c.id);
    vp.comments = vp.comments.filter((x) => x.id !== c.id);
    this.viewpoints.render();
    this.afterReviewChange();
  }

  async commentDialog(title, { withName = false, name = '' } = {}) {
    return modal({
      title,
      body: `${withName ? `<label class="field"><span>Viewpoint name</span><input class="input" data-k="name" value="${esc(name)}"></label>` : ''}
        <label class="field"><span>Comment</span><textarea class="input" data-k="body" rows="4" placeholder="Describe the issue…"></textarea></label>
        <label class="field"><span>Status</span><select class="input" data-k="status">${Object.entries(STATUS_LABEL).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>`,
      buttons: [{ label: 'Cancel', value: null }, { label: 'Save', primary: true, value: (r) => Object.fromEntries($$('[data-k]', r).map((i) => [i.dataset.k, i.value.trim()])) }],
      validate: (v) => !withName || v.name,
    });
  }

  // ------------------------------------------------------------------ redline & tags
  async editRedline(vp) {
    await this.restoreViewpoint(vp);
    await this.startRedline(vp);
  }

  async startRedline(vp = null) {
    if (!this.requireModels()) return;
    this.exitModes();
    state.mode = 'redline';
    await this.redline.start(vp);
    this.ribbon.update();
    this.updateStatus();
  }

  async endRedline(save) {
    if (state.mode !== 'redline') return;
    const target = this.redline.target;
    if (!save) { this.redline.cancel(); state.mode = null; this.ribbon.update(); this.updateStatus(); return; }
    const svg = this.redline.finish();
    state.mode = null;
    this.ribbon.update();
    this.updateStatus();
    if (!svg) { toast('Nothing was drawn', 'warn'); return; }
    if (target) {
      const snapshot = await this.host.snapshot(1024).catch(() => null);
      Object.assign(target, await api.updateItem(this.project.id, 'viewpoints', target.id, { markupSvg: svg }));
      if (snapshot) { await api.putSnapshot(this.project.id, target.id, snapshot); target.snapshot = Date.now(); }
      this.viewpoints.render();
      this.afterReviewChange();
      toast('Redline saved', 'success');
      return;
    }
    const res = await this.commentDialog('Save redline as viewpoint', { withName: true, name: `Redline ${this.project.viewpoints.filter((v) => v.markupSvg).length + 1}` });
    if (!res) { this.redline.clearView(); return; }
    await this.saveViewpoint({ name: res.name, markupSvg: svg, comment: res.body || null, status: res.status });
    this.showLeft('viewpoints');
    toast('Redline saved', 'success');
  }

  startTagMode() {
    if (!this.requireModels()) return;
    if (state.mode === 'tag') return this.exitModes();
    this.exitModes();
    state.mode = 'tag';
    this.setModeBanner(`${ic('map-pin')} Click on an object to place a tag`);
    this.tags.activate(async (event) => {
      const hit = this.host.hitTest(event.canvasX, event.canvasY);
      if (!hit) { toast('Click on an object (not empty space)', 'warn'); return; }
      this.exitModes();
      let objectName = '';
      try { objectName = (await this.host.getProperties(hit.model, hit.dbId)).name || ''; } catch { /* ignore */ }
      if (hit.model && hit.dbId) this.host.setSelection([{ model: hit.model, ids: [hit.dbId] }]);
      const res = await this.commentDialog(`New tag${objectName ? ` on ${objectName}` : ''}`, { withName: true, name: objectName || 'Tag' });
      if (!res) return;
      const vp = await this.saveViewpoint({
        name: res.name,
        comment: res.body || null,
        status: res.status,
        tag: { point: hit.point, urn: hit.entry?.pm.urn, dbId: hit.dbId, objectName },
      });
      if (vp) { this.showLeft('viewpoints'); toast(`Tag ${vp.tag.number} added`, 'success'); }
    });
    this.ribbon.update();
    this.updateStatus();
  }

  // ------------------------------------------------------------------ appearance profiler
  async appearanceProfiler() {
    if (!this.requireModels()) return;
    const props = this.lastProperties?.properties?.filter((p) => !p.hidden && !String(p.displayCategory).startsWith('__')) || [];
    const cats = [...new Set(props.map((p) => p.displayCategory))];
    const names = [...new Set(props.map((p) => p.displayName))];
    let groups = [];
    const body = el(`<div>
      <p class="muted sm">Colour objects by the value of a property (e.g. Item &gt; Layer, Element &gt; Category, System Type). Tip: select an object first to get property suggestions.</p>
      <div class="grid2">
        <label class="field"><span>Category</span><input class="input" data-k="category" list="apCats" value="${esc(cats.includes('Element') ? 'Element' : cats[0] || 'Item')}"></label>
        <label class="field"><span>Property</span><input class="input" data-k="property" list="apNames" value="${esc(names.includes('Category') ? 'Category' : 'Layer')}"></label>
      </div>
      <datalist id="apCats">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
      <datalist id="apNames">${names.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
      <button class="btn sm" data-act="analyze">${ic('scan-search')}Analyse values</button>
      <div class="legend"></div>
    </div>`);
    const legend = body.querySelector('.legend');
    body.querySelector('[data-act=analyze]').onclick = async () => {
      const category = body.querySelector('[data-k=category]').value.trim();
      const property = body.querySelector('[data-k=property]').value.trim();
      legend.innerHTML = '<div class="muted">Analysing…</div>';
      const map = new Map();
      for (const e of this.host.visibleLoaded()) {
        const ids = this.host.allIds(e.model);
        const order = new Map(ids.map((id, i) => [id, i]));
        const res = await this.host.bulkProperties(e.model, ids, [property]);
        res.sort((a, b) => order.get(a.dbId) - order.get(b.dbId));
        for (const it of res) {
          const p = it.properties.find((x) => (!category || x.displayCategory === category) && (x.displayName === property || x.attributeName === property));
          if (!p || p.displayValue === '' || p.displayValue == null) continue;
          const key = String(p.displayValue);
          if (!map.has(key)) map.set(key, []);
          map.get(key).push({ model: e.model, id: it.dbId });
        }
      }
      groups = [...map.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 60)
        .map(([value, items], i) => ({ value, items, color: paletteColor(i), on: true }));
      legend.innerHTML = groups.length ? groups.map((g, i) => `
        <label class="legend-row"><input type="checkbox" data-on="${i}" checked><input type="color" data-c="${i}" value="${g.color}"><span class="grow">${esc(g.value)}</span><span class="muted sm">${g.items.length}</span></label>`).join('')
        : '<div class="muted">No objects have this property. Check the category / property names in the Properties panel.</div>';
      legend.querySelectorAll('[data-c]').forEach((inp) => { inp.oninput = () => { groups[Number(inp.dataset.c)].color = inp.value; }; });
      legend.querySelectorAll('[data-on]').forEach((inp) => { inp.onchange = () => { groups[Number(inp.dataset.on)].on = inp.checked; }; });
    };
    const res = await modal({
      title: 'Appearance Profiler',
      width: 560,
      body,
      buttons: [{ label: 'Reset all', value: 'reset' }, { label: 'Close', value: null }, { label: 'Apply', primary: true, value: 'apply' }],
      validate: () => {
        if (!groups.length) { toast('Click "Analyse values" first', 'warn'); return false; }
        return true;
      },
    });
    if (res === 'reset') this.host.resetAppearance();
    if (res === 'apply') {
      this.host.resetAppearance();
      for (const g of groups) {
        if (!g.on) continue;
        const byModel = new Map();
        g.items.forEach(({ model, id }) => { if (!byModel.has(model)) byModel.set(model, []); byModel.get(model).push(id); });
        byModel.forEach((ids, model) => this.host.colorize(model, ids, g.color));
      }
      toast(`Applied ${groups.filter((g) => g.on).length} colours`, 'success');
    }
  }

  // ------------------------------------------------------------------ exports
  fileBase() { return safeName(this.project?.name || 'NavisEagles'); }

  async collectSnapshots(vps) {
    const map = new Map();
    await Promise.all(vps.map(async (vp) => {
      const bytes = await api.snapshotBytes(this.project.id, vp);
      if (bytes) map.set(vp.id, bytes);
    }));
    return map;
  }

  async exportImage(print = false) {
    if (!this.requireModels()) return;
    const canvas = this.host.viewer.canvas;
    const res = print ? { width: Math.max(1600, canvas.clientWidth * 2) } : await modal({
      title: 'Export image',
      width: 380,
      body: `<label class="field"><span>Width (px)</span><select class="input" data-k="width">
          ${[[canvas.clientWidth, `Screen (${canvas.clientWidth}px)`], [1920, 'Full HD (1920px)'], [2560, '2560px'], [3840, '4K (3840px)'], [5000, '5000px']].map(([v, l]) => `<option value="${v}" ${v === 1920 ? 'selected' : ''}>${l}</option>`).join('')}
        </select></label>
        <label class="check"><input type="checkbox" data-k="markup" checked> Include redline currently shown</label>`,
      buttons: [{ label: 'Cancel', value: null }, { label: 'Export PNG', primary: true, value: (r) => ({ width: Number(r.querySelector('[data-k=width]').value), markup: r.querySelector('[data-k=markup]').checked }) }],
    });
    if (!res) return;
    const pt = progressToast('Rendering image…');
    const blob = await this.host.snapshot(res.width, { withMarkup: res.markup !== false });
    pt.done('Image ready');
    if (!print) return download(blob, `${this.fileBase()} ${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.png`);
    const url = await blobToDataUrl(blob);
    const w = window.open('', '_blank');
    if (!w) return toast('Allow pop-ups to print', 'warn');
    w.document.write(`<!doctype html><title>${esc(this.project.name)}</title><style>body{margin:0;font:12px sans-serif}img{width:100%}p{margin:6px 10px;color:#555}@page{size:landscape;margin:10mm}</style>
      <img src="${url}"><p>${esc(this.project.name)} · ${esc(fmtDate(new Date().toISOString()))} · ${esc(prefs.user || '')}</p>`);
    w.document.close();
    w.onload = () => { w.focus(); w.print(); };
  }

  async exportReport() {
    const vps = this.project.viewpoints;
    if (!vps.length) return toast('There are no viewpoints to report', 'warn');
    const pt = progressToast('Building report…');
    const bytes = await this.collectSnapshots(vps);
    const images = new Map();
    for (const [id, b] of bytes) images.set(id, await blobToDataUrl(new Blob([b], { type: 'image/png' })));
    const html = reportHtml({ project: this.project, viewpoints: vps, images, author: prefs.user });
    download(html, `${this.fileBase()} - Viewpoints report.html`, 'text/html');
    pt.done('Report downloaded - open it and use Print > Save as PDF for a PDF');
  }

  async exportBcf() {
    const vps = this.project.viewpoints;
    if (!vps.length) return toast('There are no viewpoints to export', 'warn');
    const pt = progressToast('Building BCF…');
    const snapshots = await this.collectSnapshots(vps);
    const components = new Map();
    for (const vp of vps) {
      const selected = [];
      for (const e of this.host.loaded()) {
        const ids = vp.selection?.[e.pm.urn];
        if (ids?.length) selected.push(...await this.host.externalIds(e.model, ids.slice(0, 2000)).catch(() => []));
      }
      if (selected.length) components.set(vp.id, { selected });
    }
    const blob = buildBcf({ projectName: this.project.name, viewpoints: vps, snapshots, components });
    download(blob, `${this.fileBase()}.bcfzip`, 'application/zip');
    pt.done(`${vps.length} BCF topics exported`);
  }

  async importReviewItems(items, sourceLabel) {
    const author = await this.userName();
    if (!author) return;
    const pt = progressToast(`Importing ${items.length} viewpoints…`);
    let i = 0;
    for (const it of items) {
      const vp = await api.addItem(this.project.id, 'viewpoints', {
        name: it.name, folder: it.folder || sourceLabel, camera: it.camera, cutplanes: it.cutplanes || [],
        comments: it.comments || [], createdBy: it.createdBy || author, source: it.source,
      });
      if (it.snapshot) {
        try { await api.putSnapshot(this.project.id, vp.id, new Blob([it.snapshot], { type: 'image/png' })); vp.snapshot = Date.now(); } catch { /* not a png */ }
      }
      this.project.viewpoints.push(vp);
      pt.update(null, ++i / items.length);
    }
    pt.done(`${items.length} viewpoints imported into folder "${sourceLabel}"`);
    this.showLeft('viewpoints');
    this.viewpoints.render();
    this.afterReviewChange();
  }

  // ------------------------------------------------------------------ commands
  commands = {
    goHome() { location.hash = '#/'; },
    append() { return appendDialog(this); },
    async refresh() { await this.reloadProjectData(); this.models.reloadAll(); toast('Reloading models…'); },
    share() {
      navigator.clipboard?.writeText(`${location.origin}${location.pathname}#/p/${this.project.id}`);
      toast('Project link copied. Team members on this server can open it and comment.', 'success');
    },
    selectNone() { this.host.clearSelection(); },
    findItems() { this.showLeft('sets'); setTimeout(() => $('#setsPane .crit input')?.focus(), 50); },
    async saveSelection() {
      if (!this.requireSelection()) return;
      const name = await promptText('Save Selection Set', { label: 'Name', value: `Selection ${this.project.sets.filter((s) => s.type === 'selection').length + 1}` });
      if (!name) return;
      const set = await api.addItem(this.project.id, 'sets', { name, type: 'selection', items: this.host.captureSelection() });
      this.project.sets.push(set);
      this.sets.render();
      this.showLeft('sets');
      this.afterReviewChange();
    },
    hide() { if (this.requireSelection()) this.host.hideSelected(); },
    isolate() { if (this.requireSelection()) this.host.isolateSelected(); },
    unhideAll() { this.host.unhideAll(); this.projectPanel.render(); },
    toggleGhost() { setPref('ghosting', !prefs.ghosting); this.host.applyDisplay(prefs); },
    showTree() { this.showLeft('tree', !(prefs.leftOpen && prefs.leftTab === 'tree')); },
    showSets() { this.showLeft('sets', !(prefs.leftOpen && prefs.leftTab === 'sets')); },
    showViewpoints() { this.showLeft('viewpoints', !(prefs.leftOpen && prefs.leftTab === 'viewpoints')); },
    showComments() { this.showLeft('viewpoints', !(prefs.leftOpen && prefs.leftTab === 'viewpoints')); },
    showProject() { this.showLeft('project', !(prefs.leftOpen && prefs.leftTab === 'project')); },
    showProperties() { setPref('rightOpen', !prefs.rightOpen); this.applyDocks(); },
    toggleLeft() { setPref('leftOpen', !prefs.leftOpen); this.applyDocks(); },
    toggleRight() { setPref('rightOpen', !prefs.rightOpen); this.applyDocks(); },

    async saveViewpoint() {
      if (!this.requireModels()) return;
      const name = await promptText('Save Viewpoint', { label: 'Name', value: `View ${this.project.viewpoints.length + 1}` });
      if (!name) return;
      await this.saveViewpoint({ name });
      this.showLeft('viewpoints');
      toast('Viewpoint saved', 'success');
    },
    homeView() { this.host.home(); },
    zoomAll() { this.host.fitAll(); },
    focusSelection() { this.host.focusSelection(); },
    navOrbit() { this.setNavTool('orbit'); },
    navFreeOrbit() { this.setNavTool('freeorbit'); },
    navPan() { this.setNavTool('pan'); },
    navZoom() { this.setNavTool('dolly'); },
    async navWalk() {
      if (!this.requireModels()) return;
      const walk = await this.host.ext('Autodesk.BimWalk');
      if (walk.isActive()) walk.deactivate(); else walk.activate();
    },
    togglePerspective() {
      const nav = this.host.viewer.navigation;
      if (this.isOrtho()) nav.toPerspective(); else nav.toOrthographic();
      this.host.viewer.impl.invalidate(true);
    },
    async fieldOfView() {
      const cur = Math.round(this.host.viewer.navigation.getVerticalFov());
      const v = await promptText('Field of view', { label: 'Vertical field of view in degrees (10 - 120)', value: String(cur) });
      const n = Number(v);
      if (n >= 5 && n <= 150) { this.host.viewer.navigation.toPerspective(); this.host.viewer.navigation.setVerticalFov(n, true); }
    },
    toggleEdges() { setPref('edges', !prefs.edges); this.host.applyDisplay(prefs); },
    toggleShadows() { setPref('ambientShadows', !prefs.ambientShadows); this.host.applyDisplay(prefs); },
    toggleSmooth() { setPref('smoothNavigation', !prefs.smoothNavigation); this.host.applyDisplay(prefs); },
    async lighting() {
      const presets = window.Autodesk.Viewing.Private?.LightPresets || [];
      const cur = prefs.lightPreset ?? '';
      const v = await modal({
        title: 'Lighting',
        width: 360,
        body: `<label class="field"><span>Environment / lighting preset</span><select class="input" data-k="p">
          <option value="">Default for the model</option>
          ${presets.map((p, i) => `<option value="${i}" ${String(i) === String(cur) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>`,
        buttons: [{ label: 'Cancel', value: undefined }, { label: 'Apply', primary: true, value: (r) => r.querySelector('select').value }],
      });
      if (v === undefined || v === null) return;
      setPref('lightPreset', v === '' ? null : Number(v));
      this.host.applyDisplay(prefs);
    },
    async background() {
      const res = await modal({
        title: 'Background',
        width: 360,
        body: `<div class="row gap"><label class="field"><span>Top</span><input type="color" class="color-input" data-k="a" value="${prefs.background}"></label>
               <label class="field"><span>Bottom</span><input type="color" class="color-input" data-k="b" value="${prefs.background2}"></label></div>
               <div class="row gap wrap">${[['#3b4252', '#9aa5b8'], ['#ffffff', '#ffffff'], ['#000000', '#000000'], ['#1f2a38', '#1f2a38'], ['#5f7f9f', '#c9d6e3']].map(([a, b]) => `<button class="swatch-btn" data-a="${a}" data-b="${b}" style="background:linear-gradient(${a},${b})"></button>`).join('')}</div>`,
        onOpen: (r) => r.querySelectorAll('.swatch-btn').forEach((s) => { s.onclick = () => { r.querySelector('[data-k=a]').value = s.dataset.a; r.querySelector('[data-k=b]').value = s.dataset.b; }; }),
        buttons: [{ label: 'Cancel', value: null }, { label: 'Apply', primary: true, value: (r) => [r.querySelector('[data-k=a]').value, r.querySelector('[data-k=b]').value] }],
      });
      if (!res) return;
      setPref('background', res[0]);
      setPref('background2', res[1]);
      this.host.applyDisplay(prefs);
    },
    async sectionX() { await this.section('x'); },
    async sectionY() { await this.section('y'); },
    async sectionZ() { await this.section('z'); },
    async sectionBox() { await this.section('box'); },
    async sectionBoxSelection() {
      if (!this.requireSelection()) return;
      const box = this.host.selectionBounds();
      if (box.isEmpty()) return toast('The selection has no geometry', 'warn');
      box.expandByScalar(Math.max(box.max.distanceTo(box.min) * 0.02, 0.05));
      this.host.viewer.setCutPlanes([]);
      const s = await this.host.ext('Autodesk.Section');
      s.setSectionBox(box);
      this.host.focusSelection();
    },
    async sectionClear() {
      this.host.viewer.getExtension('Autodesk.Section')?.deactivate();
      this.host.viewer.setCutPlanes([]);
    },
    measureDistance() { return this.measure('distance'); },
    measureAngle() { return this.measure('angle'); },
    measureArea() { return this.measure('area'); },
    measureLocation() { return this.measure('spot'); },
    measureShortest() { return this.measure('shortest-distance'); },
    measureClear() {
      const m = this.host.viewer.getExtension('Autodesk.Measure');
      m?.deleteMeasurements?.();
      m?.deactivate?.();
    },
    async measureUnits() {
      const res = await modal({
        title: 'Measurement units',
        width: 360,
        body: `<label class="field"><span>Units</span><select class="input" data-k="u">${MEASURE_UNITS.map((u) => `<option ${u === prefs.units ? 'selected' : ''}>${u}</option>`).join('')}</select></label>
          <label class="field"><span>Decimal places</span><select class="input" data-k="p">${[0, 1, 2, 3, 4].map((n) => `<option ${n === prefs.precision ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`,
        buttons: [{ label: 'Cancel', value: null }, { label: 'Apply', primary: true, value: (r) => [r.querySelector('[data-k=u]').value, Number(r.querySelector('[data-k=p]').value)] }],
      });
      if (!res) return;
      setPref('units', res[0]);
      setPref('precision', res[1]);
      const m = this.host.viewer.getExtension('Autodesk.Measure');
      m?.setUnits?.(prefs.units);
      m?.setPrecision?.(prefs.precision);
    },
    redline() { return state.mode === 'redline' ? this.endRedline(false) : this.startRedline(); },
    addTag() { return this.startTagMode(); },
    toggleTags() { setPref('showTags', !prefs.showTags); this.tags.render(); },
    async addComment() {
      if (!this.requireModels()) return;
      const vp = this.project.viewpoints.find((v) => v.id === state.activeViewpointId);
      if (vp) {
        this.showLeft('viewpoints');
        setTimeout(() => $('#newComment')?.focus(), 60);
        return;
      }
      const res = await this.commentDialog('Comment on this view', { withName: true, name: `View ${this.project.viewpoints.length + 1}` });
      if (!res?.body) return;
      await this.saveViewpoint({ name: res.name, comment: res.body, status: res.status });
      this.showLeft('viewpoints');
    },
    async overrideColor() {
      if (!this.requireSelection()) return;
      const color = await this.pickColor('#ff6a00');
      if (color) this.host.overrideSelectionColor(color);
    },
    appearanceProfiler() { return this.appearanceProfiler(); },
    resetAppearance() { this.host.resetAppearance(); },

    exportImage() { return this.exportImage(false); },
    print() { return this.exportImage(true); },
    exportReport() { return this.exportReport(); },
    exportCommentsCsv() {
      if (!this.project.viewpoints.length) return toast('There are no viewpoints', 'warn');
      download(commentsCsv(this.project.viewpoints), `${this.fileBase()} - Comments.csv`, 'text/csv');
    },
    exportBcf() { return this.exportBcf(); },
    async importBcf() {
      const [file] = await pickFiles({ accept: '.bcf,.bcfzip,.zip' });
      if (!file) return;
      const topics = await parseBcf(await file.arrayBuffer());
      await this.importReviewItems(topics, `BCF - ${file.name.replace(/\.[^.]+$/, '')}`);
    },
    exportNavisXml() {
      const vps = this.project.viewpoints.filter((v) => v.camera);
      if (!vps.length) return toast('There are no viewpoints to export', 'warn');
      const xml = buildNavisworksXml(vps, { filename: this.project.name });
      download(xml, `${this.fileBase()} - Viewpoints.xml`, 'application/xml');
      toast('In Navisworks: Saved Viewpoints window > right-click > Import Viewpoints', 'success', 6000);
    },
    async importNavisXml() {
      const [file] = await pickFiles({ accept: '.xml' });
      if (!file) return;
      const items = parseNavisworksXml(await file.text());
      if (!items.length) return toast('No viewpoints found in this file', 'warn');
      await this.importReviewItems(items, `Navisworks - ${file.name.replace(/\.[^.]+$/, '')}`);
    },
    async exportProperties() {
      if (!this.requireModels()) return;
      let sel = this.host.getSelection();
      if (!sel.length) {
        if (!(await confirmBox('Export properties', 'Nothing is selected. Export the properties of <b>every object</b> in all visible models? This can take a while for large models.'))) return;
        sel = this.host.visibleLoaded().map((e) => ({ model: e.model, entry: e, ids: this.host.allIds(e.model, { leavesOnly: true }) }));
      }
      const pt = progressToast('Reading properties…');
      const items = [];
      for (const s of sel) {
        const res = await this.host.bulkProperties(s.model, s.ids, null);
        res.forEach((r) => items.push({ model: s.entry.pm.name, dbId: r.dbId, name: r.name, properties: r.properties.filter((p) => !p.hidden && !String(p.displayCategory).startsWith('__')) }));
      }
      download(propertiesCsv(items), `${this.fileBase()} - Properties.csv`, 'text/csv');
      pt.done(`${items.length} objects exported`);
    },
    exportFederation() {
      const p = this.project;
      const data = {
        format: 'naviseagles-federation',
        version: 1,
        exportedAt: new Date().toISOString(),
        name: p.name,
        models: p.models.map(({ urn, name, fileName, objectKey, visible, transform }) => ({ urn, name, fileName, objectKey, visible, transform })),
        viewpoints: p.viewpoints.map(({ id, snapshot, ...v }) => v),
        sets: p.sets.map(({ id, ...s }) => s),
      };
      download(JSON.stringify(data, null, 1), `${this.fileBase()}.nefed.json`, 'application/json');
      toast('Federation saved. Open it from the Projects page (Import federation).', 'success');
    },
    async toggleViewCube() {
      const vc = await this.host.ext('Autodesk.ViewCubeUi');
      this.viewCubeShown = !this.viewCubeVisible();
      vc.displayViewCube?.(this.viewCubeShown, false);
    },
    toggleViewerToolbar() {
      const tb = this.host.viewer.toolbar?.container;
      if (tb) tb.style.display = tb.style.display === 'none' ? '' : 'none';
    },
    fullscreen() {
      if (document.fullscreenElement) document.exitFullscreen();
      else document.documentElement.requestFullscreen?.();
    },
    settings() { return this.app.settingsDialog(); },
    help() { return this.app.helpDialog(); },
  };

  setNavTool(name) {
    if (!this.requireModels()) return;
    const walk = this.host.viewer.getExtension('Autodesk.BimWalk');
    if (walk?.isActive()) walk.deactivate();
    this.host.viewer.setActiveNavigationTool(name);
  }

  async section(mode) {
    if (!this.requireModels()) return;
    this.host.viewer.setCutPlanes([]);
    const s = await this.host.ext('Autodesk.Section');
    if (s.isActive() && s.mode === mode) { s.deactivate(); return; }
    s.activate(mode);
  }

  async measure(mode) {
    if (!this.requireModels()) return;
    const m = await this.host.ext('Autodesk.Measure');
    if (m.isActive() && m.mode === mode) { m.deactivate(); return; }
    m.activate(mode);
    m.setUnits?.(prefs.units);
    m.setPrecision?.(prefs.precision);
  }
}
