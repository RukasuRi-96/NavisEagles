// The Viewpoints screen: Navisworks saved viewpoints with their section cuts, markups and comments, and the
// newer models (once added at the top) from the same viewpoint, side by side. Viewpoints XML files (comments
// sent by colleagues or other parties, exported from Navisworks or from Review) can be loaded to read next to
// the NWD's own: they are kept for the NWD by the program (api/viewxml) and listed first.
import * as api from './api.js';
import { Viewer3D, linkViews, sameOrigin } from './viewer3d.js';
import { ViewLoader, showSceneStatus, showBusy } from './loader.js';
import { drawMarkups } from './markup.js';
import { SectionTool, planesSection } from './section.js';
import { UndoStack } from './undo.js';
import { showMenu } from './ctxmenu.js';
import { MeasureTool } from './measure.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STATUS = { new: 'New', active: 'Active', approved: 'Approved', resolved: 'Resolved' };
/** A viewpoint's id as the page keeps it: a number for the NWD's own, "x<file>:<n>" for a loaded XML file's. */
const vid = (s) => (/^\d+$/.test(String(s)) ? Number(s) : String(s));

function date(d) {
  if (!d) return '';
  const t = new Date(d);
  if (Number.isNaN(t.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
}

export class ViewsScreen {
  /** toast(text, ms); compare: the newer models (whether to show them, their state and name); doc(): the file open. */
  constructor({ toast, compare, doc, toReview, copyAllToReview }) {
    this.toast = toast;
    this.toReview = toReview;
    this.copyAllToReview = copyAllToReview;   // (views, file name): a loaded XML file's viewpoints into Review
    this.compare = compare;   // the newer models: whether to show them, and their state and name
    this.doc = doc;
    this.visible = false;
    this.tree = [];
    this.order = [];          // viewpoint ids in the order shown
    this.collapsed = new Set();
    this.current = null;      // details of the open viewpoint
    this.moved = false;
    this.viewer = null;
    this.loaded = false;
    this.cache = new Map();
    this.openToken = 0;
    this.history = new UndoStack();   // moves of the view and section changes, undone in order (Ctrl+Z)
    this.nwdTree = [];        // the NWD's own viewpoints
    this.nwdCount = 0;
    this.xmlFiles = [];       // viewpoints XML files loaded for this NWD: { no, name, added, views, error }
    this.xmlViews = new Map();   // id → { file, view, index }
    $('viewSearch').oninput = () => this.renderTree();
    $('viewLoadXml').onclick = () => $('viewLoadXmlFile').click();
    $('viewLoadXmlFile').onchange = (e) => {
      const files = [...(e.target.files || [])];
      e.target.value = '';
      if (files.length) this.loadXml(files);
    };
    $('viewTree').onclick = (e) => {
      const rm = e.target.closest('[data-xmlremove]');
      if (rm) { e.stopPropagation(); this.removeXml(Number(rm.dataset.xmlremove)); return; }
      const f = e.target.closest('[data-folder]');
      if (f) {
        const k = f.dataset.folder;
        if (this.collapsed.has(k)) this.collapsed.delete(k); else this.collapsed.add(k);
        this.renderTree();
        return;
      }
      const v = e.target.closest('[data-view]');
      if (v) this.open(vid(v.dataset.view), false);
    };
    // the NWD's own viewpoints cannot be changed in it, nor those of a loaded XML file: a copy in Review can be
    // renamed, changed, commented on and deleted
    $('viewTree').addEventListener('contextmenu', (e) => {
      const xf = e.target.closest('[data-xmlfile]');
      if (xf) {
        const file = this.xmlFiles.find((f) => f.no === Number(xf.dataset.xmlfile));
        if (!file) return;
        showMenu(e, [
          { label: 'Copy all to Review', hint: 'to reply, change or export them again', disabled: !file.views.length, run: () => this.copyAllToReview?.(file.views, file.name) },
          { label: 'Remove from the list', hint: 'load the file again to bring it back', run: () => this.removeXml(file.no) },
        ], file.name);
        return;
      }
      const li = e.target.closest('[data-view]');
      if (!li) return;
      const id = vid(li.dataset.view);
      const name = li.getAttribute('title') || 'Viewpoint';
      const x = this.xmlViews.get(id);
      showMenu(e, [
        { label: 'Go to view', run: () => this.open(id, false) },
        { label: 'Edit a copy in Review', hint: x ? 'with its comments: reply, change or mark it up there' : 'rename, change, comment, mark up or delete it there', run: async () => { await this.open(id, false); this.toReview?.(); } },
        { label: 'Copy name', run: () => navigator.clipboard.writeText(name).then(() => this.toast('Name copied'), () => this.toast('Could not copy')) },
        '-',
        x ? { label: `From ${x.file.name}, loaded ${date(x.file.added)}`, hint: 'read-only, as received', disabled: true, run: () => {} }
          : { label: 'The NWD\'s own viewpoints are read-only', hint: 'Navisworks keeps them in the file', disabled: true, run: () => {} },
      ], name);
    });
    // the viewpoint's section planes to start with; they can be moved, or a box used instead
    this.section = new SectionTool({
      host: $('viewViewer'), seg: $('viewSecSeg'), below: () => $('viewViewer').querySelector('.viewer-tools'),
      viewer: () => this.viewer, others: () => (this.afterViewer && this.sideBySide() && this.compare.ready() ? [this.afterViewer] : []),
      unit: () => this.doc()?.unitsPerMetre || 1, bounds: () => this.doc()?.bounds, toast, undo: () => this.history,
      onChange: ({ reload, live }) => {
        if (live) { this.loader?.sectionMoved(); this.afterLoader?.sectionMoved(); return; }
        if (!reload) return;
        if (this.loader?.active) this.loader.load({ quick: false });
        if (this.afterLoader?.active) this.afterLoader.load({ quick: false });
      },
    });
    this.measure = new MeasureTool({
      viewer: () => this.viewer, host: $('viewViewer'), button: $('btnViewMeasure'), toast,
      below: () => $('viewViewer').querySelector('.viewer-tools'),
      unit: () => this.doc()?.unitsPerMetre || 1, onStart: () => this.section.stopPicking(),
    });
    $('btnViewSaved').onclick = () => this.backToSaved();
    $('showMarkups').onchange = () => this.drawOverlay();
    $('viewGhost').onchange = (e) => {
      this.viewer?.setOptions({ ghost: e.target.checked });
      this.afterViewer?.setOptions({ ghost: e.target.checked });
    };
  }

  /** Files appended to the open one changed: this file's view draws them (the newer models' view does not). */
  appendedChanged() {
    if (this.loader?.active) this.loader.load({ quick: false });
  }

  /** Called when a file has been opened. */
  async reset(count) {
    this.loaded = false;
    this.listing = null;
    this.tree = [];
    this.nwdTree = [];
    this.nwdCount = 0;
    this.xmlFiles = [];
    this.xmlViews.clear();
    this.order = [];
    this.cache.clear();
    this.current = null;
    this.history.clear();
    this.measure.reset();
    this.collapsed.clear();
    $('viewSearch').value = '';
    $('viewTree').innerHTML = '';
    $('viewInfo').innerHTML = '<p class="muted pad">Choose a viewpoint.</p>';
    $('viewsEmpty').hidden = count > 0;
    this.loader?.stop();
    this.section.reset();
    this.viewer?.clear();
    this.viewer?.render();
    this.afterLoader?.stop();
    this.afterViewer?.clear();
    this.afterViewer?.render();
    $('markupLayer').replaceChildren();
    $('markupLayerAfter').replaceChildren();
  }

  /** Called when the Viewpoints screen is shown. */
  async show() {
    if (!this.viewer) {
      this.viewer = new Viewer3D($('viewCanvas'));
      this.viewer.useUndo(this.history);
      this.viewer.setOptions({ colours: true, highlight: false });
      this.loader = new ViewLoader(this.viewer, 'views', () => this.section.sceneExtra());
      this.section.attach(this.viewer);
      this.loader.onScene = (scene, full) => {
        showSceneStatus($('viewStatus'), scene.info);
        if (full && !this.pivotSet && scene.info.focus > 0) { this.viewer.setPivotDistance(scene.info.focus); this.pivotSet = true; }
      };
      this.loader.onBusy = (b) => showBusy($('viewBusy'), this.viewer, b);
      this.loader.onError = (e) => this.toast(e.message, 5000);
      this.viewer.on('moved', () => this.noteMoved());
      this.viewer.on('resize', () => {
        // keep the whole saved frame on screen while the camera has not been moved
        if (this.current && !this.moved) this.applySaved();
        this.drawOverlay();
      });
    }
    this.visible = true;
    this.layoutAfter();
    this.viewer.resize();
    this.afterViewer?.resize();
    if (!this.loaded) {
      this.loaded = true;
      this.listing = this.list();
      await this.listing;
      const r = this.pendingRestore;
      this.pendingRestore = null;
      if (r && this.order.includes(r.id)) await this.restoreNow(r);
      else if (this.order.length) await this.open(this.order[0], false);
    } else if (this.pendingRestore) {
      const r = this.pendingRestore;
      this.pendingRestore = null;
      if (this.order.includes(r.id)) await this.restoreNow(r);
    } else if (this.current) {
      // back on this screen: carry on loading (a view showing all objects let them go while away)
      if (!this.loader.active) this.loader.start();
      this.syncAfter();
    }
  }

  /** The NWD's own viewpoints and the XML files loaded for it. */
  async list() {
    const [data, xml] = await Promise.all([
      api.getJson('/api/views'),
      api.getJson('/api/viewxml').catch(() => ({ files: [] })),
    ]);
    this.nwdTree = data.items;
    this.nwdCount = data.count;
    this.xmlFiles = xml.files || [];
    const warn = $('viewsWarn');
    warn.hidden = !data.warning;
    warn.innerHTML = data.warning
      ? `<b>⚠ This file's viewpoint list may be incomplete</b>${esc(data.warning)} Check Navisworks for the missing viewpoints, and please report the file.`
      : '';
    this.nwdWarning = data.warning;
    this.buildTree();
    this.renderTree();
  }

  /** The tree shown: the loaded XML files first (each a folder of its own), then the NWD's own viewpoints. */
  buildTree() {
    this.xmlViews.clear();
    const xml = this.xmlFiles.map((file) => {
      const root = { type: 'folder', name: file.name, key: `\u0002${file.no}`, xml: file, children: [] };
      file.views.forEach((v, i) => {
        const id = `x${file.no}:${i}`;
        this.xmlViews.set(id, { file, view: v, index: i });
        let at = root;
        for (const name of (v.folder || '').split(' / ').map((f) => f.trim()).filter(Boolean)) {
          let next = at.children.find((c) => c.type === 'folder' && c.name === name);
          if (!next) { next = { type: 'folder', name, children: [] }; at.children.push(next); }
          at = next;
        }
        const notes = v.redlines.filter((r) => r.kind === 'text' && r.text?.trim()).map((r) => r.text.trim());
        const sections = v.section ? (v.section.mode === 'box' ? 1 : v.section.planes.filter((p) => p.enabled !== false).length) : 0;
        at.children.push({
          type: 'view', id, name: v.name, markups: v.redlines.length, comments: v.comments.length, sections,
          note: v.comments[v.comments.length - 1]?.body || notes[0] || '',
          search: [...v.comments.map((c) => `${c.author} ${c.body} ${STATUS[c.status] || ''}`), ...notes].join(' '),
        });
      });
      return root;
    });
    const nwd = this.nwdTree.length ? this.nwdTree : [{ type: 'none', name: this.nwdWarning ? 'The saved viewpoints in this file could not be read.' : 'None' }];
    this.tree = xml.length ? [{ type: 'head', name: 'Loaded XML files' }, ...xml, { type: 'head', name: 'Saved in the NWD' }, ...nwd] : this.nwdTree;
    const any = this.nwdCount > 0 || xml.length > 0;
    $('viewsEmpty').hidden = any;
    $('viewsEmpty').textContent = this.nwdWarning ? 'The saved viewpoints in this file could not be read.' : 'This file has no saved viewpoints. Use Load XML to read viewpoints and comments sent as XML.';
  }

  /** Read viewpoints XML files (chosen or dropped) next to the NWD's own, and keep them for this NWD. */
  async loadXml(files) {
    if (!this.loaded) await this.show();
    else await this.listing;
    let first = null;
    for (const f of files) {
      if (!/\.xml$/i.test(f.name)) { this.toast(`${f.name} is not an XML file.`, 5000); continue; }
      try {
        const text = await api.readXmlText(f);
        const data = await api.postText(`/api/viewxml?name=${encodeURIComponent(f.name)}`, text);
        const file = data.file;
        const at = this.xmlFiles.findIndex((x) => x.no === file.no);
        if (at >= 0) this.xmlFiles[at] = file; else this.xmlFiles.push(file);
        // drop what was cached of an earlier copy of this file
        for (const k of [...this.cache.keys()]) if (String(k).startsWith(`x${file.no}:`)) this.cache.delete(k);
        this.collapsed.delete(`\u0002${file.no}`);
        const comments = file.views.reduce((n, v) => n + v.comments.length, 0);
        this.toast(`${data.replaced ? 'Loaded the new copy of' : 'Loaded'} ${file.name}: ${file.views.length} viewpoint${file.views.length === 1 ? '' : 's'}, ${comments} comment${comments === 1 ? '' : 's'}`, 5000);
        first ??= file;
      } catch (e) {
        this.toast(`${f.name}: ${e.message}`, 7000);
      }
    }
    if (!first) return;
    this.buildTree();
    $('viewSearch').value = '';
    this.renderTree();
    if (this.current && this.xmlViews.has(this.current.id)) this.current = null;
    await this.open(`x${first.no}:0`);
  }

  /** Take a loaded XML file out of the list (it is no longer kept for this NWD). */
  async removeXml(no) {
    const file = this.xmlFiles.find((f) => f.no === no);
    if (!file) return;
    try {
      await api.postJson(`/api/viewxml/${no}/remove`, {});
    } catch (e) { this.toast(e.message, 5000); return; }
    this.xmlFiles = this.xmlFiles.filter((f) => f.no !== no);
    for (const k of [...this.cache.keys()]) if (String(k).startsWith(`x${no}:`)) this.cache.delete(k);
    const wasShown = this.current && String(this.current.id).startsWith(`x${no}:`);
    this.buildTree();
    this.renderTree();
    this.toast(`Removed ${file.name} from the list. Load it again to bring it back.`, 5000);
    if (wasShown) {
      this.current = null;
      if (this.order.length) await this.open(this.order[0], false);
      else {
        this.loader?.stop();
        this.viewer?.clear();
        this.viewer?.render();
        $('markupLayer').replaceChildren();
        $('viewInfo').innerHTML = '<p class="muted pad">Choose a viewpoint.</p>';
      }
    }
  }

  /** A loaded XML file's viewpoint in the form the screen shows the NWD's own. */
  xmlDetail(id) {
    const x = this.xmlViews.get(id);
    if (!x) return null;
    const { file, view: v } = x;
    const c = v.camera;
    const sec = v.section || null;
    return {
      id,
      name: v.name,
      folders: [file.name, ...(v.folder || '').split(' / ').map((f) => f.trim()).filter(Boolean)],
      camera: { position: c.position, direction: c.direction, up: c.up, orthographic: c.orthographic, fov: c.fov, height: c.height, aspect: c.aspect },
      planes: sec?.mode === 'planes' ? sec.planes.filter((p) => p.enabled !== false).map((p) => [...p.point, ...p.normal]) : [],
      section: sec,
      redlines: v.redlines.map((r) => ({ kind: r.kind, points: r.points, text: r.text, color: r.color, thickness: r.thickness })),
      notes: v.redlines.filter((r) => r.kind === 'text' && r.text?.trim() && !/^Tag \d*$/.test(r.text.trim())).map((r) => r.text.trim()),
      comments: v.comments.map((cm) => ({ author: cm.author, body: cm.body, time: cm.time, status: cm.status })),
      xml: { no: file.no, name: file.name, added: file.added },
    };
  }

  /** The section the viewpoint was saved with, as the section tool takes it. */
  savedSection(v) { return v.section !== undefined ? v.section : planesSection(v.planes); }

  /** The viewpoint shown, and the camera when it was moved (for a progress file). */
  state() {
    if (!this.current) return null;
    return { id: this.current.id, camera: this.moved && this.viewer ? this.viewer.cameraState() : null, section: this.section.capture() };
  }

  /** Show this viewpoint (and camera) from a progress file, now or when the screen is first shown. */
  restore(r) { this.pendingRestore = r && r.id != null ? r : null; }

  async restoreNow(r) {
    await this.open(r.id);
    if (r.section !== undefined) this.section.set(r.section, { reload: !r.camera });
    if (r.camera) {
      this.viewer.restoreCamera(r.camera);
      this.moved = true;
      this.drawOverlay();
      this.loader.load({ quick: false });
      this.syncAfter();
    }
  }

  hide() {
    this.visible = false;
    this.section.stopPicking();
    this.loader?.stop();
    this.afterLoader?.stop();
  }

  // ---------- the newer models, side by side ----------

  /** Whether the newer models show next to this file's (Before & after, once they are added). */
  sideBySide() { return !!this.compare?.shown(); }

  /** Show or hide the After view as the newer models are added, closed or switched off (T). */
  afterChanged() {
    this.layoutAfter();
    // (the check of the clashes finishing changes nothing here: the view is not loaded again)
    const key = [this.sideBySide(), this.compare.ready(), this.compare.afterFile()].join('|');
    // (the same, but nothing drawn: a view refused while the newer models were opened again is asked for again)
    const empty = this.afterViewer && this.visible && this.compare.state() === 'ready' && !this.afterViewer.model.children.length && $('viewAfterBusy').hidden;
    if (key === this.afterKey && !empty) return;
    this.afterKey = key;
    if (!this.viewer || !this.visible) return;
    this.viewer.resize();
    this.afterViewer?.resize();
    if (this.current && !this.moved) this.applySaved();
    this.syncAfter();
  }

  layoutAfter() {
    const on = this.sideBySide();
    $('viewViewerAfter').hidden = !on;
    $('viewBeforeCaption').hidden = !on;
    $('viewViewers').classList.toggle('compare', on);
    $('viewBeforeName').textContent = this.compare?.beforeName() || '';
    $('viewAfterName').textContent = this.compare?.afterName() || 'newer models';
    if (on && this.viewer) this.ensureAfter();
  }

  ensureAfter() {
    if (this.afterViewer) return;
    const v = new Viewer3D($('viewCanvasAfter'));
    v.noFly = true;                 // flying moves this file's view, and the newer models' follows
    v.historyBar.hidden = true;     // so does going back to an earlier view
    v.setOptions({ colours: true, highlight: false, ghost: $('viewGhost').checked });
    this.afterViewer = v;
    // the same section planes as the viewpoint (the newer models are lined up with this file's)
    this.afterLoader = new ViewLoader(v, 'views-after',
      () => (this.sideBySide() && this.compare.ready() && this.current ? this.section.sceneExtra() : null),
      '/api/compare/scene');
    this.afterLoader.onScene = (scene) => {
      showSceneStatus($('viewAfterStatus'), scene.info);
      $('viewAfterMsg').hidden = true;
    };
    this.afterLoader.onBusy = (b) => showBusy($('viewAfterBusy'), this.afterViewer, b);
    this.afterLoader.onError = (e) => {
      // the newer file was changed or closed a moment ago: catch up, and it shows again once ready
      if (e.status === 409 && !/geometry|3D/.test(e.message)) { this.compare.conflict(); return; }
      $('viewAfterMsg').textContent = e.message;
      $('viewAfterMsg').hidden = false;
    };
    v.on('moved', () => this.noteMoved());
    v.on('resize', () => this.drawOverlay());
    linkViews(this.viewer, v, () => this.sideBySide());
    this.section.attach(v);
    window.__viewsAfterViewer = v;   // for browser checks
  }

  /** Show in the newer models' view what this file's shows: the viewpoint's camera and section planes. */
  syncAfter() {
    const v = this.afterViewer;
    if (!v) return;
    this.afterLoader.stop();
    v.clear();
    $('viewAfterStatus').textContent = '';
    $('markupLayerAfter').replaceChildren();
    const msg = $('viewAfterMsg');
    msg.hidden = true;
    if (!this.sideBySide() || !this.visible) { v.render(); return; }
    if (!this.compare.ready()) {
      const st = this.compare.state();
      msg.textContent = st === 'loading' ? 'Opening the newer models…' : 'The newer models are not ready yet.';
      msg.hidden = false;
      v.render();
      return;
    }
    if (!this.current || !this.viewer.hasOrigin) { v.render(); return; }
    v.shareOrigin(this.viewer);
    v.copyView(this.viewer);
    this.section.applyTo(v);
    this.drawOverlay();
    this.afterLoader.start();
  }

  /** The camera was moved (in either view): the markups no longer fit and are put away. */
  noteMoved() {
    if (this.moved) return;
    this.moved = true;
    this.drawOverlay();
  }

  renderTree() {
    const q = $('viewSearch').value.trim().toLowerCase();
    const order = [];
    const html = [];
    const match = (v, path) => !q || [v.name, v.note, v.search || '', ...path].join(' ').toLowerCase().includes(q);
    const count = (items, path) => items.reduce((n, it) => n + (it.type === 'folder' ? count(it.children, [...path, it.name]) : (it.type === 'view' && match(it, path) ? 1 : 0)), 0);
    const walk = (items, path, depth) => {
      for (const it of items) {
        if (it.type === 'head') {
          html.push(`<li class="vt-head">${esc(it.name)}</li>`);
        } else if (it.type === 'none') {
          if (!q) html.push(`<li class="vt-none" style="padding-left:${20 + depth * 14}px">${esc(it.name)}</li>`);
        } else if (it.type === 'folder' && it.xml) {
          // a loaded XML file: its own folder, which can be taken out of the list
          const f = it.xml;
          const inner = [...path, it.name];
          const n = count(it.children, inner);
          if (q && !n) continue;
          const key = it.key;
          const closed = this.collapsed.has(key) && !q;
          html.push(`<li class="vt-folder vt-xml" data-folder="${esc(key)}" data-xmlfile="${f.no}" style="padding-left:${6 + depth * 14}px" title="${esc(f.name)}, loaded ${esc(date(f.added))}. Right-click to copy all to Review or remove it.">
            <span class="caret">${closed ? '▸' : '▾'}</span><span class="vt-fname">📄 ${esc(it.name)} <span class="muted">(${n})</span></span>
            <button class="vt-remove" data-xmlremove="${f.no}" title="Remove ${esc(f.name)} from the list (load it again to bring it back)" aria-label="Remove ${esc(f.name)}">×</button></li>`);
          if (f.error && !q) html.push(`<li class="vt-xml-error" style="padding-left:${20 + depth * 14}px">⚠ ${esc(f.error)}</li>`);
          if (!closed) walk(it.children, inner, depth + 1);
        } else if (it.type === 'folder') {
          const inner = [...path, it.name];
          const n = count(it.children, inner);
          if (q && !n) continue;
          const key = inner.join('\u0001');
          const closed = this.collapsed.has(key) && !q;
          html.push(`<li class="vt-folder" data-folder="${esc(key)}" style="padding-left:${6 + depth * 14}px"><span class="caret">${closed ? '▸' : '▾'}</span>📁 ${esc(it.name)} <span class="muted">(${n})</span></li>`);
          if (!closed) walk(it.children, inner, depth + 1);
        } else if (it.type === 'view' && match(it, path)) {
          order.push(it.id);
          const badges = [
            it.markups ? `<span title="${it.markups} markups">✎${it.markups}</span>` : '',
            it.comments ? `<span title="${it.comments} comments">💬${it.comments}</span>` : '',
            it.sections ? '<span title="Section cut">✂</span>' : '',
          ].join('');
          html.push(`<li class="vt-view${this.current?.id === it.id ? ' selected' : ''}" data-view="${it.id}" style="padding-left:${20 + depth * 14}px" title="${esc(it.name)}">
            <div class="vt-name">${esc(it.name)}</div>${badges ? `<div class="vt-badges">${badges}</div>` : ''}
            ${it.note ? `<div class="vt-note">${esc(it.note)}</div>` : ''}</li>`);
        }
      }
    };
    walk(this.tree, [], 0);
    this.order = order;
    $('viewTree').innerHTML = html.join('') || '<li class="muted pad">No viewpoints match.</li>';
  }

  async open(id, scroll = true) {
    const token = ++this.openToken;
    let v = this.cache.get(id);
    if (!v && typeof id === 'string') {
      v = this.xmlDetail(id);
      if (!v) return;
      this.cache.set(id, v);
    } else if (!v) {
      try { v = await api.getJson(`/api/views/${id}`); } catch (e) { this.toast(e.message, 5000); return; }
      this.cache.set(id, v);
    }
    if (token !== this.openToken) return;
    this.current = v;
    for (const li of document.querySelectorAll('#viewTree .vt-view')) {
      const on = vid(li.dataset.view) === id;
      li.classList.toggle('selected', on);
      if (on && scroll) li.scrollIntoView({ block: 'nearest' });
    }
    this.renderInfo();
    this.viewer.clear();
    this.applySaved();
    this.section.set(this.savedSection(v));
    this.pivotSet = false;
    $('viewStatus').textContent = '';
    this.syncAfter();
    await this.loader.start();
  }

  applySaved() {
    this.viewer.setCamera({ ...this.current.camera, fit: true });
    const after = this.afterViewer;
    if (after && this.sideBySide() && sameOrigin(this.viewer, after)) after.copyView(this.viewer);
    this.moved = false;
    this.drawOverlay();
  }

  backToSaved() {
    if (!this.current) return;
    this.applySaved();
    this.section.set(this.savedSection(this.current));
    this.pivotSet = false;
    this.loader.load({ quick: false });
    if (this.afterLoader?.active) this.afterLoader.load({ quick: false });
  }

  drawOverlay() {
    const on = $('showMarkups').checked && this.current && !this.moved;
    $('btnViewSaved').classList.toggle('attention', !!(this.current && this.moved && this.current.redlines.length));
    const layers = [[$('markupLayer'), this.viewer]];
    if (this.afterViewer) layers.push([$('markupLayerAfter'), this.sideBySide() && this.afterViewer.hasOrigin ? this.afterViewer : null]);
    for (const [svg, v] of layers) {
      if (!on || !v) { svg.replaceChildren(); continue; }
      drawMarkups(svg, this.current.redlines, v.frame(), v.width, v.height);
    }
  }

  renderInfo() {
    const v = this.current;
    const cam = v.camera;
    // heights are in the file's units, as the cameras are
    const kind = cam.orthographic ? `Orthographic, ${(cam.height / (this.doc()?.unitsPerMetre || 1)).toFixed(1)} m tall` : `Perspective, ${(cam.fov * 180 / Math.PI).toFixed(0)}° view`;
    let html = `<div class="vi-head"><div class="muted small">${esc(v.folders.join(' › ') || 'Viewpoints')}</div><h3>${esc(v.name)}</h3>
      ${v.xml ? `<div class="muted small vi-source">📄 From <b>${esc(v.xml.name)}</b>, loaded ${esc(date(v.xml.added))}</div>` : ''}</div>`;
    if (v.notes.length) {
      html += `<div class="section-title">Markup notes</div><ul class="comments">${v.notes.map((n) => `<li>${esc(n).replace(/\r?\n/g, '<br>')}</li>`).join('')}</ul>`;
    }
    if (v.comments.length) {
      html += `<div class="section-title">Comments</div><ul class="comments">${v.comments.map((c) => {
        const st = STATUS[c.status] ? c.status : null;
        return `<li${st ? ` class="st-border-${st}"` : ''}><b>${esc(c.author)}</b>${st ? `<span class="vi-status st-${st}">${STATUS[st]}</span>` : ''} <span class="muted small">${date(c.time)}</span><br>${esc(c.body).replace(/\r?\n/g, '<br>')}</li>`;
      }).join('')}</ul>`;
    }
    if (!v.notes.length && !v.comments.length) html += '<p class="muted pad">No comments or markup notes on this viewpoint.</p>';
    html += `<dl class="kv">
      <dt>Camera</dt><dd>${kind}</dd>
      <dt>Section</dt><dd>${v.section?.mode === 'box' ? 'Section box' : v.planes.length ? `${v.planes.length} section plane${v.planes.length > 1 ? 's' : ''}` : 'None'}</dd>
      <dt>Markups</dt><dd>${v.redlines.length || 'None'}</dd></dl>`;
    $('viewInfo').innerHTML = html;
  }

  move(delta) {
    if (!this.order.length) return;
    let i = this.order.indexOf(this.current?.id);
    i = i < 0 ? 0 : Math.min(this.order.length - 1, Math.max(0, i + delta));
    this.open(this.order[i]);
  }

  key(e) {
    const k = e.key.toLowerCase();
    if (e.key === 'ArrowDown') { e.preventDefault(); this.move(1); } else if (e.key === 'ArrowUp') { e.preventDefault(); this.move(-1); } else if (k === 'v') this.backToSaved();
    else if (k === 'm') { $('showMarkups').checked = !$('showMarkups').checked; this.drawOverlay(); }
    else if ((k === 'p' || k === 'b') && this.current) this.section.key(e);
  }
}
