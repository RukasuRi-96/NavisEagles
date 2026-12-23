// The Viewpoints screen: Navisworks saved viewpoints with their section cuts, markups and comments, and the
// newer models (once added at the top) from the same viewpoint, side by side.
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

function date(d) {
  if (!d) return '';
  const t = new Date(d);
  if (Number.isNaN(t.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
}

export class ViewsScreen {
  /** toast(text, ms); compare: the newer models (whether to show them, their state and name); doc(): the file open. */
  constructor({ toast, compare, doc, toReview }) {
    this.toast = toast;
    this.toReview = toReview;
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
    $('viewSearch').oninput = () => this.renderTree();
    $('viewTree').onclick = (e) => {
      const f = e.target.closest('[data-folder]');
      if (f) {
        const k = f.dataset.folder;
        if (this.collapsed.has(k)) this.collapsed.delete(k); else this.collapsed.add(k);
        this.renderTree();
        return;
      }
      const v = e.target.closest('[data-view]');
      if (v) this.open(Number(v.dataset.view), false);
    };
    // the NWD's own viewpoints cannot be changed in it: a copy in Review can be renamed, changed and deleted
    $('viewTree').addEventListener('contextmenu', (e) => {
      const li = e.target.closest('[data-view]');
      if (!li) return;
      const id = Number(li.dataset.view);
      const name = li.getAttribute('title') || 'Viewpoint';
      showMenu(e, [
        { label: 'Go to view', run: () => this.open(id, false) },
        { label: 'Edit a copy in Review', hint: 'rename, change, comment, mark up or delete it there', run: async () => { await this.open(id, false); this.toReview?.(); } },
        { label: 'Copy name', run: () => navigator.clipboard.writeText(name).then(() => this.toast('Name copied'), () => this.toast('Could not copy')) },
        '-',
        { label: 'The NWD\'s own viewpoints are read-only', hint: 'Navisworks keeps them in the file', disabled: true, run: () => {} },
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
    this.tree = [];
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
      const data = await api.getJson('/api/views');
      this.tree = data.items;
      const warn = $('viewsWarn');
      warn.hidden = !data.warning;
      warn.innerHTML = data.warning
        ? `<b>⚠ This file's viewpoint list may be incomplete</b>${esc(data.warning)} Check Navisworks for the missing viewpoints, and please report the file.`
        : '';
      $('viewsEmpty').hidden = data.count > 0;
      $('viewsEmpty').textContent = data.warning ? 'The saved viewpoints in this file could not be read.' : 'This file has no saved viewpoints.';
      this.renderTree();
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
    const match = (v, path) => !q || [v.name, v.note, ...path].join(' ').toLowerCase().includes(q);
    const count = (items, path) => items.reduce((n, it) => n + (it.type === 'folder' ? count(it.children, [...path, it.name]) : (match(it, path) ? 1 : 0)), 0);
    const walk = (items, path, depth) => {
      for (const it of items) {
        if (it.type === 'folder') {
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
    if (!v) {
      try { v = await api.getJson(`/api/views/${id}`); } catch (e) { this.toast(e.message, 5000); return; }
      this.cache.set(id, v);
    }
    if (token !== this.openToken) return;
    this.current = v;
    for (const li of document.querySelectorAll('#viewTree .vt-view')) {
      const on = Number(li.dataset.view) === id;
      li.classList.toggle('selected', on);
      if (on && scroll) li.scrollIntoView({ block: 'nearest' });
    }
    this.renderInfo();
    this.viewer.clear();
    this.applySaved();
    this.section.set(planesSection(v.planes));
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
    this.section.set(planesSection(this.current.planes));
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
    const kind = cam.orthographic ? `Orthographic, ${cam.height.toFixed(1)} m tall` : `Perspective, ${(cam.fov * 180 / Math.PI).toFixed(0)}° view`;
    let html = `<div class="vi-head"><div class="muted small">${esc(v.folders.join(' › ') || 'Viewpoints')}</div><h3>${esc(v.name)}</h3></div>`;
    if (v.notes.length) {
      html += `<div class="section-title">Markup notes</div><ul class="comments">${v.notes.map((n) => `<li>${esc(n).replace(/\r?\n/g, '<br>')}</li>`).join('')}</ul>`;
    }
    if (v.comments.length) {
      html += `<div class="section-title">Comments</div><ul class="comments">${v.comments.map((c) =>
        `<li><b>${esc(c.author)}</b> <span class="muted small">${date(c.time)}</span><br>${esc(c.body)}</li>`).join('')}</ul>`;
    }
    if (!v.notes.length && !v.comments.length) html += '<p class="muted pad">No comments or markup notes on this viewpoint.</p>';
    html += `<dl class="kv">
      <dt>Camera</dt><dd>${kind}</dd>
      <dt>Section</dt><dd>${v.planes.length ? `${v.planes.length} section plane${v.planes.length > 1 ? 's' : ''}` : 'None'}</dd>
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
